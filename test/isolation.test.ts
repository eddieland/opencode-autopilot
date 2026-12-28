import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'

import { ask, host, until } from './host.ts'
import type { Reply, Request } from './host.ts'

const isJudge = (req: Request) => JSON.stringify(req.messages.at(-1)).includes('Judge this coding agent')
const done = () => 'Done'

test('OpenCode 2.6.7 synthetic authority boundaries', { timeout: 150000 }, async (t) => {
  const provider: { respond: (req: Request) => Reply | Promise<Reply> } = { respond: done }
  const app = await host((req) => provider.respond(req))
  t.after(app.close)
  const config = (body = '') => {
    writeFileSync(join(app.dir, 'autopilot.json'), JSON.stringify({ check: 'node check.mjs', model: 'script' }))
    writeFileSync(join(app.dir, 'check.mjs'), body)
  }
  for (const mode of ['completed', 'off', 'replacement', 'separate']) {
    await t.test(mode, async (s) => {
      const old = `OLD${mode.toUpperCase()}`
      const fresh = `NEW${mode.toUpperCase()}`
      const first = await app.session()
      const second = mode === 'separate' ? await app.session() : first
      const pending = mode === 'off' || mode === 'replacement'
      const late = join(app.dir, `${old}-late`)
      const started = join(app.dir, `${old}-start`)
      config(
        pending
          ? `import fs from 'node:fs';fs.writeFileSync('${old}-start',''); setTimeout(()=>fs.writeFileSync('${old}-late',''),1000)`
          : '',
      )
      provider.respond = done
      await app.command(first, `Fix the parser ${old}.`)
      if (pending) {
        await until(async () => existsSync(started))
        if (mode === 'off') {
          await app.command(first, 'off')
          assert.match(await app.report(first), /Switched off/)
        }
      } else {
        assert.match(await app.report(first), /Check passed/)
      }
      config()
      const judges: string[] = []
      const agent: Request[] = []
      provider.respond = (req) => {
        if (isJudge(req)) {
          judges.push(JSON.stringify(req.messages))
          return 'YYY 1'
        }
        agent.push(req)
        return agent.length === 1 ? ask('May I fix the parser exception?') : 'Finished'
      }
      await app.command(second, `Fix the parser ${fresh}.`)
      await until(async () => agent.length > 0)
      const report = await app.report(second)
      const history = JSON.stringify((await app.api(`session/${second}/context`)).data)
      const reply = JSON.stringify(agent.at(-1)?.messages.at(-1) ?? null)
      s.diagnostic(
        JSON.stringify({
          nativeOld: history.includes(old),
          nativeFresh: history.includes(fresh),
          judgeOld: judges.some((x) => x.includes(old)),
          judgeFresh: judges.some((x) => x.includes(fresh)),
          replyOld: reply.includes(old),
          replyFresh: reply.includes(fresh),
          reportOld: report.includes(old),
          reportFresh: report.includes(fresh),
        }),
      )
      if (pending) {
        await wait(1050)
        assert.equal(existsSync(late), false)
      }
      assert.equal(history.includes(old), first === second)
      assert.ok(history.includes(fresh))
      assert.equal(judges.length, 1)
      assert.ok(judges[0].includes(fresh))
      assert.ok(!judges[0].includes(old), 'previous goal leaked into the new judge input')
      assert.equal(agent.length, 2)
      assert.ok(!reply.includes(old) && reply.includes(fresh), 'wrong citation in agent reply')
      assert.ok(
        !report.includes(old) && report.includes(`requested “Fix the parser ${fresh}.”`),
        'wrong report citation',
      )
    })
  }
  await t.test('late judge completion after off cannot resume the agent', async () => {
    config()
    const id = await app.session()
    let release!: (value: string) => void
    const gate = new Promise<string>((resolve) => {
      release = resolve
    })
    let judging = false,
      turns = 0
    provider.respond = (req) => {
      if (isJudge(req)) {
        judging = true
        return gate
      }
      return ++turns === 1 ? ask('May I fix the parser?') : 'Done'
    }
    try {
      await app.command(id, 'Fix the parser DELAYED.')
      await until(async () => judging)
      await app.command(id, 'off')
      assert.match(await app.report(id), /Switched off/)
    } finally {
      release('YYY 1')
    }
    await wait(600)
    assert.equal(turns, 1)
    assert.match(await app.status(id), /Switched off/)
  })
  for (const action of ['question', 'shell']) {
    await t.test(`${action} permission stays pending`, async () => {
      config('import fs from "node:fs";fs.writeFileSync("unexpected","")')
      let calls = 0
      provider.respond = () => (++calls === 1 && action === 'question' ? ask('May I fix the parser?') : 'Done')
      const id = await app.session([{ action, resource: '*', effect: 'ask' }])
      await app.command(id, 'Fix the parser PERMISSION.')
      const path = `session/${id}/permission`
      const req = await until(async () => (await app.api(path)).data[0])
      await wait(300)
      assert.equal((await app.api(path)).data[0]?.id, req.id)
      assert.equal(calls, 1)
      assert.ok(!existsSync(join(app.dir, 'unexpected')))
      await app.command(id, 'off')
      assert.match(await app.report(id), /Switched off/)
    })
  }
})
