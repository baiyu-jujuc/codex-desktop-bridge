#!/usr/bin/env node
/**
 * codex-desktop-bridge
 *
 * 零外部依赖的本地桥接工具（需要 Node.js >= 22，使用内置 node:sqlite）。
 * 用于让主控 Agent（如 Antigravity / Claude Code）通过官方原生 `codex queue`
 * 向运行中的 OpenAI Codex Desktop 客户端会话下发任务，并通过只读追踪 rollout 日志
 * 回收结构化执行结果。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const IS_WIN = process.platform === "win32";

function resolveCodexHome() {
  return process.env.CODEX_HOME
    ? path.resolve(process.env.CODEX_HOME)
    : path.join(os.homedir(), ".codex");
}

function normalizePathForCompare(p) {
  if (!p) return "";
  let s = String(p).trim();
  if (s.startsWith("\\\\?\\")) {
    s = s.slice(4);
  }
  s = path.resolve(s);
  s = s.replace(/[\\/]+$/, "");
  return IS_WIN ? s.toLowerCase() : s;
}

function resolveCodexBin() {
  if (process.env.CODEX_BIN && fs.existsSync(process.env.CODEX_BIN)) {
    return { bin: process.env.CODEX_BIN, origin: "env:CODEX_BIN" };
  }

  if (IS_WIN) {
    // 优先定位已安装的 OpenAI.Codex 桌面客户端内置的 codex.exe（版本与桌面端完全同步）
    const ps = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-AppxPackage -Name 'OpenAI.Codex' | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation",
      ],
      { encoding: "utf8", windowsHide: true }
    );
    const installLoc = (ps.stdout || "").trim();
    if (installLoc) {
      const bundled = path.join(installLoc, "app", "resources", "codex.exe");
      if (fs.existsSync(bundled)) {
        return { bin: bundled, origin: "desktop-app-bundled" };
      }
    }
  }

  // 回退到 PATH 中的 codex
  const locator = IS_WIN ? "where.exe" : "which";
  const found = spawnSync(locator, ["codex"], {
    encoding: "utf8",
    windowsHide: true,
  });
  const firstLine = (found.stdout || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (firstLine) {
    return { bin: firstLine, origin: "PATH" };
  }

  return { bin: null, origin: "not-found" };
}

function getCodexVersion(bin) {
  if (!bin) return null;
  const res = spawnSync(bin, ["--version"], {
    encoding: "utf8",
    windowsHide: true,
  });
  return (res.stdout || res.stderr || "").trim() || null;
}

function isDesktopAppRunning() {
  if (IS_WIN) {
    const res = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'codex.exe' -and $_.CommandLine -match 'app-server' }).Count",
      ],
      { encoding: "utf8", windowsHide: true }
    );
    const count = Number.parseInt((res.stdout || "").trim(), 10);
    return Number.isFinite(count) && count > 0;
  }
  const res = spawnSync("pgrep", ["-f", "codex.*app-server"], {
    encoding: "utf8",
  });
  return res.status === 0;
}

function openStateDbReadOnly(codexHome) {
  const dbPath = path.join(codexHome, "state_5.sqlite");
  if (!fs.existsSync(dbPath)) {
    throw new Error(`未找到 Codex 状态数据库: ${dbPath}`);
  }
  return new DatabaseSync(dbPath, { readOnly: true });
}

function readDefaultModel(codexHome) {
  const cfgPath = path.join(codexHome, "config.toml");
  if (!fs.existsSync(cfgPath)) return null;
  const text = fs.readFileSync(cfgPath, "utf8");
  const match = text.match(/^\s*model\s*=\s*"([^"]+)"/m);
  return match ? match[1] : null;
}

function parseRolloutEvents(rolloutPath, startLine = 0) {
  if (!rolloutPath || !fs.existsSync(rolloutPath)) {
    return { lineCount: 0, events: [] };
  }
  const raw = fs.readFileSync(rolloutPath, "utf8");
  const lines = raw.length ? raw.trimEnd().split(/\r?\n/) : [];
  const events = [];
  for (let i = startLine; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    try {
      events.push({ lineIndex: i, data: JSON.parse(line) });
    } catch {
      // 忽略正在写入中的半行
    }
  }
  return { lineCount: lines.length, events };
}

function extractLatestTurnSummary(events) {
  let latestUserTurnId = null;
  let completedTurn = null;
  let abortedTurn = null;
  let lastAgentText = null;
  let tokenUsage = null;

  for (const { data } of events) {
    const type = data?.type;
    const payload = data?.payload;

    if (type === "event_msg" && payload) {
      if (payload.type === "item_completed" && payload.item?.type === "UserMessage") {
        latestUserTurnId = payload.turn_id || latestUserTurnId;
      }
      if (payload.type === "task_complete") {
        completedTurn = {
          turnId: payload.turn_id || payload.root_turn_id || null,
          lastAgentMessage: payload.last_agent_message || null,
          startedAt: payload.started_at || null,
          completedAt: payload.completed_at || null,
          durationMs: payload.duration_ms || null,
        };
      }
      if (payload.type === "turn_aborted" || payload.type === "error") {
        abortedTurn = {
          type: payload.type,
          turnId: payload.turn_id || null,
          message: payload.message || payload.reason || JSON.stringify(payload),
        };
      }
      if (payload.type === "token_count" && payload.info?.last_token_usage) {
        tokenUsage = payload.info.last_token_usage;
      }
    }

    if (
      type === "response_item" &&
      payload?.type === "message" &&
      payload?.role === "assistant" &&
      Array.isArray(payload?.content)
    ) {
      const texts = payload.content
        .filter((c) => c?.type === "output_text" && typeof c?.text === "string")
        .map((c) => c.text);
      if (texts.length > 0) {
        lastAgentText = texts.join("\n");
      }
    }
  }

  return {
    latestUserTurnId,
    completedTurn,
    abortedTurn,
    lastAgentText: completedTurn?.lastAgentMessage || lastAgentText,
    tokenUsage,
  };
}

function sendWindowsChineseNotification(title, body) {
  if (!IS_WIN) return false;
  const safeTitle = String(title || "Codex 任务通知").replace(/'/g, "''");
  const safeBody = String(body || "任务已完成，请回到主控对话或客户端查看结果。")
    .replace(/\r?\n/g, " ")
    .slice(0, 160)
    .replace(/'/g, "''");

  const psScript = `
try {
  Add-Type -AssemblyName System.Windows.Forms | Out-Null
  Add-Type -AssemblyName System.Drawing | Out-Null
  $notify = New-Object System.Windows.Forms.NotifyIcon
  $notify.Icon = [System.Drawing.SystemIcons]::Information
  $notify.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
  $notify.BalloonTipTitle = '${safeTitle}'
  $notify.BalloonTipText = '${safeBody}'
  $notify.Visible = $true
  $notify.ShowBalloonTip(5000)
  Start-Sleep -Milliseconds 1200
  $notify.Dispose()
} catch {}
`;
  const encoded = Buffer.from(psScript, "utf16le").toString("base64");
  const res = spawnSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    {
      windowsHide: true,
      timeout: 8000,
    }
  );
  return res.status === 0;
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printJson(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
}

function cmdDoctor() {
  const codexHome = resolveCodexHome();
  const { bin, origin } = resolveCodexBin();
  const version = getCodexVersion(bin);
  const stateDbPath = path.join(codexHome, "state_5.sqlite");
  const queueDbPath = path.join(codexHome, "queue_1.sqlite");
  const stateDbExists = fs.existsSync(stateDbPath);
  const queueDbExists = fs.existsSync(queueDbPath);
  const desktopRunning = isDesktopAppRunning();
  const defaultModel = readDefaultModel(codexHome);

  let desktopThreadCount = 0;
  if (stateDbExists) {
    const db = openStateDbReadOnly(codexHome);
    try {
      const row = db
        .prepare("SELECT COUNT(*) as cnt FROM threads WHERE source = 'vscode'")
        .get();
      desktopThreadCount = row?.cnt || 0;
    } finally {
      db.close();
    }
  }

  printJson({
    ok: Boolean(bin && stateDbExists && desktopRunning),
    platform: process.platform,
    nodeVersion: process.version,
    codexHome,
    codexBin: bin,
    codexBinOrigin: origin,
    codexVersion: version,
    desktopRunning,
    stateDbExists,
    queueDbExists,
    desktopThreadCount,
    defaultModel,
  });
}

function cmdList(args) {
  const codexHome = resolveCodexHome();
  const sourceFilter = args.source || "vscode";
  const limit = Number.parseInt(args.limit || "10", 10);
  const cwdFilter = args.cwd ? normalizePathForCompare(args.cwd) : null;
  const titleFilter = args.title ? String(args.title).toLowerCase() : null;

  const db = openStateDbReadOnly(codexHome);
  try {
    const sql =
      sourceFilter === "all"
        ? "SELECT id, source, cwd, title, model, rollout_path, updated_at FROM threads ORDER BY updated_at DESC LIMIT 200"
        : "SELECT id, source, cwd, title, model, rollout_path, updated_at FROM threads WHERE source = ? ORDER BY updated_at DESC LIMIT 200";
    const rows =
      sourceFilter === "all"
        ? db.prepare(sql).all()
        : db.prepare(sql).all(sourceFilter);

    const filtered = rows
      .filter((r) => {
        if (cwdFilter && normalizePathForCompare(r.cwd) !== cwdFilter) {
          return false;
        }
        if (titleFilter && !String(r.title || "").toLowerCase().includes(titleFilter)) {
          return false;
        }
        return true;
      })
      .slice(0, limit)
      .map((r) => ({
        id: r.id,
        title: String(r.title || "").replace(/\r?\n/g, " ").slice(0, 120),
        cwd: r.cwd?.startsWith("\\\\?\\") ? r.cwd.slice(4) : r.cwd,
        model: r.model || null,
        source: r.source,
        updatedAt: r.updated_at ? new Date(r.updated_at * 1000).toISOString() : null,
        rolloutPath: r.rollout_path || null,
      }));

    printJson({
      ok: true,
      codexHome,
      cwdFilter: args.cwd || null,
      count: filtered.length,
      threads: filtered,
    });
  } finally {
    db.close();
  }
}

function getThreadRecord(codexHome, threadId) {
  const db = openStateDbReadOnly(codexHome);
  try {
    const row = db
      .prepare(
        "SELECT id, source, cwd, title, model, rollout_path, updated_at FROM threads WHERE id = ?"
      )
      .get(threadId);
    return row || null;
  } finally {
    db.close();
  }
}

function cmdStatus(args) {
  if (!args.thread) {
    throw new Error("缺少必填参数 --thread <UUID>");
  }
  const codexHome = resolveCodexHome();
  const row = getThreadRecord(codexHome, args.thread);
  if (!row) {
    throw new Error(`未找到线程: ${args.thread}`);
  }
  const { lineCount, events } = parseRolloutEvents(row.rollout_path, 0);
  const summary = extractLatestTurnSummary(events);
  printJson({
    ok: true,
    threadId: row.id,
    title: row.title,
    cwd: row.cwd?.startsWith("\\\\?\\") ? row.cwd.slice(4) : row.cwd,
    model: row.model || null,
    rolloutPath: row.rollout_path,
    rolloutLines: lineCount,
    latestTurn: summary,
  });
}

async function readStdinUtf8() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function cmdDispatch(args) {
  if (!args.thread) {
    throw new Error("缺少必填参数 --thread <UUID>");
  }

  let message = "";
  if (args["message-file"]) {
    message = fs.readFileSync(args["message-file"], "utf8");
  } else if (args.stdin) {
    message = await readStdinUtf8();
  } else if (typeof args.message === "string") {
    message = args.message;
  }

  message = message.trim();
  if (!message) {
    throw new Error("必须通过 --stdin、--message-file <路径> 或 --message <内容> 提供任务指令");
  }

  const codexHome = resolveCodexHome();
  const { bin, origin } = resolveCodexBin();
  if (!bin) {
    throw new Error("未找到可用的 codex 可执行文件（桌面端内置或 PATH 均未发现）");
  }

  const threadBefore = getThreadRecord(codexHome, args.thread);
  if (!threadBefore) {
    throw new Error(`状态库中未找到线程 ${args.thread}，请先用 list 命令确认线程 ID`);
  }

  const desktopRunning = isDesktopAppRunning();
  if (!desktopRunning) {
    throw new Error("未检测到运行中的 Codex Desktop 客户端进程，请先打开 Codex 客户端再派单");
  }

  // 记录派单前的 rollout 基线行号，确保只捕获本次派单产生的新回合
  const beforeRollout = parseRolloutEvents(threadBefore.rollout_path, 0);
  const baselineLineCount = beforeRollout.lineCount;
  const startedAtMs = Date.now();

  const queueRes = spawnSync(
    bin,
    ["queue", "--thread", args.thread, "--message", message],
    {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, CODEX_HOME: codexHome },
    }
  );

  const queueStdout = (queueRes.stdout || "").trim();
  const queueStderr = (queueRes.stderr || "").trim();

  if (queueRes.status !== 0) {
    throw new Error(
      `codex queue 执行失败 (exit ${queueRes.status}): ${queueStderr || queueStdout}`
    );
  }

  const queuedIdMatch = queueStdout.match(/Queued message\s+([0-9a-f-]{36})/i);
  const queuedMessageId = queuedIdMatch ? queuedIdMatch[1] : null;

  if (args["no-wait"]) {
    printJson({
      ok: true,
      status: "queued",
      threadId: args.thread,
      queuedMessageId,
      codexBinOrigin: origin,
      rolloutPath: threadBefore.rollout_path,
      baselineLineCount,
      queueOutput: queueStdout,
    });
    return;
  }

  const timeoutSec = Number.parseInt(args.timeout || "600", 10);
  const pollMs = Number.parseInt(args["poll-ms"] || "1500", 10);
  const deadline = startedAtMs + timeoutSec * 1000;

  let rolloutPath = threadBefore.rollout_path;
  while (Date.now() < deadline) {
    await sleep(pollMs);

    if (!rolloutPath || !fs.existsSync(rolloutPath)) {
      const refreshed = getThreadRecord(codexHome, args.thread);
      rolloutPath = refreshed?.rollout_path || rolloutPath;
    }

    const { events } = parseRolloutEvents(rolloutPath, baselineLineCount);
    if (events.length === 0) continue;

    const summary = extractLatestTurnSummary(events);
    if (summary.completedTurn) {
      const elapsedMs = Date.now() - startedAtMs;
      let notified = false;
      if (args.notify) {
        const notifyTitle =
          typeof args["notify-title"] === "string"
            ? args["notify-title"]
            : "Codex 桌面端任务已完成";
        notified = sendWindowsChineseNotification(
          notifyTitle,
          summary.lastAgentText || `线程 ${args.thread} 已完成执行`
        );
      }

      printJson({
        ok: true,
        status: "completed",
        threadId: args.thread,
        queuedMessageId,
        turnId: summary.completedTurn.turnId,
        model: threadBefore.model || null,
        elapsedMs,
        codexDurationMs: summary.completedTurn.durationMs,
        tokenUsage: summary.tokenUsage,
        notified,
        lastAgentMessage: summary.lastAgentText,
        rolloutPath,
      });
      return;
    }

    if (summary.abortedTurn) {
      printJson({
        ok: false,
        status: summary.abortedTurn.type,
        threadId: args.thread,
        queuedMessageId,
        elapsedMs: Date.now() - startedAtMs,
        error: summary.abortedTurn.message,
        rolloutPath,
      });
      process.exitCode = 1;
      return;
    }
  }

  printJson({
    ok: false,
    status: "timeout",
    threadId: args.thread,
    queuedMessageId,
    elapsedMs: Date.now() - startedAtMs,
    message: `等待超过 ${timeoutSec} 秒仍未收到 task_complete，任务可能仍在 Codex 桌面客户端中运行，请直接在客户端查看进度或稍后运行 status 命令检查。`,
    rolloutPath,
  });
  process.exitCode = 2;
}

function printUsage() {
  console.log(`codex-desktop-bridge - Dispatch tasks to a running local Codex Desktop App session

Usage:
  node scripts/codex-bridge.mjs doctor
  node scripts/codex-bridge.mjs list [--cwd <dir>] [--source vscode|all] [--limit 10]
  node scripts/codex-bridge.mjs status --thread <UUID>
  node scripts/codex-bridge.mjs dispatch --thread <UUID> (--stdin | --message-file <file> | --message <text>)
                                         [--timeout 600] [--poll-ms 1500] [--no-wait] [--notify] [--notify-title <text>]
`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];

  if (!cmd || cmd === "help" || args.help) {
    printUsage();
    return;
  }

  switch (cmd) {
    case "doctor":
      cmdDoctor();
      break;
    case "list":
      cmdList(args);
      break;
    case "status":
      cmdStatus(args);
      break;
    case "dispatch":
      await cmdDispatch(args);
      break;
    default:
      throw new Error(`未知子命令: ${cmd}`);
  }
}

main().catch((err) => {
  printJson({
    ok: false,
    error: err?.message || String(err),
  });
  process.exit(1);
});
