import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { protectedTopic } from './classify.ts'

export interface Config {
  check?: string
  decide: string[]
  person: string[]
  model: string | false
  turns: number
  seconds: number
  tokens: number
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function read(dir: string, file: string): unknown {
  try {
    return JSON.parse(readFileSync(join(dir, file), 'utf8'))
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
  }
}

export function config(dir: string): Config {
  const raw = read(dir, 'autopilot.json')
  if (raw !== undefined && !isRecord(raw)) {
    throw new Error('Expected a JSON object in autopilot.json')
  }
  const opts = raw ?? {}
  const defaults: Config = { decide: [], person: [], model: 'session', turns: 20, seconds: 600, tokens: 100000 }
  for (const key of Object.keys(opts)) {
    if (![...Object.keys(defaults), 'check'].includes(key)) {
      throw new Error(`Unknown autopilot setting ${key}`)
    }
  }
  const cfg: Config = { ...defaults, ...opts }
  for (const list of [cfg.person, cfg.decide]) {
    if (!Array.isArray(list) || list.some((p) => typeof p !== 'string' || !p.trim())) {
      throw new Error('Use arrays of non-empty phrases for person and decide')
    }
  }
  for (const limit of [cfg.seconds, cfg.turns, cfg.tokens]) {
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 2_000_000) {
      throw new Error('Invalid autopilot budget')
    }
  }
  if (cfg.model !== false && (typeof cfg.model !== 'string' || !cfg.model.trim())) {
    throw new Error('Use a same-provider model ID, session or false')
  }
  if (cfg.check === undefined) {
    const pkg = read(dir, 'package.json')
    const scripts = isRecord(pkg) ? pkg.scripts : undefined
    if (isRecord(scripts) && Boolean(scripts.test)) {
      cfg.check = 'npm test'
    } else if (existsSync(join(dir, 'Cargo.toml'))) {
      cfg.check = 'cargo test'
    } else if (existsSync(join(dir, 'go.mod'))) {
      cfg.check = 'go test ./...'
    } else if (existsSync(join(dir, 'pytest.ini'))) {
      cfg.check = 'python3 -m pytest'
    }
  }
  if (cfg.check !== undefined) {
    argv(cfg.check)
  }
  return cfg
}

// The project is trusted like its build scripts. Never interpolate model output into a command.
export function argv(command: string) {
  if (
    typeof command !== 'string' ||
    !/^[\w-]+(?: [\w./=:,+-]+)*$/.test(command) ||
    /(^|[ =/])\.\.([ /]|$)|[ =]\/|^(?:bash|sh|zsh|cmd|powershell|pwsh|env|eval|curl|wget|git|gh|ssh|scp|rsync|npx)\b| (?:-c|-e|--eval)\b/i.test(
      command,
    ) ||
    protectedTopic(command)
  ) {
    throw new Error('Expected a simple local, non-destructive check in autopilot.json')
  }
  return command.split(' ')
}

export interface Result {
  code: number
  output: string
}

export function clean(s: string) {
  return (
    s
      // oxlint-disable-next-line no-control-regex -- Strip ANSI escapes from checker output.
      .replaceAll(/\u001B\[[0-9;]*[a-z]/gi, '')
      // oxlint-disable-next-line no-control-regex -- Remove control characters except tab and newline.
      .replaceAll(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
      .replaceAll(/((?:password|secret|token|api[_-]?key)\s*[:=]\s*|bearer\s+)\S+/gi, '$1[redacted]')
  )
}

export function runCheck(dir: string, command: string, signal: AbortSignal): Promise<Result> {
  const [bin, ...args] = argv(command)
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const group = process.platform !== 'win32'
    const child = spawn(bin, args, { cwd: dir, shell: false, detached: group, stdio: ['ignore', 'pipe', 'pipe'] })
    let head = '',
      tail = '',
      total = 0
    const capture = (s: string) => {
      total += s.length
      head = (head + s).slice(0, 2000)
      tail = (tail + s).slice(-4000)
    }
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', capture)
    }
    const kill = () => {
      if (child.pid === undefined || child.pid === 0) {
        return
      }
      try {
        if (group) {
          process.kill(-child.pid, 'SIGKILL')
        } else {
          child.kill('SIGKILL')
        }
      } catch {
        /* already stopped */
      }
    }
    signal.addEventListener('abort', kill, { once: true })
    child.once('error', reject)
    child.once('close', (code) => {
      signal.removeEventListener('abort', kill)
      if (signal.aborted || code === null) {
        reject(new Error('Check interrupted'))
        return
      }
      const output = total <= 4000 ? tail : total <= 6000 ? head.slice(0, total - 4000) + tail : `${head}\n…\n${tail}`
      resolve({ code, output: clean(output).trim() })
    })
  })
}

export function failure(result: Result) {
  // Edits and timestamps aren't progress. A different diagnostic or observed value is.
  const body = result.output.replaceAll(/\b\d{4}-\d\d-\d\dT\S+|\b\d+(\.\d+)?\s*(ms|s|seconds?)\b|:\d+:\d+\b/gi, '#')
  const lines = body.split('\n').filter((line) => /\b(error|wrong|fail\w*|expected|actual|assert\w*|got)\b/i.test(line))
  return `${result.code} ${(lines.length > 0 ? lines.join(' ') : body).replaceAll(/\s+/g, ' ').trim()}`
}
