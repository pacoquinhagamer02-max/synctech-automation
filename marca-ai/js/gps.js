// GPS do motoboy: liga quando ele está online OU tem corrida em andamento, mede o km de verdade da corrida
// e avisa quando chega na loja. A posição fica no aparelho e, com corrida em andamento, vai pra empresa
// da corrida e pro link do cliente.
//
// Correções de 30/11/2026 (o GPS "sumia" depois do aceite):
// - leitura com precisão ruim (100–1500 m, comum em rua estreita, dentro de loja ou sem sinal bom) não é
//   mais jogada fora: ela mostra onde o motoboy está no mapa. Só não conta km nem dispara chegada;
// - demora pra achar o sinal (erro 3) ou sinal perdido (erro 2) NÃO desliga mais o GPS: ele continua tentando;
// - vigia: se passar 45 s sem leitura nenhuma, o acompanhamento é reiniciado sozinho;
// - ao voltar pro app (estava minimizado ou com a tela apagada), o GPS é reiniciado na hora.
import { distanciaKm, r2 } from './regras.js';
import { criarFiltroGps } from './rota.js';

let vigia = null;
let aoPontoAtual = null;
let ultimo = null;          // último ponto bom aceito, pra somar o km rodado
let ultimaGravacao = 0;
let ultimaLeitura = 0;
let cao = null;             // temporizador do vigia
let filtro = criarFiltroGps(); // tira a tremida do GPS (Kalman), como Uber e Google
let estado = 'desligado';   // desligado | pedindo | ligado | fraco | negado | sem-gps
const ouvintes = new Set();

export const PRECISAO_BOA_M = 80;     // leitura boa: conta km e dispara as cercas (chegada na loja, perto do cliente)
const PRECISAO_MAX_M = 1500;          // pior que isso não serve nem pra mostrar no mapa
const PASSO_MIN_KM = 0.015;           // tremida do GPS parado não conta como km
const SALTO_MAX_KM = 1;               // salto absurdo entre leituras (túnel, erro) não conta
const GRAVAR_A_CADA_MS = 10000;
const SEM_LEITURA_MS = 45000;

export const estadoGps = () => estado;
export const aoMudarGps = fn => { ouvintes.add(fn); return () => ouvintes.delete(fn); };
const mudarEstado = novo => { if (estado !== novo) { estado = novo; ouvintes.forEach(fn => fn(estado)); } };

function iniciarVigia() {
  vigia = navigator.geolocation.watchPosition(p => {
    ultimaLeitura = Date.now();
    const precisao = Math.round(p.coords.accuracy);
    if (!(precisao <= PRECISAO_MAX_M)) { mudarEstado('fraco'); return; }
    const boa = precisao <= PRECISAO_BOA_M;
    mudarEstado(boa ? 'ligado' : 'fraco');
    const bruto = { lat: p.coords.latitude, lon: p.coords.longitude, precisao, em: Date.now() };
    // Leitura fraca não passa pelo filtro (puxaria a posição boa pra longe); só mostra onde ele está.
    const ponto = boa ? filtro(bruto) : { ...bruto, fraco: true };
    let andou = 0;
    if (boa && ultimo) {
      const d = distanciaKm(ultimo, ponto);
      if (d < PASSO_MIN_KM) { if (Date.now() - ultimaGravacao < GRAVAR_A_CADA_MS) return; }
      else if (d <= SALTO_MAX_KM) andou = d;
    }
    if (boa && (!ultimo || andou)) ultimo = ponto;
    ultimaGravacao = Date.now();
    aoPontoAtual?.(ponto, r2(andou * 1000) / 1000);
  }, erro => {
    // Só a recusa da permissão desliga. Demora ou sinal perdido: continua tentando.
    if (erro.code === 1) { mudarEstado('negado'); desligarGps(true); return; }
    mudarEstado('sem-gps');
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
}

/**
 * Liga o acompanhamento. `aoPonto(ponto, kmAndado)` recebe cada leitura; `ponto.fraco` = precisão ruim
 * (mostra no mapa, não conta km nem cerca).
 */
export function ligarGps(aoPonto) {
  aoPontoAtual = aoPonto;
  if (vigia != null) return;
  if (!('geolocation' in navigator)) { mudarEstado('sem-gps'); return; }
  mudarEstado('pedindo');
  ultimaLeitura = Date.now();
  iniciarVigia();
  clearInterval(cao);
  cao = setInterval(() => {
    if (vigia == null || document.visibilityState !== 'visible') return;
    if (Date.now() - ultimaLeitura > SEM_LEITURA_MS) reiniciar();
  }, 15000);
}

function reiniciar() {
  if (vigia == null) return;
  navigator.geolocation.clearWatch(vigia);
  ultimaLeitura = Date.now();
  iniciarVigia();
}

/** A pessoa tocou em "tentar de novo" depois de recusar: pede a permissão outra vez. */
export function religarGps() {
  if (estado === 'negado') estado = 'desligado';
  if (aoPontoAtual) { desligarGps(true); ligarGps(aoPontoAtual); }
}

export function desligarGps(manterEstado = false) {
  if (vigia != null) navigator.geolocation.clearWatch(vigia);
  clearInterval(cao); cao = null;
  vigia = null; ultimo = null; filtro = criarFiltroGps();
  if (!manterEstado) mudarEstado('desligado');
}

// Voltou pro app (estava minimizado / tela apagada): o navegador costuma ter parado o GPS. Reinicia na hora.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reiniciar(); });
}

/** Leitura única (empresa marcando onde fica a loja). */
export function pegarPosicao() {
  return new Promise((ok, falha) => {
    if (!('geolocation' in navigator)) { falha(new Error('sem-gps')); return; }
    navigator.geolocation.getCurrentPosition(
      p => ok({ lat: p.coords.latitude, lon: p.coords.longitude, precisao: Math.round(p.coords.accuracy) }),
      e => falha(new Error(e.code === 1 ? 'negado' : 'sem-gps')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });
}
