// UTIC 개방데이터 점검: 등록 IP 대역에서만 6종을 1회씩 호출해 저장
// 사용: npm run utic:check   (집 네트워크에서 실행)
import fs from 'node:fs/promises';
import path from 'node:path';

const ALLOWED = ['14.35.146.']; // UTIC 등록 대역 (C Class). 추가되면 여기에 넣기
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const env = Object.fromEntries((await fs.readFile(path.join(root, '.env'), 'utf8'))
  .split('\n').filter(l => /^[A-Z_]+=/.test(l)).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const KEY = env.UTIC_API_KEY;
if (!KEY) { console.error('UTIC_API_KEY 가 .env 에 없습니다'); process.exit(1); }
const mask = s => s.split(KEY).join('***');

const ip = (await (await fetch('https://api.ipify.org')).text()).trim();
const ok = ALLOWED.some(p => ip.startsWith(p));
console.log(`지금 공인 IP: ${ip} → ${ok ? '등록 대역 안 ✅' : '등록 대역 밖 ❌ (' + ALLOWED.map(p => p + '0/24').join(', ') + ')'}`);
if (!ok && !process.argv.includes('--force')) { console.log('집 네트워크에서 다시 실행하세요. 호출하지 않았습니다.'); process.exit(2); }

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36';
const targets = [
  ['소통정보', 'traffic', `http://www.utic.go.kr/etc/telMap.do?key=${KEY}`],
  ['돌발정보', 'incident', `http://www.utic.go.kr/guide/imsOpenData.do?key=${KEY}`],
  ['교통안전', 'safety', `http://www.utic.go.kr/guide/tsdmsOpenData.do?key=${KEY}`],
  ['CCTV', 'cctv', `http://www.utic.go.kr/guide/cctvOpenData.do?key=${KEY}`],
  ['도로위험예보', 'roadacc', `http://www.utic.go.kr/guide/getRoadAccJson.do?key=${KEY}`],
  ['신호개방', 'signal', `http://tsihub.utic.go.kr/tsi/api/PlanCrossRoadInfoService/getPlanCRRSInfo?serviceKey=${KEY}&type=json`],
];
const stamp = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace(/[-:T]/g, '');
const outDir = path.join(root, 'data', 'utic', stamp);
await fs.mkdir(outDir, { recursive: true });
for (const [name, file, url] of targets) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) });
    const body = await r.text();
    const ext = /^\s*[\[{]/.test(body) ? 'json' : /^\s*</.test(body) ? (/<html/i.test(body) ? 'html' : 'xml') : 'txt';
    await fs.writeFile(path.join(outDir, `${file}.${ext}`), body);
    const denied = /허용된 IP|UNREGISTERED_IP/.test(body);
    console.log(`${denied ? '❌' : '✅'} ${name}: HTTP ${r.status}, ${(body.length / 1024).toFixed(1)}KB, ${ext}${denied ? ' (IP 거부)' : ''} | ${mask(body.slice(0, 120)).replace(/\s+/g, ' ')}`);
  } catch (e) { console.log(`⚠️ ${name}: ${mask(String(e))}`); }
  await new Promise(r => setTimeout(r, 3000)); // UTIC 과접속 기준(초당 5회) 한참 아래로
}
console.log(`저장: ${path.relative(root, outDir)}/`);
