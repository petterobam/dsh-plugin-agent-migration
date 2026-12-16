# dsh-plugin-agent-migration

有风 Buddy 官方工具插件：三方 Agent 管理。首批适配 Codex，把 `archived = 0 AND source = 'vscode'` 的未归档项目与会话迁移到当前 Buddy 实例。

## 功能

- 只读扫描 Codex `state_*.sqlite` 与 `thread_history_*.sqlite`；
- 预览新增、更新、无变化、跳过和失败；
- 生成确定性 DSH v4 会话日志；
- 通过 `ctx.sessionPersistence` 新建会话；
- 通过 `ctx.workspaceRegistry` 迁移每个 Codex 项目根目录，创建/复用工作区并挂载会话；
- 共享目录只登记一次，已有工作区不改名；
- 已迁移会话内容变化时支持受控覆盖；
- Beta/自定义 home 使用 `DSH_HOME`，不写死 `~/.windchat`；
- 桌面「更多」菜单永久入口与未安装引导由 Desktop-owned 面板提供。

## 开发

```bash
corepack yarn workspace dsh-plugin-agent-migration check
```

单独运行：

```bash
corepack yarn workspace dsh-plugin-agent-migration build
corepack yarn workspace dsh-plugin-agent-migration typecheck
corepack yarn workspace dsh-plugin-agent-migration test
corepack yarn workspace dsh-plugin-agent-migration package:oss
```

## Host API

- `GET /api/wind-buddy/agent-migration/scan`
- `POST /api/wind-buddy/agent-migration/migrate`

两个端点都限制为应用 loopback 同源请求；写操作还要求同源 `Origin`。

## 限制

- 当前只实现 Codex 适配器；
- Codex 的 `exec` 会话、已归档会话和不属于 `source='vscode'` 的会话不会迁移；
- 工具名归一和事件映射与已验证的手工迁移脚本保持一致；
- 新增会话通常需要重启 Buddy 后进入侧边栏。
