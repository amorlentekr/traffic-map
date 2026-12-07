// 표준노드링크 SHP → 웹 지도용 도로 형상
//  - web/data/geo/overview.json : 고속도로·도시고속·일반국도(전국 개요, 저배율)
//  - web/data/geo/tiles/{tx}_{ty}.json : 소통정보가 있는 모든 링크(0.1° 격자, 고배율)
//  - data/derived/links.json : 링크 속성(등급, 차로수, 제한속도, 길이, 타일, 중점)
// 사용: node scripts/build-geometry.mjs [소통정보 JSON 경로]
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { openDbf, readPolylines } from './lib/shp.mjs';
import { tmToWgs, simplify } from './lib/geo.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const dataDir = path.join(ROOT, 'data');
const nlDir = fs
  .readdirSync(dataDir)
  .filter((d) => d.startsWith('nodelink_'))
  .sort()
  .at(-1);
if (!nlDir) throw new Error('data/nodelink_* 폴더가 없습니다');
const SRC = path.join(dataDir, nlDir, 'extracted');
const trafficPath = process.argv[2] || path.join(dataDir, 'live', 'traffic_latest.json');
const fallbackPath = path.join(dataDir, 'probe', 'traffic_all.json');
const tp = fs.existsSync(trafficPath) ? trafficPath : fallbackPath;

console.log('노드링크:', nlDir, '/ 소통정보 커버리지:', path.relative(ROOT, tp));
const covered = new Set(JSON.parse(fs.readFileSync(tp, 'utf8')).body.items.map((x) => x.linkId));
// VDS가 붙은 링크도 포함
const vdsPath = path.join(dataDir, 'probe', 'vds.json');
if (fs.existsSync(vdsPath)) {
  for (const r of JSON.parse(fs.readFileSync(vdsPath, 'utf8')).body.items)
    for (const id of String(r.linkIds || '').split(',')) if (id) covered.add(id.trim());
}
console.log('대상 링크 수:', covered.size);

const OVERVIEW_RANKS = new Set(['101', '102', '103']);
const GRID = 0.1;
const outGeo = path.join(ROOT, 'web', 'data', 'geo');
const outTiles = path.join(outGeo, 'tiles');
fs.rmSync(outGeo, { recursive: true, force: true });
fs.mkdirSync(outTiles, { recursive: true });
fs.mkdirSync(path.join(dataDir, 'derived'), { recursive: true });

const dbf = openDbf(path.join(SRC, 'MOCT_LINK.dbf'));
const tiles = new Map();
const overview = [];
const links = {};
const r5 = (v) => Math.round(v * 1e5) / 1e5;
const r4 = (v) => Math.round(v * 1e4) / 1e4;

let i = 0;
let kept = 0;
for (const parts of readPolylines(path.join(SRC, 'MOCT_LINK.shp'))) {
  const id = dbf.get(i, 'LINK_ID');
  if (covered.has(id) && parts.length) {
    const rank = dbf.get(i, 'ROAD_RANK');
    const lanes = dbf.get(i, 'LANES') || 1;
    const maxSpd = dbf.get(i, 'MAX_SPD') || 0;
    const len = Math.round(dbf.get(i, 'LENGTH') || 0);
    const name = dbf.get(i, 'ROAD_NAME');
    const pts = parts.flat();
    const mid = tmToWgs(...pts[Math.floor(pts.length / 2)]);
    const fine = simplify(pts, 3).map((p) => tmToWgs(...p).map(r5));
    const tx = Math.floor(mid[0] / GRID);
    const ty = Math.floor(mid[1] / GRID);
    const key = `${tx}_${ty}`;
    const props = { i: id, r: rank, l: lanes, m: maxSpd, n: name };
    if (!tiles.has(key)) tiles.set(key, []);
    tiles.get(key).push({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: fine } });
    if (OVERVIEW_RANKS.has(rank)) {
      const coarse = simplify(pts, 40).map((p) => tmToWgs(...p).map(r4));
      overview.push({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coarse } });
    }
    links[id] = [rank, lanes, maxSpd, len, key, r5(mid[0]), r5(mid[1]), name];
    kept++;
  }
  i++;
}

let bytes = 0;
const index = {};
for (const [key, feats] of tiles) {
  const s = JSON.stringify({ type: 'FeatureCollection', features: feats });
  fs.writeFileSync(path.join(outTiles, `${key}.json`), s);
  bytes += s.length;
  index[key] = feats.length;
}
const ov = JSON.stringify({ type: 'FeatureCollection', features: overview });
fs.writeFileSync(path.join(outGeo, 'overview.json'), ov);
fs.writeFileSync(
  path.join(outGeo, 'index.json'),
  JSON.stringify({ grid: GRID, nodelink: nlDir, builtAt: new Date().toISOString(), tiles: index })
);
fs.writeFileSync(path.join(dataDir, 'derived', 'links.json'), JSON.stringify(links));
// 이력(Uint8) 정렬 기준. 형상을 다시 만들면 순서가 바뀌므로 nodelink 버전과 함께 저장
const ids = Object.keys(links);
const hash = crypto.createHash('sha1').update(ids.join(',')).digest('hex').slice(0, 10);
fs.writeFileSync(path.join(dataDir, 'derived', 'order.json'), JSON.stringify({ nodelink: nlDir, hash, ids }));
console.log(
  `완료: 링크 ${kept}개, 타일 ${tiles.size}개(${(bytes / 1e6).toFixed(1)}MB), 개요 ${overview.length}개(${(ov.length / 1e6).toFixed(1)}MB)`
);
