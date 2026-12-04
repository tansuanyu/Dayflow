# Dayflow Linux 后端演进方案

状态：第一阶段已在 3.3.0 实现。桌面端可选择云端模式，通过 HTTPS API v1（状态、语义命令、SSE、媒体）访问由单个 Node 进程持有的服务器 SQLite；部署使用 systemd + 现有 nginx（`docs/cloud-deployment.md`）。离线写入队列、浏览器客户端、远程 MCP、分块上传和 Tailscale 专用部署仍属于后续阶段。

## 目标形态

未来由一台 Linux 服务器持有数据库和原图，Windows 桌面端只作为客户端，通过 Tailscale 私网访问 Dayflow API。前端不直接打开 SQLite、不挂载数据库文件共享，也不依赖服务器绝对路径。

```text
Windows / Web 前端
        │  HTTPS over Tailscale
        ▼
Dayflow API（唯一业务写入者）
        ├── SQLite（初期）/ PostgreSQL（需要时）
        └── Media Store（原图、上传资源、缩略图缓存）
```

## 当前必须保持的边界

1. `shared/ipc.ts` 中的 `DayflowDataCommand`、`DayflowDataResult` 和 `DayflowDataTransport` 是业务传输契约。Electron IPC 是当前适配器，未来 HTTP/SSE 是另一个适配器。
2. 页面业务代码只依赖 `DayflowDataTransport`；窗口控制、壁纸和本地目录等桌面能力继续留在 Electron bridge，不进入远程业务 API。
3. 数据库只能由服务器进程本地打开。禁止把 SQLite 放在 SMB、WebDAV、Tailscale 文件共享或同步盘上让多个客户端直接写。
4. 数据 revision 继续作为乐观并发令牌。远程命令提交旧 revision 时返回冲突，客户端刷新后重试。
5. 原图不写入数据库 BLOB。数据库只保存稳定的媒体对象 key、哈希、字节数和元数据；本地相对路径只是 `MediaStore` 的一种实现。

## 建议 API v1

- `GET /api/v1/state`：读取完整 `AppState`，初期数据规模足够；照片功能增加分页端点，避免把数千张照片塞入任务状态。
- `POST /api/v1/commands`：提交现有语义化命令，不接受任意 SQL。
- `GET /api/v1/events`：SSE 推送 revision/state 变化；断线时回退轮询。
- `POST /api/v1/media/uploads`：创建上传会话。
- `PUT /api/v1/media/uploads/:id/parts/:part`：分块上传和断点续传。
- `GET /api/v1/media/:key`：按权限返回原图或预览图。
- `GET /health/live` 与 `GET /health/ready`：进程和数据库就绪检查。

接口从 `/api/v1` 开始版本化。服务端错误保持 `CONFLICT`、`NOT_FOUND`、`VALIDATION`、`INTERNAL` 语义，避免客户端因传输方式改变而重写业务分支。

## Tailscale 与安全

- API 默认只绑定 Tailscale 地址或 loopback，不直接暴露公网 `0.0.0.0`。
- Tailscale 提供私网连通性，但不能替代应用鉴权。至少使用设备可撤销的 API token；令牌保存到系统凭据库，不写进 `storage.json`、仓库或日志。
- 即使只在 Tailnet 内，也建议使用 Tailscale HTTPS 或反向代理 TLS。
- 上传接口限制 MIME、真实文件签名、单文件大小、总配额和并发数；服务端重新计算 SHA-256，不信任客户端哈希。
- 备份、恢复和批量导入属于管理员操作，不开放给普通客户端令牌。

## 数据库选择

第一阶段 Linux 服务仍可使用 SQLite：只有一个 API 进程写入时，当前事务、WAL 和 revision 方案足以支撑个人使用和数千张照片。数据库文件放在服务器本地持久磁盘，并由服务端在线备份。

只有在出现多实例后端、高并发写入、复杂全文/地理查询或多人协作需求时再迁移 PostgreSQL。业务命令层和传输契约不依赖 SQL 方言，届时替换仓储实现而不是重写客户端。

## 媒体存储演进

- 本地阶段：`/srv/dayflow/media/<object-key>`，数据库保存 object key，不保存盘符或绝对路径。
- 扩展阶段：可替换为 MinIO/S3 兼容对象存储；object key 和内容哈希保持不变。
- 原图、数据库和 manifest 属于完整备份；缩略图属于可重建缓存。
- 照片导入使用扫描会话和逐批提交，支持暂停、重试、去重和断点续传。15 MB 以上文件使用分块上传，不通过 JSON/Base64。

## 分阶段迁移

1. 完成本机 YAML → SQLite 激活并稳定运行一个版本。
2. 把本地数据服务封装成无 UI 的 Node API，继续使用同一 SQLite 仓储。
3. 增加 HTTP/SSE transport，桌面端支持 `local` 与 `remote` 两种 backend mode。
4. 在 Linux 临时实例导入数据库和媒体，执行只读对账。
5. 停止本机写入，完成最后增量迁移，切换客户端到 Tailscale API。
6. 保留本机只读快照和服务器回滚点，验证稳定后再清理旧副本。

远程 endpoint、令牌和服务器路径现在不写入本地存储 marker。后续增加 remote mode 时，endpoint 进入应用配置，令牌进入系统凭据库，服务器路径只存在服务端配置中。
