#!/bin/bash
# 자동 갱신 1회 실행 (launchd가 매시 15분·45분에 부름)
#   매시 15분: (6시간마다 평소 속도 다시 배우기) + 소통·VDS 수집 + 돌발·위험예보 + 배포 (ITS 소통·VDS 각각 월 약 744건)
#   매시 45분: 돌발·위험예보만 새로 받아 배포 (ITS 호출 없음)
# 사용: bash scripts/auto-run.sh [full|events|--dry]
#   --dry : 돌발·위험예보만 받아 보고 배포하지 않음 (점검용)
set -uo pipefail
cd "$(dirname "$0")/.."
mkdir -p data/logs data/derived
LOG="data/logs/auto-$(date +%Y%m).log"
exec >>"$LOG" 2>&1

MODE="${1:-}"
if [ -z "$MODE" ]; then
  M=$((10#$(date +%M)))
  if [ "$M" -lt 30 ]; then MODE=full; else MODE=events; fi
fi
echo "===== $(date '+%Y-%m-%d %H:%M:%S') 시작 ($MODE)"

# 겹쳐 실행 방지 (40분 넘은 잠금은 이전 실행이 죽은 것으로 보고 지움)
LOCK=data/derived/auto.lock
if [ -d "$LOCK" ] && [ -n "$(find "$LOCK" -maxdepth 0 -mmin +40 2>/dev/null)" ]; then rmdir "$LOCK"; fi
if ! mkdir "$LOCK" 2>/dev/null; then echo "이전 실행이 아직 진행 중이라 건너뜀"; exit 0; fi
trap 'rmdir "$LOCK" 2>/dev/null' EXIT

T0=$(date +%s)
case "$MODE" in
  --dry) node scripts/utic-events.mjs ;;
  events) /usr/bin/caffeinate -i bash scripts/publish.sh --skip-collect ;;
  *)
    # 평소 속도(자유 속도) 다시 배우기: 6시간에 한 번, 최근 14일 수집 이력으로
    BL=data/derived/baseline.json
    if [ ! -f "$BL" ] || [ -n "$(find "$BL" -mmin +360 2>/dev/null)" ]; then
      node --max-old-space-size=4096 scripts/build-baseline.mjs || echo "평소 속도 다시 배우기 실패: 이전 값 유지"
    fi
    /usr/bin/caffeinate -i bash scripts/publish.sh ;;
esac
RC=$?
echo "===== 끝 (종료 코드 $RC, $(( $(date +%s) - T0 ))초)"
exit $RC
