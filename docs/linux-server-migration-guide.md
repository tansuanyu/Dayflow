# Dayflow 数据库迁移到 Linux/Tailscale 操作指南

> 3.3.0 说明：云端同步默认从空库开始，桌面端不会自动上传本地数据；当前部署步骤见 [`cloud-deployment.md`](cloud-deployment.md)。本指南仍适用于需要把既有本地数据迁移到服务器的场景。

## 1. 目标架构

```text
Windows 桌面端 / Web / Agent
          │ HTTPS + 应用令牌（Tailscale 内网）
          ▼
Linux Dayflow API / Streamable HTTP MCP（唯一写入者）
          ├── 本机 SQLite：/srv/dayflow/data/dayflow.sqlite3
          ├── 原图对象目录：/srv/dayflow/media/
          └── 快照目录：/srv/dayflow/backups/
```

SQLite 文件必须放在 Linux 本机磁盘，所有数据库连接也必须在该服务器进程内。SQLite 官方明确说明 WAL 不适用于多台机器通过网络文件系统共同打开；远端客户端应调用 API，而不是挂载 SMB/NFS 后打开数据库。参见 [SQLite WAL](https://www.sqlite.org/wal.html) 和 [SQLite Over a Network](https://www.sqlite.org/useovernet.html)。

当前仓库已经具备本地 SQLite、版本冲突、媒体对象存储边界和本地 MCP；Linux HTTP API、远程认证和 Streamable HTTP MCP 尚未实现。因此本指南现在用于预留部署空间，只有“远程后端发布包”完成并通过演练后才能正式切换。

## 2. 一次性服务器准备

以下示例使用 Debian/Ubuntu，服务用户为 `dayflow`：

```bash
sudo useradd --system --home /srv/dayflow --shell /usr/sbin/nologin dayflow
sudo install -d -o dayflow -g dayflow -m 0750 /srv/dayflow/data /srv/dayflow/media /srv/dayflow/backups /opt/dayflow/server
```

安装项目要求的 Node.js 22 或更高版本，并固定生产版本。安装 Tailscale 后加入 tailnet：

```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
tailscale status
```

生产环境可改用 Tailscale 官方发行仓库，避免直接执行管道脚本。安装步骤见 [Tailscale Linux 官方文档](https://tailscale.com/docs/install/linux)。

在 tailnet policy 中只允许你的用户/设备访问 Dayflow 服务端口；Tailscale 当前建议优先使用 `grants`。Tailscale 只解决设备身份和网络可达，Dayflow API 仍要校验独立的长随机令牌。

## 3. 远程后端发布前必须满足

- Linux 构建产物能以普通用户运行，并只监听 `127.0.0.1`。
- `/health/live`、`/health/ready`、`/api/v1/state`、`/api/v1/commands` 和 `/mcp` 已实现。
- 所有写命令要求 `expectedVersion`，冲突返回 409/`version_conflict`。
- SQLite 只有 API 服务一个写入者；任务历史仍只追加。
- 原图通过对象存储接口写入 `/srv/dayflow/media`，数据库只保存对象键、哈希、尺寸和元数据。
- 完整备份同时覆盖数据库快照和原图对象，恢复演练已通过。
- Windows 客户端支持 `local`/`remote` 配置切换，且不会在 remote 模式打开本地 SQLite。

## 4. systemd 服务模板

远程后端完成后，将实际构建产物放到 `/opt/dayflow/server/`，创建 `/etc/dayflow/dayflow.env`：

```ini
DAYFLOW_DATA_DIR=/srv/dayflow/data
DAYFLOW_STORAGE=sqlite
DAYFLOW_DATABASE_PATH=/srv/dayflow/data/dayflow.sqlite3
DAYFLOW_MEDIA_ROOT=/srv/dayflow/media
DAYFLOW_LISTEN_HOST=127.0.0.1
DAYFLOW_LISTEN_PORT=8787
DAYFLOW_API_TOKEN=替换为至少32字节的随机值
```

权限：

```bash
sudo chown root:dayflow /etc/dayflow/dayflow.env
sudo chmod 0640 /etc/dayflow/dayflow.env
```

`/etc/systemd/system/dayflow.service` 模板：

```ini
[Unit]
Description=Dayflow API and MCP
After=network-online.target tailscale-online.target
Wants=network-online.target tailscale-online.target

[Service]
Type=simple
User=dayflow
Group=dayflow
EnvironmentFile=/etc/dayflow/dayflow.env
WorkingDirectory=/opt/dayflow/server
ExecStart=/usr/bin/node /opt/dayflow/server/dayflow-api.cjs
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/srv/dayflow

[Install]
WantedBy=multi-user.target
```

`dayflow-api.cjs` 是后续阶段的交付物，当前仓库尚未生成该文件。部署后执行：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now dayflow
sudo systemctl status dayflow
curl --fail http://127.0.0.1:8787/health/ready
```

## 5. 通过 Tailscale 暴露 HTTPS

后端只监听回环地址，再由 Tailscale Serve 提供 tailnet 内 HTTPS：

```bash
sudo tailscale serve --bg 8787
tailscale serve status
```

Tailscale Serve 会反向代理本机端口，并可自动终止 HTTPS；访问控制规则仍然生效。不要使用 Funnel，因为 Funnel 会把服务暴露到公网。命令和版本差异以 [Tailscale Serve 官方文档](https://tailscale.com/docs/reference/tailscale-cli/serve) 为准。

## 6. 正式迁移步骤

### A. 迁移前演练

1. 在 Linux 测试目录恢复一份最近的 Dayflow 完整备份。
2. 启动后端，执行健康检查和只读查询。
3. 比对 schema、revision、任务/项目/历史/成就数量。
4. 抽查原图 SHA-256、文件大小、缩略图重建和照片元数据。
5. 在测试库执行一条创建任务命令，再验证版本递增和历史追加。
6. 删除测试实例并重新做一次从空目录恢复的演练。

### B. Windows 最终冻结和快照

1. 通知所有客户端进入维护窗口。
2. 关闭 Dayflow 桌面端、CLI、MCP 和其他可能写入的进程。
3. 执行 `npm run validate:data`，记录 schema、revision、version 和四类记录数。
4. 使用 Dayflow 的完整备份功能生成一致性快照。不要在数据库仍打开时直接复制 `dayflow.sqlite3`。
5. 对备份包生成 SHA-256：

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath "D:\Dayflow-transfer\dayflow-full-backup.tar.zst"
```

Dayflow 的 SQLite 备份使用 SQLite Online Backup API，能够生成一致性快照；官方原理见 [SQLite Backup API](https://www.sqlite.org/backup.html)。不要单独遗漏或随意删除 `-wal`/`-shm` 文件。

### C. 传输到 Linux

使用 Tailscale MagicDNS 名称配合 SSH/SCP：

```powershell
scp "D:\Dayflow-transfer\dayflow-full-backup.tar.zst" dayflow-admin@dayflow-server:/tmp/
```

Linux 校验：

```bash
sha256sum /tmp/dayflow-full-backup.tar.zst
```

哈希不一致时停止，不解包、不切换。

### D. Linux 恢复

1. 停止 Dayflow 服务。
2. 把旧的 `/srv/dayflow/data` 和 `/srv/dayflow/media` 做只读回退快照。
3. 将备份恢复到新的临时目录，检查归属和权限。
4. 校验数据库完整性、schema/revision 和媒体清单。
5. 用同一文件系统内的原子目录切换将临时目录设为活动目录。
6. 启动服务并检查本机 `/health/ready`。
7. 再检查 Tailscale HTTPS 端点和只读 API/MCP。

不要把 Windows 的活动数据库目录直接做双向同步，也不要让 Windows 和 Linux 同时作为写入者。

### E. 切换客户端

1. 将一台 Windows 测试客户端切换到远程 URL和应用令牌。
2. 读取并比对版本、数量和抽样任务。
3. 通过 API 创建一个“迁移验证”任务，确认只有 Linux revision 增加。
4. 将 Agent MCP 从本地 stdio 改为 Linux `/mcp` Streamable HTTP 地址。
5. 全部验证通过后再切换其余客户端；Windows 本地库保留只读，不立即删除。

## 7. 验收清单

- Linux `/health/ready` 连续通过。
- 数据库 `integrity_check`、Dayflow Schema 校验通过。
- schema、revision、任务、项目、历史、成就数量与冻结记录一致。
- 媒体对象数量、总字节数和抽样 SHA-256 一致。
- Agent 读工具正常；旧 `expected_version` 写入会被拒绝。
- 周期实例完成只追加对应日期事件。
- Windows 本地 SQLite 没有继续增长 revision。
- 服务器重启后 systemd、Tailscale Serve 和 Dayflow 自动恢复。
- 完整备份和从空目录恢复再次通过。

## 8. 回滚

出现数据差异、鉴权错误、媒体缺失或版本门禁失效时：

1. 立即停止所有远程客户端写入。
2. 停止 Linux Dayflow 服务并保留故障现场快照。
3. 客户端切回 Windows `local` 模式。
4. 重新打开冻结前的 Windows 数据源，执行校验。
5. 只把维护窗口内经人工确认的新业务事件补录回本地；不要用 Linux 故障库整体覆盖。
6. 修复后重新从步骤 A 演练，不在原失败目录上继续覆盖。

## 9. 日常备份建议

- 每日：SQLite Online Backup 快照，保留 14–30 份。
- 每周：数据库快照与媒体对象组成完整备份，并生成清单和 SHA-256。
- 每月：至少一份加密离机备份，恢复到空目录做抽查。
- 监控：磁盘剩余空间、备份年龄、SQLite WAL 大小、API 5xx、版本冲突率、媒体哈希失败。
- SQLite 可继续支持个人单写者和数千张照片；当出现多写者、高并发检索或服务集群需求时，再通过仓储/API 边界迁移到 PostgreSQL，MCP 工具契约保持不变。

