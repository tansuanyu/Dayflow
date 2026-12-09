# Dayflow 3.4.4 使用与维护手册

Dayflow 3.4.3 是一款 Windows 本地优先的日程、任务、周期计划、项目、个人成就和照片归档工具。正式运行时由 Electron 主进程通过 IPC 管理本机 SQLite 数据库、媒体目录和随应用分发的离线地图资源，不启动 Web 服务，也不监听 `3000`、`8787` 或其他 TCP 端口。3.3.0 起支持可选的云端同步；3.4.1 新增 Android 云端客户端（Capacitor，无需离线数据）；3.4.2 起命令行与 MCP 可通过桌面端控制管道复用桌面端当前数据源（云端模式下即云端）；3.4.3 起云端主地址切换为 443，适配 Android 系统返回手势与返回键（一次返回、再次退出），并重做双端任务详情界面。版本变化与已知限制见 [`RELEASE_NOTES.md`](RELEASE_NOTES.md)。

安装目录同时提供 [`AGENTS.md`](AGENTS.md)、[`DAYFLOW_AGENT_GUIDE.md`](DAYFLOW_AGENT_GUIDE.md) 和 [`DAYFLOW_MCP_GUIDE.md`](DAYFLOW_MCP_GUIDE.md)，供 AI Agent 或自动化工具通过命令行或 MCP 安全查询和维护 Dayflow 数据。

## 1. 系统要求

- Windows 10 或 Windows 11，x64。
- 安装版无需另行安装 Node.js、Python、数据库或 Web 服务器。
- 普通功能和默认渐变背景不依赖 Wallpaper Engine。
- Wallpaper Engine 背景仅直接读取可播放的图片或视频源文件，不需要 VC++ Runtime。
- 当前内部正式版未配置商业代码签名，Windows 可能显示“未知发布者”。确认安装包来源和 SHA-256 后即可继续安装。

## 2. 安装、启动与卸载

运行 `Dayflow-版本-Windows-x64-Setup.exe`，按向导选择安装位置。安装后可以从桌面快捷方式、开始菜单或安装目录中的 `Dayflow.exe` 启动。

首次启动会：

1. 在 `%APPDATA%\Dayflow\data` 初始化一组空白数据；
2. 使用 `Asia/Shanghai` 作为默认时区；
3. 显示默认渐变封面和一次首次启动说明；
4. 在确认说明后记住状态，后续不再重复显示。

默认卸载只删除程序文件，不删除 `%APPDATA%\Dayflow`。重新安装后会继续读取原数据。需要彻底清除个人数据时，应先退出 Dayflow、确认已经保留必要备份，再由用户手动删除 `%APPDATA%\Dayflow`。

## 3. 窗口与页面

- 窗口启动后默认最大化，但保留 Windows 任务栏。
- 双击顶部标题栏可在最大化和还原之间切换。
- 拖动标题栏到桌面边缘可使用 Windows 贴靠窗口；最大化按钮支持系统贴靠布局。
- `F11` 进入或退出真正全屏。
- 封面关闭时隐藏页面滚动条；进入系统后，右侧滚动条从标题栏下方开始并随主题色变化。
- 左侧“今日封面”可以随时重新打开启动封面。
- 设置页可选择启动时先进入今日封面或直接进入今日页面；启用进入密码时会自动保留封面。

主要页面：

- 今日：遗留任务、周期待补、今日安排、今日完成和未来七天任务；未来七天及无限制任务均可直接完成。
- 全部任务：搜索、筛选、排序、批量完成和归档。
- 日历：按月查看计划、截止日期和周期实例。
- 项目：维护业务项目并查看一次性任务交付进度和周期执行率。
- 周期统计：查看每日、每周和每月规则的完成情况。
- 成就：维护个人成就、经验值、达成时间、图标和纪念图片。
- 图片：单张或按目录归档原图，自动读取 EXIF 时间/GPS，按类别或可缩放的东亚离线真实地图浏览，并可按拍摄时间播放轨迹；时间正倒序均将无时间图片置于末尾，类别可从已有项选择或直接新增；支持批量删除、记录与编辑感想，目录导入可暂停、继续、转后台、取消剩余队列，并在完成后确认隐藏状态卡片。
- 设置：调整 Dayflow 全局主题、启动封面和窗口关闭方式，设置进入密码及其确认频率，配置云端同步（服务器地址、访问令牌、测试与切换），校验数据、创建或恢复快照、打开数据目录、查看诊断信息。

## 4. 日期、计划与周期任务

默认时区为 `Asia/Shanghai`，它决定“今天”、周期实例日期和今日完成统计。照片导入、显示和时间编辑也统一按上海时间（UTC+8）解释；不带时区的 EXIF 日期不会按 Windows 当前时区漂移。已有用户的任务时区属于个人设置，不会在升级时被强行覆盖。

普通任务可以同时设置计划日期和截止日期：计划日期表示从哪天开始处理，截止日期表示最晚完成日。处于处理区间的任务会持续显示到截止日；只有计划日已过且没有尚未到期的截止日期时才算遗留。

周期任务按实例记录完成或跳过，不会把整个任务设为完成。遗漏策略包括：

- 持续提醒：每个遗漏实例分别保留，直到完成或跳过。
- 合并提醒：汇总遗漏数量，只处理最近一次遗漏实例。
- 仅当天提醒：日期过去后不再显示提醒，但仍参与统计。

## 5. 封面与 Wallpaper Engine

首次安装使用默认渐变背景。切换到自定义图片或 Wallpaper Engine 后，选择会写入设置，下次启动自动恢复。

- 视频或图片壁纸：Dayflow 按显示器顺序检查 Wallpaper Engine 当前配置，跳过 Scene、Application、缺失文件等不可直读项，并播放第一个可用的视频或图片源文件；多个屏幕都可直读时优先 `Monitor0`，再依次检查后续屏幕。
- Scene 与 Application 壁纸：不支持，自动退回默认渐变背景。
- 未安装 Wallpaper Engine、配置读取失败或媒体解码失败：自动退回默认渐变背景，其他功能不受影响。

上传的封面图片保存在 `%APPDATA%\Dayflow\data\uploads\cover`。成就原图保存在 `uploads\achievements`，照片原图保存在 `uploads\photos`；缩略图位于 `cache`，可随时重建。

成就上传原图不会因生成缩略图而被改写。列表中的展示图会从原图中央裁剪为横向封面缩略图，竖向图片不会被旋转或拉伸；上传图标则单独裁剪为正方形。打开成就详情时仍读取完整原图。

## 6. 窗口关闭与系统托盘

首次点击窗口右上角关闭按钮时，Dayflow 会询问“最小化到托盘”或“直接关闭”。勾选“不再询问”后会记住本次选择；也可以随时在设置页的“外观与窗口”中切换为每次询问、最小化到托盘或直接退出。托盘菜单提供“打开 Dayflow”和“退出 Dayflow”，双击托盘图标也可恢复窗口。标题栏的最小化按钮仍是普通任务栏最小化。

## 7. 数据目录与隐私

运行时唯一业务数据源是：

```text
%APPDATA%\Dayflow\data
```

其中包含：

| 路径 | 内容 |
| --- | --- |
| `storage.json` | 当前本地存储引擎标记 |
| `dayflow.sqlite3` | 任务、项目、设置、历史、成就、照片元数据和感想 |
| `uploads/` | 封面、成就与照片原图 |
| `cache/` | 可重新生成的缩略图缓存 |
| `*.yaml` | SQLite 激活前的迁移来源和回退证据，不再作为当前写入目标 |

Dayflow 不要求账户、云端数据库或联网服务。诊断文件包含版本、运行环境、目录位置、壁纸检测结果和最近运行日志，不包含任务正文；分享诊断文件前仍建议用户自行检查其中的本机路径。

设置页可启用进入密码。密码凭据使用带随机盐的 scrypt 哈希保存在 `%APPDATA%\Dayflow\lock.json`，不会写入业务数据库或保存明文。默认每次软件启动只确认一次，也可设为每次从托盘重新打开都确认。启用密码会自动开启启动封面。它用于阻止他人在启动后直接进入界面，不会加密 `%APPDATA%\Dayflow\data`；能访问当前 Windows 账户文件的程序或用户仍可读取数据库和原图。

### 云端同步（可选）

3.3.0 起，桌面端可以在“设置 → 云端同步”配置自己的 Linux 云服务器（部署方法见 [`docs/cloud-deployment.md`](docs/cloud-deployment.md)）。认证成功后，任务、项目、成就、设置、历史和照片元数据都由云端 SQLite 保存，原图通过同一个 HTTPS API 读取；桌面端不再持有业务数据的写入副本。

- 服务器地址示例：`https://data.yuebai.cafe/dayflow-api`。
- 访问令牌由服务器生成，客户端只通过 `Authorization: Bearer` 发送；令牌使用 Windows 凭据（DPAPI）加密保存在 `%APPDATA%\Dayflow\cloud.json`，不写入业务数据库、诊断文件或日志。
- 首次连接云端是空数据库，**不会自动上传本地数据**；云端与本地是两套独立数据，切换前请确认。
- 未配置云端、启动认证失败或云端不可达时，应用回退到本地数据并在顶栏提示；会话中网络中断会保持云端模式并自动重试，只有用户明确选择才会切回本地。
- 云端模式下“按本地目录批量导入”暂不可用，请使用单张导入；命令行的 `npm run task` 与 MCP 仍只操作本地数据，请以桌面端显示为准。
- 云端快照由服务器生成并保存在服务器上，“打开备份目录”在云端模式下不可用。

### 安卓客户端（3.4.1）

Android 客户端是同一套 React 界面的 Capacitor 封装，只作为云端瘦客户端使用：

- 只读写云端 API，不保存本地数据库，不提供离线写入；断网时保留当前界面并提示重连。
- 访问令牌保存在 Android Keystore，服务器地址保存在应用偏好中。
- 首版不提供离线地图与按目录批量导入；图片使用系统相册单张/多选导入。
- 构建需要 JDK 21 与 Android SDK 37；详细步骤见 [`docs/android-client.md`](docs/android-client.md)。

```bash
npm run android:apk
```

产物位于 `android/app/build/outputs/apk/debug/app-debug.apk`，可直接安装到 Android 手机。

## 8. 完整快照与恢复

设置页的“完整快照”是当前正式备份机制。

- 完整快照位于 `%APPDATA%\Dayflow\backups`。
- 每份包含一致性的 SQLite 数据库副本、上传资源和 `manifest.json`。
- 缩略图缓存不会被重复复制。
- 始终只保留最新 5 份；创建第 6 份时自动删除最早的一份。
- 快照列表会先校验内容；损坏快照不能恢复。
- 恢复前自动创建一份当前状态的安全快照。
- 恢复使用目录级替换；中途失败会自动退回原数据。

恢复完成后页面会立即切换到快照中的任务、项目、设置、历史和上传资源。恢复属于整体时间点切换，不应只为了找回单个任务而随意执行。

## 9. 日志、诊断与故障处理

常用位置：

```text
日志       %APPDATA%\Dayflow\logs
完整快照   %APPDATA%\Dayflow\backups
诊断导出   %APPDATA%\Dayflow\diagnostics
偏好设置   %APPDATA%\Dayflow\preferences.json
进入密码   %APPDATA%\Dayflow\lock.json
```

设置页可以直接打开这些目录并导出诊断。日志达到限制后自动轮转。

忘记进入密码时，先完全退出 Dayflow，再由当前 Windows 用户手动删除 `%APPDATA%\Dayflow\lock.json` 即可关闭进入验证；该操作不会删除任务数据。由于进入密码不是数据加密，不能把它当作多用户权限隔离或磁盘加密使用。

启动失败时恢复页提供重新启动、打开日志、打开数据目录和退出。若数据库校验失败：

1. 停止继续写入；
2. 查看页面或 Agent 命令返回的具体错误；
3. 修复最小范围，或从已校验的完整快照恢复；
4. 再次执行数据校验。

## 10. AI Agent 与自动化操作

安装目录中的 `Dayflow-Agent.cmd` 使用 Dayflow 自带运行时，不需要系统安装 Node.js。示例：

```bat
Dayflow-Agent.cmd validate --json
Dayflow-Agent.cmd list --today --json
Dayflow-Agent.cmd add --title "准备周报" --due 2026-08-14 --priority high --json
Dayflow-Agent.cmd complete --id task_xxx --note "已交付" --json
Dayflow-Agent.cmd overcomplete --id task_xxx --note "额外交付验收材料" --json
```

任何 AI Agent 在写入前都必须先阅读 [`DAYFLOW_AGENT_GUIDE.md`](DAYFLOW_AGENT_GUIDE.md)，执行“校验 → 查询 → 一次最小修改 → 再校验 → 再查询”。不要依据聊天记忆猜测任务状态，也不要在用户未明确授权时恢复备份、批量修改或删除数据。

安装版还提供 `Dayflow-MCP.cmd`。按照 [`DAYFLOW_MCP_GUIDE.md`](DAYFLOW_MCP_GUIDE.md) 注册后，Agent 可直接调用带 `version` 门禁的任务、周期、项目、成就和照片元数据工具；MCP 不开放任意 SQL 或硬删除。

## 11. 源码开发与打包

源码开发需要 Node.js 22.13 或更高版本：

```bash
npm install
npm run dev
npm test
npm run lint
npm run build
npm run build:server
npm run build:mobile
npm run android:apk
```

`npm run build:server` 生成云端 API 的 `dist-server/dayflow-server.cjs`，部署步骤见 [`docs/cloud-deployment.md`](docs/cloud-deployment.md)。`npm run android:apk` 构建 Android debug APK，步骤见 [`docs/android-client.md`](docs/android-client.md)。

开发模式临时监听本机 `3000` 端口用于热更新；正式版不占用 TCP 端口。项目根目录的 `data/` 仅作为首次迁移源和协议文档位置，活动数据仍由命令自动定位到 `%APPDATA%\Dayflow\data`。

应用运行时的可重建缩略图只写入 `%APPDATA%\Dayflow\data\cache`。迁移预检和自动化测试会在 Windows 系统临时目录创建以 `dayflow-` 开头的隔离目录，并在正常结束时统一清理；它们不是业务数据或桌面端运行缓存。进程被强制终止时可能留下未完成的隔离目录，在相关开发、测试进程全部结束后可以安全删除。

发布前一键检查：

```bash
npm run release:check
```

该命令依次执行数据校验、TypeScript 检查、代码规范检查、自动化测试、Web/IPC 构建、Windows NSIS 打包，并在 `release/` 生成安装包和 SHA-256 文件。

## 12. 当前限制

- 暂未配置自动更新；升级需要运行新版本安装包。
- 内部正式版未做商业代码签名。
- Scene 与 Application 类型 Wallpaper Engine 壁纸不支持。
- 完整恢复是整份快照恢复，不提供单个任务的可视化挑选合并。
- 云端模式没有离线写入队列：断网时写入会失败并提示重连，不会自动合并本地修改。
- 云端模式暂不支持按本地目录批量导入；远程 MCP 尚未开放，命令行与 MCP 仍操作本地数据。
- 云端与本地是两套独立数据，不提供自动迁移或双向合并。
