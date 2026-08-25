# Dayflow AI Agent 操作协议

本文档供 AI Agent、自动化脚本和高级用户操作 Dayflow。它既适用于安装版，也适用于源码版。

如果客户端已经连接 Dayflow MCP，优先按 [`DAYFLOW_MCP_GUIDE.md`](DAYFLOW_MCP_GUIDE.md) 使用语义工具；`dayflow_status` 等价于操作前校验，写入后仍须重新查询目标。MCP 和本指南的 CLI 使用同一活动数据源与冲突规则。

## 1. 不可违反的原则

1. 唯一运行时业务数据源是 `%APPDATA%\Dayflow\data`；不要把聊天上下文、页面缓存、旧副本或项目根目录 `data/` 当作当前数据。
2. 每次修改必须遵循：校验 → 查询最新数据 → 一次最小修改 → 再校验 → 重新查询目标。
3. 同一时刻只允许一个写入者。执行 Agent 写命令或直接编辑 YAML 时，避免用户同时在页面保存。
4. 发生版本冲突、校验失败或非零退出码时立即停止，重新读取最新数据；禁止用旧文件覆盖。
5. 不自动改变未完成任务的原计划日期，不把周期任务整体标记为 `completed`。
6. 历史事件只能追加，不能删除、重排或改写旧事件。
7. 已使用的任务、项目、成就和事件 ID 永不复用。
8. 未经用户明确授权，不执行完整快照恢复、批量修改、硬删除或业务数据目录删除。

## 2. 推荐方式：语义化命令

### 安装版

在 Dayflow 安装目录执行：

```bat
Dayflow-Agent.cmd validate --json
Dayflow-Agent.cmd list --json
```

`Dayflow-Agent.cmd` 使用安装包自带的 Electron/Node 运行时，不要求系统安装 Node.js，也不需要启动 Dayflow 窗口。

### 源码版

在项目根目录执行：

```bash
npm run validate:data
npm run task -- list --json
```

源码版的完整权威协议还保存在 `data/README.md`。

## 3. 标准工作流

安装版示例：

```bat
Dayflow-Agent.cmd validate --json
Dayflow-Agent.cmd list --today --json
Dayflow-Agent.cmd add --title "准备周报" --due 2026-08-14 --priority high --tags "工作,周报" --json
Dayflow-Agent.cmd validate --json
Dayflow-Agent.cmd list --today --json
```

源码版把每条命令的 `Dayflow-Agent.cmd` 替换为 `npm run task --`；校验也可以使用 `npm run validate:data`。

如果用户只要求查看、总结或诊断，不得执行写命令。

## 4. 查询命令

```bat
Dayflow-Agent.cmd list --json
Dayflow-Agent.cmd list --today --json
Dayflow-Agent.cmd list --project project_xxx --json
Dayflow-Agent.cmd list --today --project project_xxx --json
Dayflow-Agent.cmd backlog --json
Dayflow-Agent.cmd backlog --date 2026-08-07 --json
Dayflow-Agent.cmd achievement-list --json
Dayflow-Agent.cmd validate --json
```

`list --today` 包含今日计划、尚未到期的连续截止任务、今日周期实例和需要补记的周期实例。`backlog` 返回周期遗漏策略、未记录日期和当前可处理日期。

## 5. 任务写命令

新建普通任务，只有标题必填：

```bat
Dayflow-Agent.cmd add --title "准备周报" --description "整理本周完成项" --project project_xxx --priority high --scheduled 2026-08-10 --due 2026-08-14 --tags "工作,周报" --json
```

更新任务：

```bat
Dayflow-Agent.cmd update --id task_xxx --title "新标题" --priority urgent --json
Dayflow-Agent.cmd update --id task_xxx --scheduled 2026-08-11 --due 2026-08-14 --json
Dayflow-Agent.cmd update --id task_xxx --project null --scheduled null --due null --json
Dayflow-Agent.cmd delay --id task_xxx --date 2026-08-11 --json
Dayflow-Agent.cmd archive --id task_xxx --json
```

完成、跳过或恢复：

```bat
Dayflow-Agent.cmd complete --id task_xxx --note "已交付最终文件" --json
Dayflow-Agent.cmd complete --id task_recurring --date 2026-08-07 --note "本次已完成" --json
Dayflow-Agent.cmd skip --id task_recurring --date 2026-08-07 --json
Dayflow-Agent.cmd reopen --id task_xxx --json
Dayflow-Agent.cmd reopen --id task_recurring --date 2026-08-07 --json
```

周期任务的 `--date` 是实例日期，必须对应规则实际发生日。周期完成只追加历史事件，不能改变任务整体状态。

## 6. 成就命令

```bat
Dayflow-Agent.cmd achievement-list --json
Dayflow-Agent.cmd achievement-add --name "第一次独自远行" --condition "独自完成一次跨城市旅行" --description "纪念这次出发" --experience 300 --icon "🌍" --json
Dayflow-Agent.cmd achievement-add --name "阶段目标" --condition "完成阶段交付" --experience 500 --achieved-at "2026-08-07T09:30:00.000+08:00" --json
Dayflow-Agent.cmd achievement-update --id achievement_xxx --experience 500 --json
Dayflow-Agent.cmd achievement-achieve --id achievement_xxx --json
Dayflow-Agent.cmd achievement-reopen --id achievement_xxx --json
Dayflow-Agent.cmd achievement-delete --id achievement_xxx --json
```

图片上传应通过 Dayflow 页面完成。Agent 不得把 Base64、绝对路径或任意外部文件路径写入 YAML。

## 7. 直接编辑 YAML

只有命令不支持用户明确要求的操作时，才直接编辑 `%APPDATA%\Dayflow\data`。编辑前建议退出 Dayflow，至少确保页面没有正在保存。

通用格式：

- UTF-8，2 个空格缩进，禁止 Tab。
- 每个文件顶层必须有 `schemaVersion: 1`。
- 日期使用 `YYYY-MM-DD`，时间戳使用带时区的 ISO 8601。
- 空日期、项目和周期规则使用 `null`。
- 不添加本文档未定义的字段，不机械重排整个文件。
- 新 ID 推荐使用 `task_`、`project_`、`achievement_`、`evt_` 加 UUID。

### `tasks.yaml`

```yaml
schemaVersion: 1
tasks:
  - id: task_example
    title: 示例任务
    description: ""
    projectId: null
    tags: [示例]
    priority: medium
    status: active
    scheduledDate: 2026-08-07
    dueDate: null
    recurrence: null
    createdAt: 2026-08-07T08:00:00.000Z
    updatedAt: 2026-08-07T08:00:00.000Z
    completedAt: null
```

约束：标题最多 160 字符；优先级为 `low`、`medium`、`high`、`urgent`；状态为 `active`、`completed`、`archived`。周期任务只能是 `active` 或 `archived`。

周期对象：

```yaml
recurrence:
  type: weekly
  interval: 1
  startDate: 2026-08-03
  endDate: null
  weekdays: [1, 3, 5]
  monthDay: null
  missedPolicy: carry
```

- `type`：`daily`、`weekly`、`monthly`。
- `interval`：1–365。
- `weekdays`：1=周一至 7=周日。
- `monthDay`：1–31，短月份自动使用最后一天。
- `missedPolicy`：`carry`、`merge`、`on_date`。
- `endDate` 包含当天且不能早于 `startDate`。
- 周期实例状态只写入 `history.yaml`。

### `projects.yaml`

```yaml
schemaVersion: 1
projects:
  - id: project_example
    name: 示例项目
    description: ""
    color: "#167d72"
    status: active
    createdAt: 2026-08-07T08:00:00.000Z
    updatedAt: 2026-08-07T08:00:00.000Z
```

状态只能是 `active` 或 `archived`。删除项目前必须确认没有任务引用其 ID；优先归档。

### `settings.yaml`

```yaml
schemaVersion: 1
timezone: Asia/Shanghai
weekStartsOn: monday
backupLimit: 20
themeColor: "#167d72"
closeBehavior: ask
coverBackgroundPath: null
coverBackgroundMode: image
```

默认时区是 `Asia/Shanghai`，默认全局主题色是 `#167d72`，默认窗口关闭方式是 `ask`。`closeBehavior` 只允许 `ask`、`tray`、`quit`。未经用户明确要求，不更改时区、主题色、窗口关闭方式、滚动备份数量或封面模式。上传路径只能由页面生成。

### `history.yaml`

```yaml
schemaVersion: 1
events:
  - id: evt_example
    taskId: task_example
    action: completed
    occurrenceDate: null
    at: 2026-08-07T09:00:00.000Z
    details:
      completionNote: 已交付
```

允许动作：`completed`、`skipped`、`reopened`、`created`、`updated`、`archived`、`deleted`。历史只在数组末尾追加；同一周期实例的状态由最后一个相关事件决定。

### `achievements.yaml`

```yaml
schemaVersion: 1
achievements:
  - id: achievement_example
    name: 示例成就
    condition: 完成明确目标
    description: ""
    experience: 300
    icon:
      type: preset
      value: 🏆
    imagePath: null
    status: locked
    achievedAt: null
    createdAt: 2026-08-07T08:00:00.000Z
    updatedAt: 2026-08-07T08:00:00.000Z
```

经验值为 1–10000。`achieved` 必须有 `achievedAt`；`locked` 必须为 `null`。不要写入动态计算的等级、总经验或稀有度字段。

## 8. 备份与恢复限制

- `data\backups` 是每次 YAML 写入前的单文件滚动备份，禁止编辑。
- `%APPDATA%\Dayflow\backups` 是页面创建的完整快照，最多保留 5 份。
- 完整恢复会替换所有 YAML 和上传资源；必须由用户明确授权并优先通过设置页执行。
- Agent 不得为了“尝试修复”自动恢复、复制旧数据覆盖新数据或删除快照。

## 9. 直接编辑后的检查

逐项确认：

- Schema 版本未改变。
- ID 唯一，项目与任务引用有效。
- 日期和时间格式有效。
- 周期任务没有整体完成。
- 历史事件只追加，没有重排。
- 没有删除无关字段或其他写入者的新修改。

然后执行：

```bat
Dayflow-Agent.cmd validate --json
Dayflow-Agent.cmd list --json
```

只有校验返回 `"valid": true`，并且重新查询结果与用户要求一致，操作才算完成。
