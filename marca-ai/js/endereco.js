// Endereço <-> ponto no mapa (como o "Local atual" e a busca de destino do Uber/99/iFood).
// Usa o Nominatim do OpenStreetMap: grátis, sem chave, 1 pergunta por segundo no máximo.
// Só o endereço digitado (ou o ponto do GPS) sai do aparelho; nada de nome ou telefone.
const BASE = 'https://nominatim.openstreetmap.org';
const cache = new Map();
let ultima = 0;

const geoOk = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;

async function perguntar(url, f = globalThis.fetch) {
  if (cache.has(url)) return cache.get(url);
  const espera = ultima + 1100 - Date.now();
  if (espera > 0) await new Promise(r => setTimeout(r, espera));
  ultima = Date.now();
  try {
    const r = await f(url, { credentials: 'omit', referrerPolicy: 'strict-origin', headers: { 'Accept-Language': 'pt-BR' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const j = await r.json();
    if (cache.size > 60) cache.delete(cache.keys().next().value);
    cache.set(url, j);
    return j;
  } catch { return null; }
}

/** Monta "Rua, número, bairro" a partir da resposta do Nominatim. */
export function enderecoCurto(a) {
  if (!a || typeof a !== 'object') return '';
  const rua = a.road || a.pedestrian || a.footway || a.residential || '';
  const bairro = a.suburb || a.neighbourhood || a.quarter || a.city_district || '';
  const cidade = a.city || a.town || a.village || a.municipality || '';
  return [rua && (a.house_number ? `${rua}, ${a.house_number}` : rua), bairro, cidade].filter(Boolean).join(', ').slice(0, 160);
}

/** Ponto do GPS -> endereço legível. */
export async function enderecoDoPonto(p, f) {
  if (!geoOk(p)) return '';
  const j = await perguntar(`${BASE}/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${p.lat.toFixed(6)}&lon=${p.lon.toFixed(6)}`, f);
  return enderecoCurto(j?.address) || String(j?.display_name || '').split(',').slice(0, 3).join(',').trim();
}

/**
 * Endereço digitado -> ponto no mapa, procurando perto de `perto` (loja ou ponto de partida),
 * numa caixa de ~25 km, só no Brasil. Devolve { lat, lon, nome } ou null.
 */
export async function pontoDoEndereco(texto, perto, f) {
  const q = String(texto || '').trim();
  if (q.length < 6) return null;
  let url = `${BASE}/search?format=jsonv2&addressdetails=1&limit=1&countrycodes=br&q=${encodeURIComponent(q)}`;
  if (geoOk(perto)) {
    const d = 0.23;
    url += `&viewbox=${(perto.lon - d).toFixed(4)},${(perto.lat + d).toFixed(4)},${(perto.lon + d).toFixed(4)},${(perto.lat - d).toFixed(4)}&bounded=1`;
  }
  const j = await perguntar(url, f);
  const r = Array.isArray(j) && j[0];
  const p = r && { lat: +r.lat, lon: +r.lon };
  if (!geoOk(p)) return null;
  const curto = enderecoCurto(r.address), comRua = r.address?.road || r.address?.pedestrian;
  const nome = comRua ? curto : [r.name, curto].filter(Boolean).join(', ') || String(r.display_name || '').split(',').slice(0, 3).join(',').trim();
  return { ...p, nome: nome.slice(0, 160) };
}

// Tela acesa durante a corrida (o Uber Driver faz isso): com a tela apagada o navegador corta o GPS.
let trava = null;
export async function manterTelaAcesa(ligar) {
  try {
    if (ligar && !trava && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      trava = await navigator.wakeLock.request('screen');
      trava.addEventListener('release', () => { trava = null; });
    } else if (!ligar && trava) { await trava.release(); trava = null; }
  } catch { trava = null; }
}
