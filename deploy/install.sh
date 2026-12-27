#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "请用 root 运行此脚本" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SITE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_DIR="$SITE_DIR/app"
DOMAIN="${DOMAIN:-$(basename "$SITE_DIR")}"
EXT_DIR="/www/server/panel/vhost/nginx/extension/$DOMAIN"
SITE_CONF="/www/server/panel/vhost/nginx/$DOMAIN.conf"

if [ ! -f "$APP_DIR/.env" ]; then
  echo "缺少 $APP_DIR/.env，请先从备份恢复" >&2
  exit 1
fi

if [ -z "${NODE_BIN:-}" ]; then
  if [ -x /www/server/nodejs/v24.22.1/bin/node ]; then
    NODE_BIN=/www/server/nodejs/v24.22.1/bin/node
  elif command -v node >/dev/null 2>&1; then
    NODE_BIN="$(command -v node)"
  else
    echo "找不到 node，请安装 Node.js 或设置 NODE_BIN=/path/to/node" >&2
    exit 1
  fi
fi

if ! id www >/dev/null 2>&1; then
  echo "系统用户 www 不存在；请修改 deploy/tesla-pet.service.template 中的 User/Group" >&2
  exit 1
fi

chown -R www:www "$SITE_DIR/public" "$SITE_DIR/app" "$SITE_DIR/deploy" 2>/dev/null || true
chmod 755 "$SITE_DIR" "$SITE_DIR/public" "$SITE_DIR/app" "$SITE_DIR/deploy"
find "$SITE_DIR/public" -type f ! -name '.user.ini' -exec chmod 644 {} + 2>/dev/null || true
find "$SITE_DIR/public" -type d -exec chmod 755 {} + 2>/dev/null || true
chmod 600 "$APP_DIR/.env"
chmod 644 "$APP_DIR/server.js" "$APP_DIR/package.json" "$APP_DIR/package-lock.json"
chmod 755 "$SCRIPT_DIR/install.sh"
chmod 644 "$SCRIPT_DIR/README.md" "$SCRIPT_DIR/tesla-pet.service.template" "$SCRIPT_DIR/turnserver.conf.template" "$SCRIPT_DIR/nginx/pet-ws.conf"
if [ -L "$SITE_DIR/public/.well-known" ]; then
  chown -h www:www "$SITE_DIR/public/.well-known"
fi

if [ ! -d "$APP_DIR/node_modules/ws" ]; then
  echo "警告: $APP_DIR/node_modules/ws 不存在，请执行: cd $APP_DIR && npm ci --omit=dev" >&2
fi

install -d -m 700 -o root -g root "$EXT_DIR"
install -m 600 -o root -g root "$SCRIPT_DIR/nginx/pet-ws.conf" "$EXT_DIR/pet-ws.conf"

TURN_SECRET="$(grep -E '^TURN_SECRET=' "$APP_DIR/.env" | cut -d= -f2- || true)"
if command -v turnserver >/dev/null 2>&1; then
  if [ -n "$TURN_SECRET" ]; then
    sed \
      -e "s|__TURN_SECRET__|$TURN_SECRET|g" \
      -e "s|__REALM__|$DOMAIN|g" \
      "$SCRIPT_DIR/turnserver.conf.template" > /etc/turnserver.conf
    chown root:turnserver /etc/turnserver.conf
    chmod 640 /etc/turnserver.conf
    systemctl enable coturn
    systemctl restart coturn
  else
    echo "警告: $APP_DIR/.env 缺少 TURN_SECRET，WebRTC 将只能使用 STUN/直连" >&2
  fi
else
  echo "警告: 未安装 coturn，WebRTC 将只能使用 STUN/直连" >&2
  echo "      安装 TURN：apt-get install -y coturn，然后重新运行本脚本" >&2
fi

TMP_UNIT="$(mktemp)"
sed \
  -e "s|__APP_DIR__|$APP_DIR|g" \
  -e "s|__NODE_BIN__|$NODE_BIN|g" \
  "$SCRIPT_DIR/tesla-pet.service.template" > "$TMP_UNIT"
install -m 644 -o root -g root "$TMP_UNIT" /etc/systemd/system/tesla-pet.service
rm -f "$TMP_UNIT"

systemctl daemon-reload
systemctl enable tesla-pet
systemctl restart tesla-pet

if command -v nginx >/dev/null 2>&1; then
  nginx -t
  nginx -s reload
else
  echo "警告: 未找到 nginx 命令，请手动重载 Nginx" >&2
fi

if [ -f "$SITE_CONF" ] && ! grep -Fq "root $SITE_DIR/public;" "$SITE_CONF"; then
  echo "警告: 请把宝塔站点 $DOMAIN 的运行目录设置为 /public" >&2
  echo "      期望的 Nginx root 是 $SITE_DIR/public" >&2
fi

echo "WebRTC TURN 需要放行：TCP/UDP 3478，UDP 49160-49200" >&2
sleep 1
systemctl --no-pager --full status tesla-pet | sed -n '1,14p'
