/* 전국 도로 혼잡도 지도 (MapLibre) */
const RANK = { 101: '고속국도', 102: '도시고속도로', 103: '일반국도', 104: '특별·광역시도', 105: '국가지원지방도', 106: '지방도', 107: '시·군도' };
const MOBILE = window.matchMedia('(max-width: 640px)').matches;
const TOUCH = window.matchMedia('(pointer: coarse)').matches;
const DETAIL_ZOOM = 11;
const MAX_TILES = MOBILE ? 30 : 64; // 휴대폰은 한 번에 읽는 시내 타일 수를 줄임
const LOCATE_ZOOM = 14.5; // 내 위치: 반경 1-2km 도로가 한눈에 보이는 정도
const NEAR_M = 1000;
const REFRESH_MS = 5 * 60 * 1000;
const ciColor = ['case', ['==', ['get', 'ci'], -1], '#9ca3af', ['step', ['get', 'ci'], '#16a34a', 30, '#eab308', 50, '#f97316', 70, '#dc2626']];
const ciHex = (ci) => (ci == null || ci < 0 ? '#9ca3af' : ci >= 70 ? '#dc2626' : ci >= 50 ? '#f97316' : ci >= 30 ? '#eab308' : '#16a34a');
const band = (ci) => (ci >= 70 ? '정체' : ci >= 50 ? '지체' : ci >= 30 ? '서행' : '원활');
const fmtTime = (s) => (s && /^\d{12}/.test(s) ? `${s.slice(4, 6)}/${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}` : '-');
const $ = (id) => document.getElementById(id);
// 외부 데이터(도로명, ID 등)는 모두 이스케이프해서 HTML에 넣음
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (v, d = '-') => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
const ciBadge = (ci) => (num(ci, -1) >= 0 ? `<span class="ci" style="background:${ciHex(ci)}">${num(ci)}</span> ${band(ci)}` : '자료 없음');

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
else map.addControl(new maplibregl.NavigationControl(), 'top-right');
map.addControl(new maplibregl.AttributionControl({ compact: MOBILE, customAttribution: '교통: 국토교통부 ITS, 한국도로공사' }), MOBILE ? 'top-right' : 'bottom-right');
// 휴대폰에서는 출처 표시를 ⓘ 아이콘으로 접어 둠 (누르면 펼쳐짐)
if (MOBILE) map.once('load', () => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
map.on('error', (e) => (document.body.dataset.maperr = String(e.error?.message || e.message || '').slice(0, 200)));

let META = null;
let LIVE = null; // 현재 실시간 버전 경로 data/live/<버전>
let geoIndex = null;
const geoCache = new Map(); // 형상 타일 (변하지 않음)
const liveCache = new Map(); // 실시간 타일 (버전이 바뀌면 비움)
let detailGen = 0;

// current.json 만 매번 새로 확인하고, 형상·버전별 파일은 브라우저 캐시를 그대로 씀
async function getJson(url, fresh = false) {
  const r = await fetch(url, fresh ? { cache: 'no-cache' } : undefined);
  if (!r.ok) throw new Error(url + ' ' + r.status);
  return r.json();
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
  renderPanel(meta);
  map.getSource('overview').setData({ type: 'FeatureCollection', features: merge(overviewGeo.features, ovLive) });
  await Promise.all([loadDetail(), loadVds()]);
  return true;
}

// VDS 점은 줌 8.5 이상에서만 보이므로 그때 처음 받음 (첫 화면 데이터 절약)
let vdsLoaded = null;
async function loadVds() {
  if (!LIVE || vdsLoaded === LIVE || map.getZoom() < 8.4 || !$('lyrVds').checked) return;
  const base = LIVE;
  vdsLoaded = base;
  try {
    const vds = await getJson(`${base}/vds.json`);
    if (base === LIVE) map.getSource('vds').setData(vds);
  } catch (e) {
    vdsLoaded = null;
  }
}

map.on('load', async () => {
  [geoIndex, overviewGeo] = await Promise.all([getJson('data/geo/index.json'), getJson('data/geo/overview.json')]);
  const empty = { type: 'FeatureCollection', features: [] };
  map.addSource('overview', { type: 'geojson', data: empty });
  map.addSource('detail', { type: 'geojson', data: empty });
  map.addSource('vds', { type: 'geojson', data: empty });
  map.addLayer({ id: 'overview', type: 'line', source: 'overview', maxzoom: DETAIL_ZOOM, layout: { 'line-cap': 'round', 'line-sort-key': ['get', 'ci'] }, paint: { 'line-color': ciColor, 'line-width': widthExpr(1), 'line-opacity': 0.9 } });
  map.addLayer({ id: 'detail', type: 'line', source: 'detail', minzoom: DETAIL_ZOOM, layout: { 'line-cap': 'round', 'line-sort-key': ['get', 'ci'] }, paint: { 'line-color': ciColor, 'line-width': widthExpr(1), 'line-opacity': 0.9 } });
  map.addLayer({ id: 'sus', type: 'line', source: 'detail', minzoom: DETAIL_ZOOM, filter: ['==', ['get', 'sus'], 1], paint: { 'line-color': '#111827', 'line-width': 2, 'line-dasharray': [1, 1.5] } });
  map.addLayer({
    id: 'vds', type: 'circle', source: 'vds', minzoom: 8.5,
    paint: { 'circle-color': ciColor, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8.5, 2.5, 13, 6, 16, 9], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.2 },
  });
  // 선택한 도로를 굵은 테두리로 강조
  map.addSource('sel', { type: 'geojson', data: empty });
  map.addLayer({ id: 'sel', type: 'line', source: 'sel', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#1d4ed8', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 6, 16, 14], 'line-opacity': 0.35 } }, 'detail');
  map.addSource('me-acc', { type: 'geojson', data: empty });
  map.addLayer({ id: 'me-acc', type: 'fill', source: 'me-acc', paint: { 'fill-color': '#2563eb', 'fill-opacity': 0.08 } });
  map.addLayer({ id: 'me-acc-line', type: 'line', source: 'me-acc', paint: { 'line-color': '#2563eb', 'line-opacity': 0.35, 'line-width': 1 } });
  await loadLive(true);
  map.on('moveend', () => {
    loadDetail();
    loadVds();
  });
  autoLocate();
  setInterval(() => loadLive(false).catch((e) => (document.body.dataset.err = String(e))), REFRESH_MS);

  // 클릭 우선순위: VDS 점 > 도로 선 (주변 6px 안에서 찾기)
  map.on('click', (e) => {
    const t = TOUCH ? 14 : 6; // 손가락은 더 넓게 잡음
    const box = [[e.point.x - t, e.point.y - t], [e.point.x + t, e.point.y + t]];
    const visible = (id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none';
    const v = visible('vds') ? map.queryRenderedFeatures(box, { layers: ['vds'] }) : [];
    if (v.length) return vdsPopup(v[0], e.lngLat);
    const roads = ['detail', 'overview'].filter(visible);
    const r = roads.length ? map.queryRenderedFeatures(box, { layers: roads }) : [];
    if (r.length) return linkPopup(r[0], e.lngLat);
    hideInfo();
  });
  for (const id of ['overview', 'detail', 'vds']) {
    map.on('mouseenter', id, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', id, () => (map.getCanvas().style.cursor = ''));
  }
  $('lyrRoad').onchange = (e) => ['overview', 'detail', 'sus'].forEach((l) => map.setLayoutProperty(l, 'visibility', e.target.checked ? 'visible' : 'none'));
  $('lyrVds').onchange = (e) => {
    map.setLayoutProperty('vds', 'visibility', e.target.checked ? 'visible' : 'none');
    loadVds();
  };
  $('onlyMajor').onchange = (e) => map.setFilter('detail', e.target.checked ? ['in', ['get', 'r'], ['literal', ['101', '102', '103']]] : null);
});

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
  await Promise.all(
    use.map(async (k) => {
      if (!geoCache.has(k)) geoCache.set(k, (await getJson(`data/geo/tiles/${k}.json`)).features);
      if (!liveCache.has(k)) liveCache.set(k, await getJson(`${base}/tiles/${k}.json`).catch(() => ({})));
    })
  );
  if (gen !== detailGen || base !== LIVE) return; // 더 최근 요청이 있으면 버림
  const feats = use.flatMap((k) => merge(geoCache.get(k) || [], liveCache.get(k) || {}));
  map.getSource('detail').setData({ type: 'FeatureCollection', features: feats });
  document.body.dataset.detail = `${use.length} tiles / ${feats.length} links`;
  if (myPos) renderNear(feats);
}

/* ---------- 내 위치 ---------- */
let myPos = null; // { lng, lat, acc }
let meMarker = null;
const toRad = (d) => (d * Math.PI) / 180;
function distM(lng1, lat1, lng2, lat2) {
  const x = toRad(lng2 - lng1) * Math.cos(toRad((lat1 + lat2) / 2));
  const y = toRad(lat2 - lat1);
  return Math.hypot(x, y) * 6371000;
}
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

function flyToMe(p, animate = true) {
  const sheetH = MOBILE ? $('panel').getBoundingClientRect().height : 0;
  const opts = { center: [p.lng, p.lat], zoom: Math.max(zoomFor(p.acc), Math.min(map.getZoom(), 16)), offset: [0, -sheetH / 2] };
  if (map.getZoom() < 10) opts.zoom = zoomFor(p.acc);
  animate ? map.flyTo({ ...opts, speed: 1.6 }) : map.jumpTo(opts);
}

function locate({ silent = false } = {}) {
  const btn = $('locate');
  if (!('geolocation' in navigator)) return silent || toast('이 브라우저는 위치 기능을 지원하지 않아요');
  btn.classList.add('busy');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      btn.classList.remove('busy');
      const p = { lng: pos.coords.longitude, lat: pos.coords.latitude, acc: pos.coords.accuracy || 0 };
      if (!inKorea(p.lng, p.lat)) return silent || toast('현재 위치가 국내가 아니라서 보여 드릴 도로 자료가 없어요');
      btn.classList.add('on');
      placeMe(p);
      hideInfo();
      flyToMe(p);
      $('near').hidden = false;
      if (p.acc > 1500) toast(`위치 오차가 약 ${(p.acc / 1000).toFixed(1)}km예요. GPS가 켜지면 더 정확해져요`);
    },
    (err) => {
      btn.classList.remove('busy');
      if (silent) return;
      const msg = { 1: '위치 권한이 꺼져 있어요. 브라우저 설정에서 이 사이트의 위치를 허용해 주세요', 2: '지금 위치를 찾을 수 없어요. 잠시 뒤 다시 눌러 주세요', 3: '위치를 찾는 데 시간이 너무 걸려요. 다시 눌러 주세요' }[err.code];
      toast(msg || '위치를 가져오지 못했어요', 5000);
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
  );
}
$('locate').onclick = () => {
  if (myPos && $('locate').classList.contains('on') && !$('locate').classList.contains('busy')) {
    // 이미 찾은 위치가 있으면 곧바로 이동하고, 새 위치도 다시 받음
    flyToMe(myPos);
  }
  locate();
};

// 공유받은 주소(#줌/위도/경도)로 온 게 아니고, 위치 권한을 이미 허용했으면 바로 내 주변으로
async function autoLocate() {
  if (/^#\d/.test(INITIAL_HASH)) return;
  try {
    const st = await navigator.permissions?.query({ name: 'geolocation' });
    if (st?.state === 'granted') return locate({ silent: true });
  } catch {}
  if (MOBILE) toast('아래 ◎ 버튼을 누르면 내 주변 도로로 이동해요', 4500);
}

// 내 주변 1km 요약: 읽어 둔 시내 타일에서 계산
function renderNear(feats) {
  const p = myPos;
  const near = [];
  for (const f of feats) {
    const c = f.geometry.coordinates;
    const line = f.geometry.type === 'MultiLineString' ? c.flat() : c;
    let best = Infinity;
    for (const [x, y] of line) {
      const d = distM(p.lng, p.lat, x, y);
      if (d < best) best = d;
    }
    if (best <= NEAR_M) near.push({ f, d: best });
  }
  const withData = near.filter((n) => n.f.properties.ci >= 0);
  if (!withData.length) {
    $('nearText').textContent = near.length ? '주변 도로에 지금 수집된 속도가 없어요' : '지도를 내 위치 근처로 옮기면 계산해요';
    $('nearBar').innerHTML = '';
    $('nearTop').innerHTML = '';
    return;
  }
  const bands = { 원활: 0, 서행: 0, 지체: 0, 정체: 0 };
  withData.forEach((n) => bands[band(n.f.properties.ci)]++);
  const colors = { 원활: '#16a34a', 서행: '#eab308', 지체: '#f97316', 정체: '#dc2626' };
  $('nearBar').innerHTML = Object.entries(bands).map(([k, n]) => `<div style="width:${(100 * n) / withData.length}%;background:${colors[k]}"></div>`).join('');
  const pct = (k) => Math.round((100 * bands[k]) / withData.length);
  $('nearText').textContent = `${withData.length}개 구간 중 정체 ${pct('정체')}%, 지체 ${pct('지체')}%, 원활 ${pct('원활')}%`;
  // 도로 이름별로 가장 막히는 구간 하나씩, 상위 5개
  const byName = new Map();
  for (const n of withData) {
    const nm = n.f.properties.n;
    if (!nm || n.f.properties.ci < 30) continue;
    const prev = byName.get(nm);
    if (!prev || n.f.properties.ci > prev.f.properties.ci) byName.set(nm, n);
  }
  nearList = [...byName.values()].sort((a, b) => b.f.properties.ci - a.f.properties.ci).slice(0, 5);
  $('nearTop').innerHTML =
    nearList.map((n, i) => `<li data-i="${i}"><span class="ci" style="background:${ciHex(n.f.properties.ci)}">${num(n.f.properties.ci)}</span> ${esc(n.f.properties.n)} <span class="muted">${num(n.f.properties.v)}km/h · ${n.d < 100 ? '바로 앞' : Math.round(n.d / 10) * 10 + 'm'}</span></li>`).join('') ||
    '<li class="muted">막히는 도로가 없어요 👍</li>';
  if (MOBILE) $('mini').textContent = `📍 내 주변 1km: 정체 ${pct('정체')}% · 지체 ${pct('지체')}% · ${fmtTime(META?.trafficAt)} 기준`;
}
let nearList = [];
$('nearTop').onclick = (e) => {
  const li = e.target.closest('li[data-i]');
  if (!li) return;
  const n = nearList[+li.dataset.i];
  const c = n.f.geometry.type === 'MultiLineString' ? n.f.geometry.coordinates.flat() : n.f.geometry.coordinates;
  const mid = c[Math.floor(c.length / 2)];
  setSheet(false);
  map.flyTo({ center: mid, zoom: Math.max(map.getZoom(), 15.5), offset: [0, MOBILE ? -60 : 0] });
  linkPopup(n.f, { lng: mid[0], lat: mid[1] });
};

/* ---------- 정보 표시: 데스크톱은 말풍선, 휴대폰은 아래 카드 ---------- */
let popup = null;
function showInfo(html, ll) {
  if (!MOBILE) {
    const prev = popup;
    const pp = (popup = new maplibregl.Popup({ maxWidth: '300px' }).setLngLat(ll).setHTML(html));
    pp.on('close', () => popup === pp && map.getSource('sel')?.setData({ type: 'FeatureCollection', features: [] }));
    prev?.remove(); // 이전 말풍선을 닫아도 새 강조는 지우지 않음
    pp.addTo(map);
    return;
  }
  setSheet(false);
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

/* ---------- 휴대폰 아래 시트 ---------- */
function setSheet(open) {
  $('panel').classList.toggle('collapsed', !open);
  $('toggle').textContent = open ? '－' : '＋';
  document.body.classList.toggle('sheet-open', open);
  if (open) hideInfo();
  $('panel').scrollTop = 0;
}
if (MOBILE) {
  setSheet(false);
  const head = $('sheetHead');
  let y0 = null;
  head.addEventListener('pointerdown', (e) => (y0 = e.clientY));
  head.addEventListener('pointerup', (e) => {
    if (y0 == null) return;
    const dy = e.clientY - y0;
    y0 = null;
    const open = !$('panel').classList.contains('collapsed');
    if (dy < -25) setSheet(true);
    else if (dy > 25) setSheet(false);
    else setSheet(!open); // 탭하면 열고 닫기
  });
  head.addEventListener('pointercancel', () => (y0 = null));
  // 시트 높이를 CSS에 알려 버튼·안내가 시트 위에 오게 함
  new ResizeObserver(() => document.documentElement.style.setProperty('--sheet-h', $('panel').getBoundingClientRect().height + 'px')).observe($('panel'));
}
$('toggle').onclick = () => setSheet($('panel').classList.contains('collapsed'));

function linkPopup(f, ll) {
  const p = f.properties;
  const basis = p.p85 ? '이 구간의 평소 85% 속도(수집 이력)' : '제한속도 기반 임시 기준';
  const html = `<div class="pop"><h3>${esc(p.n) || '(이름 없음)'}</h3>
  <table>
  <tr><td>도로 등급</td><td>${esc(RANK[p.r] || p.r)}</td></tr>
  <tr><td>차로 수</td><td>${num(p.l)}차로</td></tr>
  <tr><td>제한속도</td><td>${num(p.m)} km/h</td></tr>
  <tr><td>현재 속도</td><td><b>${num(p.v)}</b> km/h</td></tr>
  <tr><td>혼잡지수</td><td>${ciBadge(p.ci)}</td></tr>
  </table>
  ${p.sus ? '<div class="warn">⚠ 고속도로에서 2km/h 이하: 공사 통제나 검지 오류일 수 있어 검증이 필요해요</div>' : ''}
  <div class="muted small">링크 ${esc(p.i)} · 기준: ${basis}</div></div>`;
  map.getSource('sel')?.setData({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: f.geometry, properties: {} }] });
  showInfo(html, ll);
}

function vdsPopup(f, ll) {
  const p = f.properties;
  let lanes = [];
  try {
    lanes = JSON.parse(p.lanes);
  } catch {}
  const exGrade = { 1: '원활', 2: '서행', 3: '정체' }[p.exGrade];
  const cell = (l, x, unit = '') => (l.ok ? `${num(x)}${unit}` : '<span class="muted">-</span>');
  const rows = lanes.map((l) => `<tr><td>${num(l.lane)}차로</td><td>${cell(l, l.v)}</td><td>${cell(l, l.q)}</td><td>${cell(l, l.o, '%')}</td></tr>`).join('');
  const laneNote = p.vdsLanes !== p.roadLanes ? `<div class="muted small">검지 차로 ${num(p.vdsLanes)}개 / 지도상 차로 ${num(p.roadLanes)}개 (가감속·버스 차로 차이 가능)</div>` : '';
  const body =
    num(p.validLanes, 0) > 0
      ? `<tr><td>평균 속도</td><td><b>${num(p.v)}</b> km/h</td></tr>
  <tr><td>혼잡지수</td><td>${num(p.ci, -1) >= 0 ? ciBadge(p.ci) : '통과 차량 없음'}</td></tr>
  <tr><td>통과 대수(합계)</td><td>${num(p.q)}대</td></tr>
  <tr><td>차로당 통과 대수</td><td><b>${num(p.qPerLane)}</b>대</td></tr>
  <tr><td>평균 점유율</td><td>${num(p.occ)}%</td></tr>`
      : '<tr><td colspan="2" class="warn">이 검지기는 지금 모든 차로가 오류 값(-1)을 보내고 있어요</td></tr>';
  const html = `<div class="pop"><h3>${esc(p.name)} VDS</h3>
  <div class="muted small">${esc(p.id)} · ${fmtTime(p.at)} 수집 · 정상 차로 ${num(p.validLanes)}/${num(p.vdsLanes)}</div>
  <table>${body}
  ${exGrade ? `<tr><td>도로공사 등급</td><td>${exGrade} (${num(p.exSpeed)}km/h)</td></tr>` : ''}
  </table>
  <table style="margin-top:6px"><tr><th>차로</th><th>속도</th><th>대수</th><th>점유율</th></tr>${rows}</table>
  ${laneNote}
  <div class="muted small">대수는 검지기 집계 단위 기준이에요 (집계 주기 확인 중)</div></div>`;
  map.getSource('sel')?.setData({ type: 'FeatureCollection', features: [] });
  showInfo(html, ll);
}

function renderPanel(m) {
  const st = (s, label, at) => `${label} ${fmtTime(at)}${s?.status === 'failed' ? ' <b class="warn">수집 실패</b>' : ''}${s?.stale ? ' <b class="warn">지연</b>' : ''}`;
  $('times').innerHTML = `<div class="muted small">${st(m.sources?.traffic, '소통', m.trafficAt)} · ${st(m.sources?.vds, 'VDS', m.vdsAt)} · ${st(m.sources?.ex, '도로공사', m.exAt)}${m.offline ? ' (재계산본)' : ''}</div>`;
  const total = m.links || 1;
  const colors = { 원활: '#16a34a', 서행: '#eab308', 지체: '#f97316', 정체: '#dc2626' };
  $('bandbar').innerHTML = Object.entries(m.bands).map(([k, n]) => `<div style="width:${(100 * num(n, 0)) / total}%;background:${colors[k]}" title="${esc(k)} ${num(n)}"></div>`).join('');
  $('bandtext').textContent = `전국 ${total.toLocaleString()}개 구간 중 정체 ${((100 * m.bands.정체) / total).toFixed(1)}%, 지체 ${((100 * m.bands.지체) / total).toFixed(1)}%`;
  $('rank').innerHTML = '<tr><th>등급</th><th>구간</th><th>평균 지수</th><th>정체 비율</th></tr>' + Object.entries(m.byRank).map(([r, s]) => `<tr><td>${esc(RANK[r] || r)}</td><td>${num(s.n).toLocaleString()}</td><td>${num(s.avgCi)}</td><td>${num(s.jamShare)}%</td></tr>`).join('');
  $('top').innerHTML = m.top.slice(0, 15).map((t, i) => `<li data-i="${i}"><span class="ci" style="background:${ciHex(t.ci)}">${num(t.ci)}</span> ${esc(t.name)} <span class="muted">${num(t.v)}km/h</span></li>`).join('') || '<li class="muted">50 이상인 구간이 없어요</li>';
  $('top').onclick = (e) => {
    const li = e.target.closest('li[data-i]');
    if (!li) return;
    const t = m.top[+li.dataset.i];
    setSheet(false);
    map.flyTo({ center: [t.lon, t.lat], zoom: 14 });
  };
  if (MOBILE && !myPos) $('mini').textContent = `전국 정체 ${((100 * m.bands.정체) / total).toFixed(1)}% · 지체 ${((100 * m.bands.지체) / total).toFixed(1)}% · ${fmtTime(m.trafficAt)} 기준`;
  $('basis').textContent = `혼잡지수 = 100 × (1 − 현재 속도 ÷ 자유 속도). 자유 속도는 ${m.basis.p85 > 0 ? `평소 85% 속도(수집 이력) ${m.basis.p85.toLocaleString()}개 구간, 나머지는 ` : ''}제한속도 기반 임시값(고속 1.0, 도시고속 0.95, 국도 0.85, 그 외 0.7배)이에요. 이력이 쌓이면 구간별 평소 속도로 바뀌어요. VDS 검지기 ${m.vds.detectors.toLocaleString()}곳 중 ${m.vds.noData.toLocaleString()}곳은 지금 오류 값만 보내 회색으로 표시해요.`;
}
