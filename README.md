# Tesla Cabin Real-Time Camera

用特斯拉车机浏览器采集车内摄像头，在手机浏览器里实时查看车内画面和声音，适合临时看宠物。

视频使用 **WebRTC**（优先直连，必要时经 TURN 中继），声音使用 WebSocket 传输；WebRTC 连接失败时会自动回退到 JPEG 快照。

> 非 Tesla 官方项目，与 Tesla, Inc. 无任何关联。仅用于你自己的车辆，并请遵守当地法律和停车安全要求。不要把宠物长时间单独留在车内。

## 功能

- 直接使用 Tesla 车机浏览器调用车内摄像头和麦克风，不需要外接摄像头
- WebRTC 视频，低延迟播放
- 16kHz 单声道车内声音
- 观看端点击“开始通话”可向车机语音对讲
- WebRTC 失败时自动回退到 JPEG 快照，观看端会明确显示当前链路
- 访问口令保护，带失败尝试限流
- 无数据库；仅需 Node.js、Nginx、systemd 和 coturn
- 网站、Node 程序、部署配置都在同一个站点目录，便于整体备份和迁移
- 服务器不录制、不保存音视频

## 架构

```text
Tesla 车机浏览器
  ├─ 摄像头 ── WebRTC 视频 ─────────────┐
  │                                      ├─ 手机浏览器
  └─ WebSocket 音频/快照 ── Node 中继 ───┘
                              │
                              ├─ /ws  WebSocket 信令、音频、快照
                              ├─ /ice 动态下发 STUN/TURN 凭证
                              └─ coturn TURN 中继（直连失败时）
```

- 车机页面：`/car/`
- 观看页面：`/view/`
- Node 服务：`app/server.js`，监听本机 `8787`
- Nginx 反代：`deploy/nginx/pet-ws.conf`
- TURN：coturn，端口 3478，媒体中继端口 49160–49200

## 环境要求

- 支持浏览器摄像头/麦克风的车机软件版本（在 2024 款 Model Y 上测试）
- Node.js 20 或更高版本
- Nginx，站点必须启用 HTTPS
- coturn（WebRTC 中继）
- 一个域名，以及可用的服务器
- 需要放行的端口：
  - TCP 443（网站、WebSocket、ICE 配置）
  - TCP 3478、UDP 3478（TURN）
  - UDP 49160–49200（TURN 媒体中继）

## 快速开始

### 1. 准备目录

把仓库放到站点的运行目录，例如：

```bash
mkdir -p /www/wwwroot/YOUR_DOMAIN
git clone https://github.com/gitcgscsgscgs/tesla-cabin-real-time-camera.git /www/wwwroot/YOUR_DOMAIN
```

目录结构：

```text
YOUR_DOMAIN/
  public/          # Nginx root，只放公开网页
  app/             # Node 中继
  deploy/          # Nginx、systemd、coturn 配置模板和安装脚本
```

### 2. 安装依赖

```bash
cd /www/wwwroot/YOUR_DOMAIN/app
npm ci --omit=dev
```

### 3. 配置访问口令和 TURN 密钥

```bash
cd /www/wwwroot/YOUR_DOMAIN/app
cp .env.example .env
```

编辑 `app/.env`：

```ini
TOKEN=换成足够长的随机口令
PORT=8787
TURN_SECRET=换成足够长的随机密钥
# TURN_HOST=YOUR_DOMAIN
```

生成随机值：

```bash
openssl rand -base64 32
```

`TOKEN` 会出现在车机和观看链接的 `#k=` 里，请不要公开分享。`TURN_SECRET` 必须同时被 Node 和 coturn 使用。

### 4. 安装并配置 coturn

Debian/Ubuntu：

```bash
apt-get install -y coturn
```

安装脚本会根据 `deploy/turnserver.conf.template` 和 `TURN_SECRET` 生成 `/etc/turnserver.conf`。

### 5. 配置网站

- 站点根目录指向 `/www/wwwroot/YOUR_DOMAIN/public`
- 宝塔用户：新建站点后把**运行目录**设置为 `/public`
- 给站点申请 HTTPS 证书
- 确保 Nginx 配置 include 了 `deploy/nginx/pet-ws.conf`（安装脚本会自动复制到宝塔的站点扩展目录）

### 6. 安装 systemd 服务并启动

```bash
cd /www/wwwroot/YOUR_DOMAIN
bash deploy/install.sh
```

脚本会：

- 复制 Nginx 的 `/ws`、`/ice` 反代配置
- 生成 `/etc/systemd/system/tesla-pet.service`
- 生成 `/etc/turnserver.conf` 并重启 coturn
- 启动 `tesla-pet`
- 检查并重载 Nginx

如果站点目录名不是域名，或 Node 路径不同，可以显式指定：

```bash
DOMAIN=YOUR_DOMAIN NODE_BIN=/usr/bin/node bash deploy/install.sh
```

> `install.sh` 默认假设使用宝塔面板的 Nginx 路径。其他环境请参考 [deploy/README.md](deploy/README.md) 手动配置 Nginx 和 systemd。

### 7. 打开网站

- 车机浏览器：`https://YOUR_DOMAIN/car/#k=你的口令`
- 手机浏览器：`https://YOUR_DOMAIN/view/#k=你的口令`
- 首页：`https://YOUR_DOMAIN/`

车机端操作：

1. 打开车机端；页面会自动尝试开启摄像头并推流。若浏览器要求手动授权，再点击“开启摄像头并开始推流”
2. 允许摄像头和麦克风
3. 确认状态显示“WebRTC 推流中”（失败会自动回退到快照）
4. 开启露营模式，保持浏览器页面在前台和屏幕常亮，再锁车

手机端：

1. 打开观看端
2. 观看端会自动尝试开启声音；如果显示“点击启用声音”，点一下画面
3. 点击“开始通话”可向车机说话；再次点击结束
4. 等待“视频”状态显示“WebRTC”

## 需要注意

- 进入车机端会自动开始推流；如果“声音”显示“点击启用”，点一下页面即可恢复。
- 观看端语音对讲为单向；通话期间手机端会暂时静音车机声音以避免回声。车机端“启用车内语音”如果显示“点击启用”，点一下即可播放手机语音。
- 如果车机弹出电话/通话界面，通常是手机仍与车机蓝牙连接，手机开启麦克风时触发了蓝牙通话通道；关闭手机蓝牙或断开与车机的蓝牙连接即可。观看端语音走数据网络，不需要车机蓝牙。
- 车机端摄像头下拉框初始显示的“默认摄像头”只是占位项，只有摄像头成功启动后才会替换成真实设备名；失败时页面会尝试重新枚举设备。
- 如果更新后页面表现异常，请关闭车机上所有旧标签页再重新打开；页面 HTML 已设置为不缓存。
- iPhone/iOS 上如果自动播放策略要求手势，观看端会显示“点击启用声音”；点一下画面即可。通话时使用 play-and-record 音频会话，结束后恢复 playback。
- 必须使用露营模式；宠物模式会挂起浏览器，导致推流中断。
- 摄像头没有成功开启且没有观看端连接时，车机端页面每 5 分钟自动刷新一次，以便恢复连接；摄像头正常运行时不会刷新，避免打断画面。
- 车机浏览器被熄屏或切到后台时，推流会中断；这是车机系统限制。
- 车机端“摄像头”下拉框、“画面比例”（原始 / 16:9 / 4:3）和最小数字变焦用于尽量获得更宽视野；不同车型和软件版本暴露的摄像头流可能不同。若浏览器只提供被裁剪的驾驶员监控画面，网页无法通过软件扩展视角，需要选择另一路摄像头或外接广角摄像头。
- 有些车型/软件版本的浏览器可能不开放车内摄像头，使用前请先在自己的车上验证。
- WebRTC 视频可能直连，也可能经服务器 TURN 中继；服务器不会录制。
- 声音目前通过 WebSocket 以 PCM 传输，约增加 150MB/小时的流量；可以在车机端关闭“车内声音”。
- TURN 端口被安全组拦截时，观看端会显示“快照”；此时 WebRTC 不可用但仍能看到画面。
- 不要使用默认或过短的口令；服务对同一 IP 的失败尝试有限流，但不能替代强口令。
- `.env` 包含访问口令和 TURN 密钥，不要提交到 Git，也不要把站点备份公开分享。

## 备份和迁移

整个站点目录可以整体复制：

```text
/www/wwwroot/YOUR_DOMAIN/
  public/
  app/
  deploy/
```

迁移到新服务器后：

1. 复制站点目录
2. 新建站点并设置运行目录 `/public`
3. 申请 HTTPS 证书
4. 安装 coturn
5. 执行 `bash deploy/install.sh`
6. 修改 DNS 并放行 TURN 端口

详细说明见 [deploy/README.md](deploy/README.md)。

## 开发

```bash
cd app
npm ci --omit=dev
node --check server.js
```

## License

[MIT](LICENSE)
