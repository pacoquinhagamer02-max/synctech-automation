import test from 'node:test';
import assert from 'node:assert/strict';
import { textoManobra, buscarPassos, iniciarNav, atualizarNav, painelNav, pararNav, alternarVoz } from '../js/navegacao.js';

test('manobras em português', () => {
  assert.equal(textoManobra({ tipo: 'turn', mod: 'right', nome: 'Rua São José' }), 'Vire à direita na Rua São José');
  assert.equal(textoManobra({ tipo: 'roundabout', saida: 2, nome: '' }), 'Na rotatória, pegue a 2ª saída');
  assert.equal(textoManobra({ tipo: 'arrive' }), 'Você chegou ao destino');
});

const osrm = { code: 'Ok', routes: [{ legs: [{ steps: [
  { maneuver: { type: 'depart', location: [-43.5000, -20.3800] }, name: 'Rua A' },
  { maneuver: { type: 'turn', modifier: 'left', location: [-43.5010, -20.3810] }, name: 'Rua B' },
  { maneuver: { type: 'arrive', location: [-43.5030, -20.3830] }, name: '' }] }] }] };
const f = async () => ({ ok: true, json: async () => osrm });

test('busca as manobras e avança conforme a moto anda', async () => {
  const p = await buscarPassos({ lat: -20.38, lon: -43.5 }, { lat: -20.383, lon: -43.503 }, f);
  assert.equal(p.length, 3);
  alternarVoz(); // sem voz no teste
  iniciarNav();
  const alvo = { lat: -20.383, lon: -43.503 };
  atualizarNav({ lat: -20.3800, lon: -43.5000 }, alvo, f);
  await new Promise(r => setTimeout(r, 10));
  atualizarNav({ lat: -20.3802, lon: -43.5002 }, alvo, f);
  assert.match(painelNav({ lat: -20.3802, lon: -43.5002 }).texto, /esquerda na Rua B/);
  atualizarNav({ lat: -20.38101, lon: -43.50101 }, alvo, f); // passou a curva
  assert.equal(painelNav({ lat: -20.38101, lon: -43.50101 }).seta, 'chegada');
  pararNav();
  assert.equal(painelNav(null), null);
});
