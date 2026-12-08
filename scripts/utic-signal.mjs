// UTIC 신호개방(교차로 신호 계획) 전체 페이지를 천천히 나눠 받기
// 사용: npm run utic:signal   (집 네트워크, 백그라운드 실행 권장)
// - 등록 IP 대역 밖이면 시작하지 않고, 도중에 IP가 바뀌거나 거부되면 멈춤
// - 이미 받은 쪽은 건너뜀(이어받기), 3초 간격, 서버 오류 시 30초 쉬고 재시도
import fs from 'node:fs/promises';
import path from 'node:path';

const ALLOWED = ['14.35.146.'];
const ROWS = Number(process.argv.find(a => a.startsWith('--rows='))?.slice(7) || 1000);
const GAP = 3000;
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const env = Object.fromEntries((await fs.readFile(path.join(root, '.env'), 'utf8'))
  .split('\n').filter(l => /^[A-Z_]+=/.test(l)).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const KEY = env.UTIC_API_KEY;
if (!KEY) { console.error('UTIC_API_KEY 가 .env 에 없습니다'); process.exit(1); }
const mask = s => String(s).split(KEY).join('***');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36';

const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
const outDir = path.join(root, 'data', 'utic', 'signal', day);
await fs.mkdir(outDir, { recursive: true });
const statusFile = path.join(outDir, 'status.json');
const status = { started: now(), rows: ROWS, done: 0, totPage: null, totCount: null, state: 'running', note: '' };
const save = () => fs.writeFile(statusFile, JSON.stringify(status, null, 1));
const log = m => console.log(`[${now()}] ${m}`);

async function checkIp() {
  const ip = (await (await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(15000) })).text()).trim();
  return { ip, ok: ALLOWED.some(p => ip.startsWith(p)) };
}
async function getPage(no) {
  const url = `http://tsihub.utic.go.kr/tsi/api/PlanCrossRoadInfoService/getPlanCRRSInfo?serviceKey=${KEY}&type=json&pageNo=${no}&numOfRows=${ROWS}`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(90000) });
      const body = await r.text();
      if (/허용된 IP|UNREGISTERED_IP/.test(body)) return { denied: true };
      if (r.status >= 500) throw new Error(`HTTP ${r.status}`);
      const d = JSON.parse(body);
      if (!Array.isArray(d) || !d[0] || d[0].resultCode !== '0') throw new Error('응답 이상: ' + body.slice(0, 150));
      return { d };
    } catch (e) {
      log(`쪽 ${no} 실패(${attempt}/4): ${mask(e.message || e)}`);
      if (attempt < 4) await sleep(30000);
    }
  }
  return { fail: true };
}
async function done(state, note) { status.state = state; status.note = note; status.finished = now(); await save(); log(`${state}: ${note}`); process.exit(state === 'complete' ? 0 : 3); }

const first = await checkIp();
log(`공인 IP ${first.ip} → ${first.ok ? '등록 대역 안' : '등록 대역 밖'}`);
if (!first.ok) await done('stopped', `등록 대역 밖 IP(${first.ip}), 호출하지 않음`);

for (let no = 1; ; no++) {
  const f = path.join(outDir, `p${String(no).padStart(4, '0')}.json`);
  let d = null;
  try { d = JSON.parse(await fs.readFile(f, 'utf8')); } catch {}
  if (!d) {
    if (no % 50 === 0) { const c = await checkIp(); if (!c.ok) await done('stopped', `IP가 ${c.ip}로 바뀜, 쪽 ${no}에서 멈춤`); }
    const r = await getPage(no);
    if (r.denied) await done('stopped', `IP 거부, 쪽 ${no}에서 멈춤`);
    if (r.fail) await done('stopped', `쪽 ${no} 4번 실패로 멈춤(다시 실행하면 이어받기)`);
    d = r.d;
    await fs.writeFile(f, JSON.stringify(d));
    await sleep(GAP);
  }
  status.totPage = Number(d[0].totPage); status.totCount = Number(d[0].totCount); status.done = no;
  if (no % 10 === 0 || no === status.totPage) { await save(); log(`${no}/${status.totPage}쪽`); }
  if (no >= status.totPage) break;
}

// 합치기
const all = [];
for (let no = 1; no <= status.totPage; no++) {
  const d = JSON.parse(await fs.readFile(path.join(outDir, `p${String(no).padStart(4, '0')}.json`), 'utf8'));
  all.push(...d.slice(1));
}
await fs.writeFile(path.join(outDir, 'signal_all.json'), JSON.stringify(all));
await done('complete', `${all.length}건 / 표시 총계 ${status.totCount}건, ${status.totPage}쪽`);
