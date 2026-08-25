# Dayflow 安装版 Agent 指引

任何 AI Agent 在读取、创建、更新、完成、延期、归档、删除或恢复 Dayflow 数据前，必须完整阅读本目录的 `DAYFLOW_AGENT_GUIDE.md`。

## 强制流程

1. 执行 `Dayflow-Agent.cmd validate --json`。
2. 执行 `Dayflow-Agent.cmd list --json`；处理今日任务时使用 `list --today --json`。
3. 优先通过 `Dayflow-Agent.cmd ... --json` 完成一次最小修改。
4. 修改后再次校验，并重新查询目标确认结果。
5. 版本冲突、校验失败或非零退出码出现时停止写入，重新读取最新数据。

## 数据源与限制

- 唯一运行时数据源是 `%APPDATA%\Dayflow\data`。
- 不得用聊天记忆、缓存或旧副本替代最新数据。
- 不得自动顺延任务、整体完成周期任务、改写旧历史事件或复用 ID。
- 未经用户明确授权，不得恢复完整快照、批量修改、硬删除或覆盖数据。
- 直接编辑 YAML 前必须遵循 `DAYFLOW_AGENT_GUIDE.md` 的 Schema 和检查清单。

