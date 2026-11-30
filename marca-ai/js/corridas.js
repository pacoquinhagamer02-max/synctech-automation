// Ciclo da corrida: o único lugar que sabe como um chamado anda de "aberto" até "entregue".
//
// Interface (tudo devolve Promise<{ ok: true, ... } | { ok: false, motivo, ... }>):
//   chamar(dados)            empresa cria o chamado (frete, código e link de rastreio do cliente calculados aqui)
//   aceitar(id, perfil)      motoboy aceita
//   avancar(id, { codigo })  próxima etapa: chegou na loja → pegou o pedido → entregou (pede o código).
//                            Com várias paradas, cada entrega pede o código daquele cliente e a corrida
//                            só termina na última ({ etapa: 'parada', proxima } nas do meio)
//   noGps(ponto, kmAndado)   cada leitura do GPS: soma km da corrida, registra a chegada na loja sozinho
//                            e avisa uma vez quando o motoboy está chegando no cliente ({ chegandoCliente })
//   cancelar(id)             empresa cancela (paga deslocamento se o motoboy já aceitou; frete inteiro se ele já saiu com o pedido)
//   naoEntregue(id)          motoboy desiste de uma entrega impossível, depois de 20 min tentando (recebe o deslocamento)
//   gorjeta(id, valor)       empresa dá gorjeta, uma vez
//   avaliar(id, nota, tags)  motoboy avalia a empresa (nota 0 = pulou)
//   liberarCodigo(id)        empresa libera novas tentativas do código (depois de conferir com o cliente)
//
// Motivos de falha: indisponivel | ocupado | invalido | codigo-errado | bloqueado | recusado | sem-conexao
//
// Quem guarda os dados é o "armazém" (adaptador): no aparelho (modo demonstração) ou no servidor.
// Porta do armazém: lista() → corridas conhecidas; criar(corrida) → id; aplicar(id, mudanca) → grava
// ou lança { motivo }; publicarPosicao(ponto, corrida|null).
import { TENTAR_ENTREGA_MS, TABELA, LIMITES, ATIVOS, RAIO_CHEGADA_M, RAIO_CLIENTE_M, RAIOS_BUSCA, RAIO_BUSCA_PADRAO, COBRANCAS, MAX_PARADAS, podeIr, frete, taxaEspera, distanciaKm, perto, novoCodigo, tokenRastreio, r2 } from './regras.js';

// Uma entrega da corrida, com código e link de rastreio próprios.
function novaParada(p) {
  const cobranca = COBRANCAS.includes(p.cobranca) ? p.cobranca : 'pago';
  return {
    entrega: p.entrega, cliente: p.cliente || '', telCliente: p.telCliente || '', clienteGeo: p.clienteGeo || null, cobranca,
    cobrar: cobranca !== 'pago' ? Math.max(0, r2(+p.cobrar || 0)) : 0,
    troco: cobranca === 'dinheiro' ? Math.max(0, r2(+p.troco || 0)) : 0,
    codigo: novoCodigo(), rastreio: tokenRastreio(), entregueEm: null, foto: false
  };
}

const GRAVAR_KM_A_CADA_MS = 60000;

/**
 * @param {{ lista: () => Array, criar: (c: object) => Promise<string>, aplicar: (id: string, m: object) => Promise<void>,
 *           publicarPosicao: (ponto: object, corrida: object|null) => void }} armazem
 * @param {{ agora?: () => number }} [opcoes] relógio injetável (testes)
 */
export function criarCorridas(armazem, { agora = Date.now } = {}) {
  const tentativas = new Map(); // id -> { n, ate }
  const km = new Map();         // id -> km medido pelo GPS nesta sessão
  const kmGravadoEm = new Map();
  const avisadoCliente = new Set(); // corridas em que o aviso de "chegando no cliente" já saiu

  const ler = id => armazem.lista().find(c => c.id === id) || null;
  const minhaAtiva = () => armazem.lista().find(c => c.motoboy && ATIVOS.includes(c.status)) || null;
  const kmDe = c => r2(Math.max(km.get(c.id) || 0, c.kmReal || 0));
  const falha = (motivo, extra = {}) => ({ ok: false, motivo, ...extra });

  async function gravar(id, mudanca, extraOk = {}) {
    try { await armazem.aplicar(id, mudanca); return { ok: true, ...extraOk }; }
    catch (e) { return falha(['recusado', 'bloqueado'].includes(e?.motivo) ? e.motivo : 'sem-conexao'); }
  }

  const api = {
    async chamar(d) {
      const km = r2(+d.km);
      const lista = Array.isArray(d.paradas) && d.paradas.length ? d.paradas : [d];
      if (!d.empresa || !d.coleta || lista.length > MAX_PARADAS || lista.some(p => !p.entrega) || !(km >= LIMITES.kmMin && km <= LIMITES.kmMax)) return falha('invalido');
      const paradas = lista.map(novaParada);
      const corrida = {
        empresa: d.empresa, coleta: d.coleta, tel: d.tel || '', ...paradas[0], paradas, entregues: 0,
        km, obs: d.obs || '', chuva: !!d.chuva, volta: !!d.volta, valor: frete(km, !!d.chuva, !!d.volta, paradas.length), taxa: d.taxa ?? TABELA.taxaPlataforma,
        status: 'aberto', criadoEm: agora(), lojaGeo: d.lojaGeo || null,
        preferidos: d.preferidos || [], preferidosUid: d.preferidosUid || [],
        prioridadeAte: (d.preferidos?.length || d.preferidosUid?.length) ? agora() + 30000 : null, teste: !!d.teste, turno: !!d.turno,
        raioKm: RAIOS_BUSCA.includes(+d.raioKm) ? +d.raioKm : RAIO_BUSCA_PADRAO,
        tipo: ['delivery', 'entrega', 'corrida'].includes(d.tipo) ? d.tipo : 'delivery'
      };
      try { return { ok: true, id: await armazem.criar(corrida) }; }
      catch (e) { return falha(e?.motivo === 'recusado' ? 'recusado' : 'sem-conexao'); }
    },

    async aceitar(id, perfil) {
      const c = ler(id);
      if (!c || !podeIr(c.status, 'aceito')) return falha('indisponivel');
      if (minhaAtiva()) return falha('ocupado');
      const r = await gravar(id, { status: 'aceito', motoboy: perfil.nome, moto: perfil.moto || '', placa: perfil.placa || '', aceitoEm: agora() });
      // Servidor recusou: outro motoboy chegou primeiro.
      return r.ok || r.motivo !== 'recusado' ? r : falha('indisponivel');
    },

    async avancar(id, { codigo = '', porGps = false } = {}) {
      const c = ler(id);
      if (!c) return falha('indisponivel');
      const t = agora();
      if (c.status === 'aceito') {
        return gravar(id, { status: 'coleta', chegouEm: t, chegadaGps: !!porGps, kmReal: kmDe(c) }, { etapa: 'coleta' });
      }
      if (c.status === 'coleta') {
        const espera = taxaEspera({ ...c, coletouEm: t });
        return gravar(id, { status: 'coletado', coletouEm: t, espera, kmReal: kmDe(c) }, { etapa: 'coletado', espera });
      }
      if (c.status === 'coletado') {
        const tt = tentativas.get(id) || { n: 0, ate: 0 };
        if (tt.ate > t) return falha('bloqueado');
        if (!/^\d{4}$/.test(String(codigo))) return falha('invalido');
        const n = c.paradas?.length || 1, i = c.entregues || 0, ultima = i >= n - 1;
        const r = await gravar(id, ultima
          ? { status: 'entregue', entregueEm: t, entregues: n, codigoInformado: String(codigo), kmReal: kmDe(c) }
          : { entregues: i + 1, paradaEm: t, codigoInformado: String(codigo), kmReal: kmDe(c) },
        ultima ? { etapa: 'entregue' } : { etapa: 'parada', feitas: i + 1, total: n });
        if (r.ok) { tentativas.delete(id); if (ultima) km.delete(id); return r; }
        if (r.motivo !== 'recusado') return r;
        tt.n += 1;
        if (tt.n >= LIMITES.tentativasCodigo) { tentativas.set(id, { n: 0, ate: t + LIMITES.bloqueioCodigoMs }); return falha('bloqueado'); }
        tentativas.set(id, tt);
        return falha('codigo-errado', { restam: LIMITES.tentativasCodigo - tt.n });
      }
      return falha('indisponivel');
    },

    async noGps(ponto, kmAndado = 0) {
      const c = minhaAtiva();
      armazem.publicarPosicao(ponto, c);
      if (!c) return { ok: true };
      // Leitura fraca (precisão ruim) só mostra a posição no mapa: não conta km nem dispara as cercas.
      if (ponto.fraco) return { ok: true };
      const total = r2(kmDe(c) + kmAndado);
      km.set(c.id, total);
      // Chegada automática: dentro do raio da loja, a espera começa a contar (prova pro motoboy).
      if (c.status === 'aceito' && c.lojaGeo && distanciaKm(ponto, c.lojaGeo) * 1000 <= RAIO_CHEGADA_M) {
        const r = await api.avancar(c.id, { porGps: true });
        return r.ok ? { ok: true, chegouNa: c.empresa } : r;
      }
      // Cerca no cliente: avisa uma vez pra já ir pedindo o código.
      let chegandoCliente = false;
      const parada = `${c.id}:${c.entregues || 0}`;
      if (c.status === 'coletado' && !avisadoCliente.has(parada) && perto(ponto, c.clienteGeo, RAIO_CLIENTE_M)) {
        avisadoCliente.add(parada); chegandoCliente = true;
      }
      if (kmAndado && agora() - (kmGravadoEm.get(c.id) || 0) > GRAVAR_KM_A_CADA_MS) {
        kmGravadoEm.set(c.id, agora());
        const r = await gravar(c.id, { kmReal: total });
        return chegandoCliente ? { ...r, chegandoCliente } : r;
      }
      return { ok: true, chegandoCliente };
    },

    async cancelar(id) {
      const c = ler(id);
      if (!c || !podeIr(c.status, 'cancelado')) return falha('indisponivel');
      const compensacao = c.status === 'aberto' ? 0 : c.status === 'coletado' ? c.valor : TABELA.deslocamentoCancelado;
      const r = await gravar(id, { status: 'cancelado', canceladoEm: agora(), compensacao }, { compensacao });
      return r.ok || r.motivo !== 'recusado' ? r : falha('indisponivel');
    },

    // Motoboy devolve a corrida antes de pegar o pedido: ela volta pra fila e outro motoboy pode aceitar.
    async devolver(id) {
      const c = ler(id);
      if (!c || !['aceito', 'coleta'].includes(c.status)) return falha('indisponivel');
      const r = await gravar(id, { status: 'aberto', motoboyUid: null, motoboy: '', moto: '', placa: '', aceitoEm: null });
      if (r.ok) km.delete(id);
      return r;
    },

    async naoEntregue(id) {
      const c = ler(id);
      if (!c || c.status !== 'coletado') return falha('indisponivel');
      const falta = (c.coletouEm || 0) + TENTAR_ENTREGA_MS - agora();
      if (falta > 0) return falha('cedo', { minutos: Math.ceil(falta / 60000) });
      const compensacao = TABELA.deslocamentoCancelado;
      const r = await gravar(id, { status: 'cancelado', canceladoEm: agora(), compensacao, naoEntregue: true }, { compensacao });
      if (r.ok) km.delete(id);
      return r;
    },

    async gorjeta(id, valor) {
      const c = ler(id);
      if (!LIMITES.gorjetas.includes(valor)) return falha('invalido');
      if (!c || c.status !== 'entregue' || c.gorjeta) return falha('indisponivel');
      return gravar(id, { gorjeta: valor });
    },

    async liberarCodigo(id) {
      const c = ler(id);
      if (!c || c.status !== 'coletado') return falha('indisponivel');
      tentativas.delete(id);
      return gravar(id, { tentativas: 0 });
    },

    async avaliar(id, nota, tags = []) {
      const c = ler(id);
      if (!c || c.status !== 'entregue' || c.avaliado) return falha('indisponivel');
      const n = Math.round(+nota);
      if (!(n >= 0 && n <= 5)) return falha('invalido');
      return gravar(id, { avaliado: true, nota: n, tags: tags.slice(0, 6) });
    }
  };
  return api;
}
