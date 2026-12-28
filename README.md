<img src="assets/icon.svg" width="72" height="72" alt="">

# code vibing · wrapped 2026

Your year with coding agents, played back as a story. A small Windows app that reads the sessions
already on your computer and turns them into slides: how much you prompted, which model you lived
with, how many lines and commits your agents made, what it would have cost, what you keep telling
them, and a card to share at the end.

Nothing leaves your computer. The app's window has no network access, there is no account, and
prices come from a list inside the app.

## Get it

Download `code-vibing-wrapped-2026.exe` from the
[latest release](https://github.com/YivStudio/CodeVibingWrapped/releases/latest) and open it. There
is nothing to install. The file is not signed, so Windows SmartScreen may ask you to confirm:
choose **More info**, then **Run anyway**.

## What it reads

Everything it finds from January 1 to December 31, 2026 (UTC). Open it again later and it reads the
new sessions too.

| Tool        | Where                                                                   |
| ----------- | ----------------------------------------------------------------------- |
| Claude Code | `~/.claude/projects`, `~/.claude/history.jsonl` (CLI and desktop app)   |
| Codex       | `~/.codex/sessions`, `~/.codex/archived_sessions` (CLI and desktop app) |
| Antigravity | `~/.gemini/antigravity*/conversations`                                  |
| T3 Code     | `~/.t3/userdata/statev2.sqlite`, if you use it. Opened read-only        |

`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `ANTIGRAVITY_DATA_DIR` and `T3CODE_HOME` are respected.

## Good to know

- Each day starts at 6 AM in your time zone. The year itself uses UTC.
- Older months can be missing if Claude Code has already removed the transcripts.
- The cost estimate uses API prices. Your actual bill can differ. Unrecorded requests and models
  without a known price may be missing. Claude Code's session totals fill in background models when
  their individual requests are missing. T3 Code's subagent input uses the cached rate when the
  cache breakdown is unavailable.
- Lines of code come from the agents' own edits. Files written by shell commands are not counted.
- Commits, pushes and pull requests are counted from commands that ran without an error.
- Antigravity conversations add prompts, models, tokens and working time, but no tool or code
  counts unless they ran in T3 Code.
- Project names and your phrases appear in the story, never on the share card.

## Build it

Needs Node.js 24 or newer.

```sh
npm install
npm start        # build and open
npm run check    # types
npm test
npm run dist     # release/code-vibing-wrapped-2026.exe
```

`node dist/reader.cjs` prints the year as JSON without opening a window.

## Licence

[MIT](LICENSE). The story and its report are derived from the MIT-licensed
[T3 Code](https://github.com/pingdotgg/t3code). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

This is an unofficial project. It is not affiliated with or endorsed by T3 Tools, Anthropic, OpenAI
or Google.
