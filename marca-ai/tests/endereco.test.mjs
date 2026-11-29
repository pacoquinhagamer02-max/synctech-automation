import test from 'node:test';
import assert from 'node:assert/strict';
import { enderecoCurto, pontoDoEndereco, enderecoDoPonto } from '../js/endereco.js';

test('enderecoCurto monta rua, número, bairro e cidade', () => {
  assert.equal(enderecoCurto({ road: 'Rua Direita', house_number: '52', suburb: 'Centro', city: 'Mariana' }), 'Rua Direita, 52, Centro, Mariana');
  assert.equal(enderecoCurto(null), '');
});

test('pontoDoEndereco procura perto da partida e devolve o ponto', async () => {
  let url = '';
  const f = async u => { url = u; return { ok: true, json: async () => [{ lat: '-20.377', lon: '-43.416', address: { road: 'Rua X', city: 'Mariana' } }] }; };
  const p = await pontoDoEndereco('Rua X, 10, Centro', { lat: -20.38, lon: -43.41 }, f);
  assert.deepEqual(p, { lat: -20.377, lon: -43.416, nome: 'Rua X, Mariana' });
  assert.match(url, /countrycodes=br/); assert.match(url, /bounded=1/);
});

test('endereço curto demais ou resposta ruim não vira ponto', async () => {
  assert.equal(await pontoDoEndereco('Rua', null, async () => { throw new Error('não devia chamar'); }), null);
  assert.equal(await pontoDoEndereco('Rua Nenhuma 999', null, async () => ({ ok: true, json: async () => [] })), null);
  assert.equal(await enderecoDoPonto({ lat: 'x' }), '');
});
