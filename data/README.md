# Dayflow 数据协议与 AI Agent 操作规范

本文档是 Dayflow 数据文件的权威维护协议，供用户、脚本和 AI Agent 共同遵循。开始任何数据维护前，必须先阅读本文档。

## 1. 核心原则

1. 安装版和完成迁移后的源码版以 `%APPDATA%\Dayflow\data` 为唯一活动数据目录。正式数据库迁移前，目录中的 YAML 是唯一业务数据源；迁移后由 `storage.json` 指向同目录 SQLite，旧 YAML 仅作迁移来源和回退证据。项目根目录 `data/` 只作为首次迁移源和本协议位置。页面缓存、聊天记录和 Agent 自己的记忆都不是数据源。命令行会自动选择当前数据引擎，不要绕过命令凭路径猜测。
2. 使用 `npm run task -- ... --json` 或 Dayflow MCP 执行业务操作。不得直接编辑活动 SQLite、`storage.json` 或迁移遗留 YAML；命令不支持的操作应通过页面完成。
3. 每次操作前后都执行 `npm run validate:data`。
4. 同一时刻只允许一个写入者。不要让页面、多个 Agent 或多个命令同时修改数据。
5. 遇到版本冲突时，重新读取数据、重新确认目标，再重试；禁止用旧副本覆盖新文件。
6. 未完成任务保留原计划日期，不得擅自自动顺延。
7. 周期任务不能整体标记为 `completed`。每个周期实例的完成、跳过和恢复只能通过语义操作追加历史事件。
8. 优先归档，谨慎删除；不要复用已经使用过的 ID。
9. 不要编辑或删除 `%APPDATA%\Dayflow\backups`，完整快照由 Electron 数据层生成和轮换。

## 2. Agent 标准工作流程

在项目根目录执行以下步骤：

```bash
npm run validate:data
npm run task -- list --json
```

如果只处理今天或某个项目：

```bash
npm run task -- list --today --json
npm run task -- backlog --json
npm run task -- list --project project_dayflow --json
```

然后执行一次最小修改，例如：

```bash
npm run task -- add --title "准备周报" --due 2026-07-24 --priority high --tags "工作,周报" --json
npm run task -- update --id task_xxx --scheduled 2026-07-23 --json
npm run task -- complete --id task_xxx --date 2026-07-22 --json
```

修改后必须再次校验并重新读取结果：

```bash
npm run validate:data
npm run task -- list --json
```

如果命令返回版本冲突、校验错误或非零退出码：

1. 停止当前修改，不要强行覆盖文件。
2. 重新执行 `npm run validate:data` 和查询命令。
3. 重新检查任务 ID、项目 ID 和用户意图。
4. 基于最新数据重新执行一次修改。

Windows PowerShell 如果禁止运行 `npm.ps1`，将命令中的 `npm` 改为 `npm.cmd`。

## 3. YAML 迁移源兼容规范

本节至第 7 节用于校验旧版导入文件和维护迁移兼容性，不授权 Agent 直接编辑当前运行时数据。

- 文件编码必须为 UTF-8。
- 使用 2 个空格缩进，禁止使用 Tab。
- 文件顶层必须包含 `schemaVersion: 1`。
- 字段名区分大小写，必须完全按本文档书写。
- 日期使用 `YYYY-MM-DD`，例如 `2026-07-22`。
- 时间戳使用 ISO 8601，例如 `2026-07-22T08:30:00.000Z`。
- 空值使用 `null`，不要使用空字符串代替日期、项目或周期规则。
- 布尔含义不得用 `yes`、`no`、`0`、`1` 等模糊值表达。
- 标签等数组使用 `[标签一, 标签二]` 或标准多行 YAML 数组。
- 含有 `: `、`#`、前后空格或特殊符号的文本应加双引号。
- 不要改变已有 ID；新 ID 推荐使用 `task_`、`project_`、`achievement_`、`evt_` 前缀加 UUID 或明确且唯一的英文标识。
- 不要添加 Schema 中不存在的字段。如果发现无法识别的字段，停止修改并先确认系统版本。
- 维护迁移夹具时只改必要的最小区域，不要机械重排整个文件。

## 4. `tasks.yaml` 规范

文件结构：

```yaml
schemaVersion: 1
tasks:
  - id: task_example
    title: 示例任务
    description: 说明文字
    projectId: project_example
    tags: [工作, 示例]
    priority: medium
    status: active
    scheduledDate: 2026-07-22
    dueDate: 2026-07-24
    recurrence: null
    createdAt: 2026-07-22T08:00:00.000Z
    updatedAt: 2026-07-22T08:00:00.000Z
    completedAt: null
```

### 4.1 任务字段

| 字段 | 类型与限制 | 说明 |
| --- | --- | --- |
| `id` | 唯一字符串，至少 3 个字符 | 创建后不可修改或复用，推荐 `task_...` |
| `title` | 非空字符串，最多 160 字符 | 任务标题 |
| `description` | 字符串，最多 4000 字符 | 背景、完成标准或备注；无内容用 `""` |
| `projectId` | 项目 ID 或 `null` | 非空时必须存在于 `projects.yaml` |
| `tags` | 字符串数组，每项 1–32 字符 | 不含 `#` 前缀，例如 `[工作, 会议]` |
| `priority` | `low` / `medium` / `high` / `urgent` | 低、中、高、紧急 |
| `status` | `active` / `completed` / `archived` | 周期任务只能使用 `active` 或 `archived` |
| `completionKind` | `completed` / `overcompleted` / `null` | 普通任务的完成类型；旧的已完成任务缺省时按 `completed` 处理，进行中任务为 `null` |
| `scheduledDate` | 日期或 `null` | 计划处理日期，不等同于硬截止日期 |
| `dueDate` | 日期或 `null` | 最晚完成日期；进行中的任务会在开始处理后每天显示到该日（包含当天），该日期未过时不算遗留 |
| `recurrence` | 周期对象或 `null` | `null` 表示普通任务 |
| `createdAt` | ISO 时间戳 | 创建时间，不应在更新时改写 |
| `updatedAt` | ISO 时间戳 | 最近更新时间 |
| `completedAt` | ISO 时间戳或 `null` | 普通任务完成时间；恢复后必须设为 `null` |

### 4.2 四类任务如何表示

- 当日任务：`scheduledDate` 为当天，`recurrence: null`。
- 周期任务：`recurrence` 为周期对象，通常将 `scheduledDate`、`dueDate` 和 `completedAt` 设为 `null`。
- 截止任务：`dueDate` 非空；可以同时设置 `scheduledDate`。有计划日期时从计划日开始每天显示到截止日，没有计划日期时从当天开始显示。
- 无限制任务：`scheduledDate: null`、`dueDate: null`、`recurrence: null`。

### 4.3 普通任务状态变化

完成普通任务时：

```yaml
status: completed
completionKind: completed
completedAt: 2026-07-22T09:15:00.000Z
updatedAt: 2026-07-22T09:15:00.000Z
```

超量完成普通任务时，`status` 仍表示生命周期已经完成，并用独立类型区分：

```yaml
status: completed
completionKind: overcompleted
completedAt: 2026-07-22T09:15:00.000Z
updatedAt: 2026-07-22T09:15:00.000Z
```

取消完成时：

```yaml
status: active
completionKind: null
completedAt: null
updatedAt: 2026-07-22T09:20:00.000Z
```

优先使用 `complete`、`overcomplete` 和 `reopen` 命令，不要只改 `history.yaml`。

### 4.4 周期规则

周期对象固定包含以下字段：

```yaml
recurrence:
  type: weekly
  interval: 1
  startDate: 2026-07-01
  endDate: null
  weekdays: [1, 3, 5]
  monthDay: null
  missedPolicy: carry
```

| 字段 | 类型与限制 | 说明 |
| --- | --- | --- |
| `type` | `daily` / `weekly` / `monthly` | 每日、每周、每月 |
| `interval` | 1–365 的整数 | 每隔多少天、周或月 |
| `startDate` | 日期 | 周期生效首日 |
| `endDate` | 日期或 `null` | 包含结束当天；不得早于开始日期 |
| `weekdays` | 1–7 的整数数组 | 1=周一，2=周二，…，7=周日；用于周规则 |
| `monthDay` | 1–31 或 `null` | 用于月规则；短月份自动使用当月最后一天 |
| `missedPolicy` | `carry` / `merge` / `on_date`，可省略 | 未完成实例的提醒方式；省略时每日默认 `merge`，每周和每月默认 `carry` |

每日规则示例：

```yaml
recurrence:
  type: daily
  interval: 2
  startDate: 2026-07-01
  endDate: null
  weekdays: []
  monthDay: null
```

每周一和周五示例：

```yaml
recurrence:
  type: weekly
  interval: 1
  startDate: 2026-07-01
  endDate: null
  weekdays: [1, 5]
  monthDay: null
```

每月 31 日示例：

```yaml
recurrence:
  type: monthly
  interval: 1
  startDate: 2026-01-31
  endDate: null
  weekdays: []
  monthDay: 31
```

周规则的 `weekdays: []` 会退回使用 `startDate` 对应的星期。月规则的 `monthDay: null` 会退回使用 `startDate` 的日号。为了清晰，Agent 应尽量显式填写。

“周期统计”页面从 `startDate` 逐日计算到当天；如果 `endDate` 更早，则计算到 `endDate`，并包含结束当天。只有按规则实际发生的实例进入分母，普通完成和 `details.completionKind: overcompleted` 的超量完成都计入完成数，`skipped` 不计为完成，最后一个事件是 `reopened` 的实例恢复为未完成。统计数据由任务规则和历史事件动态计算，不要写入新的汇总字段。

周期实例过期后的提醒策略：

- `carry`（持续提醒）：所有尚未完成或跳过的过去实例都会进入今日页面的“周期待补”，直到逐次处理。每周、每月任务省略该字段时采用此策略。
- `merge`（合并提醒）：页面汇总遗漏次数，只把最近一次遗漏作为可补记实例；更早遗漏保留在周期统计中，不会被自动改成完成或跳过。每日任务省略该字段时采用此策略。
- `on_date`（仅当天提醒）：只在规则命中的当天显示，过期后不进入“周期待补”，但仍作为未记录实例参与周期统计。

“周期待补”完全由周期规则与历史事件动态计算，不得写入待补数量、最近提醒日期或逾期天数等汇总字段。周期结束后，结束日前尚未处理的 `carry` / `merge` 实例仍可继续提醒；任务归档后停止提醒。

## 5. `projects.yaml` 规范

文件结构：

```yaml
schemaVersion: 1
projects:
  - id: project_example
    name: 示例项目
    description: 项目说明
    color: "#167d72"
    status: active
    createdAt: 2026-07-22T08:00:00.000Z
    updatedAt: 2026-07-22T08:00:00.000Z
```

| 字段 | 类型与限制 | 说明 |
| --- | --- | --- |
| `id` | 唯一字符串，至少 3 个字符 | 推荐 `project_...`，创建后不修改 |
| `name` | 非空字符串，最多 80 字符 | 项目名称 |
| `description` | 字符串，最多 1000 字符 | 无内容使用 `""` |
| `color` | `#RRGGBB` | 必须为 6 位十六进制颜色并加引号 |
| `status` | `active` / `archived` | 进行中或已归档 |
| `createdAt` | ISO 时间戳 | 创建时间 |
| `updatedAt` | ISO 时间戳 | 最近更新时间 |

删除项目之前，必须确认 `tasks.yaml` 中没有任务引用该 `projectId`。更安全的做法是先将项目设为 `archived`。

## 6. 设置字段规范（迁移 YAML 示例）

```yaml
schemaVersion: 1
timezone: Asia/Shanghai
weekStartsOn: monday
backupLimit: 20
themeColor: "#167d72"
closeBehavior: ask
showLaunchCover: true
passwordPromptMode: app_start
coverBackgroundPath: null
coverBackgroundMode: image
```

| 字段 | 限制 | 说明 |
| --- | --- | --- |
| `timezone` | IANA 时区字符串 | 默认 `Asia/Shanghai`，决定“今天”的日期 |
| `weekStartsOn` | 只能是 `monday` | 第一版固定周一为一周开始 |
| `backupLimit` | 1–100 的整数 | 旧 YAML 滚动备份兼容字段；SQLite 完整快照当前固定保留最新 5 份 |
| `themeColor` | `#RRGGBB` | Dayflow 全局主题色；控制窗口、侧栏、主要控件和启动封面遮罩，缺失时默认 `#167d72` |
| `closeBehavior` | `ask` / `tray` / `quit` | 点击窗口关闭按钮后的行为：每次询问、最小化到系统托盘或直接退出；字段缺失时默认 `ask` |
| `showLaunchCover` | 布尔值 | 启动软件时是否先进入今日封面；字段缺失时默认 `true`，启用进入密码时必须保持为 `true` |
| `passwordPromptMode` | `app_start` / `tray_restore` | 密码在每次软件启动时确认一次，或每次从托盘恢复时重新确认；字段缺失时默认 `app_start` |
| `coverBackgroundPath` | `null` 或 `uploads/cover/` 下的相对路径 | 独立窗口启动封面的自定义背景；应由页面上传功能维护 |
| `coverBackgroundMode` | `image` / `wallpaper_engine` | 使用上传图片/默认渐变，或直接播放 Wallpaper Engine 当前项目中的视频/图片源文件；字段缺失时默认 `image`，首次启动显示渐变背景 |

除非用户明确要求，不要由 Agent 自动改变全局主题色。主题色应优先通过页面的主题按钮修改，并使用 6 位十六进制颜色。

除非用户明确要求，不要由 Agent 自动改变时区、备份数量、窗口关闭方式或封面背景。`wallpaper_engine` 模式只在 Electron 桌面窗口中生效：桌面主进程按显示器编号顺序检查 Wallpaper Engine 配置所指向的视频或图片文件，跳过不可直读的屏幕并通过受限的本地协议提供第一个可用源文件；Dayflow 不保存、复制或修改壁纸文件。没有任何屏幕可直读、普通浏览器访问、配置读取失败或媒体解码失败时自动显示默认渐变。上传的封面原图保存在 `data/uploads/cover/`；数据库只保存页面生成的安全对象键，禁止写入 Base64、绝对路径或该目录之外的文件。Agent 不应改名、覆盖或删除上传文件；要切换模式或恢复默认背景，应通过页面操作。

## 7. `history.yaml` 规范

历史文件是追加式事件记录：

```yaml
schemaVersion: 1
events:
  - id: evt_example
    taskId: task_daily_review
    action: completed
    occurrenceDate: 2026-07-22
    at: 2026-07-22T09:30:00.000Z
    details:
      completionNote: 已完成本阶段复盘，下一阶段继续跟进指标
```

| 字段 | 类型与限制 | 说明 |
| --- | --- | --- |
| `id` | 唯一字符串，至少 3 个字符 | 推荐 `evt_...` |
| `taskId` | 任务 ID | 事件所属任务 |
| `action` | 见下表 | 事件类型 |
| `occurrenceDate` | 日期或 `null` | 周期实例事件必须填写实例日期 |
| `at` | ISO 时间戳 | 事件发生时间 |
| `details` | 可选对象 | 完成说明、删除快照等事件补充信息；保留无法识别的字段 |

允许的 `action`：

- `completed`：完成普通任务或某个周期实例；可在 `details.completionNote` 保存最多 1000 字符的完成说明。
  超量完成仍追加 `completed` 事件，并在 `details.completionKind` 写入 `overcompleted`；普通完成可省略或写入 `completed`。
- `skipped`：跳过某个周期实例。
- `reopened`：取消完成或取消跳过。
- `created`：任务创建记录。
- `updated`：任务更新记录。
- `archived`：任务归档记录。
- `deleted`：任务删除记录。

周期实例的当前状态由同一 `taskId + occurrenceDate` 的最后一个相关事件决定。因此：

```yaml
- id: evt_1
  taskId: task_daily_review
  action: completed
  occurrenceDate: 2026-07-22
  at: 2026-07-22T09:00:00.000Z
- id: evt_2
  taskId: task_daily_review
  action: reopened
  occurrenceDate: 2026-07-22
  at: 2026-07-22T09:05:00.000Z
```

最终表示该实例尚未完成。不要删除或重排历史事件，不要通过修改旧事件来表达新状态，应在数组末尾追加新事件。

## 8. Agent 命令参考

所有命令都应在项目根目录执行，并优先加 `--json`。

### 查询

```bash
npm run task -- list --json
npm run task -- list --today --json
npm run task -- backlog --json
npm run task -- list --project project_example --json
npm run task -- list --today --project project_example --json
```

`--today` 返回今天计划、处于连续显示区间的截止任务、今天实际发生的周期任务，以及需要周期待补的任务。`backlog` 返回每个周期任务的提醒策略、全部未记录日期和当前可处理日期；可用 `--date YYYY-MM-DD` 查询指定日期视角。

### 新建普通任务

```bash
npm run task -- add \
  --title "准备周报" \
  --description "整理本周完成项与下周计划" \
  --project project_example \
  --priority high \
  --scheduled 2026-07-22 \
  --due 2026-07-24 \
  --tags "工作,周报" \
  --json
```

只有 `--title` 必填。可选参数为 `--description`、`--project`、`--priority`、`--scheduled`、`--due`、`--tags`。

### 更新普通任务

```bash
npm run task -- update --id task_xxx --title "新标题" --priority urgent --json
npm run task -- update --id task_xxx --scheduled 2026-07-23 --due 2026-07-25 --json
npm run task -- update --id task_xxx --project project_example --tags "工作,重要" --json
```

清空项目、计划日期或截止日期时传入字符串 `null`：

```bash
npm run task -- update --id task_xxx --project null --scheduled null --due null --json
```

### 完成与取消完成

```bash
npm run task -- complete --id task_xxx --date 2026-07-22 --note "已交付初稿，等待评审" --json
npm run task -- overcomplete --id task_xxx --date 2026-07-22 --note "额外交付测试报告" --json
npm run task -- skip --id task_xxx --date 2026-07-22 --json
npm run task -- reopen --id task_xxx --date 2026-07-22 --json
```

`--note` 可省略。`overcomplete` 表示超量完成，统计时仍计入完成。普通任务的说明表示最终结果；周期任务必须同时确认正确的 `--date`，说明只属于该日期的周期实例。不要把完成说明写进任务的 `description`，也不要修改旧的历史事件；重新完成时追加新的 `completed` 事件。

对周期任务，`--date` 是实例日期，必须明确提供；对普通任务可以省略。

### 延期与归档

```bash
npm run task -- delay --id task_xxx --date 2026-07-23 --json
npm run task -- archive --id task_xxx --json
```

`delay` 只修改 `scheduledDate`，不会修改 `dueDate`。

### 校验

```bash
npm run validate:data
npm run task -- validate --json
```

### 当前命令接口不支持的操作

以下操作应通过页面或现有 MCP 语义工具完成；不得绕过仓储直接编辑数据库：

- 创建、修改或归档项目。
- 创建或修改周期规则。
- 硬删除任务或项目。
- 批量移动项目或批量修改标签。

## 9. 写入后的检查清单

任何页面、CLI 或 MCP 写入后，依次确认：

- ID 唯一且引用有效。
- 所有日期和时间格式正确。
- 项目引用存在。
- 周期任务没有被设为 `completed`。
- 周期结束日期不早于开始日期。
- 历史事件只追加，没有覆盖或删除旧事件。
- 没有删除其他用户或 Agent 的无关修改。

然后执行：

```bash
npm run validate:data
```

只有返回 `"valid": true` 才算操作完成。

## 10. 备份与恢复

当前 SQLite 运行模式使用设置页的“完整快照”作为正式备份机制。快照默认位于 `%APPDATA%\Dayflow\backups`，每份包含通过 SQLite Online Backup 生成的一致性数据库副本、`uploads/` 原图资源和 `manifest.json`，不复制可重建的 `cache/`。系统固定保留最新 5 份，恢复前还会先创建当前状态的安全快照。

恢复步骤：

1. 停止其他 Dayflow 窗口、Agent 或 MCP 写入进程。
2. 在设置页选择已经通过清单和内容校验的完整快照。
3. 由 Dayflow 执行整份快照恢复；不要手工拆分或覆盖 SQLite 文件、上传目录或 `storage.json`。
4. 恢复后执行 `npm run validate:data`，并重新查询目标数据确认结果。

仅在尚未迁移的旧 YAML 兼容模式中，服务才会在单文件写入前将旧内容复制到活动数据目录下的 `backups/`，并按 `backupLimit` 轮换。该机制不是当前 SQLite 完整快照，也不得与 `%APPDATA%\Dayflow\backups` 混用。Agent 未经用户明确授权不得恢复备份。

## 11. `achievements.yaml` 与成就图片规范

以下 YAML 结构保留用于首次迁移和旧引擎兼容；SQLite 激活后，成就名称、条件、介绍、经验值和达成状态以活动数据库为准，Agent 应通过语义命令读取和修改：

```yaml
schemaVersion: 1
achievements:
  - id: achievement_first_trip
    name: 第一次独自远行
    condition: 独自完成一次跨城市旅行并平安回家
    description: 纪念第一次完全依靠自己规划和完成旅程
    experience: 300
    icon:
      type: preset
      value: 🌍
    imagePath: null
    status: locked
    achievedAt: null
    createdAt: 2026-07-23T08:00:00.000Z
    updatedAt: 2026-07-23T08:00:00.000Z
```

| 字段 | 类型与限制 | 说明 |
| --- | --- | --- |
| `id` | 唯一字符串，至少 3 个字符 | 创建后不可修改或复用，推荐 `achievement_...` |
| `name` | 非空字符串，最多 100 字符 | 成就名称 |
| `condition` | 非空字符串，最多 1000 字符 | 明确、可判断的达成条件 |
| `description` | 字符串，最多 3000 字符 | 成就介绍、故事和纪念意义 |
| `experience` | 1–10000 的整数 | 达成后增加的经验值 |
| `icon.type` | `preset` / `upload` | 内置图标或上传图标 |
| `icon.value` | 字符串 | 内置 Emoji；或 `uploads/achievements/` 下的相对路径 |
| `imagePath` | 相对路径或 `null` | 可选展示图片，允许 `uploads/achievements/...` 或复用 `uploads/photos/...` |
| `status` | `locked` / `achieved` | 待解锁或已达成 |
| `achievedAt` | ISO 时间戳或 `null` | 实际达成时间；`achieved` 时必须填写且可编辑，`locked` 时必须为 `null` |
| `createdAt` | ISO 时间戳 | 创建时间，不得在更新时改写 |
| `updatedAt` | ISO 时间戳 | 最近更新时间 |

上传的 PNG、JPEG、WebP 或 GIF 图片保存在 `data/uploads/achievements/`，单个原图最大 64 MB；保存前会验证实际图片格式和像素边界，损坏文件或伪造格式会被拒绝。生成缩略图不会改写、旋转或裁剪上传原图：成就列表展示图按需生成横向中心裁剪 JPEG，上传图标按需生成正方形中心裁剪 JPEG，打开只读详情时仍加载完整原图。缩略图缓存保存在 `data/cache/achievement-thumbnails/`，不属于业务数据，可在缺失或缓存版本升级时自动重新生成。数据库只保存原图安全对象键，禁止写入 Base64 图片内容或缩略图路径。页面上传会生成安全文件名；Agent 不应改名、覆盖或删除上传文件，也不得引用该目录以外的路径。

总经验值不单独存储，而是动态累加所有 `status: achieved` 成就的 `experience`。等级 N 的累计经验门槛为：

```text
50 × N × (N - 1)
```

因此等级 1→2 需要 100 XP，2→3 再需 200 XP，3→4 再需 300 XP。等级阶段为：1–4 新芽、5–9 探索者、10–19 进阶者、20–34 卓越者、35–49 大师、50 及以上传奇。等级与阶段均由页面动态计算，不得向业务记录添加 `level` 或 `totalExperience` 汇总字段。

单个成就的稀有度也由 `experience` 动态计算：1–99 XP 为普通、100–199 XP 为精良、200–299 XP 为稀有、300–499 XP 为史诗、500–999 XP 为传说、1000 XP 及以上为神话。页面会用不同外圈、底色和徽章展示稀有度；不得持久化 `rarity` 字段。

成就页面默认按 `achievedAt` 从新到旧排列，没有达成时间的待解锁成就排在最后；也可切换为按稀有度从高到低排列，同一稀有度内经验值较高者优先。排序属于页面展示规则，不得添加派生排序字段或为了展示修改业务顺序。

### Agent 成就命令

```bash
npm run task -- achievement-list --json
npm run task -- achievement-add --name "第一次独自远行" --condition "独自完成一次跨城市旅行" --description "纪念这次出发" --experience 300 --icon "🌍" --achieved-at "2026-07-20T09:30:00.000Z" --json
npm run task -- achievement-update --id achievement_xxx --experience 500 --achieved-at "2026-07-20T10:00:00.000Z" --json
npm run task -- achievement-achieve --id achievement_xxx --json
npm run task -- achievement-reopen --id achievement_xxx --json
npm run task -- achievement-delete --id achievement_xxx --json
```

`--achieved-at` 可省略；创建时提供该参数会直接将成就设为已达成，时间必须是 ISO 8601。页面中也可以选择达成状态并填写本地日期和时间；点击卡片的“标记达成”则自动使用当前时间。图片上传应通过成就页面完成。Agent 更新成就时仍须遵循“校验 → 查询 → 单次最小修改 → 再校验 → 再查询”的强制流程。删除成就不会自动删除图片文件，以避免误删仍被其他记录引用的素材。

Agent 未经用户明确授权，不得自动执行备份恢复或批量删除。

## 12. SQLite 图片档案规范

图片档案只在 SQLite 模式提供。原图保存在活动数据目录的 `uploads/photos/`，数据库表 `photos` 保存名称、类别、安全相对 object key、SHA-256、格式、字节数、像素尺寸、拍摄时间、地点、经纬度、元数据来源以及创建/更新时间；`photo_reflections` 保存感想时间线；`photo_import_jobs` 与 `photo_import_items` 保存可暂停和续传的目录导入进度。

- 每张图片创建时必须同时创建一条 `kind = capture` 的“拍摄时的想法”，内容允许为空，但记录不可省略。
- `kind = capture` 表示拍摄时的想法，后续感想使用 `kind = reflection`。两类感想的文字都可由用户修改；修改时保留 `id`、`photo_id`、`kind`、`reflected_at` 和 `created_at`，只更新 `content` 与 `updated_at`。感想不得删除或重排。
- 单张原图最大 64 MB；原图不压缩、不旋转、不裁剪，列表缩略图位于 `cache/photo-thumbnails/`，可随时重建。
- SHA-256 相同的原图视为重复导入并拒绝；不得用重复导入覆盖现有记录。
- 单张和目录导入都应优先读取 EXIF 拍摄时间与 GPS；不带时区的 EXIF 日期按 `Asia/Shanghai`（UTC+8）解释，页面显示和编辑也固定使用该时区，不随 Windows 当前时区变化。GPS 只在本机保存和绘图，不自动发送给第三方地理编码服务。用户编辑后元数据来源记为 `manual`。
- 目录导入递归扫描受支持图片、跳过符号链接，单次最多 10000 项；每个文件独立提交，暂停或应用退出后从剩余 `pending` 项继续。
- 取消目录导入会删除该导入任务及剩余待处理队列；已经成功导入的照片、原图和感想记录继续保留，取消任务不等同于删除照片。
- 目录导入全部处理完后可以确认完成；确认只隐藏该导入进度提示并保留导入记录、照片、原图和感想。
- 图片列表可按拍摄时间正序或倒序切换；两种方向都必须将无拍摄时间的图片置于末尾，同一时间按名称稳定排序。该顺序只属于页面展示，不得为排序改写业务记录。
- 编辑图片类别时可以从现有非空类别候选中选择，也可以直接输入新类别；新类别随图片更新保存，不维护独立类别表。
- 页面批量删除照片时必须在同一事务内先检查全部成就引用；任一选中照片仍被成就引用时整批拒绝，不得留下部分删除结果。
- 删除照片会同时删除数据库记录、拍摄想法、后续感想、原图与缩略图；若成就仍引用该原图，必须先更换成就展示图片。
- 成就的 `imagePath` 可以直接引用图片档案 object key，不复制原图。
- 页面负责图片二进制导入和删除；Agent/MCP 只可查询图片、更新名称/类别/时间/地点、追加感想和编辑感想文字，不开放硬删除。

MCP 操作图片时仍遵循“读取最新 `version` → 单次最小写入 → 重新读取确认”。可用工具为 `dayflow_list_photos`、`dayflow_get_photo`、`dayflow_update_photo`、`dayflow_add_photo_reflection` 和 `dayflow_update_photo_reflection`。

## 13. SQLite 迁移与远程后端边界

迁移预检命令不会切换活动数据源：

```powershell
npm run db:migrate:check
```

正式迁移必须由用户明确授权，并在 Dayflow 和其他写入进程关闭后按 `docs/database-migration-runbook.md` 操作。成功后 `npm run validate:data` 和 `npm run task -- ...` 会自动读取 `storage.json`，Agent 不得直接编辑 marker、直接执行 SQL 或继续修改旧 YAML。

3.3.0 起提供可选的云端同步。桌面端在“设置 → 云端同步”配置服务器地址和访问令牌后，业务命令通过 HTTPS 发送到 Dayflow API，由服务器进程本地打开 SQLite 并作为唯一写入者；媒体通过 `GET /api/v1/media/...` 读取。客户端不得通过共享文件夹或网络盘直接打开服务器 SQLite，也不得绕过语义命令执行 SQL。云端首次连接是空数据库，不会自动上传本地数据；未配置、启动认证失败或云端不可达时桌面端回退本地。命令行、MCP 与 `npm run task` 在桌面端运行时通过本地控制管道复用桌面端当前数据源（云端模式下即云端）；桌面端未运行且已配置云端时会拒绝操作，请先启动桌面端。部署步骤见 `docs/cloud-deployment.md`，边界与 API 设计见 `docs/linux-backend-evolution-plan.md`。

当前可通过 Dayflow MCP 直接调用同一语义仓储；MCP 不开放任意 SQL，所有写入必须提交最近读取的 `version`。工具、配置和 Agent 操作流程见 `DAYFLOW_MCP_GUIDE.md`。远程 MCP 尚未开放；Linux 正式迁移、Tailscale、验收和回滚步骤见 `docs/linux-server-migration-guide.md`。
