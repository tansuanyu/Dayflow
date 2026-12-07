# Dayflow MCP 操作指南

Dayflow MCP 让 Codex 等 Agent 通过业务工具读取和修改 Dayflow。它不是 SQL 控制台：所有写入仍经过 Dayflow 仓储、Schema 校验、SQLite 事务、`version` 冲突检查和追加式历史事件。

## 1. 当前能力和安全边界

- 支持活动数据源自动发现：桌面端运行时优先通过其本地控制管道访问当前数据源（云端或本地）；桌面端未运行且未配置云端时使用 `%APPDATA%\Dayflow\data` 下由 `storage.json` 指向的 SQLite。
- 支持任务、周期实例、项目、成就和图片档案元数据/感想的语义化查询与修改。
- 每个读取结果都会返回当前 `version`；每个写工具必须提交最近一次读取得到的 `expected_version`。
- 不开放任意 SQL、硬删除、备份恢复、设置修改、上传图片路径或文件系统写入。
- 周期任务不能整体完成；完成、跳过或恢复时必须明确 `occurrence_date`。
- MCP 使用 stdio，标准输出只承载协议消息，运行日志写入标准错误。

## 2. 启动方式

源码目录：

```powershell
npm run build:ipc
npm run mcp
```

安装版：

```powershell
C:\Tools\Dayflow\Dayflow-MCP.cmd
```

MCP 是由客户端拉起的后台进程。直接运行时看见“Dayflow MCP 已通过 stdio 启动”并持续等待输入属于正常现象。

## 3. 连接 Codex

Codex、ChatGPT 桌面端和 IDE 扩展在同一主机共享 MCP 配置。命令行注册源码构建产物：

```powershell
codex mcp add dayflow -- node "X:\日程任务管理助手\desktop\generated\dayflow-mcp.cjs"
codex mcp list
```

安装版注册时直接使用 Dayflow 自带的 Electron/Node 运行时：

```powershell
codex mcp add dayflow --env ELECTRON_RUN_AS_NODE=1 -- "C:\Tools\Dayflow\Dayflow.exe" "C:\Tools\Dayflow\resources\mcp\dayflow-mcp.cjs"
codex mcp list
```

也可以在 `%USERPROFILE%\.codex\config.toml` 中配置：

```toml
[mcp_servers.dayflow]
command = "C:\\Tools\\Dayflow\\Dayflow.exe"
args = ["C:\\Tools\\Dayflow\\resources\\mcp\\dayflow-mcp.cjs"]
required = true
default_tools_approval_mode = "writes"
startup_timeout_sec = 15
tool_timeout_sec = 60

[mcp_servers.dayflow.env]
ELECTRON_RUN_AS_NODE = "1"
```

保存后重启对应的本地 Codex/ChatGPT 桌面客户端，在新任务中用 `/mcp` 检查连接。正在运行的旧任务不会自动获得新工具。配置格式依据 [OpenAI 官方 MCP 文档](https://developers.openai.com/codex/mcp)。

## 4. Agent 标准操作流程

1. 调用 `dayflow_status`，确认 `validation.valid` 为 `true`，保存返回的 `version`。
2. 用读取工具定位目标 ID；不要从聊天记忆猜 ID。
3. 每次只调用一个写工具，并把最新 `version` 原样放入 `expected_version`。
4. 写入成功后，使用返回的新 `version`，再查询目标确认结果。
5. 如果返回 `version_conflict`，停止写入，重新读取，再根据最新数据决定是否重试。

示例流程：

```text
dayflow_list_tasks({ query: "周报" })
→ version: db:12, task id: task_xxx

dayflow_change_task_state({
  id: "task_xxx",
  action: "complete",
  completion_note: "初稿已交付",
  expected_version: "db:12"
})
→ version: db:13

dayflow_get_task({ id: "task_xxx" })
→ 确认状态和新增 completed 历史事件

超量完成时把 `action` 改为 `"overcomplete"`。普通任务会返回 `completionKind: "overcompleted"`；周期实例会在新增的 `completed` 历史事件 `details.completionKind` 中记录 `overcompleted`，并照常计入完成统计。
```

## 5. 工具清单

| 工具 | 类型 | 作用 |
| --- | --- | --- |
| `dayflow_status` | 读 | 校验数据库、读取引擎、版本和统计 |
| `dayflow_list_tasks` | 读 | 按今日、项目、状态、关键词查询任务 |
| `dayflow_get_task` | 读 | 读取单个任务、历史和周期待补 |
| `dayflow_recurrence_backlog` | 读 | 计算周期待补实例 |
| `dayflow_list_projects` | 读 | 查询项目 |
| `dayflow_list_achievements` | 读 | 查询成就 |
| `dayflow_list_photos` | 读 | 按类别或关键词查询图片档案元数据 |
| `dayflow_get_photo` | 读 | 读取单张图片信息和感想时间线 |
| `dayflow_create_task` | 写 | 创建普通或周期任务 |
| `dayflow_update_task` | 写 | 最小更新任务字段 |
| `dayflow_change_task_state` | 写 | 完成、超量完成、跳过、恢复或归档任务 |
| `dayflow_create_project` | 写 | 创建项目 |
| `dayflow_update_project` | 写 | 更新或归档项目 |
| `dayflow_create_achievement` | 写 | 创建无上传图片的成就 |
| `dayflow_update_achievement` | 写 | 更新成就文本、经验和预设图标 |
| `dayflow_change_achievement_state` | 写 | 达成或恢复成就 |
| `dayflow_update_photo` | 写 | 更新图片名称、类别、时间或地点 |
| `dayflow_add_photo_reflection` | 写 | 向图片时间线追加感想 |
| `dayflow_update_photo_reflection` | 写 | 编辑已有图片感想文字 |

图片二进制导入仍只通过 Dayflow 页面完成。MCP 不接收 Base64 或本地文件路径，也不删除、覆盖原图；Agent 可以在图片已经归档后补充元数据、追加感想或编辑已有感想文字。

## 6. 与远程服务的衔接

当前 MCP 是本地 stdio 进程，优先通过桌面端控制管道复用桌面端的数据源；桌面端未运行且未配置云端时回退本机仓储。Dayflow 3.3.0 的云端同步覆盖桌面端业务数据（HTTPS API v1 + SSE），**尚未开放远程 MCP**；云端模式下桌面端读写服务器 SQLite，Agent 通过桌面端管道间接读写同一份云端数据。

后续如开放远程 MCP，应把同一套工具契约部署为 Streamable HTTP MCP，Windows 端只需要替换连接配置：

```toml
[mcp_servers.dayflow]
url = "https://dayflow-server.example-tailnet.ts.net/mcp"
bearer_token_env_var = "DAYFLOW_MCP_TOKEN"
required = true
default_tools_approval_mode = "writes"
```

远程服务仍必须使用独立应用令牌和版本门禁。Agent、前端和 MCP 都不应通过 SMB/NFS/网络盘直接打开服务器上的 SQLite。
