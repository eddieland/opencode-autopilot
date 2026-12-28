// Only stable OpenCode 2 hosts with the tested server and TUI APIs.
export function requireHost(version: string | undefined): void {
  const match = /^v?2\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.exec(version ?? '')
  if (!match || Number(match[1]) < 6 || (Number(match[1]) === 6 && Number(match[2]) < 7)) {
    throw new Error('OpenCode Autopilot requires stable OpenCode >=2.6.7 <3. Update OpenCode before enabling it.')
  }
}
