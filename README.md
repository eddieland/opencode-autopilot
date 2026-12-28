<img src="docs/mark.svg" width="60" alt="">

# OpenCode Autopilot

**Experimental · Supervised local trials only**

Give one OpenCode session a goal and a project check. When the check fails, Autopilot sends the result back to the agent for another attempt. Questions it leaves for you appear in the closing report. Use `/autopilot off` to stop.

## Before you try it

Use a disposable project, synthetic files and a restricted OpenCode profile. Inspect the checker and any scripts it invokes. Keep external tools and sensitive data outside the trial. Stay at the terminal.

- The plugin leaves OpenCode permission prompts to you. Allowed tools and project checks can still run without asking. There is no observation-only mode.
- The default judge is `"session"`. It can send the proposal, current turn, checker command, policy and up to 100 of your sentences to your session provider. Check output can reach the agent. Model calls can cost money.
- Start with `"model": false`. This disables the question judge. **The agent can still take more turns and run the checker.** A model can misread scope, even when it quotes your words.

## Build and test a local copy

Use OpenCode 2.6.7 and Node 22.18 or later. The integration test uses a disposable home and a scripted provider on loopback. Run from the source directory after reviewing the dependencies.

```sh
npm ci
npm run typecheck
npm test
npm run test:replay
node -p 'require("node:url").pathToFileURL(process.cwd()).href'
```

The last line prints the package URL. Keep the source folder in place. This project is installed from local source. Other packages with similar names are unrelated.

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

2. Add the printed URL to the `plugin` array in the project's `opencode.json` and to the `plugins` array in your trial profile's `~/.config/opencode/cli.json`. Preserve all existing entries. The second file applies across that profile.
3. Restart OpenCode. Give it a small failing test and run `/autopilot Fix the failing example without changing the test.` Watch the check, inspect the diff and rerun the test yourself.

## Stop and remove

Run `/autopilot off`. Remove only the two URL entries you added and restart OpenCode. Review any files changed in the trial. Stopping the session does not undo actions already taken.

## What was tested

The [prototype](https://github.com/eddieland/loxodrome-rs/tree/24fc051/tools/opencode-autopilot) passed synthetic tests on the real OpenCode 2.6.7 server. The agent and judge were scripted. Replaying 90 prompts checked transport. Neither test establishes whether your configured judge makes good decisions. See the [test notes](docs/testing.md) before considering any optional provider calls.

[How it works](docs/findings.md) · [Evaluation](docs/model-first.md) · [MIT license](LICENSE)
