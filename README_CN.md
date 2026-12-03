# codex-desktop-bridge

[English](./README.md)

让主控 AI Agent（如 **Antigravity**、**Claude Code** 等）统筹规划与代码审查，并通过官方原生 `codex queue` + 只读 `rollout` 日志追踪，把子任务直接派发到本地运行中的 **OpenAI Codex 桌面客户端** 执行。

相比黑盒运行且桌面端不可见的 `codex exec`，`codex-desktop-bridge` 直接把任务注入你在 Codex 桌面客户端里的会话线程——你在桌面端可以**全程可视化观看执行进度、复用客户端原生模型与登录态、随时人工接管**，同时主控 Agent 会自动回收结构化结果并完成验收。

## 核心特点

- **桌面端全程可见**：直接向桌面客户端已有会话（`source = 'vscode'`）投递任务，告别 `codex exec` 在客户端侧边栏隐身的问题。
- **自动匹配桌面端新版内核**：在 Windows 上自动定位 `OpenAI.Codex` 桌面客户端内置的 `codex.exe`，避免全局旧版 npm CLI 出现模型目录不兼容报错。
- **零外部依赖、安全只读**：单文件 ESM 脚本，仅依赖 Node.js 22+ 内置的 `node:sqlite`，无需 `npm install`；绝不直接写 SQLite，所有入队均走官方 `codex queue`。
- **支持中文桌面完成通知**：派单时附加 `--notify` 参数，任务完成时在 Windows 托盘弹出中文完成提醒。

## 运行环境要求

- **Node.js >= 22**（内置 `node:sqlite`）
- 本地已安装并正在运行 **OpenAI Codex 桌面客户端**
- 在 Codex 桌面客户端的目标项目下已建立至少一条待命会话（例如新建对话并发送一句「待命」）

## 作为 Agent Skill 安装

### Windows（推荐：源码放 D 盘，C 盘仅建目录链接）

```powershell
git clone https://github.com/baiyu-jujuc/codex-desktop-bridge.git D:\codex-desktop-bridge
cmd /c mklink /J "%USERPROFILE%\.agents\skills\codex-desktop-bridge" "D:\codex-desktop-bridge"
```

### macOS / Linux

```bash
git clone https://github.com/baiyu-jujuc/codex-desktop-bridge.git ~/.agents/skills/codex-desktop-bridge
```

## 常用命令

```powershell
# 1. 环境与桌面客户端连通性自检
node scripts/codex-bridge.mjs doctor

# 2. 查看指定工作区的桌面端会话列表
node scripts/codex-bridge.mjs list --cwd "D:\your-project"

# 3. 派发任务并等待桌面端执行完成（推荐通过 --stdin 传入 UTF-8 中文提示词）
"请只读分析项目目录结构，不要修改任何文件。" | node scripts/codex-bridge.mjs dispatch --thread "<会话UUID>" --stdin --timeout 300 --notify

# 4. 查询某线程最新执行状态与最后回复
node scripts/codex-bridge.mjs status --thread "<会话UUID>"
```

## 环境变量（可选）

- `CODEX_HOME`：自定义 Codex 数据目录（默认 `~/.codex`）。
- `CODEX_BIN`：手动指定 `codex` 可执行文件路径（覆盖自动探测）。

## 开源协议

[MIT](./LICENSE)
