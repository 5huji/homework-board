#!/usr/bin/env bash
# 一键部署 今日作业看板 到 OpenWrt 路由器（如京东云雅典娜 AX6600）
# 用法：bash deploy_openwrt.sh [路由器IP，默认 192.168.0.1] [SSH用户，默认 root]

set -euo pipefail

ROUTER_IP="${1:-192.168.0.1}"
ROUTER_USER="${2:-root}"
PORT="${3:-8765}"
REMOTE_DIR="/opt/homework-board"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo ">>> 目标路由器：${ROUTER_USER}@${ROUTER_IP}（端口 ${PORT}）"

# 1. 创建远程目录并上传核心文件
ssh "${ROUTER_USER}@${ROUTER_IP}" "mkdir -p ${REMOTE_DIR}"
scp "${SCRIPT_DIR}/index.html" "${SCRIPT_DIR}/manifest.json" "${SCRIPT_DIR}/server.py" \
  "${ROUTER_USER}@${ROUTER_IP}:${REMOTE_DIR}/"

# 2. 在路由器上检查 python3、配置 procd 开机自启并启动服务
ssh "${ROUTER_USER}@${ROUTER_IP}" "sh -s" <<EOF
set -e

if ! command -v python3 >/dev/null 2>&1; then
  echo ">>> 路由器未检测到 python3，正在通过 opkg 安装..."
  opkg update
  opkg install python3
fi

cat <<'INIT' > /etc/init.d/homework-board
#!/bin/sh /etc/rc.common

START=95
STOP=10
USE_PROCD=1

start_service() {
  procd_open_instance
  procd_set_param command /usr/bin/python3 -u ${REMOTE_DIR}/server.py ${PORT}
  procd_set_param respawn 3600 5 5
  procd_set_param stdout 1
  procd_set_param stderr 1
  procd_close_instance
}
INIT

chmod +x /etc/init.d/homework-board
/etc/init.d/homework-board enable
/etc/init.d/homework-board restart
sleep 2

echo ">>> 本机健康检查："
if command -v wget >/dev/null 2>&1; then
  wget -qO- "http://127.0.0.1:${PORT}/api/health" || true
elif command -v curl >/dev/null 2>&1; then
  curl -sS "http://127.0.0.1:${PORT}/api/health" || true
fi
echo ""
echo ">>> 部署完成！家里 Wi-Fi 下直接打开：http://${ROUTER_IP}:${PORT}"
EOF
