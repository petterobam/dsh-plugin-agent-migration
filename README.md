# dsh-plugin-agent-migration

有风 Buddy 官方工具插件「Agent 迁移管理」：只读扫描本机已安装的 Agent 数据，把未归档项目和可读取的本地会话迁移到当前 Buddy 实例。

当前支持：

- **Codex**
- **WorkBuddy**
- **豆包工作（DoubaoWork）**
- **原生 DSH Desktop（DeepSeek Harness Desktop）**

目标目录、会话写入和工作区登记全部使用当前应用导出的 `DSH_HOME` 与实时服务，不写死 `~/.windchat`，因此正式版、Beta 版和自定义 home 可以共用同一个插件。

## 支持范围

| 平台 | 默认来源目录 / 环境变量 | 迁移口径 | 仅提示、不迁移 |
| --- | --- | --- | --- |
| Codex | `~/.codex` / `CODEX_HOME` | 状态库与历史库中 `archived = 0 AND source = 'vscode'` 的项目和交互会话 | 已归档、`exec`、其他 `source` 的会话 |
| WorkBuddy | `~/.workbuddy` / `WORKBUDDY_HOME` | `workbuddy.db` 中未归档、未删除的空间；`transport = 'local'` 且有本地 JSONL 正文的会话 | 云端会话（`transport != 'local'`），会单独显示原因 |
| 豆包工作 | macOS：`~/Library/Application Support/DoubaoWork`；Windows：`%APPDATA%/DoubaoWork`；Linux：`${XDG_CONFIG_HOME:-~/.config}/DoubaoWork`；可用 `DOUBAOWORK_HOME` 覆盖 | 本地 Agent 模式 `.doubaowork/agent_mode/workspace/.sessions/<conversationId>/` 下的 `assignment.md` 与 `trajectory.jsonl`，并关联本地项目目录 | 普通云端聊天只有云端索引、没有可读取正文时不会伪造空会话；缺少本地目录或正文的会话会显示原因 |
| 原生 DSH Desktop | `~/.dsh` / `DSH_DESKTOP_HOME` | `storages/workspace.json` 归档索引之外的项目，以及 `sessions/**/<sessionId>/session.v4.jsonl.zstd` 或旧版 `session.jsonl.zstd` 事件日志 | `archivedSessionIds` 中的归档会话、格式尚未支持或无法解析的日志会单独提示 |

来源侧的 `DSH_HOME` 与目标侧 `DSH_HOME` 是两个不同概念：原生 DSH Desktop 默认从 `~/.dsh` 读取，需要自定义时使用 `DSH_DESKTOP_HOME`；迁移写入始终使用当前有风 Buddy 导出的 `DSH_HOME`。

## 功能

- 在同一面板切换 Codex、WorkBuddy、豆包工作与原生 DSH Desktop，展示识别状态、项目数、未归档会话、待迁移、已迁移、运行中和不可迁移数量；
- 只读扫描各平台本地数据，不修改来源数据库、JSONL 或应用目录；
- 以项目分组展示会话，明确标注「待迁移 / 已迁移 / 不可迁移 / 运行中」与跳过原因；
- WorkBuddy 云端会话、豆包工作普通聊天等不可离线迁移内容单独提示，不静默丢弃；
- 原生 DSH Desktop 严格使用 `workspace.json` 的 `archivedSessionIds` 排除归档会话，旧版与 v4 会话日志都可读取；
- 先预览新增、更新、无变化、跳过和失败，再在页内确认后执行迁移；
- 生成确定性 DSH v4 会话日志，支持用户消息、助手文本、推理内容、工具调用与工具结果；所有导入会话预留受保护的 `system/message` surface 头，后续切换模型和重新加载历史时保持格式校验一致；
- 通过 `ctx.sessionPersistence` 新建或安全更新会话，通过 `ctx.workspaceRegistry` 登记和复用项目工作区；
- 共享项目根目录只登记一次，已有工作区不改名；来源侧后续归档或删除不会删除 Buddy 副本；
- 幂等迁移：按持久化后的逻辑事件比较，已迁移内容没有变化时报告「无变化」；
- 每个平台使用独立状态文件，位于 `$DSH_HOME/agent-migration/`：`codex-state.json`、`workbuddy-state.json`、`doubao-work-state.json`、`dsh-desktop-state.json`；
- 桌面「更多」菜单入口与未安装引导由 Desktop-owned 面板提供；本插件只负责工具面板和 Host API。

## 界面规划

1. **平台选择区**：四张平台卡片，直接显示可用状态、来源概况、待迁移与已迁移数量；首次打开优先选中第一个有可迁移数据的平台。
2. **当前平台概览**：说明平台口径，列出六项核心计数、来源目录、当前 `DSH_HOME` 目标目录和平台特别说明。
3. **批量操作区**：默认勾选可迁移的新会话与当前平台项目；支持全选/取消，明确显示已选项目与会话数。
4. **确认区**：点击「开始迁移」后先在页面内确认项目数、会话数以及「只读、不删副本、自动刷新会话列表」提示。
5. **项目与会话区**：项目根目录逐条展示；会话按项目分组，状态徽章与不可迁移原因始终可见，长路径自动换行。
6. **结果报告**：展示工作区与会话结果计数、逐条明细、跳过原因、仍在来源侧运行的会话以及会话列表刷新状态；升级后首次扫描会自动修复旧版本已迁移但未显示的会话。

## 开发与验证

使用仓库根目录的 Yarn 4 工具链：

```bash
corepack yarn workspace dsh-plugin-agent-migration check
```

单独运行：

```bash
corepack yarn workspace dsh-plugin-agent-migration build
corepack yarn workspace dsh-plugin-agent-migration typecheck
corepack yarn workspace dsh-plugin-agent-migration test
corepack yarn workspace dsh-plugin-agent-migration verify:client-loader
corepack yarn workspace dsh-plugin-agent-migration package:oss
corepack yarn workspace dsh-plugin-agent-migration verify:package
corepack yarn workspace dsh-plugin-agent-migration verify:host-apply
```

真实 Buddy Host 回归脚本 `scripts/verify-live-services.mjs` 会在临时 runtime 上验证四个平台的 dry-run、创建、事件读取、工作区挂载和第二次幂等，不会写入真实 Buddy home：

```bash
node scripts/verify-live-services.mjs
```

## Host API

- `GET /api/wind-buddy/agent-migration/health`
- `GET /api/wind-buddy/agent-migration/scan`
- `POST /api/wind-buddy/agent-migration/migrate`
- `POST /api/wind-buddy/agent-migration/repair-workspaces`

Host 面只硬依赖 `webServer`：会话、工作区和投影服务在每个请求里按需解析。这样 Buddy 启动过程中即使这些服务还没挂载完，路由也已经存在，面板会显示“迁移服务正在启动”并按退避自动重试，而不是抛出 `HTTP 404` 后只能重启应用。`health` 返回 `{ ready, missing }`，`migrate` 在写入服务缺失时返回可重试的 `503 service-unavailable`。

扫描请求返回四个平台的 `providers`、来源目录、目标 `DSH_HOME` 与结构化计数。迁移请求体支持：

```json
{
  "provider": "codex | workbuddy | doubao-work | dsh-desktop",
  "dryRun": true,
  "threadIds": ["source-session-id"],
  "projectIds": ["source-project-id"]
}
```

## 安全边界

- 来源数据库、会话日志和 Agent 数据目录只读打开，不修改、不归档、不删除来源数据。
- 迁移在本地完成，不上传会话内容，也不访问网络。
- 新会话通过 Buddy 的 `sessionPersistence` 写入，并立即登记工作区。
- Buddy 中已存在的迁移副本不会因来源侧归档或删除而被删除。
- 目标会话正在 Buddy 中打开时，不会覆盖其内容；关闭会话后可再次迁移同步。
