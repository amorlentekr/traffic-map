// 실시간 수집 + 혼잡지수 계산
//  ITS 소통정보(전국 링크 속도), ITS VDS(차선별 교통량·속도·점유율), 도로공사 실시간 구간 교통량
//  출력: web/data/live/<버전>/ + current.json(원자적 교체), data/history/<형상해시>/<일자>/<시분>.u8.gz
// 사용: node scripts/collect.mjs [--offline] [--force]
//  --offline : API를 부르지 않고 마지막 정상 수집본(data/live/*_latest.json)으로 다시 계산
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = new Set(process.argv.slice(2));
const OFFLINE = args.has('--offline');
const FORCE = args.has('--force');
const MONTHLY_GUARD = Number(process.env.ITS_MONTHLY_GUARD || 950); // ITS 운영키 월 1,000건 보호
const STALE_MIN = 30; // 이보다 오래된 자료는 '지연'으로 표시
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36';
const derived = path.join(ROOT, 'data', 'derived');
const rawDir = path.join(ROOT, 'data', 'live');
fs.mkdirSync(derived, { recursive: true });
fs.mkdirSync(rawDir, { recursive: true });

// ---------- 동시 실행 잠금 ----------
const lockPath = path.join(derived, 'collect.lock');
try {
  fs.writeFileSync(lockPath, String(process.pid), { flag: 'wx' });
} catch {
  const age = Date.now() - fs.statSync(lockPath).mtimeMs;
  if (age < 10 * 60 * 1000) {
    console.error('다른 수집이 실행 중이라 종료합니다');
    process.exit(2);
  }
  fs.writeFileSync(lockPath, String(process.pid));
}
process.on('exit', () => fs.rmSync(lockPath, { force: true }));

// ---------- .env ----------
const env = {};
for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2];
}
const SECRETS = Object.entries(env).filter(([k, v]) => /KEY/.test(k) && v).map(([, v]) => v);
const mask = (s) => SECRETS.reduce((t, k) => t.split(k).join('***').split(encodeURIComponent(k)).join('***'), String(s));

// ---------- 시간(KST) ----------
const kstMonth = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 7);
const parseKst = (s) => (s && /^\d{12}/.test(s) ? new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14) || '00'}+09:00`) : null);
const ageMin = (s) => {
  const d = parseKst(s);
  return d ? (Date.now() - d.getTime()) / 60000 : Infinity;
};

// ---------- 호출 수 (호출 전에 예약 기록) ----------
const callsPath = path.join(derived, 'calls.json');
const calls = fs.existsSync(callsPath) ? JSON.parse(fs.readFileSync(callsPath, 'utf8')) : {};
calls[kstMonth] ||= {};
function reserve(service) {
  const n = calls[kstMonth][service] || 0;
  if (n >= MONTHLY_GUARD && !FORCE) throw new Error(`${service}: 이번 달(KST) ${n}회 호출, 한도 보호로 건너뜀 (--force 로 무시)`);
  calls[kstMonth][service] = n + 1;
  fs.writeFileSync(callsPath, JSON.stringify(calls, null, 1));
}

async function fetchText(url, service) {
  reserve(service);
  const t = Date.now();
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(180000) });
  const text = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${mask(text.slice(0, 120))}`);
  console.log(`  ${service}: ${((Date.now() - t) / 1000).toFixed(1)}초, ${(text.length / 1e6).toFixed(1)}MB`);
  return text;
}

// 서비스별 응답 검증: 통과해야만 *_latest.json 을 갱신
const VALIDATE = {
  traffic: (j) => j?.header?.resultCode === 0 && Array.isArray(j?.body?.items) && j.body.items.length > 1000,
  vds: (j) => j?.header?.resultCode === 0 && Array.isArray(j?.body?.items) && j.body.items.length > 100,
  ex: (j) => String(j?.code) === 'SUCCESS' && Array.isArray(j?.list),
};
const loadLast = (name) => {
  const p = path.join(rawDir, `${name}_latest.json`);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
};

async function source(name, service, url) {
  if (OFFLINE) return { data: loadLast(name), status: 'offline' };
  try {
    const text = await fetchText(url, service);
    const j = JSON.parse(text);
    if (!VALIDATE[name](j)) throw new Error('응답 형식 이상: ' + mask(text.slice(0, 160)));
    fs.writeFileSync(path.join(rawDir, `${name}_latest.json.tmp`), text);
    fs.renameSync(path.join(rawDir, `${name}_latest.json.tmp`), path.join(rawDir, `${name}_latest.json`));
    return { data: j, status: 'ok' };
  } catch (e) {
    console.warn(`  ${service} 실패, 마지막 정상본 사용: ${mask(e.message)}`);
    return { data: loadLast(name), status: 'failed', error: mask(e.message).slice(0, 200) };
  }
}

// ---------- 1) 수집 ----------
console.log(OFFLINE ? '마지막 정상 수집본으로 계산 (--offline)' : 'API 호출 중...');
const its = 'https://openapi.its.go.kr:9443';
const k = encodeURIComponent(env.ITS_API_KEY || '');
const T = await source('traffic', 'its_traffic', `${its}/trafficInfo?apiKey=${k}&type=all&minX=124&maxX=132&minY=33&maxY=39&getType=json`);
const V = await source('vds', 'its_vds', `${its}/vdsInfo?apiKey=${k}&getType=json`);
const E = env.EX_API_KEY
  ? await source('ex', 'ex_realtime', `https://data.ex.co.kr/openapi/odtraffic/trafficAmountByRealtime?key=${encodeURIComponent(env.EX_API_KEY)}&type=json`)
  : { data: null, status: 'nokey' };
if (!T.data) throw new Error('소통정보가 없습니다 (정상 수집본도 없음)');

// ---------- 2) 혼잡지수 ----------
const links = JSON.parse(fs.readFileSync(path.join(derived, 'links.json'), 'utf8'));
const order = JSON.parse(fs.readFileSync(path.join(derived, 'order.json'), 'utf8'));
const baselinePath = path.join(derived, 'baseline.json');
let baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf8')) : null;
if (baseline && baseline.hash !== order.hash) {
  console.warn('  기준속도가 현재 도로 형상과 달라 사용하지 않음');
  baseline = null;
}
const DEFAULT_LIMIT = { 101: 100, 102: 80, 103: 70, 104: 60, 105: 60, 106: 60, 107: 50 };
// 임시 자유속도 계수: 신호 없는 고속·도시고속은 제한속도 그대로, 신호가 있는 도로는 신호 지체를 감안해 낮춤
const FREE_RATIO = { 101: 1.0, 102: 0.95, 103: 0.85 };
// 배운 자유 속도(baseline v2): 링크별 85퍼센타일과 동네(타일×등급) 85퍼센타일을 표본 수만큼 섞음
const W_K = 4;
function freeFlow(id, meta) {
  const rank = meta?.[0];
  const lim = meta?.[2] > 0 ? meta[2] : DEFAULT_LIMIT[rank] || 50;
  const guess = lim * (FREE_RATIO[rank] ?? 0.7);
  if (baseline?.v === 2) {
    const g = baseline.groups?.[`${meta[4]}|${rank}`];
    const b = baseline.links?.[id];
    if (g || b) {
      let vf = g ?? guess;
      if (b) {
        const w = b[1] / (b[1] + W_K);
        vf = w * b[0] + (1 - w) * vf;
      }
      return { vf: Math.max(10, Math.min(vf, lim * 1.2)), p85: 1 };
    }
  } else {
    const b = baseline?.links?.[id];
    if (b && b[1] >= 24 && b[0] > 0) return { vf: b[0], p85: 1 };
  }
  return { vf: guess, p85: 0 };
}
const ciOf = (v, vf) => (Number.isFinite(v) && vf > 0 ? Math.max(0, Math.min(100, Math.round(100 * (1 - v / vf)))) : null);

const live = new Map();
const overview = {};
const orderIdx = new Map(order.ids.map((id, i) => [id, i]));
const snap = new Uint8Array(order.ids.length);
let trafficAt = '';
const bands = { 원활: 0, 서행: 0, 지체: 0, 정체: 0 };
const byRank = {};
let basisP85 = 0;
let suspects = 0;
let zeroSpeed = 0;
const top = [];
for (const it of T.data.body.items) {
  const meta = links[it.linkId];
  if (!meta) continue;
  const v = Number(it.speed);
  // 속도 0은 '정지'인지 '자료 없음'인지 구분할 수 없어 결측으로 처리(건수는 meta 에 기록)
  if (!(v > 0)) {
    zeroSpeed++;
    continue;
  }
  if (it.createdDate > trafficAt) trafficAt = it.createdDate;
  const { vf, p85 } = freeFlow(it.linkId, meta);
  const ci = ciOf(v, vf);
  if (ci == null) continue;
  basisP85 += p85;
  // 신호 없는 고속·도시고속에서 2km/h 이하는 공사 통제나 검지 오류일 가능성이 커서 '검증 필요'
  const suspect = (meta[0] === '101' || meta[0] === '102') && v <= 2 ? 1 : 0;
  suspects += suspect;
  const rec = [v, ci, suspect, p85];
  if (!live.has(meta[4])) live.set(meta[4], {});
  live.get(meta[4])[it.linkId] = rec;
  if (['101', '102', '103'].includes(meta[0])) overview[it.linkId] = rec;
  snap[orderIdx.get(it.linkId)] = Math.min(255, Math.round(v));
  bands[ci >= 70 ? '정체' : ci >= 50 ? '지체' : ci >= 30 ? '서행' : '원활']++;
  const rb = (byRank[meta[0]] ||= { n: 0, ciSum: 0, jam: 0 });
  rb.n++;
  rb.ciSum += ci;
  if (ci >= 70) rb.jam++;
  if (!suspect && ['101', '102', '103'].includes(meta[0]) && meta[3] >= 300 && ci >= 50)
    top.push({ id: it.linkId, name: meta[7], rank: meta[0], v, ci, len: meta[3], lon: meta[5], lat: meta[6] });
}

// ---------- 3) VDS 차선별 ----------
const exByVds = {};
for (const r of E.data?.list || []) if (Number(r.grade) > 0 && Number(r.speed) >= 0 && ageMin(`${r.stdDate}${r.stdHour}`) <= STALE_MIN) exByVds[r.vdsId] = r;
const vdsRows = (V.data?.body?.items || []).filter((r) => r.colctedDate);
// 현재 시각(KST) 기준 30분 이내 + 검지기·차로별 가장 최근 행만
const latestRow = new Map();
for (const r of vdsRows) {
  const a = ageMin(r.colctedDate);
  if (a > STALE_MIN || a < -5) continue;
  const key = `${r.vdsId}|${r.laneNo}`;
  if (!latestRow.has(key) || r.colctedDate > latestRow.get(key).colctedDate) latestRow.set(key, r);
}
const groups = new Map();
for (const r of latestRow.values()) {
  if (!groups.has(r.vdsId)) groups.set(r.vdsId, { id: r.vdsId, linkIds: r.linkIds, at: r.colctedDate, lanes: [] });
  const g = groups.get(r.vdsId);
  if (r.colctedDate > g.at) g.at = r.colctedDate;
  g.lanes.push({ lane: Number(r.laneNo), v: Number(r.speed), q: Number(r.volume), o: Number(r.occupancy) });
}
let vdsAt = '';
const vdsFeatures = [];
for (const g of groups.values()) {
  const ids = String(g.linkIds || '').split(',').map((s) => s.trim()).filter(Boolean);
  const lid = ids.find((id) => links[id]);
  if (!lid) continue;
  const meta = links[lid];
  if (g.at > vdsAt) vdsAt = g.at;
  g.lanes.sort((a, b) => a.lane - b.lane);
  // 음수(-1)·비정상 값은 검지 오류 코드라 결측
  for (const l of g.lanes) l.ok = [l.v, l.q, l.o].every((x) => Number.isFinite(x) && x >= 0);
  const ok = g.lanes.filter((l) => l.ok);
  let vAvg = null;
  let q = null;
  let occ = null;
  let ci = null;
  if (ok.length) {
    q = ok.reduce((s, l) => s + l.q, 0);
    vAvg = q > 0 ? ok.reduce((s, l) => s + l.v * l.q, 0) / q : ok.reduce((s, l) => s + l.v, 0) / ok.length;
    occ = ok.reduce((s, l) => s + l.o, 0) / ok.length;
    // 차량 0대에 속도 0이면 '정지'가 아니라 '통과 차량 없음'
    if (!(q === 0 && vAvg === 0)) ci = ciOf(vAvg, freeFlow(lid, meta).vf);
  }
  const exr = exByVds[g.id];
  vdsFeatures.push({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [meta[5], meta[6]] },
    properties: {
      id: g.id,
      link: lid,
      name: meta[7],
      roadLanes: meta[1],
      vdsLanes: g.lanes.length,
      validLanes: ok.length,
      at: g.at,
      v: vAvg == null ? null : Math.round(vAvg * 10) / 10,
      q,
      qPerLane: q == null ? null : Math.round((q / ok.length) * 10) / 10,
      occ: occ == null ? null : Math.round(occ * 100) / 100,
      ci: ci ?? -1,
      lanes: JSON.stringify(g.lanes),
      exGrade: exr ? Number(exr.grade) : null,
      exZone: exr?.conzoneName || null,
      exSpeed: exr ? Number(exr.speed) : null,
    },
  });
}

// ---------- 4) 원자적 게시: 새 버전 폴더를 다 쓴 뒤 current.json 만 교체 ----------
const liveRoot = path.join(ROOT, 'web', 'data', 'live');
const version = `${trafficAt || 'na'}-${Date.now().toString(36)}`;
const vDir = path.join(liveRoot, version);
fs.mkdirSync(path.join(vDir, 'tiles'), { recursive: true });
for (const [key, obj] of live) fs.writeFileSync(path.join(vDir, 'tiles', `${key}.json`), JSON.stringify(obj));
fs.writeFileSync(path.join(vDir, 'overview.json'), JSON.stringify(overview));
fs.writeFileSync(path.join(vDir, 'vds.json'), JSON.stringify({ type: 'FeatureCollection', features: vdsFeatures }));
top.sort((a, b) => b.ci * Math.log(b.len) - a.ci * Math.log(a.len));
const total = Object.values(bands).reduce((a, b) => a + b, 0);
const exAt = E.data?.list?.[0] ? `${E.data.list[0].stdDate}${E.data.list[0].stdHour}` : null;
const status = (S, at) => ({ status: S.status, at, stale: ageMin(at) > STALE_MIN, ...(S.error ? { error: S.error } : {}) });
const meta = {
  version,
  fetchedAt: new Date().toISOString(),
  offline: OFFLINE,
  sources: { traffic: status(T, trafficAt), vds: status(V, vdsAt), ex: status(E, exAt) },
  trafficAt,
  vdsAt,
  exAt,
  links: total,
  bands,
  byRank: Object.fromEntries(Object.entries(byRank).map(([r, s]) => [r, { n: s.n, avgCi: Math.round(s.ciSum / s.n), jamShare: Math.round((1000 * s.jam) / s.n) / 10 }])),
  basis: { p85: basisP85, limit: total - basisP85 },
  suspects,
  zeroSpeed,
  vds: { detectors: vdsFeatures.length, noData: vdsFeatures.filter((f) => f.properties.validLanes === 0).length, rowsDropped: vdsRows.length - latestRow.size },
  top: top.slice(0, 30),
};
fs.writeFileSync(path.join(vDir, 'meta.json'), JSON.stringify(meta));
fs.writeFileSync(path.join(liveRoot, 'current.json.tmp'), JSON.stringify({ version, trafficAt }));
fs.renameSync(path.join(liveRoot, 'current.json.tmp'), path.join(liveRoot, 'current.json'));
// 이전 버전은 최근 3개만 남김 (열려 있는 화면이 이전 버전을 읽는 중일 수 있어 즉시 지우지 않음)
const versions = fs
  .readdirSync(liveRoot)
  .filter((d) => fs.statSync(path.join(liveRoot, d)).isDirectory())
  .sort();
for (const d of versions.slice(0, -3)) fs.rmSync(path.join(liveRoot, d), { recursive: true, force: true });

// ---------- 5) 기준속도 학습용 이력 (형상 해시별 폴더, 정상 실수집만) ----------
if (!OFFLINE && T.status === 'ok' && trafficAt) {
  const hDir = path.join(ROOT, 'data', 'history', order.hash, trafficAt.slice(0, 8));
  fs.mkdirSync(hDir, { recursive: true });
  fs.writeFileSync(path.join(hDir, `${trafficAt.slice(8, 12)}.u8.gz`), zlib.gzipSync(snap));
}

console.log(`완료(${version}): 소통 ${trafficAt} 링크 ${total}개 | 원활 ${bands.원활} 서행 ${bands.서행} 지체 ${bands.지체} 정체 ${bands.정체} | VDS ${vdsFeatures.length}곳(자료 없음 ${meta.vds.noData})`);
console.log(
  '상태:',
  JSON.stringify(Object.fromEntries(Object.entries(meta.sources).map(([k2, s]) => [k2, s.status + (s.stale ? '(지연)' : '')]))),
  '| 이번 달 호출:',
  JSON.stringify(calls[kstMonth])
);
