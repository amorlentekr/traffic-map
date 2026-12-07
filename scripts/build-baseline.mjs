// 수집 이력(data/history/*/*.u8.gz)으로 링크별 '평소 자유 속도'(85퍼센타일)를 계산
//  → data/derived/baseline.json. collect.mjs 는 표본 24개 이상인 링크부터 이 값을 자유 속도로 사용
// 사용: node scripts/build-baseline.mjs [--days 14]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const daysArg = process.argv.indexOf('--days');
const DAYS = daysArg > 0 ? Number(process.argv[daysArg + 1]) : 14;
const order = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'derived', 'order.json'), 'utf8'));
const links = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'derived', 'links.json'), 'utf8'));
const hRoot = path.join(ROOT, 'data', 'history', order.hash);
if (!fs.existsSync(hRoot)) throw new Error('현재 도로 형상(' + order.hash + ')의 수집 이력이 없습니다. 먼저 npm run collect 를 여러 번 실행하세요');

const days = fs.readdirSync(hRoot).sort().slice(-DAYS);
const snaps = [];
for (const d of days)
  for (const f of fs.readdirSync(path.join(hRoot, d)).filter((x) => x.endsWith('.u8.gz'))) {
    const u8 = new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(hRoot, d, f))));
    if (u8.length === order.ids.length) snaps.push(u8);
    else console.warn(`건너뜀 ${d}/${f}: 링크 수 불일치`);
  }
console.log(`이력 ${snaps.length}개 (${days[0]} - ${days.at(-1)})`);

const out = {};
const buf = new Uint8Array(snaps.length);
for (let i = 0; i < order.ids.length; i++) {
  let n = 0;
  for (const s of snaps) if (s[i] > 0) buf[n++] = s[i];
  if (n < 6) continue;
  const vals = buf.subarray(0, n).slice().sort();
  let p85 = vals[Math.min(n - 1, Math.floor(n * 0.85))];
  const lim = links[order.ids[i]]?.[2] || 0;
  if (lim > 0) p85 = Math.min(p85, Math.round(lim * 1.2));
  out[order.ids[i]] = [Math.max(10, p85), n];
}
fs.writeFileSync(path.join(ROOT, 'data', 'derived', 'baseline.json'), JSON.stringify({ nodelink: order.nodelink, hash: order.hash, builtAt: new Date().toISOString(), snapshots: snaps.length, links: out }));
const ready = Object.values(out).filter((v) => v[1] >= 24).length;
console.log(`기준속도 계산: ${Object.keys(out).length}개 링크, 그중 표본 24개 이상(적용 대상) ${ready}개`);
