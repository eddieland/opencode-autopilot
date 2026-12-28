import { randomUUID } from 'node:crypto'

import type { Plugin } from '@opencode/plugin'

import { config, runCheck, clean, isRecord } from './check.ts'
import { protectedTopic } from './classify.ts'
import { requireHost } from './compat.ts'
import { bounded, judge } from './judge.ts'
import { Words, requestedTool } from './requests.ts'
import { rpc } from './rpc.ts'
import { Run } from './run.ts'
import type { Question } from './run.ts'

type SessionID = Parameters<Plugin.Context['session']['get']>[0]['sessionID']
interface Active {
  run: Run
  nonce: string
  baseline: number
  timer: ReturnType<typeof setTimeout>
  checking?: boolean
  permissions: Set<string>
}

function total(t: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }) {
  return t.input + t.output + t.reasoning + t.cache.read + t.cache.write
}

const key = (id: string) => `report/${id}`

function toolText(value: unknown) {
  // oxlint-disable-next-line typescript/no-base-to-string -- Keep SDK coercion for arbitrary tool payloads, including arrays.
  return String(value ?? '')
}

function isQuestion(item: unknown): item is Question {
  return (
    isRecord(item) &&
    typeof item.question === 'string' &&
    (item.header === undefined || typeof item.header === 'string') &&
    (item.options === undefined ||
      (Array.isArray(item.options) &&
        item.options.every(
          (option: unknown) =>
            isRecord(option) && typeof option.label === 'string' && typeof option.description === 'string',
        )))
  )
}

export default {
  id: rpc.id,
  async setup(ctx) {
    requireHost(ctx.app.version)
    const directory = ctx.location.directory
    const words = new Words()
    // A replacement can be superseded while the old report is being saved.
    const replacing = new Map<string, symbol>()
    const active = new Map<string, Active>()
    const cancel = new AbortController()
    const ui = await ctx.rpc.register(rpc, {
      async status(input) {
        const id = String(input)
        const state = active.get(id)
        if (!state) {
          return (await ctx.storage.get(key(id))) ?? ''
        }
        const { run, permissions } = state
        return `Autopilot ON · ${run.goal} · ${run.turns}/${run.config.turns} · ${run.open.size} deferred${
          permissions.size > 0 ? ' · permission pending' : ''
        } · /autopilot off`
      },
    })
    const changed = (sessionID: string) => ui.events.emit('changed', { sessionID })
    async function stop(id: string, state: Active, reason: string, interrupt = false) {
      if (active.get(id) !== state) {
        return
      }
      active.delete(id)
      clearTimeout(state.timer)
      state.run.abort.abort()
      const report = state.run.summary(reason)
      // Request interruption before yielding. Never interrupt a later human turn.
      if (interrupt) {
        void ctx.session.interrupt({ sessionID: id }).catch(() => {})
      }
      await ctx.storage.set(key(id), report)
      await changed(id)
    }

    const events = ctx.event.subscribe({
      types: [
        'session.execution.interrupted',
        'session.execution.failed',
        'permission.asked',
        'permission.replied',
        'session.deleted',
      ],
      signal: cancel.signal,
    })
    void (async () => {
      for await (const event of events) {
        const id = event.data.sessionID
        const state = active.get(id)
        if (event.type === 'session.deleted') {
          replacing.delete(id)
          words.sessions.delete(id)
          if (state) {
            await stop(id, state, 'Session deleted')
          }
          await ctx.storage.remove(key(id))
          continue
        }
        if (!state || event.created < state.run.started) {
          continue
        }
        // Only the paired events carry request IDs. Status never resolves a permission.
        if (event.type === 'permission.asked') {
          state.permissions.add(event.data.id)
          await changed(id)
        } else if (event.type === 'permission.replied') {
          if (state.permissions.delete(event.data.requestID)) {
            await changed(id)
          }
        } else {
          await stop(id, state, event.type === 'session.execution.failed' ? 'Execution failed' : 'Interrupted')
        }
      }
    })().catch((error: unknown) => {
      if (!cancel.signal.aborted) {
        for (const [id, state] of active) {
          void stop(id, state, String(error))
        }
      }
    })

    await ctx.session.hook('prompt', async ({ sessionID, metadata, prompt }) => {
      const state = active.get(sessionID)
      if (metadata?.checkAutopilot !== undefined) {
        if (metadata.checkAutopilot !== state?.nonce) {
          throw new Error('Autopilot run ended before its prompt arrived')
        }
        return
      }
      replacing.delete(sessionID)
      words.append(sessionID, prompt.text, metadata)
      if (state) {
        await stop(sessionID, state, 'User took over')
      }
    })

    await ctx.command.transform((editor) =>
      editor.add({
        name: 'autopilot',
        description: 'Start this goal or turn autopilot off',
        async execute({ sessionID: id, prompt, delivery }) {
          const goal = prompt.text.trim()
          const previous = active.get(id)
          replacing.delete(id)
          if (goal === 'off') {
            words.sessions.delete(id)
            if (previous) {
              await stop(id, previous, 'Switched off', true)
            } else {
              await ctx.storage.remove(key(id))
              await changed(id)
            }
            return
          }
          if (previous) {
            const token = Symbol('replacement')
            replacing.set(id, token)
            try {
              await stop(id, previous, 'Switched off')
              if (replacing.get(id) !== token) {
                return
              }
            } finally {
              if (replacing.get(id) === token) {
                replacing.delete(id)
              }
            }
          }
          if (!goal) {
            throw new Error('Use /autopilot <goal> or /autopilot off')
          }
          const settings = config(directory)
          words.append(id, goal)
          // Freeze one run's evidence. A takeover prompt starts the next pending set.
          const evidence = Object.freeze(words.get(id))
          words.sessions.delete(id)
          const run: Run = new Run(
            goal,
            settings,
            {
              async check(command, signal) {
                const session = await ctx.session.get({ sessionID: id })
                signal.throwIfAborted()
                await ctx.permission.assert({
                  sessionID: id,
                  agent: session.agent,
                  action: 'shell',
                  resources: [command],
                })
                signal.throwIfAborted()
                return runCheck(directory, command, signal)
              },
              judge: (body) =>
                bounded(run.abort.signal, async (signal) => {
                  const session = await ctx.session.get({ sessionID: id }, { signal })
                  const selected =
                    session.model ??
                    (await ctx.session.context({ sessionID: id }, { signal })).findLast((m) => m.type === 'assistant')
                      ?.model
                  if (!selected || settings.model === false) {
                    return
                  }
                  return judge(
                    ctx,
                    selected,
                    settings.model === 'session' ? undefined : settings.model,
                    body,
                    signal,
                    (n) => {
                      run.auxiliary += n
                      run.tokens += n
                    },
                  )
                }),
            },
            evidence,
          )
          const state: Active = {
            run,
            nonce: randomUUID(),
            baseline: 0,
            permissions: new Set(),
            timer: setTimeout(() => void stop(id, state, 'Time budget reached', true), settings.seconds * 1000),
          }
          active.set(id, state)
          try {
            const session = await ctx.session.get({ sessionID: id })
            state.baseline = total(session.tokens)
            await changed(id)
            if (active.get(id) !== state) {
              return
            }
            await ctx.session.prompt(
              // oxlint-disable-next-line typescript/no-misused-spread -- Forward the own fields of the SDK prompt DTO.
              { ...prompt, sessionID: id, delivery, text: run.kickoff(), metadata: { checkAutopilot: state.nonce } },
              { signal: run.abort.signal },
            )
          } catch (error) {
            await stop(id, state, 'Could not start')
            throw error
          }
        },
      }),
    )

    await ctx.tool.transform((editor) =>
      editor.update('question', (tool) => {
        const original = tool.execute
        tool.execute = async (input, context) => {
          const { sessionID: id, agent, messageID } = context
          const state = active.get(id)
          if (!state) {
            return original(input, context)
          }
          try {
            await ctx.permission.assert({
              sessionID: id,
              agent,
              action: 'question',
              resources: ['*'],
              source: { type: 'tool', messageID, id: context.id },
            })
            context.signal.throwIfAborted()
            state.run.abort.signal.throwIfAborted()
            if (!isRecord(input) || !Array.isArray(input.questions) || !input.questions.every(isQuestion)) {
              throw new Error('Invalid question input')
            }
            const replies = await state.run.answer(input.questions)
            const reason = state.run.limit()
            if (reason) {
              await stop(id, state, reason, true)
              throw new Error(reason)
            }
            await changed(id)
            context.signal.throwIfAborted()
            state.run.abort.signal.throwIfAborted()
            return {
              output: { answers: replies.map((s) => [s]) },
              content: `Autopilot guidance. No permission grant:\n${replies.join('\n')}`,
            }
          } catch (error) {
            await stop(id, state, 'Question or check interrupted')
            throw error
          }
        }
      }),
    )

    await ctx.tool.hook('execute.before', (event) => {
      const run = active.get(event.sessionID)?.run
      if (!run || event.tool === 'question') {
        return
      }
      const input = isRecord(event.input) ? event.input : {}
      const action = `${event.tool} ${toolText(input.command ?? input.path)}`
      const patch = toolText(input.patchText ?? input.patch)
      const reserved =
        protectedTopic(action) ||
        /gh issue create|autopilot\.json/.test(action) ||
        /\*\*\* Delete File:|autopilot\.json/.test(patch)
      if (reserved && !requestedTool(event.tool, input, run.words, run.used)) {
        run.open.set(clean(action), 'Keep this action on hold until you approve it.')
        throw new Error('Reserved for the person. Do independent work only.')
      }
    })
    await ctx.tool.hook('execute.after', ({ sessionID, status, tool }) => {
      const run = active.get(sessionID)?.run
      if (run && status === 'completed' && !['question', 'read', 'grep', 'glob'].includes(tool)) {
        run.edits++
      }
    })

    async function budget(id: SessionID, state: Active) {
      const session = await ctx.session.get({ sessionID: id })
      state.run.tokens = Math.max(state.run.tokens, total(session.tokens) - state.baseline + state.run.auxiliary)
      return state.run.limit()
    }
    await ctx.session.hook('experimental.step', async ({ sessionID: id }) => {
      const state = active.get(id)
      if (!state) {
        return
      }
      const reason = await budget(id, state)
      if (reason) {
        return stop(id, state, reason, true)
      }
      state.run.turns++
      await changed(id)
    })
    await ctx.session.hook('experimental.idle', async ({ sessionID: id, background }) => {
      const state = active.get(id)
      if (!state || state.checking || background.length > 0) {
        return
      }
      state.checking = true
      try {
        const reason = await budget(id, state)
        if (reason) {
          await stop(id, state, reason)
          return
        }
        const history = await ctx.session.context({ sessionID: id })
        const last = history.findLast((m) => m.type === 'assistant')
        if (!last || last.error || last.finish !== 'stop') {
          await stop(id, state, 'No clean final turn')
          return
        }
        const text = last.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n')
        const next = await state.run.idle(text)
        if (active.get(id) !== state) {
          return
        }
        if (next.stop !== undefined) {
          await stop(id, state, next.stop)
          return
        }
        await ctx.session.synthetic(
          {
            sessionID: id,
            text: `Autopilot guidance:\n${next.continue}`,
            description: `Autopilot · ${next.continue.split('\n')[0]}`,
          },
          { signal: state.run.abort.signal },
        )
      } catch (error) {
        await stop(id, state, `Could not continue · ${clean(String(error)).slice(0, 240)}`)
      } finally {
        state.checking = false
      }
    })
    return () => {
      cancel.abort()
      for (const state of active.values()) {
        clearTimeout(state.timer)
        state.run.abort.abort()
      }
      replacing.clear()
      active.clear()
    }
  },
} satisfies Plugin.Plugin
