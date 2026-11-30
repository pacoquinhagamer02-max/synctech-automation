// Mapa vetorial estilo Google Maps / Waze (MapLibre GL JS + estilo grátis do OpenFreeMap).
// - Ruas coloridas e nomes legíveis; prédios em 3D quando a câmera inclina.
// - Rota azul com borda (como Google Maps), loja e cliente com pinos, moto como seta que gira pro rumo.
// - Navegando: a câmera segue a moto, gira com ela e inclina (visão do Waze).
// - Se o celular não tiver WebGL ou a biblioteca não carregar, mapa-vivo.js continua com o mapa antigo (canvas).
// A biblioteca fica dentro do app (js/vendor): nada de script de terceiros, CSP e Trusted Types continuam valendo.
// Licenças: MapLibre GL JS (BSD-3), OpenFreeMap / OpenMapTiles / © colaboradores do OpenStreetMap.
const ESTILOS = { sol: 'https://tiles.openfreemap.org/styles/liberty', noite: 'https://tiles.openfreemap.org/styles/fiord' };
const WORKER = 'js/vendor/maplibre-gl-csp-worker.js';
let estado = 'nada'; // nada | carregando | pronto | falhou
export const glPronto = () => estado === 'pronto';
export const glFalhou = () => estado === 'falhou';

function temWebGL() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; }
}

/** Carrega a MapLibre uma vez. `urlScript` é a política de Trusted Types do app. */
export function carregarGL(urlScript, aoPronto) {
  if (estado !== 'nada') return;
  if (!temWebGL()) { estado = 'falhou'; return; }
  estado = 'carregando';
  const css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = 'css/maplibre-gl.css';
  document.head.append(css);
  const s = document.createElement('script');
  s.src = urlScript('js/vendor/maplibre-gl-csp.js');
  s.onload = () => {
    try { globalThis.maplibregl.setWorkerUrl(WORKER); estado = 'pronto'; aoPronto(); }
    catch { estado = 'falhou'; aoPronto(); }
  };
  s.onerror = () => { estado = 'falhou'; aoPronto(); };
  document.head.append(s);
}

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attrs, filhos = []) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  filhos.forEach(f => e.append(f));
  return e;
}
function marcador(tipo) {
  const el = document.createElement('div');
  el.className = `mgl-pino mgl-${tipo}`;
  if (tipo === 'moto') {
    // Seta de navegação (como a do Google Maps), preta com borda branca, sobre um halo.
    el.append(svg('svg', { viewBox: '0 0 48 48', width: '48', height: '48', 'aria-hidden': 'true' }, [
      svg('circle', { cx: '24', cy: '24', r: '20', class: 'mgl-halo' }),
      svg('circle', { cx: '24', cy: '24', r: '13', fill: '#FFFFFF' }),
      svg('path', { d: 'M24 13 L32 33 L24 28.5 L16 33 Z', fill: '#14151A', stroke: '#14151A', 'stroke-width': '1.5', 'stroke-linejoin': 'round' })
    ]));
  } else {
    // Pino em gota (loja amarelo, cliente preto), com ícone no meio.
    const cor = tipo === 'loja' ? '#FFC800' : '#14151A', tinta = tipo === 'loja' ? '#14151A' : '#FFFFFF';
    const icone = tipo === 'loja'
      ? svg('path', { d: 'M12 13h12v9H12z M11 13l2-4h10l2 4', fill: 'none', stroke: tinta, 'stroke-width': '2', 'stroke-linejoin': 'round' })
      : svg('path', { d: 'M18 9a4 4 0 1 1 0 8a4 4 0 1 1 0-8z M11 25c1-4 4-6 7-6s6 2 7 6', fill: 'none', stroke: tinta, 'stroke-width': '2', 'stroke-linecap': 'round' });
    el.append(svg('svg', { viewBox: '0 0 36 46', width: '36', height: '46', 'aria-hidden': 'true' }, [
      svg('path', { d: 'M18 45C18 45 3 28 3 17a15 15 0 0 1 30 0c0 11-15 28-15 28z', fill: cor, stroke: '#FFFFFF', 'stroke-width': '2.5' }), icone
    ]));
  }
  return el;
}

/** Cria o mapa GL de uma corrida. Devolve o objeto que mapa-vivo guarda em m.gl. */
export function criarGL(escuro, cam = null) {
  const ml = globalThis.maplibregl;
  const el = document.createElement('div');
  el.className = 'mapa-gl';
  const aviso = document.createElement('div'); aviso.className = 'mgl-aviso'; aviso.hidden = true;
  const centrar = document.createElement('button'); centrar.type = 'button'; centrar.className = 'mgl-centrar'; centrar.textContent = 'Centralizar'; centrar.hidden = true;
  const credito = document.createElement('a');
  credito.className = 'mgl-credito'; credito.href = 'https://www.openstreetmap.org/copyright'; credito.target = '_blank'; credito.rel = 'noopener noreferrer';
  credito.textContent = '© OpenStreetMap · OpenMapTiles · OpenFreeMap';
  const g = { el, aviso, centrar, carregado: false, falhou: false, livreAte: 0, ultimaCam: '', ultimaCamEm: 0, ultimaRota: '', rotaEm: 0, tamanho: '', tema: escuro ? 'noite' : 'sol' };
  let map;
  try {
    map = new ml.Map({ container: el, style: ESTILOS[g.tema], attributionControl: false, center: cam?.center || [-43.5035, -20.3856], zoom: cam?.zoom ?? 14,
      pixelRatio: Math.min(devicePixelRatio || 1, 2), refreshExpiredTiles: false,
      dragRotate: false, touchPitch: false, pitchWithRotate: false, fadeDuration: 0, maxPitch: 60, cooperativeGestures: false });
  } catch { g.falhou = true; return g; }
  g.map = map;
  el.append(aviso, centrar, credito);
  try { g.ro = new ResizeObserver(() => map.resize()); g.ro.observe(el); } catch {}
  // Mexeu no mapa com o dedo: para de seguir por 15 s (botão "Centralizar" volta na hora), como no Google Maps.
  const soltar = e => { if (e.originalEvent) { g.livreAte = Date.now() + 15000; g.ultimaCam = ''; centrar.hidden = false; } };
  map.on('dragstart', soltar); map.on('zoomstart', soltar); map.on('rotatestart', soltar);
  centrar.addEventListener('click', () => { g.livreAte = 0; g.ultimaCam = ''; centrar.hidden = true; });
  map.on('error', e => { if (!g.carregado && /style|Failed to fetch/i.test(String(e?.error?.message || ''))) g.falhou = true; });
  map.on('load', () => {
    // Celular de entrada: sem prédios 3D nem ícones de comércio (mais leve e mais limpo em volta da rota, como no Waze).
    for (const l of map.getStyle().layers) {
      if (l.type === 'fill-extrusion' || l['source-layer'] === 'poi') map.setLayoutProperty(l.id, 'visibility', 'none');
    }
    const noite = g.tema === 'noite';
    const antes = map.getStyle().layers.find(l => l.type === 'symbol')?.id; // rota por baixo dos nomes das ruas
    map.addSource('rota', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addSource('traco', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'rota-borda', type: 'line', source: 'rota', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': noite ? '#0B2A66' : '#1A4FB8', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 7, 15, 11, 18, 20] } }, antes);
    map.addLayer({ id: 'rota', type: 'line', source: 'rota', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': noite ? '#6AA4FF' : '#4C8DF6', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 4, 15, 7, 18, 13] } }, antes);
    map.addLayer({ id: 'traco', type: 'line', source: 'traco', layout: { 'line-cap': 'round' },
      paint: { 'line-color': noite ? '#6AA4FF' : '#1A4FB8', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 3, 17, 6], 'line-dasharray': [0.1, 2] } }, antes);
    g.loja = new ml.Marker({ element: marcador('loja'), anchor: 'bottom' });
    g.cliente = new ml.Marker({ element: marcador('cliente'), anchor: 'bottom' });
    g.moto = new ml.Marker({ element: marcador('moto'), anchor: 'center', rotationAlignment: 'map', pitchAlignment: 'map' });
    g.carregado = true;
  });
  return g;
}

const linhaGeo = pts => ({ type: 'FeatureCollection', features: pts.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts.map(p => [p.lon, p.lat]) } }] : [] });
function mostrar(marker, map, p) {
  if (p) {
    const k = `${p.lat},${p.lon}`;
    if (marker._k !== k) { marker._k = k; marker.setLngLat([p.lon, p.lat]); }
    if (!marker._ligado) { marker.addTo(map); marker._ligado = true; }
  } else if (marker._ligado) { marker.remove(); marker._ligado = false; }
}

/**
 * Desenha um quadro. d = { moto, rumo, rota (pontos restantes, já cortados), tracejado ([a,b] ou null),
 * loja, cliente, pontosCamera, seguir (navegando), aviso (texto ou '') }.
 */
export function desenharGL(g, d) {
  const map = g.map;
  if (!map) return;
  if (!g.ro) { const tam = `${g.el.clientWidth}x${g.el.clientHeight}`; if (tam !== g.tamanho) { g.tamanho = tam; map.resize(); } }
  if (!g.carregado) return;
  const agora = Date.now();
  // Só manda a rota pro mapa quando ela muda (no máximo a cada 400 ms enquanto a moto anda).
  const ini = d.rota?.[0] || d.tracejado?.[0];
  const chaveRota = `${d.rotaChave}|${ini ? `${ini.lat.toFixed(5)},${ini.lon.toFixed(5)}` : ''}|${d.tracejado ? 1 : 0}`;
  if (chaveRota !== g.ultimaRota && (d.rotaChave !== g.rotaBase || agora - g.rotaEm > 400)) {
    g.rotaEm = agora; g.ultimaRota = chaveRota; g.rotaBase = d.rotaChave;
    map.getSource('rota')?.setData(linhaGeo(d.rota || []));
    map.getSource('traco')?.setData(linhaGeo(d.tracejado || []));
  }
  mostrar(g.loja, map, d.loja); mostrar(g.cliente, map, d.cliente); mostrar(g.moto, map, d.moto);
  if (d.moto) { const rr = Math.round(d.rumo || 0); if (rr !== g.rumoEl) { g.rumoEl = rr; g.moto.setRotation(rr); } }
  const txt = d.aviso || '';
  if (txt !== g.avisoTxt) { g.avisoTxt = txt; g.aviso.hidden = !txt; g.aviso.textContent = txt; }
  if (g.livreAte > agora) return;
  if (!g.centrar.hidden) g.centrar.hidden = true;
  if (d.seguir && d.moto) {
    // Visão de navegação (Waze/Google Maps): perto, inclinada, girando com a moto, moto mais pra baixo da tela.
    const rumo = Math.round((d.rumo || 0) / 5) * 5; // passos de 5°: a bússola treme, o mapa não
    const chave = `n${d.moto.lat.toFixed(5)},${d.moto.lon.toFixed(5)},${rumo}`;
    if (chave !== g.ultimaCam && agora - g.ultimaCamEm > 500) {
      g.ultimaCam = chave; g.ultimaCamEm = agora;
      // A parte de baixo do mapa pode ficar atrás do botão fixo (Cheguei/Peguei) e das abas: a moto fica na parte visível.
      const r = g.el.getBoundingClientRect();
      const tampa = Math.max(0, ...[...document.querySelectorAll('.cta-fixa, .tabs')].map(e => r.bottom - e.getBoundingClientRect().top));
      const visivel = Math.max(120, r.height - tampa);
      map.easeTo({ center: [d.moto.lon, d.moto.lat], zoom: 17, bearing: rumo, pitch: 55, duration: 600, easing: t => t,
        padding: { top: Math.round(visivel * 0.4), bottom: Math.round(Math.min(tampa, r.height - 100)), left: 0, right: 0 }, essential: true });
    }
    return;
  }
  const pts = d.pontosCamera.filter(Boolean);
  if (!pts.length) return;
  const chave = pts.map(p => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join('|');
  if (chave === g.ultimaCam) return;
  g.ultimaCam = chave; g.ultimaCamEm = agora;
  const pad = { top: 56, bottom: 40, left: 40, right: 40 };
  if (pts.length === 1) map.easeTo({ center: [pts[0].lon, pts[0].lat], zoom: 15.5, bearing: 0, pitch: 0, padding: pad, duration: 800 });
  else {
    const lons = pts.map(p => p.lon), lats = pts.map(p => p.lat);
    map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: pad, maxZoom: 16.5, bearing: 0, pitch: 0, duration: 800 });
  }
}

export function removerGL(g) { try { g.ro?.disconnect(); g.map?.remove(); } catch {} }
