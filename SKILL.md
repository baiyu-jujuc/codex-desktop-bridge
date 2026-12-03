---
name: codex-desktop-bridge
description: >-
  Orchestrate and delegate coding or analysis subtasks from the primary agent to a
  running local OpenAI Codex Desktop App session via native `codex queue` and
  read-only rollout tracking. Use when the user asks to delegate work to Codex,
  coordinate Antigravity + Codex in a multi-agent workflow, inspect Codex Desktop
  sessions, or dispatch tasks while keeping live visual progress visible inside the
  Codex Desktop UI.
---

# Codex Desktop Bridge

Use this skill when acting as the **primary orchestrator** while delegating well-scoped subtasks to the user's running **OpenAI Codex Desktop App** so the user can watch real-time progress and intervene directly in the desktop client.

## Division of Responsibilities

- **Primary Agent (You — Orchestrator)**:
  - Clarify goals, architect solutions, split work into clean, non-overlapping subtasks.
  - Dispatch clear, bounded briefs to Codex Desktop.
  - Review Codex's output (`git diff`, file inspection, build/test verification) before reporting back to the user.
- **Codex Desktop (Worker)**:
  - Execute delegated coding, refactoring, test writing, research, or parallel implementation subtasks inside its desktop thread using the user's active desktop model and environment.

## Prerequisites & Safety Rules

1. **Desktop App must be running** and the target project must have an existing desktop session (`source = 'vscode'`).
   - If no desktop session exists for the workspace, ask the user to open the project in Codex Desktop and create one standby thread (e.g. send `"待命"` / `"ready"`).
2. **Always use UTF-8 `--stdin` or `--message-file`** when dispatching Chinese or multi-line prompts on Windows to avoid terminal codepage corruption.
3. **Never touch sensitive files** (`auth.json`, tokens, `.env` secrets) and never modify Codex SQLite databases directly — `scripts/codex-bridge.mjs` only opens SQLite in `readOnly: true` mode and delegates writes strictly to the official `codex queue` command.
4. **Always verify after delegation**: inspect modified files (`git status` / `git diff`) and run local checks yourself before declaring the subtask done.

## Workflow

### Step 1: Check Environment & Desktop Client Health

Run the bundled helper script [codex-bridge.mjs](./scripts/codex-bridge.mjs):

```bash
node scripts/codex-bridge.mjs doctor
```

Verify from the JSON output:
- `ok: true`
- `desktopRunning: true`
- `codexBin` resolved (prefers the Desktop App's bundled `codex.exe` on Windows so model catalog and protocol match the desktop UI).

### Step 2: Locate the Target Codex Desktop Session

List desktop threads for the current workspace:

```bash
node scripts/codex-bridge.mjs list --cwd "<workspace-path>"
```

- Pick the user's designated standby thread (or the most recent matching workspace thread, confirming with the user if multiple active threads exist).
- If `count === 0`, list all desktop threads (`--source vscode --limit 10`) or ask the user to create a standby thread in Codex Desktop for this project.

### Step 3: Dispatch a Scoped Task Brief

Pipe a structured, self-contained prompt via `--stdin` (recommended on Windows PowerShell/Bash):

**PowerShell example:**
```powershell
@'
[Task Goal]
<Clear single-sentence objective>

[Scope & Constraints]
- Only modify: <explicit file list or directory>
- Do NOT modify: <files owned by primary agent>
- Follow existing code style and conventions.

[Done Criteria]
- <Verification check or expected deliverable>
- End your final message with a concise summary of changed files and verification results.
'@ | node "<skill-dir>/scripts/codex-bridge.mjs" dispatch --thread "<THREAD_UUID>" --stdin --timeout 600 --notify
```

Useful flags:
- `--timeout <seconds>`: Max wait time (default `600`).
- `--no-wait`: Return immediately after queueing (use `status` later to poll).
- `--notify`: On Windows, trigger a Chinese desktop balloon notification when Codex finishes.
- `--notify-title "<text>"`: Custom notification title.

### Step 4: Inspect Status (If Async or Timed Out)

```bash
node "<skill-dir>/scripts/codex-bridge.mjs" status --thread "<THREAD_UUID>"
```

### Step 5: Verify & Integrate

After `dispatch` returns `status: "completed"`:
1. Read `lastAgentMessage` from the returned JSON.
2. Inspect actual workspace changes (`git diff` / read modified files).
3. Run project build/lint/tests to confirm everything passes, and report clearly to the user what was verified vs. unverified.
