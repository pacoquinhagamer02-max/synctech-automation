// Navegação curva a curva DENTRO do MotoExpress (como a do app de motorista do Uber).
// Por que existe: num app de navegador, o GPS para quando o motoboy abre o Google Maps ou o Waze.
// Navegando aqui dentro (com a tela acesa), o GPS nunca para e a loja e o cliente veem a moto o tempo todo.
// Rota e manobras: OSRM público (steps=true). Voz: speechSynthesis do próprio celular, em português.
import { distanciaKm } from './regras.js';

const OSRM = 'https://router.project-osrm.org';
const geoOk = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon);
const ouvintes = new Set();
export const aoMudarNav = fn => { ouvintes.add(fn); return () => ouvintes.delete(fn); };
const avisar = () => ouvintes.forEach(fn => fn());

let nav = { ativo: false, voz: true, alvo: null, chave: '', passos: [], prox: 0, falados: new Set(), pedindo: false, pedidoEm: 0, erro: '' };

export const navAtiva = () => nav.ativo;
export const vozLigada = () => nav.voz;

const DIR = { left: 'à esquerda', right: 'à direita', 'slight left': 'levemente à esquerda', 'slight right': 'levemente à direita',
  'sharp left': 'fechado à esquerda', 'sharp right': 'fechado à direita', uturn: 'o retorno', straight: 'em frente' };

/** Texto da manobra em português (a partir do tipo/modificador do OSRM). */
export function textoManobra(p) {
  const rua = p.nome ? ` na ${p.nome}` : '';
  const dir = DIR[p.mod] || '';
  switch (p.tipo) {
    case 'depart': return `Siga${p.nome ? ` pela ${p.nome}` : ' em frente'}`;
    case 'arrive': return 'Você chegou ao destino';
    case 'roundabout': case 'rotary': case 'roundabout turn': return `Na rotatória, pegue a ${p.saida || 1}ª saída${rua}`;
    case 'merge': return `Entre${dir ? ` ${dir}` : ''}${rua}`;
    case 'fork': return `Na bifurcação, mantenha-se ${dir || 'em frente'}${rua}`;
    case 'end of road': return `No fim da rua, vire ${dir}${rua}`;
    case 'continue': case 'new name': return p.mod === 'uturn' ? `Faça o retorno${rua}` : `Continue${dir && p.mod !== 'straight' ? ` ${dir}` : ' em frente'}${rua}`;
    default: return p.mod === 'uturn' ? `Faça o retorno${rua}` : p.mod === 'straight' ? `Siga em frente${rua}` : `Vire ${dir}${rua}`;
  }
}
const seta = p => (p.tipo === 'arrive' ? 'chegada' : /left/.test(p.mod || '') ? 'esq' : /right/.test(p.mod || '') ? 'dir' : p.mod === 'uturn' ? 'retorno' : 'frente');

export async function buscarPassos(a, b, f = globalThis.fetch) {
  const url = `${OSRM}/route/v1/driving/${a.lon.toFixed(6)},${a.lat.toFixed(6)};${b.lon.toFixed(6)},${b.lat.toFixed(6)}?overview=false&steps=true&alternatives=false`;
  try {
    const r = await f(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const j = await r.json();
    const steps = j?.code === 'Ok' && j.routes?.[0]?.legs?.[0]?.steps;
    if (!Array.isArray(steps)) return null;
    return steps.slice(0, 300).map(s => ({
      tipo: String(s.maneuver?.type || ''), mod: String(s.maneuver?.modifier || ''), saida: +s.maneuver?.exit || 0,
      nome: String(s.name || '').slice(0, 60), local: { lat: +s.maneuver?.location?.[1], lon: +s.maneuver?.location?.[0] }
    })).filter(p => geoOk(p.local));
  } catch { return null; }
}

function falar(txt) {
  if (!nav.voz || !('speechSynthesis' in globalThis)) return;
  try {
    const u = new SpeechSynthesisUtterance(txt);
    u.lang = 'pt-BR'; u.rate = 1.05;
    const v = speechSynthesis.getVoices().find(x => /pt[-_]BR/i.test(x.lang));
    if (v) u.voice = v;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  } catch {}
}

export function iniciarNav() { nav.ativo = true; nav.falados = new Set(); nav.chave = ''; falar('Navegação iniciada.'); avisar(); }
export function pararNav() { nav = { ...nav, ativo: false, passos: [], chave: '', prox: 0 }; try { speechSynthesis.cancel(); } catch {} avisar(); }
export function alternarVoz() { nav.voz = !nav.voz; if (!nav.voz) try { speechSynthesis.cancel(); } catch {} avisar(); }

/**
 * Chamar a cada leitura do GPS (e a cada troca de etapa). pos = onde a moto está; alvo = loja ou cliente.
 * Busca a rota quando muda o destino ou quando o motoboy sai muito do caminho; avança as manobras e fala.
 */
export function atualizarNav(pos, alvo, f) {
  if (!nav.ativo || !geoOk(pos) || !geoOk(alvo)) return;
  const chave = `${alvo.lat.toFixed(5)},${alvo.lon.toFixed(5)}`;
  const longe = nav.passos.length && nav.passos[nav.prox] && distanciaKm(pos, nav.passos[nav.prox].local) * 1000 > 900;
  if ((chave !== nav.chave || longe) && !nav.pedindo && Date.now() - nav.pedidoEm > (chave !== nav.chave ? 0 : 15000)) {
    nav.pedindo = true; nav.pedidoEm = Date.now();
    buscarPassos(pos, alvo, f).then(passos => {
      nav.pedindo = false;
      if (!passos?.length) { nav.erro = 'Sem rota agora (internet fraca). Siga o mapa; o app tenta de novo.'; avisar(); return; }
      nav.erro = ''; nav.passos = passos; nav.chave = chave; nav.prox = Math.min(1, passos.length - 1); nav.falados = new Set();
      avisar();
    });
  }
  if (!nav.passos.length) return;
  // Passou perto da manobra: vai pra próxima.
  while (nav.prox < nav.passos.length - 1 && distanciaKm(pos, nav.passos[nav.prox].local) * 1000 < 25) nav.prox++;
  const p = nav.passos[nav.prox], m = Math.round(distanciaKm(pos, p.local) * 1000);
  for (const lim of [400, 150, 40]) {
    const id = `${nav.prox}:${lim}`;
    if (m <= lim && !nav.falados.has(id)) {
      [400, 150, 40].filter(x => x >= lim).forEach(x => nav.falados.add(`${nav.prox}:${x}`));
      falar(p.tipo === 'arrive' ? (m < 50 ? 'Você chegou ao destino.' : `Em ${m} metros, você chega ao destino.`) : `${lim === 40 ? 'Agora' : `Em ${m} metros`}, ${textoManobra(p).toLowerCase()}.`);
      break;
    }
  }
  avisar();
}

/** O que mostrar na faixa de navegação. */
export function painelNav(pos) {
  if (!nav.ativo) return null;
  if (!nav.passos.length) return { carregando: !nav.erro, erro: nav.erro };
  const p = nav.passos[nav.prox], depois = nav.passos[nav.prox + 1];
  const m = geoOk(pos) ? Math.round(distanciaKm(pos, p.local) * 1000) : null;
  return { texto: textoManobra(p), seta: seta(p), metros: m, depois: depois ? textoManobra(depois) : '', erro: nav.erro };
}
