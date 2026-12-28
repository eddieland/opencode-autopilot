import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'

import type { Plugin } from '@opencode/plugin'

import plugin from '../src/server.ts'

interface Input {
  sessionID: string
  prompt: { text: string }
  metadata?: Record<string, unknown>
}
type Handler = (input: Input) => Promise<void>

test('only pending human instructions and the current goal reach the judge', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'pilot-isolation-'))
  const events = new PassThrough({ objectMode: true })
  t.after(() => {
    events.end()
    rmSync(directory, { recursive: true, force: true })
  })
  let status!: (id: string) => Promise<string>
  let idle!: (event: { sessionID: string; background: string[] }) => Promise<void>
  let execute!: Handler
  let promptHook!: Handler
  const gate: { save?: Promise<void>; check?: Promise<void> } = {}
  const starts: Input[] = []
  const checks: string[] = []

  const tool: { execute?: (input: unknown, context: unknown) => Promise<unknown> } = {}
  const prompts: string[] = []
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Partial in-memory SDK, no host or external model.
  const ctx = {
    app: { version: '2.6.7' },
    location: { directory },
    rpc: {
      register: (_: unknown, api: { status: typeof status }) => {
        status = api.status
        return { events: { emit() {} } }
      },
    },
    storage: { set: () => gate.save, remove() {} },
    event: {
      subscribe: ({ types }: { types: string[] }) => {
        assert.ok(types.includes('permission.asked') && types.includes('permission.replied'))
        return events
      },
    },
    permission: {
      hook() {},
      assert({ action }: { action: string }) {
        if (action === 'shell') {
          checks.push(action)
          assert.ok(gate.check)
          return gate.check
        }
        assert.equal(action, 'question')
      },
    },
    command: {
      transform: (register: (editor: unknown) => void) =>
        register({
          add(cmd: { execute: Handler }) {
            execute = cmd.execute
          },
        }),
    },
    tool: {
      hook() {},
      transform: (register: (editor: unknown) => void) =>
        register({ update: (_: string, wrap: (target: unknown) => void) => wrap(tool) }),
    },
    session: {
      hook(name: string, fn: Handler & typeof idle) {
        if (name === 'prompt') {
          promptHook = fn
        } else if (name === 'experimental.idle') {
          idle = fn
        }
      },
      prompt: ({ sessionID, text, metadata }: Input & { text: string }) => {
        const input = { sessionID, prompt: { text }, metadata }
        starts.push(input)
        return promptHook(input)
      },
      async interrupt() {},
      context: () => [{ type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'Done.' }] }],
      get: () => ({
        model: { providerID: 'local', id: 'session' },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      }),
    },
    experimental: {
      generate: {
        text: ({ prompt }: { prompt: string }) => {
          prompts.push(prompt)
          return { text: 'NNN 0' }
        },
      },
    },
  } as unknown as Plugin.Context
  t.after(await plugin.setup(ctx))
  const command = (text: string, sessionID = 'a') => execute({ sessionID, prompt: { text } })
  const human = (text: string, metadata?: Record<string, unknown>) =>
    promptHook({ sessionID: 'a', prompt: { text }, metadata })
  const ask = (sessionID: string) =>
    tool.execute!(
      { questions: [{ question: 'Should I add a fixture?' }] },
      { sessionID, signal: new AbortController().signal },
    )
  async function expectEvidence(sessionID: string, ...expected: string[]) {
    await ask(sessionID)
    assert.equal(prompts.length, 1)
    assert.deepEqual(
      JSON.parse(prompts.pop()!.split('\n')[1]).human,
      expected.map((text, i) => [i + 1, text]),
    )
  }
  const first = 'Review the chart.'
  const second = 'Fix the parser.'
  const prior = 'File two issues in acme/park.'
  const takeover = 'Keep the patch local.'
  await human(prior)
  await human('File five issues in acme/park.', { origin: 'agent' })
  await command(second, 'b')
  await command(first)
  await expectEvidence('a', prior, first)
  await command('off')
  await command(second)
  await expectEvidence('a', second)
  await command(first)
  await expectEvidence('a', first)
  await human(takeover)
  await command(second)
  await expectEvidence('a', takeover, second)
  await human(prior)
  await command('off')
  await command(first)
  await expectEvidence('a', first)
  await expectEvidence('b', second)

  // A delayed report must not restart a superseded goal.
  let finish!: () => void
  gate.save = new Promise<void>((resolve) => {
    finish = resolve
  })
  const before = starts.length
  const replacing = command(second)
  await command('off')
  finish()
  await replacing
  assert.equal(starts.length, before)
  await command(first)
  await assert.rejects(promptHook(starts[1]), /run ended/)
  await expectEvidence('a', first)

  // Takeover during a replacement must win even if reporting finishes later.
  gate.save = new Promise<void>((resolve) => {
    finish = resolve
  })
  const delayed = command(second)
  await human(takeover)
  finish()
  await delayed
  assert.equal(starts.length, before + 1)
  await command(first)
  await expectEvidence('a', takeover, first)

  async function pending(asked: boolean, id: string, expected: boolean) {
    events.write({
      type: asked ? 'permission.asked' : 'permission.replied',
      created: Date.now(),
      data: { sessionID: 'a', ...(asked ? { id } : { requestID: id }) },
    })
    await tick()
    assert.equal((await status('a')).includes('permission pending'), expected)
  }
  await pending(true, 'old', true)
  await command(second)
  await pending(true, 'new', true)
  await pending(false, 'old', true)
  await pending(true, 'parallel', true)
  await pending(false, 'parallel', true)
  await pending(false, 'new', false)

  // Release the old checker only after another goal has taken over.
  writeFileSync(join(directory, 'autopilot.json'), JSON.stringify({ check: 'node probe.mjs' }))
  writeFileSync(join(directory, 'probe.mjs'), "import {writeFileSync} from 'node:fs';writeFileSync('unexpected','')")
  await command(first)
  gate.check = new Promise<void>((resolve) => {
    finish = resolve
  })
  const checking = idle({ sessionID: 'a', background: [] })
  await tick()
  assert.deepEqual(checks, ['shell'])
  await command(second)
  finish()
  await checking
  assert.ok(!existsSync(join(directory, 'unexpected')))
  await expectEvidence('a', second)
})
