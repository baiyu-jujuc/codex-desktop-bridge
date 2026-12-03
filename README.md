# codex-desktop-bridge

[中文文档](./README_CN.md)

Orchestrate local **OpenAI Codex Desktop App** sessions from a primary AI agent (such as **Antigravity** or **Claude Code**) using Codex's native `codex queue` + read-only rollout log tracking.

Unlike headless `codex exec` wrappers that hide execution from the desktop GUI, **codex-desktop-bridge** dispatches tasks directly into a live Codex Desktop thread — giving you **real-time visual progress, full model parity with the Desktop App, and instant human takeover** at any moment, while returning structured JSON results back to your primary agent for review and integration.

## Why This Exists

- **Visible in the Desktop UI**: Headless `codex exec` runs create `exec`-sourced sessions that are hidden from the Codex Desktop sidebar. Queueing into an existing Desktop (`vscode`-sourced) thread makes every delegated task appear live in your Codex Desktop window.
- **Native Model & Auth Parity**: On Windows, the script automatically discovers the Desktop App's bundled `codex.exe` (which is often newer than global npm `codex-cli`), ensuring full access to the exact models configured in your Desktop App.
- **Zero External Dependencies**: Single-file ESM script using Node.js 22+ built-in `node:sqlite`. No `npm install`, no UI automation / mouse hijacking, no private database writes.

## Architecture

```text
Primary Agent (Antigravity / Claude Code)
   │  1. Plan & split subtasks
   │  2. `codex-bridge.mjs dispatch --thread <id> --stdin`
   ▼
codex.exe queue (official Codex CLI bundled with Desktop App)
   │  3. Enqueues message into shared CODEX_HOME
   ▼
Running Codex Desktop App (Live UI)
   │  4. Executes task with Desktop model & tools (you watch live!)
   │  5. Appends `task_complete` to `sessions/.../rollout-*.jsonl`
   ▼
codex-bridge.mjs (read-only watcher)
   │  6. Returns structured JSON (`lastAgentMessage`, token usage, duration)
   ▼
Primary Agent reviews `git diff`, runs tests, and delivers final result
```

## Requirements

- **Node.js >= 22** (uses built-in `node:sqlite`)
- **OpenAI Codex Desktop App** installed and running
- **One existing Desktop thread** in your target project (e.g., open the project in Codex Desktop and send `"ready"`)

## Installation as an Agent Skill

Clone or copy this repository into your global Agent Skills directory:

```bash
# Example (macOS / Linux)
git clone https://github.com/baiyu-jujuc/codex-desktop-bridge.git ~/.agents/skills/codex-desktop-bridge
```

```powershell
# Example (Windows - keep repo on D: and link into global skills folder)
git clone https://github.com/baiyu-jujuc/codex-desktop-bridge.git D:\codex-desktop-bridge
cmd /c mklink /J "%USERPROFILE%\.agents\skills\codex-desktop-bridge" "D:\codex-desktop-bridge"
```

## Quick Usage

### 1. Environment Check

```bash
node scripts/codex-bridge.mjs doctor
```

### 2. List Desktop Threads for a Workspace

```bash
node scripts/codex-bridge.mjs list --cwd "/path/to/your/project"
```

### 3. Dispatch a Task & Wait for Completion

```powershell
"Summarize the folder structure without modifying any files." | node scripts/codex-bridge.mjs dispatch --thread "<THREAD_UUID>" --stdin --timeout 300 --notify
```

### 4. Check Latest Thread Status

```bash
node scripts/codex-bridge.mjs status --thread "<THREAD_UUID>"
```

## Environment Variables

- `CODEX_HOME`: Custom Codex data directory (defaults to `~/.codex`).
- `CODEX_BIN`: Explicit path to a `codex` binary (overrides automatic Desktop App discovery).

## License

[MIT](./LICENSE)
