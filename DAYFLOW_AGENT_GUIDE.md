# Dayflow AI Agent 操作协议

本文档供 AI Agent、自动化脚本和高级用户操作 Dayflow。安装版和源码版使用同一套 SQLite 业务仓储、版本门禁和历史规则。

如果客户端已经连接 Dayflow MCP，优先按 [`DAYFLOW_MCP_GUIDE.md`](DAYFLOW_MCP_GUIDE.md) 使用语义工具。MCP 与命令行读取同一活动数据源。

Dayflow 3.3.0 起桌面端可以启用云端同步。命令行和 MCP 仍然只操作本机 `%APPDATA%\Dayflow\data`；云端模式下本机数据可能不是最新状态，不要自行上传、合并或猜测云端内容，操作前应先确认桌面端当前的数据模式。

## 1. 强制原则

1. 唯一运行时业务数据源是 `%APPDATA%\Dayflow\data`；不要把聊天上下文、页面缓存、旧副本或项目根目录 `data/` 当作当前数据。
2. 每次修改必须遵循：校验 → 查询最新数据 → 一次最小修改 → 再校验 → 重新查询目标。
3. 发生版本冲突、校验失败或非零退出码时立即停止，重新读取最新数据；禁止用旧文件覆盖。
4. 不自动改变未完成任务的原计划日期，不把周期任务整体标记为 `completed`。
5. 历史事件只能追加，不能删除、重排或改写旧事件。
6. 已使用的任务、项目、成就和事件 ID 永不复用。
7. 未经用户明确授权，不执行完整快照恢复、批量修改、硬删除或业务数据目录删除。
8. 不直接编辑 SQLite、`storage.json` 或迁移遗留 YAML；不执行任意 SQL。

## 2. 推荐入口

### 安装版

在 Dayflow 安装目录执行：

```bat
Dayflow-Agent.cmd validate --json
Dayflow-Agent.cmd list --json
```

`Dayflow-Agent.cmd` 使用安装包自带的运行时，不要求系统安装 Node.js，也不需要打开 Dayflow 窗口。

### 源码版

在项目根目录执行：

```bash
npm run validate:data
npm run task -- list --json
```

源码版的字段约束和完整数据协议见 `data/README.md`。

## 3. 标准工作流

安装版示例：

```bat
Dayflow-Agent.cmd validate --json
Dayflow-Agent.cmd list --today --json
Dayflow-Agent.cmd add --title "准备周报" --due 2026-08-28 --priority high --tags "工作,周报" --json
Dayflow-Agent.cmd validate --json
Dayflow-Agent.cmd list --today --json
```

源码版把 `Dayflow-Agent.cmd` 替换为 `npm run task --`。如果用户只要求查看、总结或诊断，不得执行写命令。

## 4. 查询命令

```bat
Dayflow-Agent.cmd list --json
Dayflow-Agent.cmd list --today --json
Dayflow-Agent.cmd list --project project_xxx --json
Dayflow-Agent.cmd backlog --json
Dayflow-Agent.cmd achievement-list --json
Dayflow-Agent.cmd validate --json
```

`list --today` 包含今日计划、尚未到期的连续截止任务、今日周期实例和需要补记的周期实例。`backlog` 返回周期遗漏策略、未记录日期和当前可处理日期。

## 5. 任务写命令

```bat
Dayflow-Agent.cmd add --title "准备周报" --description "整理本周完成项" --project project_xxx --priority high --scheduled 2026-08-26 --due 2026-08-28 --tags "工作,周报" --json
Dayflow-Agent.cmd update --id task_xxx --priority urgent --json
Dayflow-Agent.cmd delay --id task_xxx --date 2026-08-27 --json
Dayflow-Agent.cmd archive --id task_xxx --json
Dayflow-Agent.cmd complete --id task_xxx --note "已交付最终文件" --json
Dayflow-Agent.cmd overcomplete --id task_xxx --note "额外交付验收材料" --json
Dayflow-Agent.cmd complete --id task_recurring --date 2026-08-25 --note "本次已完成" --json
Dayflow-Agent.cmd overcomplete --id task_recurring --date 2026-08-25 --note "本次超过计划目标" --json
Dayflow-Agent.cmd skip --id task_recurring --date 2026-08-25 --json
Dayflow-Agent.cmd reopen --id task_xxx --json
```

周期任务的 `--date` 是实例日期，必须对应规则实际发生日。`overcomplete` 表示超量完成，仍计入完成统计；周期完成只追加历史事件，不能改变任务整体状态。

## 6. 成就与照片

```bat
Dayflow-Agent.cmd achievement-list --json
Dayflow-Agent.cmd achievement-add --name "第一次独自远行" --condition "独自完成一次跨城市旅行" --experience 300 --icon "🌍" --json
Dayflow-Agent.cmd achievement-update --id achievement_xxx --experience 500 --json
Dayflow-Agent.cmd achievement-achieve --id achievement_xxx --json
Dayflow-Agent.cmd achievement-reopen --id achievement_xxx --json
Dayflow-Agent.cmd achievement-delete --id achievement_xxx --json
```

照片原图的单张、目录导入和删除应通过 Dayflow 页面完成。MCP 可以查询照片、更新元数据和追加感想，但不开放任意本地路径、Base64 导入或照片硬删除。

## 7. 备份与恢复

- `%APPDATA%\Dayflow\backups` 保存页面创建的完整 SQLite 与媒体快照，默认最多保留 5 份。
- 完整恢复会替换数据库和上传资源，必须由用户明确授权并优先通过设置页执行。
- Agent 不得为了“尝试修复”自动恢复、复制旧数据覆盖新数据或删除快照。
- 不要直接复制正在写入的 `dayflow.sqlite3`，也不要单独处理 `-wal`、`-shm` 文件。

## 8. 完成检查

修改后必须再次执行：

```bat
Dayflow-Agent.cmd validate --json
Dayflow-Agent.cmd list --json
```

只有校验返回 `"valid": true`，并且重新查询结果与用户要求一致，操作才算完成。
