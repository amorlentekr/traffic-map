// 수집 이력(data/history/*/*.u8.gz)으로 '막힘없을 때 속도(자유 속도)'를 배움 → data/derived/baseline.json (v2)
//  1) 링크별: 지난 N일 동안 그 길에서 관측된 속도의 85퍼센타일 (표본 3개 이상)
//  2) 동네별: 같은 타일(0.1도, 약 10km) · 같은 도로 등급 전체 속도의 85퍼센타일 (표본 20개 이상)
//  collect.mjs 는 둘을 표본 수에 따라 섞어 씀: w = n/(n+4), 자유 속도 = w×링크 + (1-w)×동네
//  → 신호가 촘촘한 도심처럼 원래 느린 곳을 '막힘'으로 잘못 보지 않게 함
// 사용: node scripts/build-baseline.mjs [--days 14]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const daysArg = process.argv.indexOf('--days');
const DAYS = daysArg > 0 ? Number(process.argv[daysArg + 1]) : 14;
const MIN_LINK = 3;
const MIN_GROUP = 20;
const order = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'derived', 'order.json'), 'utf8'));
const links = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'derived', 'links.json'), 'utf8'));
const hRoot = path.join(ROOT, 'data', 'history', order.hash);
if (!fs.existsSync(hRoot)) throw new Error('현재 도로 형상(' + order.hash + ')의 수집 이력이 없습니다. 먼저 npm run collect 를 여러 번 실행하세요');

const days = fs.readdirSync(hRoot).filter((d) => /^\d{8}$/.test(d)).sort().slice(-DAYS);
const snaps = [];
const hours = new Set();
for (const d of days)
  for (const f of fs.readdirSync(path.join(hRoot, d)).filter((x) => x.endsWith('.u8.gz'))) {
    const u8 = new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(hRoot, d, f))));
    if (u8.length !== order.ids.length) {
      console.warn(`건너뜀 ${d}/${f}: 링크 수 불일치`);
      continue;
    }
    snaps.push(u8);
    hours.add(f.slice(0, 2));
  }
console.log(`이력 ${snaps.length}개 (${days[0]} - ${days.at(-1)}, 시간대 ${[...hours].sort().join(',')}시)`);

const N = order.ids.length;
const p85Of = (vals) => vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.85))];

// 동네(타일×등급)별 속도 분포: 0-255 히스토그램
const hist = new Map();
// 링크별 85퍼센타일
const out = {};
const buf = new Uint8Array(snaps.length);
for (let i = 0; i < N; i++) {
  const id = order.ids[i];
  const m = links[id];
  if (!m) continue;
  let n = 0;
  for (const s of snaps) if (s[i] > 0) buf[n++] = s[i];
  if (!n) continue;
  const key = `${m[4]}|${m[0]}`;
  let h = hist.get(key);
  if (!h) hist.set(key, (h = new Uint32Array(256)));
  for (let k = 0; k < n; k++) h[buf[k]]++;
  if (n < MIN_LINK) continue;
  const vals = buf.subarray(0, n).slice().sort();
  out[id] = [p85Of(vals), n];
}
const groups = {};
for (const [key, h] of hist) {
  let total = 0;
  for (const c of h) total += c;
  if (total < MIN_GROUP) continue;
  let acc = 0;
  const target = Math.floor(total * 0.85);
  for (let v = 0; v < 256; v++) {
    acc += h[v];
    if (acc > target) {
      groups[key] = v;
      break;
    }
  }
}
fs.writeFileSync(
  path.join(ROOT, 'data', 'derived', 'baseline.json'),
  JSON.stringify({ v: 2, nodelink: order.nodelink, hash: order.hash, builtAt: new Date().toISOString(), snapshots: snaps.length, days: days.length, hours: [...hours].sort(), links: out, groups })
);
console.log(`기준속도: 링크 ${Object.keys(out).length.toLocaleString()}개(표본 ${MIN_LINK}개 이상), 동네×등급 ${Object.keys(groups).length.toLocaleString()}개`);
