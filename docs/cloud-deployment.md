# Dayflow 云端 API 部署手册（Ubuntu + systemd + nginx）

本手册用于把 Dayflow 的云端数据服务部署到现有 Linux 服务器，桌面端通过
`https://<域名>:<端口>/dayflow-api/` 访问。服务器是唯一写入者，桌面端在认证成功后
读写云端；未配置或认证失败时回退本地数据。

当前示例环境：

- 阿里云 ECS，Ubuntu 24.04，2 vCPU / 1.7 GiB 内存（已有 2 GiB swap）
- 80/443 被云厂商拦截，现有 nginx 在 **8443** 提供 `data.yuebai.cafe` 的 HTTPS
- 本服务使用 `https://data.yuebai.cafe:8443/dayflow-api/`
- 数据目录 `/srv/data/apps/dayflow`，Node 安装到 `/opt/dayflow/node`

## 1. 构建产物

在开发机项目根目录执行：

```bash
npm run build:server
```

生成 `dist-server/dayflow-server.cjs`。服务端运行时只需要 `sharp` 与 `exif-reader`，
清单在 `deploy/server/package.json`。

## 2. 服务器准备

```bash
# 系统用户与目录
sudo useradd --system --home /srv/data/apps/dayflow --shell /usr/sbin/nologin dayflow
sudo install -d -o dayflow -g dayflow -m 0750 /srv/data/apps/dayflow /srv/data/apps/dayflow/data /srv/data/apps/dayflow/backups
sudo install -d -o dayflow -g dayflow -m 0700 /srv/data/apps/dayflow/secrets
sudo install -d -o root -g root -m 0755 /opt/dayflow /opt/dayflow/app /etc/dayflow
```

安装 Node 24 LTS（不装 Docker）：

```bash
cd /tmp
base=https://nodejs.org/dist/latest-v24.x
file=$(curl -fsSL "$base/SHASUMS256.txt" | awk '/linux-x64.tar.xz/ {print $2}')
curl -fsSLO "$base/$file"
curl -fsSL "$base/SHASUMS256.txt" | grep " $file$" | sha256sum -c -
sudo rm -rf /opt/dayflow/node
sudo mkdir -p /opt/dayflow/node
sudo tar -xJf "$file" -C /opt/dayflow/node --strip-components=1
/opt/dayflow/node/bin/node --version
/opt/dayflow/node/bin/npm --version
```

## 3. 上传并安装运行时

把以下文件上传到服务器：

```
dist-server/dayflow-server.cjs  -> /opt/dayflow/app/dist-server/dayflow-server.cjs
deploy/server/package.json      -> /opt/dayflow/app/package.json
deploy/server/package-lock.json -> /opt/dayflow/app/package-lock.json
```

```bash
cd /opt/dayflow/app
/opt/dayflow/node/bin/npm ci --omit=dev --ignore-scripts=false
sudo chown -R root:root /opt/dayflow/app
```

> `sharp` 需要下载对应 linux-x64 预编译包；服务器需能访问 npm registry。

## 4. 令牌与环境变量

```bash
sudo -u dayflow sh -c 'umask 077; openssl rand -base64 48 > /srv/data/apps/dayflow/secrets/api-token'
sudo sh -c 'cat > /etc/dayflow/dayflow.env <<EOF
DAYFLOW_LISTEN_HOST=127.0.0.1
DAYFLOW_LISTEN_PORT=8787
DAYFLOW_DATA_DIR=/srv/data/apps/dayflow/data
DAYFLOW_DATABASE_PATH=/srv/data/apps/dayflow/data/dayflow.sqlite3
DAYFLOW_BACKUP_DIR=/srv/data/apps/dayflow/backups
DAYFLOW_API_TOKEN_FILE=/srv/data/apps/dayflow/secrets/api-token
DAYFLOW_TRUST_PROXY=1
DAYFLOW_SERVER_VERSION=3.4.0
DAYFLOW_CORS_ORIGINS=https://localhost,capacitor://localhost,http://localhost:5173
EOF'
sudo chown root:dayflow /etc/dayflow/dayflow.env
sudo chmod 640 /etc/dayflow/dayflow.env
```

首次启动时如果数据库不存在，服务会自动创建空库（schema v7，版本 `db:0`）。
**不会自动上传桌面端的本地数据。**

## 5. systemd

```bash
sudo cp deploy/systemd/dayflow-api.service /etc/systemd/system/dayflow-api.service
sudo systemctl daemon-reload
sudo systemctl enable --now dayflow-api
sudo systemctl status dayflow-api --no-pager
curl -fsS http://127.0.0.1:8787/health/ready
```

## 6. nginx 反向代理

将 `deploy/nginx/dayflow-api.location.conf` 中的 location 放入现有
`data.yuebai.cafe:8443` 的 server 块（通常在 `/etc/nginx/sites-available/data`）：

```bash
sudo cp /etc/nginx/sites-available/data /root/nginx-data.conf.bak-$(date +%F-%H%M)
sudo vim /etc/nginx/sites-available/data
sudo nginx -t
sudo systemctl reload nginx
```

location 关键点：

- `auth_basic off`：WebDAV 的 basic auth 不能作用到 Dayflow API（API 使用 Bearer 令牌）
- `proxy_pass http://127.0.0.1:8787/`：结尾的 `/` 会去掉 `/dayflow-api/` 前缀
- `proxy_buffering off` + 长超时：保证 SSE 事件流不被缓冲
- `client_max_body_size 110m`：覆盖 64 MB 图片的 base64 JSON 上传
- 服务只监听 127.0.0.1；不需要改 UFW / 阿里云安全组

验证：

```bash
curl -fsS https://data.yuebai.cafe:8443/dayflow-api/health/ready
TOKEN=$(sudo cat /srv/data/apps/dayflow/secrets/api-token)
curl -fsS -H "Authorization: Bearer $TOKEN" https://data.yuebai.cafe:8443/dayflow-api/api/v1/state | head -c 300
```

预期返回 `db:0` 与空任务列表。

## 7. 桌面端连接

1. 打开 Dayflow → 设置 → 云端同步。
2. 服务器地址：`https://data.yuebai.cafe:8443/dayflow-api`
3. 访问令牌：粘贴 `/srv/data/apps/dayflow/secrets/api-token` 的内容。
4. 点击“测试连接”，确认版本与延迟；勾选“云端初始为空”后点击“保存并连接”。
5. 侧栏显示“云端已连接”，新建任务后重启应用确认数据仍在。

令牌使用 Windows 凭据（DPAPI）加密保存在 `%APPDATA%\Dayflow\cloud.json`，
不会写入数据库、日志或仓库。

## 8. 升级

```bash
# 开发机
npm run build:server
# 上传新的 dayflow-server.cjs
sudo systemctl restart dayflow-api
sudo systemctl status dayflow-api --no-pager
curl -fsS http://127.0.0.1:8787/health/ready
```

升级前建议先在桌面端设置页创建一次完整快照。

## 9. 回滚

1. 桌面端停止写入。
2. 把上一版 `dayflow-server.cjs` 覆盖回 `/opt/dayflow/app/dist-server/`。
3. 如果新版本执行过数据库迁移，先从快照恢复 `dayflow.sqlite3` 与 `uploads/`，
   再启动旧版本。
4. `sudo systemctl restart dayflow-api`，验证 `/health/ready` 与桌面端。

数据库迁移是向前兼容的 schema 升级；旧版本代码不应直接打开已升级的库。

## 10. 备份与恢复

- 桌面端设置页“立即完整备份”会生成服务端快照，保存在
  `/srv/data/apps/dayflow/backups`，最多 5 份，包含 SQLite 与 `uploads/`。
- 快照是应用级一致性备份，但不是异地容灾；建议用 rclone/restic 定期同步到 OSS。
- 不要在服务运行时直接复制 `dayflow.sqlite3`；使用应用快照或 SQLite backup API。

手工恢复：

```bash
sudo systemctl stop dayflow-api
sudo cp <快照>/dayflow.sqlite3 /srv/data/apps/dayflow/data/dayflow.sqlite3
sudo rsync -a <快照>/uploads/ /srv/data/apps/dayflow/data/uploads/
sudo rm -f /srv/data/apps/dayflow/data/dayflow.sqlite3-wal /srv/data/apps/dayflow/data/dayflow.sqlite3-shm
sudo chown -R dayflow:dayflow /srv/data/apps/dayflow/data
sudo systemctl start dayflow-api
```

## 11. 令牌轮换

```bash
sudo -u dayflow sh -c 'umask 077; openssl rand -base64 48 > /srv/data/apps/dayflow/secrets/api-token'
sudo systemctl restart dayflow-api
```

然后在桌面端重新保存新令牌；旧令牌立即失效。

## 12. 故障排查

| 现象 | 检查 |
| --- | --- |
| 桌面端“认证失败” | 令牌是否与服务器文件一致；nginx 是否误加 basic auth |
| 连接超时 | 8443 是否可达；`curl` 是否走 TLS 1.3；服务是否监听 127.0.0.1:8787 |
| 413/请求过大 | nginx `client_max_body_size` 与 `DAYFLOW_MAX_BODY_BYTES` |
| 桌面端“无法连接云端服务器（ECONNRESET）” | 桌面端通过 Electron Chromium 网络栈（`net.fetch`）访问；确认 API、nginx 与证书正常。Windows 系统 `curl` 走 Schannel，其 TLS 失败不能代表应用失败 |
| Android 登录页提示 CORS/无法连接 | 确认 `DAYFLOW_CORS_ORIGINS` 包含 `https://localhost`（Capacitor）并重启 API；详细见 [`android-client.md`](android-client.md) |
| 事件不实时 | nginx 缺少 `proxy_buffering off`；检查 `/api/v1/events` |
| 启动失败 | `journalctl -u dayflow-api -n 100`；锁文件 `/srv/data/apps/dayflow/data/.dayflow-server.lock` |
| 端口占用 | `ss -tlnp \| grep 8787`；确认没有重复启动 |
| 内存不足 | `systemctl status`、`free -h`；服务空闲约 150–300 MB |

安全检查：日志只记录方法、路径、状态、耗时和 IP；不会记录 Authorization 头、
请求体或令牌。`/srv/data/apps/dayflow/backups` 与 `secrets` 必须保持仅服务用户可读。
