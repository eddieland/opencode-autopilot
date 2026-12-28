import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { realpathSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import ts from 'typescript'

const name = '@eddieland/opencode-autopilot'
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'opencode-pack-')))
const npm = (args, cwd) => execFileSync('npm', args, { cwd, encoding: 'utf8' })
try {
  const packed = JSON.parse(npm(['pack', '--json', '--silent', '--pack-destination', dir], process.cwd()))
  const pack = Array.isArray(packed) ? packed[0] : packed[name]
  assert.equal(pack.name, name)
  const expected = ['LICENSE', 'README.md', 'docs/mark.svg', 'package.json']
  for (const mod of ['check', 'classify', 'compat', 'judge', 'prompt', 'requests', 'rpc', 'run', 'server', 'tui']) {
    expected.push(`dist/${mod}${mod === 'tui' ? '.jsx' : '.js'}`, `dist/${mod}.d.ts`)
  }
  assert.deepEqual(pack.files.map((f) => f.path).toSorted(), expected.toSorted())
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--offline', join(dir, pack.filename)], dir)
  const installed = JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8'))
  assert.equal(installed.version, pack.version)
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
   import assert from 'node:assert/strict'
   import plugin from '@eddieland/opencode-autopilot'
   import server from '@eddieland/opencode-autopilot/server'
   assert.equal(server,plugin)
   assert.equal(server.id,'check-autopilot')
   assert.equal(typeof server.setup,'function')
   await assert.rejects(server.setup({app:{version:'2.6.6'}}), /2[.]6[.]7/u)
   assert.ok(import.meta.resolve('@eddieland/opencode-autopilot/tui').endsWith('/dist/tui.jsx'))
 `,
    ],
    { cwd: dir, stdio: 'inherit' },
  )
  const types = ['.', './server', './tui'].map((sub) => join(dir, 'node_modules', name, installed.exports[sub].types))
  for (const path of types) {
    assert.ok(readFileSync(path, 'utf8').includes('export default'))
  }
  for (const sub of ['', '/server', '/tui']) {
    const result = ts.resolveModuleName(
      name + sub,
      join(dir, 'consumer.mts'),
      {
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
      },
      ts.sys,
      undefined,
      undefined,
      ts.ModuleKind.ESNext,
    )
    const endpoint = sub === '/tui' ? 'tui' : 'server'
    assert.equal(result.resolvedModule?.resolvedFileName, join(dir, 'node_modules', name, 'dist', `${endpoint}.d.ts`))
  }
  console.log('Verified clean offline installation of', pack.filename, pack.integrity)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
