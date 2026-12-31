# Tesla 车内看护中继

## 目录结构

整个网站只需要备份/迁移这一个目录：

```text
/www/wwwroot/YOUR_DOMAIN/
  public/                  ← Nginx root，公开网页
    index.html
    car/
    view/
    favicon.ico
    robots.txt
    404.html
    .well-known -> ../.well-known
  app/                     ← Node 中继程序（不对外）
    server.js
    package.json
    package-lock.json
    node_modules/
    .env                   ← 访问口令和端口
  deploy/                  ← 部署文件（不对外）
    tesla-pet.service.template
    turnserver.conf.template
    install.sh
    nginx/pet-ws.conf
    README.md
    backup/index.html.original
  .well-known/             ← 证书验证目录（保留在站点根）
```

宝塔站点的运行目录必须是 `/public`，也就是 Nginx 的 `root` 应为 `/www/wwwroot/YOUR_DOMAIN/public`。这样 `app/`、`deploy/` 和 `.env` 都不会被 Nginx 对外提供。

## 架构

- 视频：车机浏览器和观看端建立 WebRTC 连接，优先直连，必要时经服务器上的 coturn TURN 中继；视频不经过 Node 进程，服务器不录制。
- 音频：车机把 16kHz 单声道 PCM 通过 WebSocket 发给服务器，再转给观看端。
- 回退：WebRTC 建立失败时，车机端自动回退到 JPEG 快照推流；观看端会显示“快照”。
- 服务器：`app/server.js`，负责 WebSocket 信令、ICE 配置和快照/音频转发，不落盘、不录制。
- 访问控制：口令放在 URL 的 `#k=` 片段里，WebSocket 用 `Sec-WebSocket-Protocol` 传给服务器；`/ice` 通过 `X-Pet-Token` 请求头取 ICE 配置；`/ws`、`/ice` 不写 access log。
- 口令至少 6 位，建议使用长随机口令；服务对同一 IP 的失败尝试做了限流（10 次/10 分钟，触发后封 15 分钟）。

## 迁移/恢复

1. 把整个 `/www/wwwroot/YOUR_DOMAIN` 目录复制到新服务器同一路径。它会同时包含网页、Node 程序、口令、部署文件。
2. 在宝塔新建站点 `YOUR_DOMAIN`，站点目录指向 `/www/wwwroot/YOUR_DOMAIN`，运行目录设置为 `/public`。
3. 给站点申请/部署 HTTPS 证书。
4. 安装 TURN 服务（WebRTC 中继）：

```bash
apt-get install -y coturn
```

5. 在新服务器上执行：

```bash
cd /www/wwwroot/YOUR_DOMAIN
bash deploy/install.sh
```

6. 在云服务器安全组/防火墙放行：TCP 3478、UDP 3478、UDP 49160-49200。如果只放行 TCP，WebRTC 仍可能通过 TURN/TCP 建立，但可靠性会下降。

如果新服务器的站点目录名不是域名，或 Node 路径不同，可以显式指定：

```bash
DOMAIN=YOUR_DOMAIN NODE_BIN=/usr/bin/node bash deploy/install.sh
```

如果 `node_modules` 没有随备份带过去，先执行：

```bash
cd /www/wwwroot/YOUR_DOMAIN/app
npm ci --omit=dev
```

`install.sh` 会做这些事：
- 把 `deploy/nginx/pet-ws.conf` 复制到宝塔站点的 Nginx 扩展目录；
- 根据 `deploy/turnserver.conf.template` 和 `.env` 里的 `TURN_SECRET` 生成 `/etc/turnserver.conf`，重启 coturn；
- 根据 `deploy/tesla-pet.service.template` 生成 `/etc/systemd/system/tesla-pet.service`；
- 启动/重启 `tesla-pet` 服务；
- 检查/重载 Nginx；
- 如果站点运行目录不是 `/public` 会给出警告。

**Nginx 站点主配置和 SSL 证书由宝塔管理，不在这个目录里**；迁移时在宝塔重新创建站点并申请证书即可。`deploy/` 里保存了需要复制的 Nginx 扩展配置和 systemd 模板。

## 改口令

```bash
cd /www/wwwroot/YOUR_DOMAIN/app
NEW_TOKEN=$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z2-9' | head -c 16)
sed -i "s/^TOKEN=.*/TOKEN=$NEW_TOKEN/" .env
systemctl restart tesla-pet
echo "$NEW_TOKEN"
```

改完后把新的 `#k=` 链接发给车机和手机。

## 常用命令

```bash
systemctl status tesla-pet
journalctl -u tesla-pet -f
systemctl restart tesla-pet
nginx -t && nginx -s reload
```

## 车机侧使用

1. 车机浏览器打开 `https://YOUR_DOMAIN/car/#k=口令`。
2. “清晰度 / 帧率”主要决定 WebRTC 失败时的快照档位；WebRTC 视频本身优先使用摄像头原始画面。
3. 页面会自动尝试开启摄像头并推流；如果浏览器要求手动授权，再点击“开启摄像头并开始推流”，允许摄像头和麦克风。
4. 确认“连接”为“已连接”；如果 WebRTC 建立成功，顶部会显示“WebRTC 推流中”，观看端“视频”会显示“WebRTC”。如果“启用车内语音”显示“点击启用”，点一下；然后开启露营模式（宠物模式不行），保持屏幕和页面在前台，再锁车。
5. 手机打开 `https://YOUR_DOMAIN/view/#k=口令`。观看端会自动尝试开启声音；如果显示“点击启用声音”，点一下画面。点击“开始通话”可向车机说话。

## 注意

- 仅在驻车时使用；不要遮挡安全气囊，不要把宠物长时间单独留在车内。
- WebRTC 建立失败时会自动回退到 JPEG 快照；观看端“视频”会显示“快照”。如长期显示“快照”，检查 TURN 端口/安全组和 coturn 服务。
- WebRTC 视频可能直连车机和手机，也可能经本机 TURN 转发；服务器不录制。
- 车机浏览器被挂起（屏幕熄灭/切后台）时，推流会中断；这是车机系统限制。
- 摄像头没有成功开启且没有观看端连接时，车机端页面每 5 分钟自动刷新一次，以便恢复连接；摄像头正常运行时不会刷新，避免打断画面。
- 车内声音仍走 WebSocket，16kHz 单声道 PCM，约增加 150MB/小时的流量；不需要可在车机端把“车内声音”关闭。
- 语音对讲为单向：观看端点击“开始通话”后采集手机麦克风并发送到车机；通话期间手机端会暂时静音车机声音以避免回声。
- iPhone/iOS 上如果浏览器因自动播放策略要求用户手势，观看端会自动切到“点击启用声音”状态；点一下画面即可。通话时会临时切换到录音模式，结束后恢复播放模式。
- 服务器不保存任何音频或视频。
- `.env` 包含访问口令和 `TURN_SECRET`，整个站点目录的备份不要公开分享。
