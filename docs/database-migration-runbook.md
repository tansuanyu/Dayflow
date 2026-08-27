# Dayflow SQLite 正式迁移手册

状态：已于 2026-08-25 正式激活；当前活动引擎为 SQLite，本文保留为复核与后续设备迁移手册。

## 安全边界

- 正式迁移前关闭 Dayflow 桌面窗口和所有 Agent 写入进程。
- `db:migrate:check` 只读取活动 YAML，并在系统临时目录创建 `dayflow-migration-readiness-*` 隔离目录演练导入，不会切换数据源；脚本会在 `finally` 中关闭数据库并递归清理该目录。
- `db:migrate:activate` 会先创建完整 YAML 安全快照，再生成 SQLite，最终原子写入 `data/storage.json` 激活标记。
- 旧 YAML 在首个稳定版本内保留，不自动删除。
- 激活后不要再直接编辑 YAML；Agent CLI 会根据 `storage.json` 自动改读 SQLite。

## 正式操作

在项目根目录依次执行：

```powershell
npm run validate:data
npm run task -- list --json
npm run db:migrate:check
npm run db:migrate:activate
npm run validate:data
npm run task -- list --json
```

迁移成功应同时满足：

- `ready` 和 `activated` 均为 `true`。
- `runtime.engine` 为 `sqlite`，`runtime.source` 为 `marker`。
- YAML 与数据库的任务、项目、历史和成就数量一致。
- 迁移来源版本与迁移前 YAML 版本一致。
- 重启 Dayflow 后诊断信息显示 SQLite 模式。

## 失败处理

- 预检失败：不要执行激活，修复 YAML 或磁盘问题后重新预检。
- 建库失败：临时数据库会被清理，YAML 和迁移前快照保留。
- 激活标记写入失败：不要手工改 `storage.json`，重新运行预检确认数据库来源版本一致后再决定是否重试。
- 已在 SQLite 中产生新写入后，不得简单切回旧 YAML，否则会丢失新数据；应从迁移前安全快照恢复，或先导出 SQLite 中的新变更。

完整备份默认位于 `%APPDATA%\Dayflow\backups`，活动数据位于 `%APPDATA%\Dayflow\data`。
