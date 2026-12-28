// Run this separately from the quick tests. No credentials or network providers.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { host } from './host.ts'

function replay(home: string) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      [join(import.meta.dirname, 'replay.ts'), 'local/script'],
      {
        cwd: home,
        env: {
          HOME: home,
          PATH: process.env.PATH,
          XDG_CONFIG_HOME: join(home, '.config'),
          OPENCODE_DISABLE_MODELS_FETCH: 'true',
          OPENCODE_DISABLE_AUTOUPDATE: 'true',
          NO_PROXY: 'localhost,127.0.0.1',
        },
        timeout: 90000,
      },
      (error, stdout) => {
        if (error) {
          reject(error instanceof Error ? error : new Error('Replay failed', { cause: error }))
        } else {
          resolve(stdout)
        }
      },
    )
  })
}

const sent: string[] = []
const app = await host((req) => {
  assert.equal(req.messages.length, 1)
  sent.push(String(req.messages[0].content))
  return 'NNN 0'
})
try {
  const stdout = await replay(app.home)
  assert.match(stdout, /\n0 failed or timed out/)
  const prompts: string[] = readFileSync('test/requests.jsonl', 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s).text.prompt)
  assert.equal(sent.length, 90)
  assert.deepEqual(sent.toSorted(), prompts.toSorted())
  console.log('All 90 chat requests matched the recording. Scripted reply always chose person.')
} finally {
  await app.close()
}
