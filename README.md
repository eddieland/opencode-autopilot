<img src="docs/mark.svg" width="60" alt="">

# OpenCode Autopilot

**Experimental · Supervised local trials only**

Give one OpenCode session a goal and a project check. When the check fails, Autopilot sends the result back to the agent
for another attempt. Questions it leaves for you appear in the closing report. Use `/autopilot off` to stop.

## Before you try it

Use a disposable project, synthetic files and a restricted OpenCode profile. Inspect the checker and any scripts it
invokes. Keep external tools and sensitive data outside the trial. Stay at the terminal.

- The plugin leaves OpenCode permission prompts to you. Allowed tools and project checks can still run without asking.
  There is no observation-only mode.
- The default judge is `"session"`. It can send the proposal, current turn, checker command, policy and up to 100 of
  your sentences to your session provider. Check output can reach the agent. Model calls can cost money.
- Start with `"model": false`. This disables the question judge. **The agent can still take more turns and run the
  checker.** A model can misread scope, even when it quotes your words.

## Compatibility and local setup

Use **stable OpenCode 2.6.7 or later in the 2.x series**. Both entry points check the version before registering. Only
2.6.7 has been tested. Use Node 22.18 or newer for development. CI uses the version in `.nvmrc`.

The intended package is `@eddieland/opencode-autopilot`. It is **unreleased**. Keep the npm publication guard in place
for now. Other packages with similar names are unrelated.

In a clean checkout, inspect the dependencies and run these commands. The integration test uses a disposable home and
scripted loopback provider.

```sh
npm ci
npm run verify
npm pack
```

Verification checks types, formatting, type-aware lint, unit tests, the pinned server with synthetic responses, scripted
replay and a clean offline tarball install. Use `npm run fmt` to format changes. The root and `/server` exports provide
the server. OpenCode loads the `/tui` JSX export and supplies Solid. TypeScript consumers need the matching
`@opencode/plugin` SDK. Its UI types can require additional peers for full library checking.

For a trial, use a **separate empty directory**. Replace the path with the reviewed tarball you just built.

```sh
npm install --offline --ignore-scripts --no-save /absolute/path/eddieland-opencode-autopilot-0.1.0.tgz
node -p 'require("node:url").pathToFileURL(require("node:path").resolve("node_modules/@eddieland/opencode-autopilot")).href'
```

Keep the installation directory in place while the plugin is enabled. Use a fresh session for every trial.

A start uses the pending unmarked prompts in that session and your new goal, up to 100 sentences. They count for one
run. A takeover prompt becomes pending for the next run. Use `/autopilot off` to clear pending prompts even when idle.
Neither command clears OpenCode history. Pending messages may be unrelated to the goal.

Restate limits with every goal. Prior approvals expire, and earlier holds and quantity limits also leave the judge's
evidence. Keep lasting restrictions in OpenCode permissions.

## Try one small repair

1. In a disposable project with a reviewed, local `npm test` script, save this as `autopilot.json`.

   ```json
   {
     "model": false,
     "check": "npm test",
     "turns": 3,
     "seconds": 120,
     "tokens": 10000
   }
   ```

2. Add the printed URL to the `plugin` array in the project's `opencode.json` and to the `plugins` array in your trial
   profile's `~/.config/opencode/cli.json`. Preserve all existing entries. The second file applies across that profile.
3. Restart OpenCode. Give it a small failing test and run
   `/autopilot Fix the failing example without changing the test.` Watch the check, inspect the diff and rerun the test
   yourself.

## Stop and remove

Run `/autopilot off`. Remove only the two URL entries you added and restart OpenCode. Review any files changed in the
trial. Remove the local trial installation from its disposable directory once the two references are gone. Stopping the
session does not undo actions already taken.

## What was tested

The [prototype](https://github.com/eddieland/loxodrome-rs/tree/24fc051/tools/opencode-autopilot) passed synthetic tests
on the real OpenCode 2.6.7 server. The agent and judge were scripted. Replaying 90 prompts checked transport. Neither
test establishes whether your configured judge makes good decisions. See the
[test notes](https://github.com/eddieland/opencode-autopilot/blob/main/docs/testing.md) before considering any optional
provider calls.

[How it works](https://github.com/eddieland/opencode-autopilot/blob/main/docs/findings.md) ·
[Evaluation](https://github.com/eddieland/opencode-autopilot/blob/main/docs/model-first.md) ·
[MIT license](https://github.com/eddieland/opencode-autopilot/blob/main/LICENSE)
