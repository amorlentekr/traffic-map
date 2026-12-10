#!/bin/bash
# 자동 갱신 켜기·끄기 (macOS launchd)
# 사용: bash scripts/auto-update.sh install | uninstall | status | run-now
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
LABEL="kr.amorlente.traffic-map"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

case "${1:-status}" in
  install)
    NODE="$(command -v node || true)"
    [ -z "$NODE" ] && [ -x "$HOME/.aside/runtime/bin/node" ] && NODE="$HOME/.aside/runtime/bin/node"
    [ -z "$NODE" ] && { echo "node 를 찾지 못했어요. node 를 설치한 뒤 다시 실행해 주세요."; exit 1; }
    NODE_DIR="$(dirname "$NODE")"
    mkdir -p "$HOME/Library/LaunchAgents" data/logs
    cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$ROOT/scripts/auto-run.sh</string></array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Minute</key><integer>15</integer></dict>
    <dict><key>Minute</key><integer>45</integer></dict>
  </array>
  <key>StandardOutPath</key><string>$ROOT/data/logs/launchd.out</string>
  <key>StandardErrorPath</key><string>$ROOT/data/logs/launchd.err</string>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
EOF
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "✅ 자동 갱신을 켰어요 (매시 15분 전체, 45분 돌발만)"
    echo "   node: $NODE"
    echo "   기록: $ROOT/data/logs/auto-$(date +%Y%m).log"
    ;;
  uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "⏹ 자동 갱신을 껐어요"
    ;;
  run-now)
    launchctl kickstart "$DOMAIN/$LABEL" && echo "지금 한 번 실행했어요. 기록: data/logs/auto-$(date +%Y%m).log"
    ;;
  status)
    if launchctl print "$DOMAIN/$LABEL" >/tmp/traffic-auto.txt 2>/dev/null; then
      echo "켜져 있어요"; grep -E "state =|last exit code|runs =" /tmp/traffic-auto.txt | sed 's/^\s*/   /'
    else
      echo "꺼져 있어요"
    fi
    L="data/logs/auto-$(date +%Y%m).log"
    [ -f "$L" ] && { echo "--- 최근 기록"; grep -E "=====|완료|돌발|오류|실패|건너뜀" "$L" | tail -8; }
    ;;
  *) echo "사용: bash scripts/auto-update.sh install | uninstall | status | run-now"; exit 1 ;;
esac
