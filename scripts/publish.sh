#!/bin/bash
# 실시간 수집 → Vercel 배포 (https://traffic-map-gold.vercel.app)
# 사용: bash scripts/publish.sh        (수집 후 배포)
#       bash scripts/publish.sh --skip-collect  (배포만)
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
if [ "${1:-}" != "--skip-collect" ]; then
  node --max-old-space-size=8192 scripts/collect.mjs
fi
# 돌발·위험예보 (UTIC, 등록 IP 대역에서만. 밖이면 이전 파일 유지)
node scripts/utic-events.mjs || echo "돌발·위험예보 갱신 실패: 이전 파일 유지"
cd web
npx -y vercel@latest deploy --prod --yes --scope amorlente --token "$VERCEL_TOKEN" 2>&1 | grep -E "Production|Error|error" | sed -E "s/$VERCEL_TOKEN/***/g" || true
echo "배포 완료: https://traffic-map-gold.vercel.app"
