/* 전국 도로 혼잡도 지도 (MapLibre) */
const RANK = { 101: '고속국도', 102: '도시고속도로', 103: '일반국도', 104: '특별·광역시도', 105: '국가지원지방도', 106: '지방도', 107: '시·군도' };
const DETAIL_ZOOM = 11;
const MAX_TILES = 64;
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

const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/positron',
  center: [127.8, 36.4],
  zoom: 6.6,
  minZoom: 5,
  maxZoom: 18,
  hash: true,
  attributionControl: false,
});
map.addControl(new maplibregl.NavigationControl(), 'top-right');
map.addControl(new maplibregl.AttributionControl({ customAttribution: '교통: 국토교통부 ITS, 한국도로공사' }));
map.on('error', (e) => (document.body.dataset.maperr = String(e.error?.message || e.message || '').slice(0, 200)));

let META = null;
let LIVE = null; // 현재 실시간 버전 경로 data/live/<버전>
let geoIndex = null;
const geoCache = new Map(); // 형상 타일 (변하지 않음)
const liveCache = new Map(); // 실시간 타일 (버전이 바뀌면 비움)
let detailGen = 0;

async function getJson(url) {
  const r = await fetch(url, { cache: 'no-cache' });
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
  const cur = await getJson('data/live/current.json');
  const base = `data/live/${encodeURIComponent(cur.version)}`;
  if (!force && base === LIVE) return false;
  const [meta, ovLive, vds] = await Promise.all([getJson(`${base}/meta.json`), getJson(`${base}/overview.json`), getJson(`${base}/vds.json`)]);
  LIVE = base;
  META = meta;
  liveCache.clear();
  renderPanel(meta);
  map.getSource('overview').setData({ type: 'FeatureCollection', features: merge(overviewGeo.features, ovLive) });
  map.getSource('vds').setData(vds);
  await loadDetail();
  return true;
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
  await loadLive(true);
  map.on('moveend', loadDetail);
  setInterval(() => loadLive(false).catch((e) => (document.body.dataset.err = String(e))), REFRESH_MS);

  // 클릭 우선순위: VDS 점 > 도로 선 (주변 6px 안에서 찾기)
  map.on('click', (e) => {
    const box = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
    const visible = (id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none';
    const v = visible('vds') ? map.queryRenderedFeatures(box, { layers: ['vds'] }) : [];
    if (v.length) return vdsPopup(v[0], e.lngLat);
    const roads = ['detail', 'overview'].filter(visible);
    const r = roads.length ? map.queryRenderedFeatures(box, { layers: roads }) : [];
    if (r.length) linkPopup(r[0], e.lngLat);
  });
  for (const id of ['overview', 'detail', 'vds']) {
    map.on('mouseenter', id, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', id, () => (map.getCanvas().style.cursor = ''));
  }
  $('lyrRoad').onchange = (e) => ['overview', 'detail', 'sus'].forEach((l) => map.setLayoutProperty(l, 'visibility', e.target.checked ? 'visible' : 'none'));
  $('lyrVds').onchange = (e) => map.setLayoutProperty('vds', 'visibility', e.target.checked ? 'visible' : 'none');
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
}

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
  new maplibregl.Popup({ maxWidth: '300px' }).setLngLat(ll).setHTML(html).addTo(map);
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
  new maplibregl.Popup({ maxWidth: '300px' }).setLngLat(ll).setHTML(html).addTo(map);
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
    map.flyTo({ center: [t.lon, t.lat], zoom: 14 });
  };
  $('basis').textContent = `혼잡지수 = 100 × (1 − 현재 속도 ÷ 자유 속도). 자유 속도는 ${m.basis.p85 > 0 ? `평소 85% 속도(수집 이력) ${m.basis.p85.toLocaleString()}개 구간, 나머지는 ` : ''}제한속도 기반 임시값(고속 1.0, 도시고속 0.95, 국도 0.85, 그 외 0.7배)이에요. 이력이 쌓이면 구간별 평소 속도로 바뀌어요. VDS 검지기 ${m.vds.detectors.toLocaleString()}곳 중 ${m.vds.noData.toLocaleString()}곳은 지금 오류 값만 보내 회색으로 표시해요.`;
  $('toggle').onclick = () => {
    $('panel').classList.toggle('collapsed');
    $('toggle').textContent = $('panel').classList.contains('collapsed') ? '＋' : '－';
  };
}
