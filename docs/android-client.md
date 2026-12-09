# Dayflow Android 客户端

3.4.1 提供 Capacitor 封装的 Android 客户端。它复用 Windows 桌面端的 React 界面，但**只作为云端瘦客户端**：所有数据来自 Dayflow 云端 API，不使用本地 SQLite，也没有离线写入队列。

## 功能范围

- 今日、全部任务、日历、周期统计、项目、成就、图片列表/详情、设置。
- 新建/编辑/完成任务、批量任务操作、主题、备份/恢复（云端快照）、任务校验。
- 图片使用系统相册单张或多选导入；成就与封面图片上传可用。
- 适配 Android 系统返回手势与返回键：第一次返回关闭当前菜单或回到今日页，1.8 秒内连续第二次返回退出应用。
- 不提供：离线地图、按本地目录批量导入、进入密码、托盘/壁纸/窗口控制、桌面诊断目录、离线缓存。
- 断网时保留当前页面并显示重连提示；恢复网络后自动重连。

## 服务器要求

现有云端 API 即可，但需要允许 Android WebView 的跨域请求。服务端默认允许：

```
https://localhost
capacitor://localhost
http://localhost:5173
```

如需修改，在服务器 `/etc/dayflow/dayflow.env` 增加：

```
DAYFLOW_CORS_ORIGINS=https://localhost,capacitor://localhost,http://localhost:5173
```

修改后 `systemctl restart dayflow-api`。nginx 不需要额外改动，`OPTIONS` 会由 API 自行处理。

## 构建环境

Windows 开发机需要：

| 组件 | 版本/位置 |
| --- | --- |
| Node.js | ≥ 24（Capacitor CLI 要求） |
| JDK | 21（`C:\Android\jdk\jdk-21.0.13.1+2`） |
| Android SDK | 37（`C:\Android\sdk`，含 platform-tools、build-tools;37.0.0、platforms;android-37.0） |
| Gradle | 9.8.2（`C:\Android\gradle\gradle-9.8.2`） |

安装示例（可用镜像加速）：

```bash
# JDK 21（清华镜像）
curl -L -o /tmp/jdk21.zip "https://mirrors.tuna.tsinghua.edu.cn/Adoptium/21/jdk/x64/windows/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip"
unzip -q /tmp/jdk21.zip -d C:/Android/jdk

# Android command-line tools
curl -L -o /tmp/cmdline-tools.zip "https://dl.google.com/android/repository/commandlinetools-win-13114758_latest.zip"
mkdir -p C:/Android/sdk/cmdline-tools
unzip -q /tmp/cmdline-tools.zip -d /tmp/androidsdk
mv /tmp/androidsdk/cmdline-tools C:/Android/sdk/cmdline-tools/latest

# licenses + SDK
export JAVA_HOME="C:/Android/jdk/jdk-21.0.13.1+2"
export ANDROID_HOME="C:/Android/sdk"
export PATH="$JAVA_HOME/bin:$PATH"
yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager.bat" --licenses
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager.bat" "platform-tools" "platforms;android-37.0" "build-tools;37.0.0"
```

Gradle 可从腾讯镜像下载并解压到 `C:\Android\gradle\gradle-9.8.2`，无需修改仓库里的 wrapper 地址。

## 构建 APK

```bash
npm install
npm run android:apk
```

该脚本依次执行：

1. `vite build --config vite.mobile.config.ts` → `mobile-dist/`
2. `cap sync android` → 复制 Web 资源与插件
3. `gradle assembleDebug`（使用 `android/gradlew.bat`；本机已验证 Gradle 9.8.2）

产物：

```
android/app/build/outputs/apk/debug/app-debug.apk
```

本机若未配置 `JAVA_HOME`/`ANDROID_HOME`，先按上面的环境变量设置，再在 `android/` 目录执行：

```bash
gradle assembleDebug --no-daemon
```

`android/local.properties` 应包含：

```properties
sdk.dir=C:/Android/sdk
```

该文件以及 `android/app/build/`、`mobile-dist/` 均被 `.gitignore` 忽略。

## 安装

- 数据线连接手机并开启 USB 调试：

```bash
"C:/Android/sdk/platform-tools/adb.exe" install -r android/app/build/outputs/apk/debug/app-debug.apk
```

- 或把 `app-debug.apk` 传到手机，允许“安装未知来源应用”后打开安装。

## 首次使用

1. 打开 Dayflow，首次会显示云端登录页。
2. 服务器地址：`https://data.yuebai.cafe/dayflow-api`
3. 访问令牌：服务器 `/srv/data/apps/dayflow/secrets/api-token` 的内容。
4. 点击“测试连接”，确认后勾选“云端初始为空”，再点“保存并连接”。

令牌保存在 Android Keystore；服务器地址保存在 Capacitor Preferences。手机端不会上传本地数据，也不保存业务数据库。

## 实现结构

| 文件 | 作用 |
| --- | --- |
| `mobile/index.html` / `mobile/main.tsx` | 独立 Vite SPA 入口 |
| `mobile/bridge.ts` | 实现 `window.dayflowDesktop` 兼容桥接（数据、云端、状态），标记 `platform: "mobile"` |
| `mobile/cloud-transport.ts` | 复用 `server/cloud-client.ts` 的 readState/execute/SSE，并提供媒体 blob 请求 |
| `mobile/config-store.ts` | 端点 → Preferences；令牌 → Android Keystore |
| `mobile/MobileApp.tsx` | 未配置时显示登录页，连接后挂载桌面同款 `<Home />` |
| `app/use-asset-url.ts` | 把 `dayflow-asset://` 转为带 Bearer 的 blob URL；桌面端原样返回 |
| `capacitor.config.ts` | appId `cafe.yuebai.dayflow`，`webDir: mobile-dist`，`androidScheme: https` |

手机端会隐藏桌面专属设置（关闭方式、启动封面、进入密码、诊断目录、打开备份目录）以及图片地图和目录批量导入。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 登录页提示“无法连接云端服务器” | 确认手机网络能访问 443；服务器 `journalctl -u dayflow-api` 是否收到 `/meta` |
| 浏览器/WebView 报 CORS | 检查 `DAYFLOW_CORS_ORIGINS` 是否包含 `https://localhost`，重启 API |
| 登录后立即回到登录页 | 令牌错误或已轮换；重新从服务器读取令牌 |
| 图片空白 | 检查 `/api/v1/media` 是否 200；令牌是否有空格；CORS 是否允许 `Authorization` |
| Gradle 下载慢 | 使用腾讯 Gradle 镜像与阿里云/腾讯 Maven 镜像；本机已验证本地 Gradle 9.8.2 |
| 构建报 SDK 37 缺失 | 安装 `platforms;android-37.0` 与 `build-tools;37.0.0` |

## 后续可做

- 地图与 PMTiles 托管；按目录/批量上传（chunked upload）；系统分享入口；后台刷新；正式签名与 Play Store 发布。
