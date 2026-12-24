/* 도로 혼잡도 (MapLibre) · 앱형 화면
   위: 상태 표시줄 / 아래: 상태 카드(시트) + 탭 4개(내 주변·사고·공사·저장·더보기) */
const RANK = { 101: '고속도로', 102: '도시고속도로', 103: '국도', 104: '시내 큰길', 105: '지방도', 106: '지방도', 107: '시·군도' };
const MOBILE = window.matchMedia('(max-width: 640px)').matches;
const TOUCH = window.matchMedia('(pointer: coarse)').matches;
const DETAIL_ZOOM = 11;
const MAX_TILES = MOBILE ? 30 : 64;
const LOCATE_ZOOM = 14.5;
const NEAR_M = 1000;
const REFRESH_MS = 5 * 60 * 1000;
const COLORS = { 원활: '#16a34a', 서행: '#eab308', 지체: '#f97316', 정체: '#dc2626' };
const ciColor = ['case', ['==', ['get', 'ci'], -1], '#9ca3af', ['step', ['get', 'ci'], COLORS.원활, 30, COLORS.서행, 50, COLORS.지체, 70, COLORS.정체]];
const ciHex = (ci) => (ci == null || ci < 0 ? '#9ca3af' : ci >= 70 ? COLORS.정체 : ci >= 50 ? COLORS.지체 : ci >= 30 ? COLORS.서행 : COLORS.원활);
const band = (ci) => (ci >= 70 ? '정체' : ci >= 50 ? '지체' : ci >= 30 ? '서행' : '원활');
const WORD = { 원활: '잘 뚫려요', 서행: '조금 느려요', 지체: '막혀요', 정체: '많이 막혀요' };
const fmtTime = (s) => (s && /^\d{12}/.test(s) ? `${s.slice(4, 6)}/${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}` : '-');
const fmtHM = (s) => (s && /^\d{12}/.test(s) ? `${s.slice(8, 10)}:${s.slice(10, 12)}` : '-');
const kstStamp = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace(/[-:T]/g, '');
// 오늘이면 "17:54", 아니면 "12/09 17:54"
const fmtWhen = (s) => (s && s.slice(0, 8) === kstStamp().slice(0, 8) ? fmtHM(s) : fmtTime(s));
const $ = (id) => document.getElementById(id);
// 외부 데이터(도로명, ID 등)는 모두 이스케이프해서 HTML에 넣음
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (v, d = '-') => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
const toRad = (d) => (d * Math.PI) / 180;
function distM(lng1, lat1, lng2, lat2) {
  const x = toRad(lng2 - lng1) * Math.cos(toRad((lat1 + lat2) / 2));
  const y = toRad(lat2 - lat1);
  return Math.hypot(x, y) * 6371000;
}
const fmtDist = (m) => (m < 100 ? '바로 앞' : m < 1000 ? `${Math.round(m / 10) * 10}m` : `${(m / 1000).toFixed(1)}km`);
const store = {
  get(k, d) {
    try {
      return JSON.parse(localStorage.getItem('tm.' + k)) ?? d;
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem('tm.' + k, JSON.stringify(v));
    } catch {}
  },
};
// 막힘 정도를 한마디로: share = (정체+지체) 구간 비율
// 기준(D9): 신호 대기로 생기는 짧은 구간 막힘을 감안해 15% / 30% / 50%
function verdict(share) {
  if (share < 0.15) return { word: '잘 뚫려요', color: COLORS.원활 };
  if (share < 0.3) return { word: '조금 막혀요', color: COLORS.서행 };
  if (share < 0.5) return { word: '막혀요', color: COLORS.지체 };
  return { word: '많이 막혀요', color: COLORS.정체 };
}
const bandBar = (bands, total) => Object.entries(COLORS).map(([k, c]) => `<div style="width:${(100 * (bands[k] || 0)) / (total || 1)}%;background:${c}"></div>`).join('');
const lineCoords = (g) => (g.type === 'MultiLineString' ? g.coordinates.flat() : g.coordinates);

const INITIAL_HASH = location.hash; // 지도가 주소를 바꾸기 전에 기억
const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/positron',
  center: [127.8, 36.4],
  zoom: 6.6,
  minZoom: 5,
  maxZoom: 18,
  hash: true,
  attributionControl: false,
  pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
  dragRotate: !MOBILE,
  pitchWithRotate: !MOBILE,
});
if (MOBILE) map.touchZoomRotate.disableRotation(); // 두 손가락 확대 중 지도가 돌아가지 않게
else map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: '교통: 국토교통부 ITS, 한국도로공사 · 사고·공사: 경찰청 UTIC' }), MOBILE ? 'top-right' : 'bottom-right');
map.once('load', () => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
map.on('error', (e) => (document.body.dataset.maperr = String(e.error?.message || e.message || '').slice(0, 200)));

/* ---------- 실시간 자료 ---------- */
let META = null;
let LIVE = null; // 현재 실시간 버전 경로 data/live/<버전>
let geoIndex = null;
const geoCache = new Map(); // 형상 타일 (변하지 않음)
const liveCache = new Map(); // 실시간 타일 (버전이 바뀌면 비움)
let detailGen = 0;

// current.json·events.json 만 매번 새로 확인하고, 형상·버전별 파일은 브라우저 캐시를 그대로 씀
async function getJson(url, fresh = false) {
  const r = await fetch(url, fresh ? { cache: 'no-cache' } : undefined);
  if (!r.ok) throw new Error(url + ' ' + r.status);
  return r.json();
}
async function ensureTile(k, base) {
  if (!geoCache.has(k)) geoCache.set(k, (await getJson(`data/geo/tiles/${k}.json`)).features);
  if (!liveCache.has(k)) liveCache.set(k, await getJson(`${base}/tiles/${k}.json`).catch(() => ({})));
}
function merge(features, live) {
  return features.map((f) => {
    const d = live[f.properties.i];
    return { type: 'Feature', geometry: f.geometry, properties: { ...f.properties, v: d ? d[0] : null, ci: d ? d[1] : -1, sus: d ? d[2] || 0 : 0, p85: d ? d[3] || 0 : 0 } };
  });
}
function widthExpr(base) {
  return ['interpolate', ['linear'], ['zoom'], 6, ['match', ['get', 'r'], '101', base * 1.6, '102', base * 1.4, '103', base, base * 0.6], 12, ['match', ['get', 'r'], '101', base * 4, '102', base * 3.5, '103', base * 3, '104', base * 2.6, base * 1.8], 16, ['match', ['get', 'r'], '101', base * 8, '102', base * 7, base * 5]];
}

let overviewGeo = null;
async function loadLive(force) {
  const cur = await getJson('data/live/current.json', true);
  const base = `data/live/${encodeURIComponent(cur.version)}`;
  if (!force && base === LIVE) return false;
  const [meta, ovLive] = await Promise.all([getJson(`${base}/meta.json`), getJson(`${base}/overview.json`)]);
  LIVE = base;
  META = meta;
  liveCache.clear();
  vdsLoaded = null;
  map.getSource('overview').setData({ type: 'FeatureCollection', features: merge(overviewGeo.features, ovLive) });
  renderNational(meta);
  await Promise.all([loadDetail(), loadVds()]);
  updateHero();
  if (tab === 'fav') renderFav();
  return true;
}

// 검지기 점은 줌 8.5 이상에서만 보이므로 그때 처음 받음 (첫 화면 데이터 절약)
let vdsLoaded = null;
async function loadVds() {
  if (!LIVE || vdsLoaded === LIVE || map.getZoom() < 8.4 || !LAYERS.vds) return;
  const base = LIVE;
  vdsLoaded = base;
  try {
    const vds = await getJson(`${base}/vds.json`);
    if (base === LIVE) map.getSource('vds').setData(vds);
  } catch (e) {
    vdsLoaded = null;
  }
}

async function loadDetail() {
  const gen = ++detailGen;
  const z = map.getZoom();
  $('zoomhint').style.display = z >= DETAIL_ZOOM ? 'none' : 'block';
  if (z < DETAIL_ZOOM || !geoIndex || !LIVE) return;
  const b = map.getBounds();
  const g = geoIndex.grid;
  const c = map.getCenter();
  const keys = [];
  // 링크는 중점 기준으로 한 타일에만 들어 있으므로 화면 밖 한 칸씩 여유를 두고 읽음
  for (let x = Math.floor(b.getWest() / g) - 1; x <= Math.floor(b.getEast() / g) + 1; x++)
    for (let y = Math.floor(b.getSouth() / g) - 1; y <= Math.floor(b.getNorth() / g) + 1; y++) if (geoIndex.tiles[`${x}_${y}`]) keys.push([`${x}_${y}`, Math.hypot((x + 0.5) * g - c.lng, (y + 0.5) * g - c.lat)]);
  const use = keys.sort((a, b2) => a[1] - b2[1]).slice(0, MAX_TILES).map((k) => k[0]);
  const base = LIVE;
  await Promise.all(use.map((k) => ensureTile(k, base)));
  if (gen !== detailGen || base !== LIVE) return; // 더 최근 요청이 있으면 버림
  const feats = use.flatMap((k) => merge(geoCache.get(k) || [], liveCache.get(k) || {}));
  map.getSource('detail').setData({ type: 'FeatureCollection', features: feats });
  document.body.dataset.detail = `${use.length} tiles / ${feats.length} links`;
}

// 한 지점 반경 r 안 도로 요약 (지도를 옮기지 않아도 계산: 저장한 곳에도 씀)
async function areaSummary(lng, lat, r = NEAR_M) {
  if (!geoIndex || !LIVE) return null;
  const g = geoIndex.grid;
  const base = LIVE;
  const pad = r + 1500; // 중점이 옆 타일에 있는 긴 구간까지
  const dLng = pad / (111320 * Math.cos(toRad(lat)));
  const dLat = pad / 110540;
  const keys = [];
  for (let x = Math.floor((lng - dLng) / g); x <= Math.floor((lng + dLng) / g); x++)
    for (let y = Math.floor((lat - dLat) / g); y <= Math.floor((lat + dLat) / g); y++) if (geoIndex.tiles[`${x}_${y}`]) keys.push(`${x}_${y}`);
  await Promise.all(keys.map((k) => ensureTile(k, base)));
  if (base !== LIVE) return null;
  const bands = { 원활: 0, 서행: 0, 지체: 0, 정체: 0 };
  const items = [];
  for (const k of keys) {
    const live = liveCache.get(k) || {};
    for (const f of geoCache.get(k) || []) {
      const d = live[f.properties.i];
      if (!d || d[1] < 0) continue;
      let best = Infinity;
      for (const [x, y] of lineCoords(f.geometry)) {
        const m = distM(lng, lat, x, y);
        if (m < best) best = m;
      }
      if (best > r) continue;
      bands[band(d[1])]++;
      items.push({ f, v: d[0], ci: d[1], d: best });
    }
  }
  const n = items.length;
  // 도로 이름별로 가장 막히는 구간 하나씩
  const byName = new Map();
  for (const it of items) {
    const nm = it.f.properties.n;
    if (!nm || it.ci < 30) continue;
    const prev = byName.get(nm);
    if (!prev || it.ci > prev.ci) byName.set(nm, it);
  }
  const top = [...byName.values()].sort((a, b) => b.ci - a.ci).slice(0, 6);
  return { n, bands, share: n ? (bands.정체 + bands.지체) / n : 0, top };
}

/* ---------- 사고·공사·통제 + 도로위험예보 (UTIC) ---------- */
const EVT_STYLE = {
  사고: ['💥', '#dc2626'],
  공사: ['🚧', '#ea580c'],
  통제: ['⛔', '#7c3aed'],
  행사: ['📢', '#2563eb'],
  기상: ['🌧️', '#0891b2'],
  재난: ['🆘', '#991b1b'],
  기타: ['❗', '#6b7280'],
};
const HAZ_STYLE = { 경미: '#0ea5e9', 주의: '#a855f7', 위험: '#be123c' };
const EVT_ORDER = { 재난: 0, 사고: 1, 통제: 2, 기상: 3, 행사: 4, 공사: 5, 기타: 6 };
let EVT = null;
let evtByLink = new Map();
const big = (i) => i.grade === 'A' || i.important;

// 이모지 배지 아이콘을 캔버스로 그려 지도에 등록 (글꼴 파일 없이 휴대폰에서도 보임)
function addBadge(name, emoji, ring, size = 64) {
  if (map.hasImage(name)) return;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.beginPath();
  g.arc(size / 2, size / 2, size / 2 - 3, 0, Math.PI * 2);
  g.fillStyle = '#fff';
  g.fill();
  g.lineWidth = 5;
  g.strokeStyle = ring;
  g.stroke();
  g.font = `${Math.round(size * 0.5)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(emoji, size / 2, size / 2 + size * 0.04);
  map.addImage(name, g.getImageData(0, 0, size, size), { pixelRatio: 2 });
}

async function loadEvents() {
  let e;
  try {
    e = await getJson('data/live/events.json', true);
  } catch {
    return; // 아직 없으면 레이어만 비워 둠
  }
  if (EVT && EVT.at === e.at) return;
  EVT = e;
  evtByLink = new Map();
  for (const i of e.incidents) if (i.link) evtByLink.set(i.link, [...(evtByLink.get(i.link) || []), i]);
  const now = kstStamp();
  const inc = e.incidents.map((i) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [i.x, i.y] },
    properties: { ...i, icon: `evt-${EVT_STYLE[i.type] ? i.type : '기타'}`, rank: (big(i) ? 0 : 10) + (EVT_ORDER[i.type] ?? 6), over: i.end && i.end < now ? 1 : 0 },
  }));
  const haz = e.hazards.map((h) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [h.x, h.y] }, properties: { ...h, risks: h.risks.join(', '), icon: `haz-${HAZ_STYLE[h.level] ? h.level : '주의'}` } }));
  map.getSource('inc')?.setData({ type: 'FeatureCollection', features: inc });
  map.getSource('haz')?.setData({ type: 'FeatureCollection', features: haz });
  renderEvents();
  updateHero();
  if (META) renderNational(META);
}
const evtLate = () => {
  if (!EVT) return false;
  const s = String(EVT.at);
  return Date.now() - Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10) - 9, +s.slice(10, 12)) > 90 * 60e3;
};

// "[공사] 영동대로 삼성역사거리 에서 코엑스 방향 ..." → 도로명 뒤 앞부분만
const shortTitle = (i, max = 40) => {
  const t = String(i.title || '').replace(/^\[[^\]]*\]\s*/, '');
  const s = t.replace(i.road || '\u0000', '').replace(/\s+에서\s+/, ' → ').replace(/\s+방향/, '').trim();
  return (s.length > max ? s.slice(0, max) + '…' : s) || i.sub || '';
};

/* ---------- 정보 카드 ---------- */
let popup = null;
function showInfo(html, ll) {
  if (!MOBILE) {
    const prev = popup;
    const pp = (popup = new maplibregl.Popup({ maxWidth: '320px' }).setLngLat(ll).setHTML(html));
    pp.on('close', () => popup === pp && map.getSource('sel')?.setData({ type: 'FeatureCollection', features: [] }));
    prev?.remove(); // 이전 말풍선을 닫아도 새 강조는 지우지 않음
    pp.addTo(map);
    return;
  }
  if (sheetOpen) setTab('near', false);
  $('info').querySelector('.content').innerHTML = html;
  $('info').hidden = false;
  $('info').scrollTop = 0;
  document.body.classList.add('info-open');
}
function hideInfo() {
  popup?.remove();
  map.getSource('sel')?.setData({ type: 'FeatureCollection', features: [] });
  $('info').hidden = true;
  document.body.classList.remove('info-open');
}
$('info').querySelector('.x').onclick = hideInfo;

function linkPopup(f, ll) {
  const p = f.properties;
  const has = num(p.ci, -1) >= 0;
  const col = ciHex(p.ci);
  const pct = has && p.m ? Math.max(4, Math.min(100, Math.round((100 * num(p.v, 0)) / p.m))) : 0;
  const evts = evtByLink.get(String(p.i)) || [];
  const basis = p.p85 ? '수집 이력으로 배운 평소 속도(이 길 + 같은 동네 같은 종류 도로)' : '제한속도 기반 임시 기준';
  const html = `<div class="pop">
  <div class="kicker">${esc(RANK[p.r] || '도로')} · ${num(p.l)}차로</div>
  <h3>${esc(p.n) || '이름 없는 길'}</h3>
  ${
    has
      ? `<div class="speed"><b style="color:${col}">${num(p.v)}</b><span class="muted">km/h</span><span class="tag" style="background:${col}">${WORD[band(p.ci)]}</span></div>
  <div class="speedbar"><div style="width:${pct}%;background:${col}"></div></div>
  <div class="small muted">제한속도 ${num(p.m)}km/h</div>`
      : '<div class="line muted">지금 이 길은 수집된 속도가 없어요</div>'
  }
  ${evts.map((i) => `<div class="evtbox">${(EVT_STYLE[i.type] || EVT_STYLE.기타)[0]} 이 길에 ${esc(i.type)}: ${esc(shortTitle(i, 60))}${i.lane ? ` (${esc(i.lane)})` : ''}</div>`).join('')}
  ${p.sus ? '<div class="note">고속도로인데 거의 멈춰 있어요. 공사 통제이거나 검지 오류일 수 있어요</div>' : ''}
  <details class="more"><summary>자세히</summary><table>
  <tr><td>혼잡지수</td><td>${has ? `${num(p.ci)} / 100` : '-'}</td></tr>
  <tr><td>구간 번호</td><td>${esc(p.i)}</td></tr>
  </table><div class="small muted">기준: ${basis}</div></details></div>`;
  map.getSource('sel')?.setData({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: f.geometry, properties: {} }] });
  showInfo(html, ll);
}

function incPopup(i, ll) {
  const [emoji, col] = EVT_STYLE[i.type] || EVT_STYLE.기타;
  const over = i.end && i.end < kstStamp();
  const facts = [i.lane && i.lane !== '차로' ? `🚗 ${i.lane}` : '', i.control ? `⛔ ${i.control}` : '', i.traffic ? `🐢 ${i.traffic}` : ''].filter(Boolean);
  const html = `<div class="pop">
  <div class="kicker">${emoji} <b style="color:${col}">${esc(i.type)}</b>${i.sub && i.sub !== i.type ? ' · ' + esc(i.sub) : ''} ${big(i) ? '<span class="evtTag" style="background:#dc2626">큰 영향</span>' : ''}</div>
  <h3>${esc(i.road || i.sub || i.type)}</h3>
  <div class="line">${esc(String(i.title).replace(/^\[[^\]]*\]\s*/, ''))}</div>
  ${facts.length ? `<div class="facts">${facts.map((x) => `<span>${esc(x)}</span>`).join('')}</div>` : ''}
  <div class="small">${fmtWhen(i.start)} 시작 · ${i.end ? `${fmtWhen(i.end)} 끝날 예정` : '끝나는 시각 모름'}${over ? ' <span class="warn">(예정 시각 지남)</span>' : ''}</div>
  <div class="small muted" style="margin-top:6px">${big(i) ? '전면 통제나 차로 절반 넘게 막힘 같은 큰 영향' : '차로 일부 통제 같은 작은 영향'} · ${i.upd ? `${fmtWhen(i.upd)} 갱신` : `${fmtHM(EVT?.at)} 수집`}</div></div>`;
  map.getSource('sel')?.setData({ type: 'FeatureCollection', features: [] });
  showInfo(html, ll);
}

function hazPopup(h, ll) {
  const rain = Number(h.rn1) === 0.5 ? '1mm 미만' : `${num(h.rn1)}mm`;
  const risks = Array.isArray(h.risks) ? h.risks.join(', ') : h.risks;
  const html = `<div class="pop">
  <div class="kicker">⚠️ 도로 위험 예보 · <b style="color:${HAZ_STYLE[h.level] || '#a855f7'}">${esc(h.level)}</b></div>
  <h3>${esc(risks)}</h3>
  <div class="facts"><span>🌧️ ${esc(h.wx || '-')} · 시간당 ${rain}</span><span>🌡️ ${num(h.th1)}℃</span></div>
  <div class="small">${esc(h.addr)}</div>
  <div class="small muted" style="margin-top:6px">날씨 예보와 사고가 잦은 곳을 합친 예보예요. 천천히 지나가세요</div></div>`;
  map.getSource('sel')?.setData({ type: 'FeatureCollection', features: [] });
  showInfo(html, ll);
}

function vdsPopup(f, ll) {
  const p = f.properties;
  let lanes = [];
  try {
    lanes = JSON.parse(p.lanes);
  } catch {}
  const cell = (l, x, unit = '') => (l.ok ? `${num(x)}${unit}` : '<span class="muted">-</span>');
  const rows = lanes.map((l) => `<tr><td>${num(l.lane)}차로</td><td>${cell(l, l.v)}</td><td>${cell(l, l.q)}</td><td>${cell(l, l.o, '%')}</td></tr>`).join('');
  const ok = num(p.validLanes, 0) > 0;
  const col = ciHex(p.ci);
  const html = `<div class="pop">
  <div class="kicker">차로별 검지기 · ${fmtWhen(p.at)}</div>
  <h3>${esc(p.name)}</h3>
  ${
    ok
      ? `<div class="speed"><b style="color:${col}">${num(p.v)}</b><span class="muted">km/h</span>${num(p.ci, -1) >= 0 ? `<span class="tag" style="background:${col}">${WORD[band(p.ci)]}</span>` : ''}</div>
  <div class="facts"><span>차로당 ${num(p.qPerLane)}대</span><span>점유율 ${num(p.occ)}%</span></div>
  <table style="margin-top:6px"><tr><th>차로</th><th>속도</th><th>대수</th><th>점유율</th></tr>${rows}</table>`
      : '<div class="note">이 검지기는 지금 모든 차로가 오류 값을 보내고 있어요</div>'
  }
  <div class="small muted" style="margin-top:6px">${esc(p.id)} · 정상 차로 ${num(p.validLanes)}/${num(p.vdsLanes)}</div></div>`;
  map.getSource('sel')?.setData({ type: 'FeatureCollection', features: [] });
  showInfo(html, ll);
}

/* ---------- 아래 시트와 탭 ---------- */
let tab = 'near';
let sheetOpen = !MOBILE;
function setSheet(open) {
  if (!MOBILE) open = true;
  sheetOpen = open;
  document.body.classList.toggle('sheet-open', open);
  if (open && MOBILE) hideInfo();
  $('sheet').scrollTop = 0;
}
function setTab(t, open = true) {
  if (MOBILE && !open) t = 'near'; // 접으면 늘 상태 카드만
  tab = t;
  document.querySelectorAll('.page').forEach((p) => (p.hidden = p.id !== 'page-' + t));
  document.querySelectorAll('#tabbar button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
  if (t === 'evt') renderEvents();
  if (t === 'fav') renderFav();
  if (t === 'more') renderInstall();
  setSheet(open);
}
$('tabbar').onclick = (e) => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  if (MOBILE && sheetOpen && tab === b.dataset.tab) setTab('near', false);
  else setTab(b.dataset.tab, true);
};
if (MOBILE) {
  const head = $('sheetHead');
  let y0 = null;
  head.addEventListener('pointerdown', (e) => (y0 = e.target.closest('button') ? null : e.clientY));
  head.addEventListener('pointerup', (e) => {
    if (y0 == null) return;
    const dy = e.clientY - y0;
    y0 = null;
    if (dy < -25) setTab(tab, true);
    else if (dy > 25) setTab('near', false);
    else sheetOpen ? setTab('near', false) : setTab(tab, true); // 탭하면 열고 닫기
  });
  head.addEventListener('pointercancel', () => (y0 = null));
  // 시트 높이를 CSS에 알려 버튼·안내가 시트 위에 오게 함
  new ResizeObserver(() => document.documentElement.style.setProperty('--sheet-h', $('sheet').getBoundingClientRect().height + 'px')).observe($('sheet'));
}
// 앱 바로가기(?tab=evt 등)로 열면 그 탭부터
const START_TAB = new URLSearchParams(location.search).get('tab');
if (['evt', 'fav', 'more'].includes(START_TAB)) setTab(START_TAB, true);
else setTab('near', !MOBILE);

// 지도에서 실제로 보이는 영역의 가운데로 옮기기 (아래 시트·왼쪽 카드 만큼 비켜서)
function viewOffset() {
  if (!MOBILE) return [192, 0];
  const el = document.body.classList.contains('info-open') ? $('info') : $('sheet');
  const r = el.getBoundingClientRect();
  const bottom = r.height ? r.top : innerHeight - 70;
  return [0, Math.round((64 + bottom) / 2 - innerHeight / 2)];
}
function goTo(lng, lat, zoom = 15) {
  map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), zoom), offset: viewOffset(), speed: 1.6 });
}

/* ---------- 상태 카드(맨 위)와 내 주변 ---------- */
let curFocus = null; // { lng, lat, label, me }
let heroGen = 0;
let heroTimer = 0;
let nearRows = [];
function pickFocus() {
  const c = map.getCenter();
  const z = map.getZoom();
  if (myPos && (z < DETAIL_ZOOM - 0.5 || distM(c.lng, c.lat, myPos.lng, myPos.lat) < 1500)) return { lng: myPos.lng, lat: myPos.lat, label: '내 주변', me: true };
  if (z >= DETAIL_ZOOM - 0.5) return { lng: c.lng, lat: c.lat, label: '지도 가운데', me: false };
  return null;
}
const scheduleHero = () => {
  clearTimeout(heroTimer);
  heroTimer = setTimeout(updateHero, 350);
};
function nearEvents(f) {
  if (!EVT || !f) return { inc: [], haz: [] };
  const within = (arr) => arr.map((o) => ({ o, d: distM(f.lng, f.lat, o.x, o.y) })).filter((x) => x.d <= NEAR_M).sort((a, b) => a.d - b.d);
  return { inc: within(EVT.incidents), haz: within(EVT.hazards) };
}
async function updateHero() {
  if (!META) return;
  const gen = ++heroGen;
  const f = pickFocus();
  curFocus = f;
  document.body.classList.toggle('focus-center', !!f && !f.me);
  if (!f) {
    renderHeroNational();
  } else {
    const s = await areaSummary(f.lng, f.lat);
    if (gen !== heroGen) return;
    renderHeroArea(f, s);
  }
  if (tab === 'evt') renderEvents();
  if (tab === 'fav') $('favWhere').textContent = whereText();
}
const timeTag = () => `${fmtWhen(META?.trafficAt)} 기준`;
function renderHeroNational() {
  const m = META;
  const total = m.links || 1;
  const v = verdict((m.bands.정체 + m.bands.지체) / total);
  $('hero').innerHTML = `<div class="hero-top"><span>전국 도로</span><span>${timeTag()}</span></div>
  <div class="hero-word"><i style="background:${v.color}"></i>${v.word}</div>
  <div class="bandbar">${bandBar(m.bands, total)}</div>
  <div class="hero-sub">약 ${Math.round(total / 10000)}만 구간 중 ${Math.round((100 * (m.bands.정체 + m.bands.지체)) / total)}%가 막혀요</div>
  <button class="btn-pri" data-act="locate">📍 내 주변 길 보기</button>`;
  nearRows = (m.top || []).slice(0, 8).map((t) => ({ top: t }));
  $('page-near').innerHTML = `<h2>많이 막히는 큰길</h2><ul class="list">${nearRows.map((r, k) => jamRow(r.top.name, r.top.ci, r.top.v, null, k)).join('') || '<li class="empty">크게 막히는 큰길이 없어요 👍</li>'}</ul>`;
}
const jamRow = (name, ci, v, d, k) =>
  `<li class="row" data-k="${k}"><span class="dot" style="background:${ciHex(ci)}"></span><div class="row-main"><b>${esc(name)}</b><span>${num(v)}km/h${d != null ? ' · ' + fmtDist(d) : ''}</span></div><span class="row-tag" style="background:${ciHex(ci)}">${band(ci)}</span></li>`;
const evtRow = (i, d, k) => {
  const [emo, col] = EVT_STYLE[i.type] || EVT_STYLE.기타;
  const meta = [i.lane && i.lane !== '차로' ? i.lane : '', i.start ? `${fmtWhen(i.start)} 시작` : '', d != null ? fmtDist(d) : ''].filter(Boolean).join(' · ');
  return `<li class="row" data-k="${k}"><span class="ico" style="background:${col}1f">${emo}</span><div class="row-main"><b>${esc(i.road || i.sub || i.type)}</b><span>${esc(shortTitle(i))}</span>${meta ? `<span>${esc(meta)}</span>` : ''}</div>${big(i) ? '<span class="row-tag" style="background:#dc2626">큰 영향</span>' : ''}</li>`;
};
const hazRow = (h, d, k) =>
  `<li class="row" data-k="${k}"><span class="ico" style="background:${HAZ_STYLE[h.level] || '#a855f7'}1f">⚠️</span><div class="row-main"><b>${esc(h.risks.join(', '))}</b><span>${esc(h.addr)}</span><span>${esc(h.wx || '')}${d != null ? ' · ' + fmtDist(d) : ''}</span></div></li>`;

function renderHeroArea(f, s) {
  const ev = nearEvents(f);
  const chips = [
    ev.inc.length ? `<button class="chip" data-act="evt">💥 사고·공사 ${ev.inc.length}건</button>` : '',
    ev.haz.length ? `<button class="chip" data-act="haz">⚠️ 위험 예보 ${ev.haz.length}곳</button>` : '',
    f.me ? '' : '<button class="chip" data-act="locate">📍 내 위치로</button>',
    '<button class="chip" data-act="save">☆ 이곳 저장</button>',
  ].join('');
  const head = `<div class="hero-top"><span>${f.me ? '📍 ' : ''}${f.label} 1km</span><span>${timeTag()}</span></div>`;
  if (!s || !s.n) {
    $('hero').innerHTML = `${head}<div class="hero-word"><i style="background:#d1d5db"></i>속도 자료가 없어요</div><div class="hero-sub">이 근처 도로는 지금 수집된 속도가 없어요</div><div class="chips">${chips}</div>`;
    $('page-near').innerHTML = '';
    nearRows = [];
    return;
  }
  const v = verdict(s.share);
  $('hero').innerHTML = `${head}<div class="hero-word"><i style="background:${v.color}"></i>${v.word}</div>
  <div class="bandbar">${bandBar(s.bands, s.n)}</div>
  <div class="hero-sub">도로 ${s.n.toLocaleString()}구간 중 ${Math.round(100 * s.share)}%가 막혀요</div>
  <div class="chips">${chips}</div>`;
  nearRows = [...s.top.map((t) => ({ jam: t })), ...ev.inc.slice(0, 5).map((x) => ({ inc: x.o, d: x.d }))];
  const jams = nearRows.filter((r) => r.jam);
  const incs = nearRows.filter((r) => r.inc);
  $('page-near').innerHTML = `<h2>막히는 길</h2><ul class="list">${jams.map((r) => jamRow(r.jam.f.properties.n, r.jam.ci, r.jam.v, r.jam.d, nearRows.indexOf(r))).join('') || '<li class="empty">이 근처는 막히는 길이 없어요 👍</li>'}</ul>
  ${incs.length ? `<h2>가까운 사고·공사</h2><ul class="list">${incs.map((r) => evtRow(r.inc, r.d, nearRows.indexOf(r))).join('')}</ul>` : ''}`;
}
$('hero').onclick = (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  e.stopPropagation();
  const act = b.dataset.act;
  if (act === 'locate') locate();
  else if (act === 'evt') {
    evtFilter = '전체';
    setTab('evt', true);
  } else if (act === 'haz') {
    evtFilter = '위험 예보';
    setTab('evt', true);
  } else if (act === 'save') {
    setTab('fav', true);
    if (!TOUCH) $('favName').focus();
  }
};
$('page-near').onclick = (e) => {
  const li = e.target.closest('li[data-k]');
  if (!li) return;
  const r = nearRows[+li.dataset.k];
  if (r.top) {
    setTab('near', false);
    return goTo(r.top.lon, r.top.lat, 14);
  }
  if (r.inc) return openIncident(r.inc);
  const c = lineCoords(r.jam.f.geometry);
  const mid = c[Math.floor(c.length / 2)];
  const props = { ...r.jam.f.properties, v: r.jam.v, ci: r.jam.ci };
  setTab('near', false);
  linkPopup({ geometry: r.jam.f.geometry, properties: props }, { lng: mid[0], lat: mid[1] });
  goTo(mid[0], mid[1], 15.5);
};
function openIncident(i) {
  setTab('near', false);
  incPopup(i, { lng: i.x, lat: i.y });
  goTo(i.x, i.y, 14.5);
}

/* ---------- 사고·공사 탭 ---------- */
let evtFilter = '전체';
const EVT_FILTERS = ['전체', '사고', '공사', '통제', '위험 예보'];
let evtRows = [];
function renderEvents() {
  if (!EVT) {
    $('evtList').innerHTML = '<li class="empty">사고·공사 정보를 불러오는 중이에요</li>';
    return;
  }
  $('evtHead').innerHTML = `사고·공사<span class="muted">${EVT.incidents.length}건 · ${fmtHM(EVT.at)} 기준${evtLate() ? ' · <b class="warn">늦어짐</b>' : ''}</span>`;
  $('evtFilters').innerHTML = EVT_FILTERS.map((k) => `<button class="chip${k === evtFilter ? ' on' : ''}" data-f="${k}">${k}</button>`).join('');
  const f = curFocus;
  const dist = (o) => (f ? distM(f.lng, f.lat, o.x, o.y) : null);
  if (evtFilter === '위험 예보') evtRows = EVT.hazards.map((h) => ({ h, d: dist(h) }));
  else evtRows = EVT.incidents.filter((i) => evtFilter === '전체' || i.type === evtFilter).map((i) => ({ i, d: dist(i) }));
  evtRows.sort((a, b) => (f ? a.d - b.d : a.i && b.i ? big(b.i) - big(a.i) || (EVT_ORDER[a.i.type] ?? 6) - (EVT_ORDER[b.i.type] ?? 6) || String(b.i.start).localeCompare(String(a.i.start)) : 0));
  evtRows = evtRows.slice(0, 60);
  $('evtList').innerHTML =
    evtRows.map((r, k) => (r.i ? evtRow(r.i, r.d, k) : hazRow(r.h, r.d, k))).join('') ||
    `<li class="empty">${evtFilter === '위험 예보' ? '지금은 도로 위험 예보가 없어요' : '지금 들어온 소식이 없어요'}</li>`;
}
$('evtFilters').onclick = (e) => {
  const b = e.target.closest('[data-f]');
  if (!b) return;
  evtFilter = b.dataset.f;
  renderEvents();
};
$('evtList').onclick = (e) => {
  const li = e.target.closest('li[data-k]');
  if (!li) return;
  const r = evtRows[+li.dataset.k];
  if (r.i) return openIncident(r.i);
  setTab('near', false);
  hazPopup(r.h, { lng: r.h.x, lat: r.h.y });
  goTo(r.h.x, r.h.y, 14);
};

/* ---------- 저장한 곳 ---------- */
const PLACE_ICON = { 집: '🏠', 회사: '🏢', 학교: '🏫' };
let places = store.get('places', []);
let favGen = 0;
const whereText = () => (curFocus?.me ? '📍 지금 내 위치를 저장해요' : '✛ 지금 지도 가운데를 저장해요');
function savePlace(name) {
  name = String(name || '').trim().slice(0, 12);
  if (!name) return toast('이름을 써 주세요');
  if (places.length >= 10) return toast('10곳까지 저장할 수 있어요. 안 쓰는 곳을 지워 주세요');
  const c = map.getCenter();
  const p = curFocus?.me ? curFocus : { lng: c.lng, lat: c.lat };
  const i = places.findIndex((x) => x.name === name);
  const item = { name, lng: Math.round(p.lng * 1e5) / 1e5, lat: Math.round(p.lat * 1e5) / 1e5 };
  if (i >= 0) places[i] = item;
  else places.push(item);
  store.set('places', places);
  $('favName').value = '';
  renderFav();
  toast(`'${name}'을(를) 저장했어요. 앱을 열 때마다 이곳 길 상황을 바로 보여 드려요`);
}
async function renderFav() {
  const gen = ++favGen;
  $('favWhere').textContent = whereText();
  const ul = $('favList');
  if (!places.length) {
    ul.innerHTML = '<li class="empty">집이나 회사를 저장해 두면 지도를 옮기지 않아도 그곳 길이 막히는지 바로 볼 수 있어요</li>';
    return;
  }
  ul.innerHTML = places
    .map((p, k) => `<li class="row" data-k="${k}"><span class="ico">${PLACE_ICON[p.name] || '📍'}</span><div class="row-main"><b>${esc(p.name)}</b><span id="favS${k}">확인하는 중</span></div><span class="row-tag" id="favT${k}" style="background:#d1d5db">…</span><button class="del" data-del="${k}" aria-label="${esc(p.name)} 지우기">×</button></li>`)
    .join('');
  for (let k = 0; k < places.length; k++) {
    const p = places[k];
    const s = await areaSummary(p.lng, p.lat);
    if (gen !== favGen) return;
    const sub = $('favS' + k);
    const tag = $('favT' + k);
    if (!s || !s.n) {
      sub.textContent = '근처에 수집된 속도가 없어요';
      tag.textContent = '-';
      continue;
    }
    const v = verdict(s.share);
    sub.textContent = `1km 안 ${s.n}구간 중 ${Math.round(100 * s.share)}% 막힘${s.top[0] ? ` · ${s.top[0].f.properties.n} ${num(s.top[0].v)}km/h` : ''}`;
    tag.textContent = v.word;
    tag.style.background = v.color;
  }
}
$('favList').onclick = (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    const p = places[+del.dataset.del];
    if (confirm(`'${p.name}'을(를) 지울까요?`)) {
      places.splice(+del.dataset.del, 1);
      store.set('places', places);
      renderFav();
    }
    return;
  }
  const li = e.target.closest('li[data-k]');
  if (!li) return;
  const p = places[+li.dataset.k];
  setTab('near', false);
  goTo(p.lng, p.lat, 14.5);
};
$('favPresets').onclick = (e) => {
  const b = e.target.closest('[data-name]');
  if (b) savePlace(b.dataset.name);
};
$('favSave').onclick = () => savePlace($('favName').value);
$('favName').onkeydown = (e) => e.key === 'Enter' && savePlace($('favName').value);

/* ---------- 더보기: 전국, 표시 설정, 앱 설치 ---------- */
let natTop = [];
function renderNational(m) {
  const total = m.links || 1;
  const v = verdict((m.bands.정체 + m.bands.지체) / total);
  $('natWord').innerHTML = `<i style="background:${v.color}"></i>${v.word}`;
  $('natBar').innerHTML = bandBar(m.bands, total);
  $('natText').textContent = `전국 ${total.toLocaleString()}개 구간 중 정체 ${((100 * m.bands.정체) / total).toFixed(1)}%, 지체 ${((100 * m.bands.지체) / total).toFixed(1)}% · ${timeTag()}`;
  natTop = (m.top || []).slice(0, 10);
  $('natTop').innerHTML = natTop.map((t, k) => jamRow(t.name, t.ci, t.v, null, k)).join('') || '<li class="empty">크게 막히는 큰길이 없어요 👍</li>';
  const st = (s, label, at) => `<div>${label}: ${fmtTime(at)}${s?.status === 'failed' ? ' <b class="warn">수집 실패</b>' : ''}${s?.stale ? ' <b class="warn">늦어짐</b>' : ''}</div>`;
  $('srcTimes').innerHTML = st(m.sources?.traffic, '도로 속도', m.trafficAt) + st(m.sources?.vds, '차로별 검지기', m.vdsAt) + st(m.sources?.ex, '고속도로(도로공사)', m.exAt) + (EVT ? `<div>사고·공사: ${fmtTime(EVT.at)}${evtLate() ? ' <b class="warn">늦어짐</b>' : ''}</div>` : '');
  $('rank').innerHTML = '<tr><th>도로 종류</th><th>구간</th><th>평균 지수</th><th>정체</th></tr>' + Object.entries(m.byRank).map(([r, s]) => `<tr><td>${esc(RANK[r] || r)}</td><td>${num(s.n).toLocaleString()}</td><td>${num(s.avgCi)}</td><td>${num(s.jamShare)}%</td></tr>`).join('');
  const learned = '수집 이력으로 배운 값(그 길에서 관측된 빠른 쪽 85% 속도, 이력이 적으면 같은 동네·같은 종류 도로 값과 섞음)';
  const guessTxt = '제한속도 기반 임시값(고속 1.0, 도시고속 0.95, 국도 0.85, 그 외 0.7배)';
  const lim0 = m.basis.limit || 0;
  const basisTxt = m.basis.p85 > 0 ? (lim0 > 0 ? `${m.basis.p85.toLocaleString()}개 구간은 ${learned}, 나머지 ${lim0.toLocaleString()}개 구간은 ${guessTxt}이에요.` : `모든 구간에 ${learned}을 써요.`) : `${guessTxt}이에요.`;
  $('basis').textContent = `혼잡지수 = 100 × (1 − 지금 속도 ÷ 막힘없을 때 속도). 막힘없을 때 속도는 ${basisTxt} 신호가 많은 시내 길은 신호 대기 때문에 조금 막혀 보일 수 있어요. 검지기 ${m.vds.detectors.toLocaleString()}곳 중 ${m.vds.noData.toLocaleString()}곳은 지금 오류 값만 보내요.`;
  if (!curFocus && map.loaded()) renderHeroNational();
}
$('natTop').onclick = (e) => {
  const li = e.target.closest('li[data-k]');
  if (!li) return;
  const t = natTop[+li.dataset.k];
  setTab('near', false);
  goTo(t.lon, t.lat, 14);
};

const LAYERS = Object.assign({ road: true, inc: true, haz: true, vds: false, major: false }, store.get('layers', {}));
function applyLayers() {
  const vis = (on) => (on ? 'visible' : 'none');
  ['overview', 'detail', 'sus'].forEach((l) => map.setLayoutProperty(l, 'visibility', vis(LAYERS.road)));
  map.setLayoutProperty('inc', 'visibility', vis(LAYERS.inc));
  map.setLayoutProperty('haz', 'visibility', vis(LAYERS.haz));
  map.setLayoutProperty('vds', 'visibility', vis(LAYERS.vds));
  map.setFilter('detail', LAYERS.major ? ['in', ['get', 'r'], ['literal', ['101', '102', '103']]] : null);
}
document.querySelectorAll('[data-layer]').forEach((el) => {
  el.checked = !!LAYERS[el.dataset.layer];
  el.onchange = () => {
    LAYERS[el.dataset.layer] = el.checked;
    store.set('layers', LAYERS);
    if (map.getLayer('inc')) applyLayers();
    if (el.dataset.layer === 'vds') loadVds();
  };
});

// 홈 화면에 앱으로 추가 (안드로이드 크롬은 바로 설치, 아이폰은 안내)
let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvt = e;
  renderInstall();
});
function renderInstall() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  $('install').innerHTML = standalone
    ? '✅ 지금 앱으로 쓰고 계세요'
    : installEvt
      ? '<button class="btn-pri" id="installBtn" style="margin-top:0">📲 홈 화면에 앱 추가</button>'
      : ios
        ? '사파리 아래쪽 <b>공유 버튼</b> → <b>홈 화면에 추가</b>를 누르면 앱처럼 전체 화면으로 열려요'
        : '브라우저 메뉴에서 <b>홈 화면에 추가</b>(또는 앱 설치)를 누르면 앱처럼 열려요';
  const b = $('installBtn');
  if (b)
    b.onclick = async () => {
      installEvt.prompt();
      await installEvt.userChoice.catch(() => null);
      installEvt = null;
      renderInstall();
    };
}
// 서비스 워커 등록은 index.html 앞쪽에서 (설치 검사기가 빨리 찾도록)

/* ---------- 내 위치 ---------- */
let myPos = null; // { lng, lat, acc }
let meMarker = null;
function circle(lng, lat, r, n = 48) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push([lng + (r * Math.cos(a)) / (111320 * Math.cos(toRad(lat))), lat + (r * Math.sin(a)) / 110540]);
  }
  return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [pts] }, properties: {} };
}
let toastTimer = 0;
function toast(msg, ms = 3500) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
const inKorea = (lng, lat) => lng > 124 && lng < 132 && lat > 33 && lat < 39.5;
function placeMe(p) {
  myPos = p;
  if (!meMarker) {
    const el = document.createElement('div');
    el.className = 'me';
    el.title = '내 위치';
    meMarker = new maplibregl.Marker({ element: el }).setLngLat([p.lng, p.lat]).addTo(map);
  } else meMarker.setLngLat([p.lng, p.lat]);
  map.getSource('me-acc')?.setData({ type: 'FeatureCollection', features: p.acc > 30 ? [circle(p.lng, p.lat, Math.min(p.acc, 5000))] : [] });
}
// 위치 정확도가 나쁘면(와이파이·IP 기반) 조금 덜 확대해서 오차 범위가 화면에 들어오게 함
const zoomFor = (acc) => (acc > 5000 ? 12 : acc > 1500 ? 13 : LOCATE_ZOOM);
function flyToMe(p) {
  const zoom = map.getZoom() < 10 ? zoomFor(p.acc) : Math.max(zoomFor(p.acc), Math.min(map.getZoom(), 16));
  map.flyTo({ center: [p.lng, p.lat], zoom, offset: viewOffset(), speed: 1.6 });
}
function locate({ silent = false } = {}) {
  const btn = $('locate');
  if (!('geolocation' in navigator)) return silent || toast('이 브라우저는 위치 기능을 지원하지 않아요');
  btn.classList.add('busy');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      btn.classList.remove('busy');
      const p = { lng: pos.coords.longitude, lat: pos.coords.latitude, acc: pos.coords.accuracy || 0 };
      if (!inKorea(p.lng, p.lat)) return silent || toast('지금 위치가 국내가 아니라서 보여 드릴 길 자료가 없어요');
      btn.classList.add('on');
      placeMe(p);
      hideInfo();
      if (MOBILE && sheetOpen) setTab('near', false);
      flyToMe(p);
      scheduleHero();
      if (p.acc > 1500) toast(`위치 오차가 약 ${(p.acc / 1000).toFixed(1)}km예요. GPS가 켜지면 더 정확해져요`);
    },
    (err) => {
      btn.classList.remove('busy');
      if (silent) return;
      const msg = { 1: '위치 권한이 꺼져 있어요. 설정에서 이 앱(사이트)의 위치를 허용해 주세요', 2: '지금 위치를 찾을 수 없어요. 잠시 뒤 다시 눌러 주세요', 3: '위치를 찾는 데 시간이 너무 걸려요. 다시 눌러 주세요' }[err.code];
      toast(msg || '위치를 가져오지 못했어요', 5000);
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
  );
}
$('locate').onclick = () => {
  if (myPos && !$('locate').classList.contains('busy')) flyToMe(myPos); // 찾은 위치로 먼저 이동하고 새 위치도 받음
  locate();
};
// 공유받은 주소(#줌/위도/경도)로 온 게 아니고, 위치 권한을 이미 허용했으면 바로 내 주변으로
async function autoLocate() {
  if (/^#\d/.test(INITIAL_HASH)) return;
  try {
    const st = await navigator.permissions?.query({ name: 'geolocation' });
    if (st?.state === 'granted') locate({ silent: true });
  } catch {}
}

/* ---------- 지도 준비 ---------- */
map.on('load', async () => {
  [geoIndex, overviewGeo] = await Promise.all([getJson('data/geo/index.json'), getJson('data/geo/overview.json')]);
  const empty = { type: 'FeatureCollection', features: [] };
  map.addSource('overview', { type: 'geojson', data: empty });
  map.addSource('detail', { type: 'geojson', data: empty });
  map.addSource('vds', { type: 'geojson', data: empty });
  map.addLayer({ id: 'overview', type: 'line', source: 'overview', maxzoom: DETAIL_ZOOM, layout: { 'line-cap': 'round', 'line-sort-key': ['get', 'ci'] }, paint: { 'line-color': ciColor, 'line-width': widthExpr(1), 'line-opacity': 0.9 } });
  map.addLayer({ id: 'detail', type: 'line', source: 'detail', minzoom: DETAIL_ZOOM, layout: { 'line-cap': 'round', 'line-sort-key': ['get', 'ci'] }, paint: { 'line-color': ciColor, 'line-width': widthExpr(1), 'line-opacity': 0.9 } });
  map.addLayer({ id: 'sus', type: 'line', source: 'detail', minzoom: DETAIL_ZOOM, filter: ['==', ['get', 'sus'], 1], paint: { 'line-color': '#111827', 'line-width': 2, 'line-dasharray': [1, 1.5] } });
  map.addLayer({ id: 'vds', type: 'circle', source: 'vds', minzoom: 8.5, paint: { 'circle-color': ciColor, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8.5, 2.5, 13, 6, 16, 9], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.2 } });
  // 선택한 도로를 굵은 테두리로 강조
  map.addSource('sel', { type: 'geojson', data: empty });
  map.addLayer({ id: 'sel', type: 'line', source: 'sel', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#1d4ed8', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 6, 16, 14], 'line-opacity': 0.35 } }, 'detail');
  map.addSource('me-acc', { type: 'geojson', data: empty });
  map.addLayer({ id: 'me-acc', type: 'fill', source: 'me-acc', paint: { 'fill-color': '#2563eb', 'fill-opacity': 0.08 } });
  map.addLayer({ id: 'me-acc-line', type: 'line', source: 'me-acc', paint: { 'line-color': '#2563eb', 'line-opacity': 0.35, 'line-width': 1 } });
  // 사고·공사 아이콘 (위험 예보는 많아서 작게, 줌 9부터)
  for (const [t, [emoji, ring]] of Object.entries(EVT_STYLE)) addBadge(`evt-${t}`, emoji, ring);
  for (const [lv, ring] of Object.entries(HAZ_STYLE)) addBadge(`haz-${lv}`, '⚠️', ring, 48);
  map.addSource('haz', { type: 'geojson', data: empty });
  map.addSource('inc', { type: 'geojson', data: empty });
  map.addLayer({ id: 'haz', type: 'symbol', source: 'haz', minzoom: 9, layout: { 'icon-image': ['get', 'icon'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.45, 12, 0.7, 16, 1], 'icon-allow-overlap': false } });
  map.addLayer({ id: 'inc', type: 'symbol', source: 'inc', layout: { 'icon-image': ['get', 'icon'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 6, 0.6, 12, 0.95, 16, 1.2], 'icon-allow-overlap': true, 'symbol-sort-key': ['get', 'rank'] }, paint: { 'icon-opacity': ['case', ['==', ['get', 'over'], 1], 0.55, 1] } });
  applyLayers();
  await loadLive(true);
  loadEvents();
  map.on('moveend', () => {
    loadDetail();
    loadVds();
    scheduleHero();
  });
  autoLocate();
  setInterval(() => {
    loadLive(false).catch((e) => (document.body.dataset.err = String(e)));
    loadEvents();
  }, REFRESH_MS);

  // 클릭 우선순위: 사고·위험 아이콘 > 검지기 점 > 도로 선 (손가락은 더 넓게)
  map.on('click', (e) => {
    const t = TOUCH ? 14 : 6;
    const box = [[e.point.x - t, e.point.y - t], [e.point.x + t, e.point.y + t]];
    const visible = (id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none';
    const ev = ['inc', 'haz'].filter(visible);
    const hit = ev.length ? map.queryRenderedFeatures(box, { layers: ev }) : [];
    if (hit.length) {
      const f = hit.find((x) => x.layer.id === 'inc') || hit[0];
      const ll = { lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] };
      const p = { ...f.properties };
      if (f.layer.id === 'haz') p.risks = String(p.risks).split(', ');
      return f.layer.id === 'inc' ? incPopup(p, ll) : hazPopup(p, ll);
    }
    const v = visible('vds') ? map.queryRenderedFeatures(box, { layers: ['vds'] }) : [];
    if (v.length) return vdsPopup(v[0], e.lngLat);
    const roads = ['detail', 'overview'].filter(visible);
    const r = roads.length ? map.queryRenderedFeatures(box, { layers: roads }) : [];
    if (r.length) return linkPopup(r[0], e.lngLat);
    hideInfo();
    if (MOBILE && sheetOpen) setTab('near', false); // 빈 곳을 누르면 시트를 접음
  });
  for (const id of ['overview', 'detail', 'vds', 'inc', 'haz']) {
    map.on('mouseenter', id, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', id, () => (map.getCanvas().style.cursor = ''));
  }
});
