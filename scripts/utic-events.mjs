// UTIC 돌발정보 + 도로위험상황예보 → web/data/live/events.json
// 사용: npm run utic:events   (등록 IP 대역에서만 호출, 밖이면 이전 파일을 그대로 둠)
// 코드표: data/utic/ref/Incident_Code.xlsx, roadAcc_Code.xlsx (UTIC 개방데이터 레퍼런스)
import fs from 'node:fs/promises';
import path from 'node:path';

const ALLOWED = ['14.35.146.'];
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const env = Object.fromEntries((await fs.readFile(path.join(root, '.env'), 'utf8'))
  .split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const KEY = env.UTIC_API_KEY;
if (!KEY) { console.log('UTIC_API_KEY 없음: 돌발·위험예보 건너뜀'); process.exit(0); }
const mask = (s) => String(s).split(KEY).join('***');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36';
const kstNow = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace(/[-:T]/g, '');

const ip = (await (await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(15000) })).text()).trim();
if (!ALLOWED.some((p) => ip.startsWith(p))) { console.log(`돌발·위험예보: 등록 대역 밖 IP(${ip}), 호출 안 함. 이전 events.json 유지`); process.exit(0); }

async function get(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) });
  const body = await r.text();
  if (!r.ok || /허용된 IP|UNREGISTERED_IP/.test(body)) throw new Error(`HTTP ${r.status} ${body.slice(0, 80)}`);
  return body;
}

// ---------- 코드표 (UTIC 돌발정보 코드정의서 2026.12.09) ----------
const TYPE = { 1: '사고', 2: '공사', 3: '행사', 4: '기상', 5: '통제', 6: '재난', 9: '기타' };
const SUB = {
  1: { 1: '구조작업', 2: '사고로 차량 파손', 3: '전복', 4: '화재', 6: '기름 유출', 7: '차도 이탈', 8: '고장 차량', 9: '적재물 낙하', 10: '도로파손', 11: '보행자사고', 255: '교통사고' },
  2: { 1: '재포장', 2: '지하 시설 작업', 3: '고가 시설 작업', 4: '하수도·배수로 작업', 6: '유지보수', 7: '도로도색', 8: '가로수 벌목', 13: '노변 유지보수', 14: '배수구 청소', 15: '방책 유지보수', 18: '가로등 작업', 19: '표지판 작업', 20: '신호기 고장', 255: '도로공사' },
  3: { 1: '복합행사', 2: '축제', 3: '집회', 4: '스포츠 행사', 5: '국가 행사', 6: '문화 행사', 7: '훈련', 255: '행사' },
  4: { 1: '강풍', 2: '강우', 3: '강설', 4: '지진', 5: '안개', 102: '노면미끄러움', 107: '침수', 109: '결빙', 110: '우박', 115: '짙은안개', 255: '기상' },
  5: { 1: '재해', 10: '공사', 20: '행사', 30: '방재', 40: '노면요철', 50: '도로침수', 60: '도로결빙', 70: '방역', 80: '지반침하', 255: '기타' },
  6: { 255: '재난' },
  9: { 255: '기타돌발' },
};
const CONTROL = { 0: '', 1: '진행방향 통제', 2: '양방향 통제' };
const TRAFFIC = { A0501: '원활', A0502: '서행', A0503: '지체' };
// 도로위험상황예보 (roadAcc_Code.xlsx S_CD, PTY / 레퍼런스 페이지 등급표)
const SCD = { SF20202: '안전거리미확보', SF20204: '과속', SF20302: '급커브(굽은도로)', SF20304: '급경사(내리막)', SF20306: '미끄러운도로', SF20309: '침수', SF20310: '기상-비', SF20311: '기상-눈', SF20313: '기상-결빙' };
const PTY = { 0: '없음', 1: '비', 2: '비/눈', 3: '눈', 4: '소나기', 5: '빗방울', 6: '빗방울/눈날림', 7: '눈날림' };
const LEVEL = { A: '경미', B: '주의', C: '주의', D: '위험', E: '경미', F: '주의', G: '주의', H: '위험', I: '경미', J: '주의', K: '주의', L: '위험' };

const kdate = (s) => { // "2026년 11월 04일  17시 51분" → "202611041751"
  const m = /(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일\s*(\d{1,2})시\s*(\d{1,2})분/.exec(s || '');
  return m ? m[1] + [m[2], m[3], m[4], m[5]].map((x) => x.padStart(2, '0')).join('') : null;
};
const r6 = (v) => Math.round(Number(v) * 1e6) / 1e6;

const out = { at: kstNow(), source: '경찰청 도시교통정보센터(UTIC) 개방데이터', incidents: [], hazards: [], errors: [] };
const rawDir = path.join(root, 'data', 'utic', 'events');
await fs.mkdir(rawDir, { recursive: true });

// ---------- 돌발정보 ----------
try {
  const xml = await get(`http://www.utic.go.kr/guide/imsOpenData.do?key=${KEY}`);
  await fs.writeFile(path.join(rawDir, 'incident_latest.xml'), xml);
  const recs = [...xml.matchAll(/<record>([\s\S]*?)<\/record>/g)].map((m) => Object.fromEntries([...m[1].matchAll(/<(\w+)>([\s\S]*?)<\/\1>/g)].map((x) => [x[1], x[2].trim()])));
  for (const r of recs) {
    const x = r6(r.locationDataX), y = r6(r.locationDataY);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !x || !y) continue;
    const t = Number(r.incidenteTypeCd), s = Number(r.incidenteSubTypeCd);
    out.incidents.push({
      id: r.incidentId,
      type: TYPE[t] || '기타',
      sub: SUB[t]?.[s] || '',
      title: r.incidentTitle.replace(/\s+/g, ' ').trim(),
      road: r.roadName || '',
      lane: r.lane || '',
      control: CONTROL[r.controlType] || '',
      traffic: TRAFFIC[r.incidenteTrafficCd] || '',
      grade: r.incidenteGradeCd === 'A0401' ? 'A' : 'B',
      important: r.important === '01',
      start: kdate(r.startDate),
      end: kdate(r.endDate),
      upd: kdate(r.updateDate),
      link: /^\d{10}$/.test(r.linkId) ? r.linkId : null,
      x, y,
    });
  }
} catch (e) { out.errors.push('돌발: ' + mask(e.message)); }

await new Promise((r) => setTimeout(r, 3000)); // UTIC 과접속 기준 아래로

// ---------- 도로위험상황예보 (같은 지점의 여러 위험요소는 하나로 묶음) ----------
try {
  const body = await get(`http://www.utic.go.kr/guide/getRoadAccJson.do?key=${KEY}`);
  await fs.writeFile(path.join(rawDir, 'roadacc_latest.json'), body);
  const items = JSON.parse(body).items || [];
  const byPt = new Map();
  for (const r of items) {
    const x = r6(r.LOCATION_X), y = r6(r.LOCATION_Y);
    if (!x || !y) continue;
    const k = `${x.toFixed(4)},${y.toFixed(4)}`;
    const h = byPt.get(k) || { id: r.SAFEDATA_ID, grade: r.GRADE, risks: [], wx: PTY[r.PTY] || '', rn1: Number(r.RN1), th1: Number(r.TH1), addr: (r.ADDRESS_NEW || r.ADDRESS_JIBUN || '').trim(), link: r.LINK_ID || null, x, y };
    const name = SCD[r.S_CD] || r.S_CD;
    if (!h.risks.includes(name)) h.risks.push(name);
    if ((r.GRADE || '') > (h.grade || '')) h.grade = r.GRADE;
    byPt.set(k, h);
  }
  out.hazards = [...byPt.values()].map((h) => ({ ...h, level: LEVEL[h.grade] || '주의' }));
  out.hazardRows = items.length;
} catch (e) { out.errors.push('위험예보: ' + mask(e.message)); }

const dest = path.join(root, 'web', 'data', 'live', 'events.json');
if (!out.incidents.length && !out.hazards.length && out.errors.length) {
  console.log('돌발·위험예보 둘 다 실패, 이전 events.json 유지: ' + out.errors.join(' / '));
  process.exit(0);
}
await fs.writeFile(dest + '.tmp', JSON.stringify(out));
await fs.rename(dest + '.tmp', dest);
const cnt = (a, k) => Object.entries(a.reduce((m, o) => ((m[o[k]] = (m[o[k]] || 0) + 1), m), {})).map(([a, b]) => `${a} ${b}`).join(', ');
console.log(`돌발 ${out.incidents.length}건 (${cnt(out.incidents, 'type')}), 위험예보 ${out.hazards.length}곳/${out.hazardRows ?? 0}건 (${cnt(out.hazards, 'level')})${out.errors.length ? ' | 오류: ' + out.errors.join(' / ') : ''}`);
