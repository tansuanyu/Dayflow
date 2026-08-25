# Dayflow 安装版 Agent 指引

任何 AI Agent 在读取、创建、更新、完成、延期、归档、删除或恢复 Dayflow 数据前，必须完整阅读本目录的 `DAYFLOW_AGENT_GUIDE.md`；使用 Dayflow MCP 时还必须阅读 `DAYFLOW_MCP_GUIDE.md`。

## 强制流程

1. 执行 `Dayflow-Agent.cmd validate --json`。
2. 执行 `Dayflow-Agent.cmd list --json`；处理今日任务时使用 `list --today --json`。
3. 优先通过 `Dayflow-Agent.cmd ... --json` 完成一次最小修改。
4. 修改后再次校验，并重新查询目标确认结果。
5. 版本冲突、校验失败或非零退出码出现时停止写入，重新读取最新数据。

已连接 Dayflow MCP 时，可以用 `dayflow_status` 和 MCP 读取工具替代前两步，并优先通过 MCP 完成一次最小修改；所有写工具必须提交最近读取的 `expected_version`，修改后重新查询目标。

## 数据源与限制

- 唯一运行时数据源是 `%APPDATA%\Dayflow\data`。
- 不得用聊天记忆、缓存或旧副本替代最新数据。
- 不得自动顺延任务、整体完成周期任务、改写旧历史事件或复用 ID。
- 未经用户明确授权，不得恢复完整快照、批量修改、硬删除或覆盖数据。
- 不得通过 MCP 或其他方式执行任意 SQL；只使用 Dayflow 提供的语义工具。
- 不得直接编辑 SQLite、`storage.json` 或迁移遗留 YAML；所有操作必须经过语义化命令或 MCP。
