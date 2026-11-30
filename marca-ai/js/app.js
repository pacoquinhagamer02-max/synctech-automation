// Telas e ações do MotoExpress.
import { TABELA, LIMITES, ATIVOS, TAGS_BOAS, TAGS_RUINS, podeIr, frete, taxaEspera, ganho, quandoGanhou, mesmoDia,
  custoKm, resumoDia, saldo, reputacao, novoCodigo, r2, ticketMedio, mensagemCliente, resumoMes, informeMes, faixasHorario,
  kmEstimado, etaMin, extrairGeo, PLANOS, taxaChamado, custoPlanos, kmCorrida,
  COBRANCAS, trocoLevar, avisoCobranca, estimativaCorrida, linkRastreio,
  alcance, raioOnda, perto, disponiveisNoRaio, RAIOS_MOTOBOY, RAIOS_BUSCA, RAIO_CONFERE_CHEGADA_M, RAIO_CLIENTE_M,
  TIPOS, NOME_TIPO, MAX_PARADAS, ABERTO_VALE_MS, FALTA_TURNO_MS, TENTAR_ENTREGA_MS, compensacaoTurno, distanciaKm, ordenarParadas, kmRota, TURNO, valorTurno, ganhoTurno, turnoAgora, relatorioEmpresa, csvEmpresa } from './regras.js';
import { ligarGps, desligarGps, religarGps, estadoGps, aoMudarGps, pegarPosicao } from './gps.js';
import { mapaVivo, montarMapas, infoRota, aoMudarRota, definirNavegacao } from './mapa-vivo.js';
import { buscarRota } from './rota.js';
import { enderecoDoPonto, pontoDoEndereco, manterTelaAcesa } from './endereco.js';
import { navAtiva, vozLigada, iniciarNav, pararNav, alternarVoz, atualizarNav, painelNav, aoMudarNav } from './navegacao.js';
import * as nuvem from './nuvem.js';
import { ligarEfeitos } from './efeitos.js';
import { instalar, jaInstalado, ehIphone, aoMudarInstalar } from './instalar.js';
import { criarCorridas } from './corridas.js';
import { criarTurnos } from './turnos.js';
import { armazemLocal, armazemMisto } from './armazens.js';
import { limparPerfil, limparEmpresa, texto, numero, geo } from './esquema.js';
import { S, transacao, aoMudar, sessao } from './store.js';
import { esc, brl, km, mmss, hora, dia, ic, fone, mapsUrl, wazeUrl, html, toast, anunciar, dialogo, fecharDialogo, confirmar, bipe, urlScript } from './ui.js';

const $ = s => document.querySelector(s);

// Ninguém pode abrir o app escondido dentro de outro site (clique enganado). No Netlify o cabeçalho
// frame-ancestors já barra; o espelho do GitHub Pages não manda cabeçalho, então o app se recusa aqui.
if (window.top !== window.self) { document.documentElement.hidden = true; throw new Error('MotoExpress não abre dentro de outro site.'); }

/* ============ Escrita segura ============ */
function mudar(fn) {
  try { return transacao(fn); } catch {
    toast('A memória do aparelho encheu. Apague dados antigos do navegador e tente de novo.');
    return false;
  }
}

/* ============ Consultas ============ */
const corridaAtiva = () => S().calls.find(c => c.motoboy && ATIVOS.includes(c.status));
const aAvaliar = () => S().calls.find(c => c.motoboy && c.status === 'entregue' && !c.avaliado);
// Chamados abertos que o motoboy ainda não recusou, do mais antigo pro mais novo.
// Como no "Rotas disponíveis" do iFood, ele pode escolher qual quer ver primeiro.
let escolhida = null;
// Chamado com prioridade pros favoritos da loja só aparece pros outros depois que a janela acaba.
const visivelPraMim = c => !c.preferidos.length || c.preferidos.includes(S().profile.nome) || !c.prioridadeAte || c.prioridadeAte <= Date.now();
// Posição do motoboy só vale se for recente (2 min).
const posicaoAtual = () => (S().posicao && Date.now() - S().posicao.em < 120000 ? S().posicao : null);
// Como Uber Flash/99/iFood: só toca o que está dentro do raio dele e da onda atual do chamado,
// da loja mais perto pra mais longe (sem GPS, não dá pra filtrar: vem tudo, do mais antigo pro mais novo).
const ofertasAbertas = () => {
  const pos = posicaoAtual(), raio = S().profile.raio, agora = Date.now();
  return S().calls
    .filter(c => c.status === 'aberto' && agora - c.criadoEm < ABERTO_VALE_MS && !S().recusados.includes(c.id) && visivelPraMim(c))
    .map(c => ({ c, a: alcance(c, pos, raio, agora) }))
    .filter(x => x.a.ok)
    .sort((x, y) => (x.a.km ?? Infinity) - (y.a.km ?? Infinity) || x.c.criadoEm - y.c.criadoEm)
    .map(x => x.c);
};
const ateLoja = c => (posicaoAtual() && c.lojaGeo ? kmEstimado(posicaoAtual(), c.lojaGeo) : null);
const coordTxt = g => `${g.lat.toFixed(6)},${g.lon.toFixed(6)}`;
const hojeTxt = () => new Date().toLocaleDateString('sv');
const CHECKLIST = ['Pneus calibrados', 'Freio da frente e de trás', 'Farol, lanterna e seta', 'Capacete e viseira', 'Celular carregado e suporte firme'];
const feitosNoMes = () => resumoMes(S().calls, S().empresa.nome).total;
const taxaAgora = () => taxaChamado(S().empresa.plano, feitosNoMes());
const ofertaAtual = () => { const l = ofertasAbertas(); return l.find(c => c.id === escolhida) || l[0]; };

// Mapa do GPS (modelo Uber/iFood) em toda corrida: rota pelas ruas, recalculada quando o motoboy sai do caminho.
// Sem localização salva da loja ou do cliente, o mapa mostra o que tiver (a moto, a loja) e avisa o que falta.
const FASE_MAPA = { aceito: 'loja', coleta: 'naloja', coletado: 'cliente' };
function mapaCorrida(c, fase, moto) {
  const rotulo = fase === 'oferta' ? `Mapa: rota da ${c.empresa} até o cliente` : fase === 'loja' ? `Mapa: caminho até a ${c.empresa}` : fase === 'naloja' ? `Mapa: ${c.empresa} e o ponto de entrega` : 'Mapa: caminho até o cliente';
  const falta = fase === 'loja' ? !c.lojaGeo : fase === 'oferta' ? !(c.lojaGeo && c.clienteGeo) : !c.clienteGeo;
  // Antes do aceite, o servidor esconde o ponto do cliente (privacidade): ele existe, só aparece depois.
  const escondido = !c.clienteGeo && c.temGeoCliente;
  const aviso = !falta ? '' : `<p class="mapa-aviso">${fase === 'loja' || (fase === 'oferta' && !c.lojaGeo) ? 'A loja não salvou a localização no GPS. Use o endereço no Google Maps ou no Waze.'
    : escondido ? 'O ponto exato do cliente aparece no mapa depois que você aceitar.' : 'O cliente ainda não tem o ponto exato no mapa. Use o endereço no Google Maps ou no Waze.'}</p>`;
  return mapaVivo(c.id, { loja: c.lojaGeo, cliente: c.clienteGeo, moto, fase, rotulo }) + aviso;
}
// Quanto falta: pela rota das ruas quando ela já chegou; senão, estimativa em linha reta.
function faltaAte(c, pos, alvo) {
  const r = infoRota(c.id);
  if (r?.min != null && pos) return { km: r.km, min: r.min };
  if (!pos || !alvo) return null;
  const d = kmEstimado(pos, alvo);
  return { km: d, min: etaMin(d) };
}
const minTxt = n => (n === 1 ? '1 minuto' : `uns ${n} min`);
const emPausa = () => S().pausaAte && S().pausaAte > Date.now();
const meusGanhos = () => S().calls.filter(c => c.motoboy && ganho(c) > 0);

// Link do mapa ao vivo pro cliente (como o do iFood Sob Demanda e da Lalamove).
const linkMapaCliente = c => linkRastreio(location.href, c.rastreio);
function linkCliente(c) {
  return `https://wa.me/${fone(c.telCliente)}?text=${encodeURIComponent(mensagemCliente(c, linkMapaCliente(c)))}`;
}
// Resumo da cobrança na porta do cliente, pro motoboy e pra loja.
function textoCobranca(c, paraMotoboy) {
  if (c.cobranca === 'maquininha') return `Cobrar ${c.cobrar ? brl(c.cobrar) : 'o pedido'} na maquininha${paraMotoboy ? '. Pegue a maquininha na loja.' : '.'}`;
  if (c.cobranca === 'dinheiro') {
    const t = trocoLevar(c);
    return `Cobrar ${c.cobrar ? brl(c.cobrar) : 'o pedido'} em dinheiro${c.troco > 0 ? ` (troco pra ${brl(c.troco)})` : ''}.${paraMotoboy && t ? ` Leve ${brl(t)} de troco.` : ''}`;
  }
  return '';
}

/* ============ Navegação ============ */
const ABAS = {
  moto: [['corridas', 'Corridas', 'moto'], ['ganhos', 'Ganhos', 'carteira'], ['apoio', 'Apoio', 'escudo'], ['perfil', 'Perfil', 'perfil']],
  empresa: [['inicio', 'Início', 'casa'], ['chamados', 'Pedidos', 'lista'], ['novo', 'Chamar', 'mais'], ['rastreio', 'Rastreio', 'rota'], ['loja', 'Perfil', 'perfil']]
};
const TITULOS = { corridas: 'Corridas', ganhos: 'Seus ganhos', apoio: 'Apoio e segurança', perfil: 'Seu perfil', novo: 'Chamar motoboy', chamados: 'Seus pedidos', loja: 'Dados da empresa', inicio: 'Início', rastreio: 'Rastreio' };
// Modo sol: preferência deste aparelho (só conveniência, não é dado do app).
let tema = (() => { try { return localStorage.getItem('marcaai:tema') === 'noite' ? 'noite' : 'sol'; } catch { return 'sol'; } })();
function aplicarTema() {
  document.documentElement.dataset.tema = tema;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', tema === 'sol' ? '#FFFFFF' : '#0E0F12');
}
aplicarTema();

// Rascunho pra "Chamar de novo": preenche o formulário uma vez e some.
let rascunho = null;
const TXT_TIPO = {
  delivery: { h: 'Chamar delivery', coleta: 'Retirada', entrega: 'Entrega', cliente: 'Cliente', tel: 'WhatsApp do cliente', cta: 'Chamar delivery',
    obs: 'Ex.: pedido grande, levar bag térmica, troco pra R$ 50…' },
  entrega: { h: 'Chamar entrega', coleta: 'Retirada', entrega: 'Entrega', cliente: 'Quem recebe', tel: 'WhatsApp de quem recebe', cta: 'Chamar entrega',
    obs: 'Ex.: envelope de documentos, caixa pequena, frágil…' },
  corrida: { h: 'Chamar corrida de moto', coleta: 'Buscar o passageiro em', entrega: 'Levar até', cliente: 'Passageiro', tel: 'WhatsApp do passageiro', cta: 'Chamar corrida de moto',
    obs: 'Ex.: passageiro com mochila, ponto de referência…' }
};
const ICONE_TIPO = { delivery: 'loja', entrega: 'caixa', corrida: 'perfil' };
const DESC_TIPO = { delivery: 'Comida e pedidos', entrega: 'Pacotes e documentos', corrida: 'Levar uma pessoa' };
// Entregas a mais do chamado em montagem (a 1ª fica nos campos principais do formulário).
let paradasExtra = [];
// Período do relatório da loja.
let periodo = 'mes';

// O papel fica guardado no aparelho: fechar o app pela lista de recentes apaga a sessão e, no meio de uma
// corrida, o app voltava pra tela de boas-vindas sem GPS. (?aba = teste com uma conta por aba: só na sessão.)
const PAPEIS = ['moto', 'empresa'];
const modoAba = new URLSearchParams(location.search).has('aba');
const papelLembrado = () => { if (modoAba) return null; try { const v = localStorage.getItem('motoexpress:papel'); return PAPEIS.includes(v) ? v : null; } catch { return null; } };
const lembrarPapel = p => { if (modoAba) return; try { p ? localStorage.setItem('motoexpress:papel', p) : localStorage.removeItem('motoexpress:papel'); } catch {} };
let papel = sessao.get('papel', PAPEIS) || papelLembrado();
let aba = papel ? sessao.get('aba', ABAS[papel].map(a => a[0])) || ABAS[papel][0][0] : null;

function entrar(p) {
  papel = p; sessao.set('papel', p); lembrarPapel(p);
  nuvem.conectar(p);
  aba = ABAS[p][0][0]; sessao.set('aba', aba);
  montar();
}
function irAba(a) {
  if (!ABAS[papel].some(x => x[0] === a)) return;
  aba = a; sessao.set('aba', a); montar(); scrollTo(0, 0);
  $('#view h1')?.focus();
}

function montar() {
  const app = $('#app');
  if (!papel) { html(app, telaBoasVindas()); return; }
  const quem = papel === 'moto' ? (S().profile.nome || 'Motoboy') : (S().empresa.nome || 'Empresa');
  html(app, `
    <a class="pular" href="#view">Pular pro conteúdo</a>
    <header class="top">
      <div class="top-linha">
        <div class="logo" translate="no">${ic('pin', 'class="pin"')}MotoExpress</div>
        <button class="tema" role="switch" data-act="tema" aria-checked="${tema === 'sol'}" aria-label="Modo sol, tela clara pra ler no sol">${ic('sol')}<span>Modo sol</span><i class="mini-chave" aria-hidden="true"></i></button>
      </div>
      <div class="top-sub">
        <span class="quem">${esc(quem)}</span>
        <button class="link pq" data-act="trocar">Trocar perfil</button>
        ${jaInstalado() ? '' : `<button class="link pq atalho-instalar" data-act="instalar" data-instalar>${ic('baixar')}Instalar</button>`}
        <span class="top-status" data-live="nuvem-status"></span>
      </div>
    </header>
    <main id="view" class="cascata" data-tela="${papel}-${aba}"><h1 class="vh" tabindex="-1">${TITULOS[aba]}</h1>${VIEWS[papel][aba]()}</main>
    ${barraInstalar()}
    <nav class="tabs" aria-label="Seções">${ABAS[papel].map(([id, nome, i]) =>
      `<button data-act="aba" data-aba="${id}" ${id === aba ? 'aria-current="page"' : ''}>${ic(i)}${nome}<span data-badge="${id}"></span></button>`).join('')}</nav>`);
  refresh();
}

/* ============ Instalar na tela inicial ============ */
// Barra que aparece sozinha enquanto o app não está instalado. "Agora não" esconde por 3 dias.
const CHAVE_INSTALAR = 'motoexpress:instalar-fechado';
function barraFechada() {
  try { return Date.now() - (+localStorage.getItem(CHAVE_INSTALAR) || 0) < 3 * 86400000; } catch { return false; }
}
const barraInstalar = () => (jaInstalado() || barraFechada() ? '' : `<aside class="barra-instalar" data-instalar data-barra-instalar aria-label="Instalar o app">
    <img src="icons/icon-192.png" alt="" width="44" height="44">
    <div class="barra-instalar-txt"><b>Instale o MotoExpress</b><small>Ícone na tela inicial, abre em tela cheia</small></div>
    <button class="btn btn-sinal btn-sm" data-act="instalar">${ic('baixar')}Instalar</button>
    <button class="barra-instalar-x" data-act="fecharInstalar" aria-label="Agora não">×</button>
  </aside>`);
const cartaoInstalar = () => (jaInstalado() ? '' : `<section class="bloco instalar" data-instalar>
    <div class="instalar-icone" aria-hidden="true"><img src="icons/icon-192.png" alt="" width="52" height="52"></div>
    <div><h2>MotoExpress na tela inicial</h2><p class="sub">Abre com um toque, em tela cheia, igual app de loja.</p></div>
    <button class="btn btn-sinal btn-sm" data-act="instalar">${ic('baixar')}Instalar</button>
  </section>`);
function passoAPasso() {
  const iphone = ehIphone();
  return `<h3 id="dlg-titulo">Pôr o MotoExpress na tela inicial</h3>
    <ol class="passo-a-passo">${(iphone
      ? [`Toque no botão <b>Compartilhar</b> ${ic('compartilhar', 'class="em-linha"')} (embaixo no Safari, em cima no Chrome).`,
         'Role a lista e toque em <b>Adicionar à Tela de Início</b>.',
         'Toque em <b>Adicionar</b>. O ícone amarelo aparece na sua tela inicial.']
      : ['Toque no menu <b>⋮</b> do navegador (canto de cima).',
         'Toque em <b>Instalar app</b> ou <b>Adicionar à tela inicial</b>.',
         'Confirme. O ícone amarelo aparece na sua tela inicial.']).map(t => `<li>${t}</li>`).join('')}</ol>
    ${iphone ? '<p class="sub mt8">No iPhone, a Apple só deixa fazer isso pelo menu Compartilhar.</p>'
      : matchMedia('(pointer: coarse)').matches ? '' : '<p class="sub mt8">No computador, procure o ícone de instalar na barra de endereço.</p>'}
    <button class="btn btn-sinal btn-sm mt14" data-act="fechar">Entendi</button>`;
}
aoMudarInstalar(() => document.querySelectorAll('[data-instalar]').forEach(el => { el.hidden = jaInstalado(); }));

/* ============ Boas-vindas ============ */
function telaBoasVindas() {
  const porKm = brl(frete(5) / 5);
  return `<main class="welcome cascata" data-tela="boas-vindas">
    <div class="logo">${ic('pin', 'class="pin"')}</div>
    <h1 class="marca" translate="no">Moto<br><em>Express</em></h1>
    <p class="lead">O app de entrega que trabalha pro motoboy.</p>
    <figure class="vitrine" aria-label="Exemplo de chamado: ${brl(frete(5))} por 5 km">
      <div class="placa" data-3d="14" data-giro aria-hidden="true">
        <div class="faixa-azul"><span>Novo chamado</span><span>5 km</span></div>
        <div class="valor num">${brl(frete(5))}</div>
        <div class="porkm">Você vê o valor antes de aceitar</div>
      </div>
      <div class="chao" aria-hidden="true"></div>
    </figure>
    <div class="escolha">
      <button class="btn btn-sinal" data-act="entrar" data-papel="moto">${ic('moto', 'width="26" height="26"')}Sou motoboy</button>
      <button class="btn btn-fantasma" data-act="entrar" data-papel="empresa">${ic('loja', 'width="24" height="24"')}Sou empresa, quero chamar motoboy</button>
      ${jaInstalado() ? '' : `<button class="link-instalar" data-act="instalar" data-instalar>${ic('baixar')}Pôr o app na tela inicial do celular</button>`}
    </div>
    <section class="simulador" aria-labelledby="sim-rot">
      <h2 class="olho" id="sim-rot">Quanto custa uma entrega</h2>
      <div class="sim-linha">
        <div class="raio" role="radiogroup" aria-label="Distância da entrega">${[2, 4, 6, 8].map(k =>
          `<button type="button" role="radio" data-act="simKm" data-k="${k}" aria-checked="${k === 4}">${k} km</button>`).join('')}</div>
        <div class="sim-valor"><b class="num" data-sim-valor aria-live="polite">${brl(frete(4))}</b><small>vai inteiro pro motoboy</small></div>
      </div>
      <p class="sub">Precisa que ele volte com a maquininha? <b data-sim-volta>${brl(frete(4, false, true))}</b> com a volta. Sem mensalidade obrigatória.</p>
    </section>
    <div class="faixas" aria-hidden="true"><i></i></div>
    <h2 class="olho">O combinado com quem pilota</h2>
    <ul class="painel">
      <li class="destaque"><b class="num">${porKm}<small>/km</small></b><span>O valor e o R$ por km aparecem antes de você aceitar.</span></li>
      <li><b class="num">100%</b><span>do frete é seu. A taxa do app quem paga é a empresa.</span></li>
      <li><b class="num">0</b><span>punição por recusar. Sem bloqueio, sem perder vez.</span></li>
      <li><b class="num">${TABELA.esperaGratisMin}<small> min</small></b><span>de balcão. Passou disso, a espera é paga.</span></li>
      <li><b class="num">Pix</b><span>Saque na hora, sem taxa.</span></li>
    </ul>
    <p class="demo">${nuvem.nuvemLigada() ? 'Funciona entre celulares: abra num celular como empresa e em outro como motoboy.' : 'Modo demonstração: os dados ficam neste aparelho.'}</p>
  </main>${barraInstalar()}`;
}

/* ============ Views (estrutura fixa; partes vivas em data-live) ============ */
const campo = (nome, rot, valor, tipo = 'text', extra = '') =>
  `<label class="campo"><span>${rot}</span><input class="inp" name="${nome}" type="${tipo}" value="${esc(valor)}" ${extra}></label>`;

function formEmpresa(titulo, texto, rotulo) {
  return `<form class="bloco" data-form="empresa" novalidate>
    <h2>${titulo}</h2>${texto ? `<p class="sub mb14">${texto}</p>` : ''}
    ${campo('nome', 'Nome da empresa', S().empresa.nome, 'text', `maxlength="${LIMITES.nome}" required autocomplete="organization"`)}
    ${campo('endereco', 'Endereço de retirada', S().empresa.endereco, 'text', `maxlength="${LIMITES.endereco}" autocomplete="street-address"`)}
    ${campo('tel', 'Telefone (o motoboy liga se precisar)', S().empresa.tel, 'tel', `inputmode="tel" maxlength="${LIMITES.tel}" autocomplete="tel"`)}
    <div class="campo"><span>Localização da loja no GPS</span>
      <button type="button" class="btn btn-fantasma btn-sm" data-act="geoLoja">${ic('nav')}${S().empresa.geo ? 'Atualizar com minha localização' : 'Usar minha localização (estou na loja)'}</button>
      <small class="mudo dica" data-geo-loja>${S().empresa.geo ? 'Salva. O motoboy recebe a rota exata e o GPS registra a chegada dele.' : 'Recomendado: com ela o app calcula a distância sozinho e confirma a chegada do motoboy.'}</small>
    </div>
    <p class="erro" data-erro role="alert"></p>
    <button class="btn btn-sinal" type="submit">${rotulo}</button>
  </form>`;
}

/* ============ Várias paradas no mesmo chamado ============ */
const PAGAMENTOS = [['pago', 'Já pago'], ['dinheiro', 'Dinheiro'], ['maquininha', 'Maquininha']];
const campoParada = (p, i) => `<fieldset class="parada-extra" data-parada="${i}">
    <legend>Entrega ${i + 2}</legend>
    ${campo(`p${i}_entrega`, 'Endereço', p.entrega || '', 'text', `placeholder="Rua, número, bairro…" maxlength="${LIMITES.endereco}" list="enderecos" autocomplete="off"`)}
    ${campo(`p${i}_local`, 'Localização do cliente (opcional)', p.local || '', 'text', 'placeholder="Cole o link da localização…" maxlength="300" autocomplete="off" spellcheck="false"')}
    <div class="grade2">${campo(`p${i}_cliente`, 'Cliente', p.cliente || '', 'text', `maxlength="${LIMITES.nome}" autocomplete="off"`)}${campo(`p${i}_tel`, 'WhatsApp do cliente', p.tel || '', 'tel', `inputmode="tel" maxlength="${LIMITES.tel}" autocomplete="off"`)}</div>
    <div class="grade3">
      <label class="campo"><span>Pagamento</span><select class="inp" name="p${i}_cobranca">${PAGAMENTOS.map(([v, n]) => `<option value="${v}" ${(p.cobranca || 'pago') === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      ${campo(`p${i}_cobrar`, 'Cobrar (R$)', p.cobrar || '', 'number', 'step="0.01" min="0" max="5000" inputmode="decimal"')}
      ${campo(`p${i}_troco`, 'Troco pra', p.troco || '', 'number', 'step="1" min="0" max="5000" inputmode="decimal"')}
    </div>
    <button type="button" class="btn btn-fantasma btn-sm" data-act="tirarParada" data-i="${i}">Tirar a entrega ${i + 2}</button>
  </fieldset>`;
// Guarda o que já foi digitado nas entregas extras antes de redesenhar a lista.
function lerParadasExtra(f) {
  paradasExtra = paradasExtra.map((_, i) => ({
    entrega: f[`p${i}_entrega`]?.value || '', local: f[`p${i}_local`]?.value || '', cliente: f[`p${i}_cliente`]?.value || '',
    tel: f[`p${i}_tel`]?.value || '', cobranca: f[`p${i}_cobranca`]?.value || 'pago', cobrar: f[`p${i}_cobrar`]?.value || '', troco: f[`p${i}_troco`]?.value || ''
  }));
}
function desenharParadasExtra(f) {
  html(f.querySelector('[data-paradas]'), paradasExtra.map(campoParada).join(''));
  const n = paradasExtra.length + 1;
  f.querySelector('[data-act="maisParada"]').hidden = n >= MAX_PARADAS;
  $('#km-rot').textContent = n > 1 ? `Distância total da rota: loja e as ${n} entregas (km)` : 'Distância da loja até o cliente (km)';
  calcularRota(f);
  LIVE['em-preco']($('[data-live="em-preco"]'));
}
const origemGeo = f => extrairGeo(f?.coletaGeo?.value) || S().empresa.geo;
// Com a loja e todos os clientes no mapa, o app monta a rota mais curta e calcula o km sozinho.
function calcularRota(f) {
  if (!paradasExtra.length) return;
  const loja = origemGeo(f), aviso = f.querySelector('[data-geo-cliente]');
  const pontos = [{ clienteGeo: extrairGeo(f.localCliente.value) }, ...paradasExtra.map((_, i) => ({ clienteGeo: extrairGeo(f[`p${i}_local`]?.value) }))];
  const total = kmRota(loja, ordenarParadas(loja, pontos));
  if (total == null) { aviso.textContent = 'Com o link de localização de todos os clientes (e a da loja salva), o app monta a rota mais curta e calcula o km sozinho.'; return; }
  f.km.value = String(Math.min(LIMITES.kmMax, total));
  aviso.textContent = `Rota com ${pontos.length} entregas: ${km(total)} km pelas ruas (estimativa). O app manda o motoboy na ordem mais curta.`;
}

/* ============ Motoboy por turno ============ */
const diaCurto = t => new Date(t).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }).replace('.', '');
function linhaTurno(t, quem) {
  const agora = Date.now(), rodando = t.status === 'aceito' && t.inicio <= agora && t.fim > agora, acabou = t.status === 'aceito' && t.fim <= agora;
  const [rot, cls] = { aberto: ['Procurando motoboy', 'aberto'], aceito: rodando ? ['Em andamento', 'andando'] : acabou ? ['Terminou', 'entregue'] : ['Confirmado', 'andando'],
    concluido: ['Pago', 'entregue'], cancelado: ['Desmarcado', 'cancelado'] }[t.status];
  const quemTxt = quem === 'empresa' ? (t.motoboy ? `${esc(t.motoboy)}${t.placa ? `, placa ${esc(t.placa)}` : ''}` : 'Ainda sem motoboy') : `${esc(t.empresa)}, ${esc(t.coleta)}`;
  const acao = quem === 'empresa'
    ? (acabou ? `<button class="btn btn-sinal btn-sm" data-act="concluirTurno" data-id="${esc(t.id)}">Fechar turno e pagar ${brl(valorTurno(t))}</button>`
      : ['aberto', 'aceito'].includes(t.status) ? `<button class="btn btn-fantasma btn-sm" data-act="cancelarTurno" data-id="${esc(t.id)}">Desmarcar</button>${rodando && agora >= t.inicio + FALTA_TURNO_MS
        ? ` <button class="btn btn-fantasma btn-sm" data-act="faltouTurno" data-id="${esc(t.id)}">Motoboy não apareceu</button>` : ''}` : '')
    : (t.status === 'aberto' ? `<button class="btn btn-sinal btn-sm" data-act="aceitarTurno" data-id="${esc(t.id)}">Pegar este turno</button>`
      : acabou ? `<button class="btn btn-sinal btn-sm" data-act="concluirTurno" data-id="${esc(t.id)}">Fechar turno e receber</button>` : '');
  return `<li class="turno"><div class="turno-cab"><b>${diaCurto(t.inicio)}, ${hora(t.inicio)} às ${hora(t.fim)}</b><span class="pill ${cls}">${rot}</span></div>
    <small>${quemTxt}</small>
    <small>${brl(t.valorHora)} por hora, ${brl(valorTurno(t))} garantidos${t.status === 'cancelado' && t.compensacao ? `. Desmarcado depois do aceite: ${brl(t.compensacao)} pro motoboy` : ''}${t.faltou ? '. Marcado como falta do motoboy' : ''}</small>
    ${acao ? `<div class="mt8">${acao}</div>` : ''}</li>`;
}

/* ============ Relatório da loja ============ */
function datasPeriodo(p) {
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  if (p === '7d') { const de = new Date(hoje); de.setDate(de.getDate() - 6); return { de: +de, ate: Date.now() + 1, nome: 'últimos 7 dias' }; }
  const mes = new Date(hoje.getFullYear(), hoje.getMonth(), 1);
  if (p === 'passado') { const de = new Date(mes); de.setMonth(de.getMonth() - 1); return { de: +de, ate: +mes, nome: de.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }) }; }
  return { de: +mes, ate: Date.now() + 1, nome: mes.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }) };
}
const minOuTraco = v => (v != null ? `${v} min` : '–');

/* ============ Conta protegida pelo telefone ============ */
const telBonito = t => String(t).replace(/^\+55(\d{2})(\d{4,5})(\d{4})$/, '+55 ($1) $2-$3');
function cartaoConta() {
  if (!nuvem.nuvemLigada()) return '';
  return `<section class="bloco conta"><h2>Sua conta</h2>
    <p class="sub" data-live="conta-status"></p>
    <form data-form="sms" novalidate class="mt10">
      ${campo('tel', 'Seu celular', '', 'tel', 'placeholder="(31) 99999-9999" inputmode="tel" maxlength="20" autocomplete="tel"')}
      <div data-sms-codigo hidden>${campo('codigo', 'Código que chegou por SMS', '', 'text', 'inputmode="numeric" maxlength="6" autocomplete="one-time-code" spellcheck="false"')}</div>
      <div id="recaptcha-sms"></div>
      <p class="erro" data-erro role="alert"></p>
      <button class="btn btn-azul" type="submit">${ic('fone')}Receber código por SMS</button>
    </form></section>`;
}

const VIEWS = {
  moto: {
    corridas: () => `<div data-live="mb-status"></div><div data-live="mb-meta"></div><div data-live="mb-raio"></div><div data-live="mb-main" class="cascata"></div>`,
    ganhos: () => `<div data-live="mb-ganhos" class="cascata"></div>`,
    apoio: () => `
      <button class="sos" data-act="sos">${ic('alerta')}<span><b>SOS</b>Emergência, acidente ou assalto. Liga pra polícia, SAMU ou manda sua localização pro seu contato.</span></button>
      <div data-live="mb-apoio"></div>
      <section class="bloco"><h2>Seus direitos no MotoExpress</h2>
        <ul class="direitos">
          <li>${ic('check')}<span>Você vê empresa, distância e valor antes de aceitar.</span></li>
          <li>${ic('check')}<span>Recusar ou deixar passar não gera punição nem bloqueio.</span></li>
          <li>${ic('check')}<span>Espera no balcão acima de ${TABELA.esperaGratisMin} min vale ${brl(TABELA.esperaPorMin)} por minuto, somado automático.</span></li>
          <li>${ic('check')}<span>Empresa cancelou depois que você aceitou? Você recebe ${brl(TABELA.deslocamentoCancelado)} pelo deslocamento.</span></li>
          <li>${ic('check')}<span>Chuva: +${brl(TABELA.chuva)} por corrida.</span></li>
          <li>${ic('check')}<span>Você avalia a empresa. Os outros motoboys veem a nota antes de aceitar.</span></li>
        </ul>
      </section>`,
    perfil: () => {
      const p = S().profile;
      return `${cartaoInstalar()}${cartaoConta()}<form class="bloco" data-form="perfil" novalidate>
        <h2>Seus dados</h2>
        ${campo('nome', 'Seu nome', p.nome, 'text', `autocomplete="name" maxlength="${LIMITES.nome}" required`)}
        <div class="grade2">${campo('moto', 'Moto', p.moto, 'text', 'placeholder="Ex.: CG 160" maxlength="40"')}${campo('placa', 'Placa', p.placa, 'text', `placeholder="ABC1D23" spellcheck="false" autocomplete="off" maxlength="${LIMITES.placa}" autocapitalize="characters"`)}</div>
        ${campo('pix', 'Chave Pix pra receber', p.pix, 'text', `maxlength="${LIMITES.pix}" autocomplete="off" spellcheck="false"`)}
        <h2 class="mt8">Pra calcular seu lucro de verdade</h2>
        <div class="grade2">${campo('consumo', 'Sua moto faz (km/l)', p.consumo, 'number', 'step="0.1" min="5" max="120" inputmode="decimal"')}${campo('gasolina', 'Gasolina (R$/l)', p.gasolina, 'number', 'step="0.01" min="0.5" max="30" inputmode="decimal"')}</div>
        ${campo('meta', 'Meta do dia (R$)', p.meta, 'number', 'step="5" min="0" max="5000" inputmode="numeric"')}
        ${campo('oleoCada', 'Troca de óleo a cada (km)', p.oleoCada, 'number', 'step="100" min="100" max="20000" inputmode="numeric"')}
        <h2 class="mt8">Segurança</h2>
        ${campo('contato', 'WhatsApp de um contato de emergência', p.contato, 'tel', `placeholder="(31) 99999-9999" inputmode="tel" maxlength="${LIMITES.tel}" autocomplete="off"`)}
        <p class="erro" data-erro role="alert"></p>
        <button class="btn btn-sinal" type="submit">Salvar dados</button>
      </form>
      ${p.nome ? `<section class="bloco"><h2>Divulgue seu trabalho</h2><p class="sub mb14">Mande seu cartão pras lojas do bairro: nome, moto, placa e quantas entregas você já fez.</p>
        <button class="btn btn-azul" data-act="cartao">${ic('balao')}Compartilhar meu cartão</button></section>` : ''}`;
    }
  },
  empresa: {
    inicio: () => (S().empresa.nome ? '<div data-live="em-inicio" class="cascata"></div>'
      : formEmpresa('Comece pelos dados da sua empresa', 'Leva 30 segundos. O motoboy vê o nome e o endereço de retirada antes de aceitar.', 'Salvar dados')),
    rastreio: () => '<div data-live="em-rastreio"></div>',
    novo: () => {
      // Primeiro uso: a empresa se cadastra aqui mesmo, sem ser mandada pra outra aba.
      if (!S().empresa.nome) return formEmpresa('Comece pelos dados da sua empresa', 'Leva 30 segundos. O motoboy vê o nome e o endereço de retirada antes de aceitar.', 'Salvar e chamar motoboy');
      const rs = rascunho || {}; rascunho = null;
      const recentes = [...new Set(S().calls.filter(c => c.empresa === S().empresa.nome && !c.teste).sort((x, y) => y.criadoEm - x.criadoEm).map(c => c.entrega))].slice(0, 8);
      const tp = TIPOS.includes(rs.tipo) ? rs.tipo : 'delivery', tx = TXT_TIPO[tp];
      return `<form class="bloco" data-form="chamado" data-tipo="${tp}" novalidate>
        <h2 data-tipo-txt="h">${tx.h}</h2>
        <div class="campo"><span id="tipo-rot">O que você precisa?</span>
          <div class="raio segmentado tipos-raio" role="radiogroup" aria-labelledby="tipo-rot">${TIPOS.map(v =>
            `<button type="button" role="radio" data-act="tipo" data-v="${v}" aria-checked="${tp === v}">${ic(ICONE_TIPO[v])}${NOME_TIPO[v]}</button>`).join('')}</div>
          <input type="hidden" name="tipo" value="${tp}">
        </div>
        ${campo('coleta', tx.coleta, S().empresa.endereco, 'text', `placeholder="Endereço da sua loja…" maxlength="${LIMITES.endereco}" required autocomplete="off"`)}
        <input type="hidden" name="coletaGeo" value="">
        <button type="button" class="btn btn-fantasma btn-sm meu-local" data-act="minhaLocal">${ic('nav')}Usar minha localização agora</button>
        <small class="mudo dica" data-geo-coleta role="status">${S().empresa.geo ? 'Saindo da localização salva da loja.' : 'Toque acima pra marcar no mapa de onde o motoboy sai.'}</small>
        ${campo('entrega', tx.entrega, rs.entrega || '', 'text', `placeholder="Rua, número, bairro…" maxlength="${LIMITES.endereco}" required list="enderecos" autocomplete="off"`)}
        <datalist id="enderecos">${recentes.map(e => `<option value="${esc(e)}"></option>`).join('')}</datalist>
        <div class="campo"><span id="km-rot">Distância da loja até o cliente (km)</span>
          <div class="passo-km">
            <button type="button" class="btn btn-fantasma btn-sm" data-act="km" data-d="-0.5" aria-label="Diminuir meio quilômetro">−</button>
            <input class="inp num" name="km" type="number" value="${rs.km ?? 3}" step="0.1" min="${LIMITES.kmMin}" max="${LIMITES.kmMax}" inputmode="decimal" required aria-labelledby="km-rot">
            <button type="button" class="btn btn-fantasma btn-sm" data-act="km" data-d="0.5" aria-label="Aumentar meio quilômetro">+</button>
          </div>
        </div>
        ${campo('localCliente', 'Localização do cliente (opcional)', rs.localCliente || '', 'text', `placeholder="Cole o link da localização que ele mandou…" maxlength="300" autocomplete="off" spellcheck="false" aria-describedby="geo-cli"`)}
        <small id="geo-cli" class="mudo dica" data-geo-cliente>Com o link, o app calcula a distância e o motoboy vai direto no ponto certo.</small>
        <div class="grade2">
          ${campo('cliente', tx.cliente, rs.cliente || '', 'text', `placeholder="Ex.: Ana" maxlength="${LIMITES.nome}" autocomplete="off"`)}
          ${campo('telCliente', tx.tel, rs.telCliente || '', 'tel', `placeholder="(31) 9…" inputmode="tel" maxlength="${LIMITES.tel}" autocomplete="off"`)}
        </div>
        <label class="campo"><span>Observação pro motoboy</span><textarea class="inp" name="obs" maxlength="${LIMITES.obs}" placeholder="${tx.obs}" aria-describedby="obs-dica">${esc(rs.obs || '')}</textarea></label>
        <small id="obs-dica" class="mudo dica">Os motoboys leem isso antes de aceitar. Não coloque nome, telefone ou endereço do cliente aqui.</small>
        <div class="campo"><span id="pg-rot">Pagamento do cliente</span>
          <div class="raio" role="radiogroup" aria-labelledby="pg-rot">${[['pago', 'Já pago'], ['dinheiro', 'Dinheiro'], ['maquininha', 'Maquininha']].map(([v, n]) =>
            `<button type="button" role="radio" data-act="cobranca" data-v="${v}" aria-checked="${(rs.cobranca || 'pago') === v}">${n}</button>`).join('')}</div>
          <input type="hidden" name="cobranca" value="${esc(rs.cobranca || 'pago')}">
        </div>
        <div class="grade2" data-cobrar ${(rs.cobranca || 'pago') === 'pago' ? 'hidden' : ''}>
          ${campo('cobrar', 'Valor a cobrar (R$)', rs.cobrar || '', 'number', 'step="0.01" min="0" max="5000" inputmode="decimal" placeholder="Ex.: 37,50"')}
          <div data-troco ${(rs.cobranca || 'pago') !== 'dinheiro' ? 'hidden' : ''}>${campo('troco', 'Troco pra (R$)', rs.troco || '', 'number', 'step="1" min="0" max="5000" inputmode="decimal" placeholder="Ex.: 50"')}</div>
        </div>
        <div data-paradas>${paradasExtra.map(campoParada).join('')}</div>
        <button type="button" class="btn btn-fantasma btn-sm mb14" data-act="maisParada" ${paradasExtra.length + 1 >= MAX_PARADAS || tp === 'corrida' ? 'hidden' : ''}>${ic('mais')}Adicionar outra entrega na mesma corrida</button>
        <label class="check"><input type="checkbox" name="volta" ${rs.volta ? 'checked' : ''}> O motoboy volta pra loja depois (maquininha, troco ou devolução). Ele recebe +50% do frete.</label>
        <label class="check"><input type="checkbox" name="chuva"> Está chovendo (+${brl(TABELA.chuva)} pro motoboy)</label>
        ${S().empresa.favoritos.length ? (PLANOS[S().empresa.plano].favoritos
          ? `<label class="check"><input type="checkbox" name="soFavoritos" checked> Oferecer primeiro ${S().empresa.favoritos.length === 1 ? 'ao meu motoboy favorito' : `aos meus ${S().empresa.favoritos.length} motoboys favoritos`} (30 segundos)</label>`
          : `<p class="aviso">Chamar primeiro os seus motoboys favoritos é dos planos Loja e Pro. <button type="button" class="link" data-act="aba" data-aba="loja">Ver planos</button></p>`) : ''}
        <div class="campo"><span id="raio-rot">Buscar motoboy a até</span>
          <div class="raio" role="radiogroup" aria-labelledby="raio-rot">${RAIOS_BUSCA.map(n =>
            `<button type="button" role="radio" data-act="raioBusca" data-r="${n}" aria-checked="${S().empresa.raioBusca === n}">${n} km</button>`).join('')}</div>
          <small class="mudo dica">O chamado toca primeiro pra quem está a 2 km da loja, e o raio cresce a cada 30 s até esse limite.</small>
        </div>
        <div data-live="em-perto"></div>
        <div data-live="em-preco"></div>
        <p class="erro" data-erro role="alert"></p>
        <button class="btn btn-sinal" type="submit" data-cta data-tipo-txt="cta">${tx.cta}</button>
      </form>
      <div data-live="em-rep"></div>
      <section class="bloco"><h2>Motoboy por turno</h2>
        <p class="sub mb14">Reserve um motoboy pro horário de pico. Ele recebe um valor por hora garantido, seus chamados tocam primeiro pra ele, e cada entrega continua pagando o frete normal.</p>
        <form data-form="turno" novalidate>
          <div class="grade2">${campo('dia', 'Dia', hojeTxt(), 'date', `min="${hojeTxt()}"`)}${campo('hora', 'Começa às', '18:00', 'time', 'step="900"')}</div>
          <div class="grade2"><label class="campo"><span>Duração</span><select class="inp" name="horas">${[2, 3, 4, 5, 6, 8, 10, 12].map(h => `<option value="${h}" ${h === 4 ? 'selected' : ''}>${h} horas</option>`).join('')}</select></label>
            ${campo('valorHora', 'Valor por hora (R$)', 15, 'number', `step="0.5" min="${TURNO.valorHoraMin}" max="${TURNO.valorHoraMax}" inputmode="decimal"`)}</div>
          <p class="sub" data-turno-preco>4 horas a ${brl(15)}: ${brl(60)} garantidos pro motoboy.</p>
          <p class="erro" data-erro role="alert"></p>
          <button class="btn btn-azul" type="submit">Reservar motoboy</button>
        </form>
        <div data-live="em-turnos"></div>
      </section>`;
    },
    chamados: () => `<div data-live="em-relatorio"></div><div data-live="em-lista"></div>`,
    loja: () => `${cartaoInstalar()}${cartaoConta()}${formEmpresa('Dados da empresa', '', 'Salvar dados')}
      <section class="bloco"><h2>Como funciona o preço</h2>
        <div class="linha"><span>Até ${TABELA.kmInclusos} km</span><b>${brl(TABELA.base)}</b></div>
        <div class="linha"><span>Cada km a mais</span><b>${brl(TABELA.porKm)}</b></div>
        <div class="linha"><span>Chuva</span><b>+${brl(TABELA.chuva)}</b></div>
        <div class="linha"><span>Espera acima de ${TABELA.esperaGratisMin} min</span><b>${brl(TABELA.esperaPorMin)}/min</b></div>
        <div class="linha"><span>Cancelar depois do aceite</span><b>${brl(TABELA.deslocamentoCancelado)}</b></div>
        <div class="linha"><span>Taxa do app (plano ${PLANOS[S().empresa.plano].nome})</span><b>${taxaAgora() ? brl(taxaAgora()) + ' por chamado' : 'incluída no plano'}</b></div>
        <p class="sub mt8">O frete vai inteiro pro motoboy. Deixar o pedido pronto antes de chamar evita taxa de espera e melhora sua nota com os motoboys.</p>
      </section>
      <div data-live="em-planos"></div>`
  }
};

/* ============ Partes vivas ============ */
let oferta = { id: null, ate: 0 };
let ultimaAtiva = null;
let avaliacao = { id: null, nota: 0, tags: [] };

const LIVE = {
  'nuvem-status': el => {
    if (!nuvem.nuvemLigada()) { html(el, '<small class="servidor">Modo demonstração</small>'); return; }
    const { estado, detalheErro } = nuvem.estadoNuvem();
    const t = { conectado: 'Online no servidor', conectando: 'Conectando…', erro: detalheErro || 'Sem servidor', desligado: '' }[estado];
    html(el, t ? `<small class="servidor servidor-${estado}">${esc(t)}</small>` : '');
  },
  'mb-status': el => {
    const s = S();
    // Na corrida a tela é só dela (como no modelo): o cabeçalho volta quando ele estiver livre.
    if (corridaAtiva()) { html(el, ''); return; }
    const h = new Date().getHours();
    html(el, `<div class="saudacao"><div><small>${h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'},</small><b>${esc(s.profile.nome || 'motoboy')}</b></div>
      <button class="online-pill ${s.online ? 'ligado' : ''}" role="switch" aria-checked="${s.online}" data-act="online"><span>Online</span><i class="chave-mini" aria-hidden="true"></i></button></div>
      <div class="status-linha ${s.online && !emPausa() ? 'on' : ''}"><div class="txt">${emPausa()
        ? `<b>Em pausa</b><small>Volta em <span class="num" data-ate="${s.pausaAte}">--:--</span>. Água, alongamento, respira.</small>`
        : s.online
          ? `<b>Online</b><small>Recebendo chamados há <span class="num" data-desde="${s.onlineDesde}">--:--</span></small>`
          : `<b>Offline</b><small>Liga a chave pra receber chamados</small>`}
        ${s.online ? (() => {
          const g = estadoGps(), pos = posicaoAtual();
          const t = { ligado: `GPS ligado${pos ? `, precisão de ${pos.precisao} m` : ''}`, pedindo: 'Ligando o GPS…', negado: 'GPS bloqueado. Libere a localização pro app no navegador.', 'sem-gps': 'Procurando o sinal do GPS…', fraco: `Sinal do GPS fraco${pos ? ` (precisão de ${pos.precisao} m)` : ''}. Vá pra um lugar aberto.`, desligado: 'GPS desligado.' }[g];
          return `<small class="gps gps-${g}">${t}</small>`;
        })() : ''}</div></div>`);
  },
  // Faixa do GPS durante a corrida: o motoboy sabe se a loja e o cliente estão vendo ele no mapa.
  'mb-gps': el => {
    const g = estadoGps(), pos = posicaoAtual(), at = corridaAtiva();
    const enviada = !at?.nuvem || Date.now() - nuvem.posicaoEnviadaEm() < 30000;
    const [cls, txt] = g === 'ligado' && pos && !enviada ? ['fraco', 'GPS ligado, mas a posição ainda não chegou ao servidor (internet fraca?). O app continua tentando.']
      : g === 'ligado' && pos ? ['ok', `GPS ligado: a loja e o cliente veem você no mapa (precisão de ${pos.precisao} m).`]
      : g === 'fraco' ? ['fraco', `Sinal do GPS fraco${pos ? ` (${pos.precisao} m)` : ''}. A posição aparece aproximada; num lugar aberto melhora.`]
      : g === 'negado' ? ['erro', 'GPS bloqueado: a loja e o cliente não veem onde você está. Libere a localização do site no navegador e toque em Ligar GPS.']
      : g === 'pedindo' || (g === 'ligado' && !pos) ? ['', 'Ligando o GPS…']
      : ['erro', 'Sem sinal do GPS agora. O app continua tentando sozinho.'];
    html(el, `<div class="gps-faixa ${cls}" role="status">${ic('nav')}<span>${txt}</span>${['erro'].includes(cls) ? '<button class="link pq" data-act="religarGps">Ligar GPS</button>' : ''}</div>`);
  },
  // Navegação dentro do app: o GPS continua ligado (com o Maps/Waze na frente, o navegador para o GPS).
  'mb-nav': el => {
    const c = corridaAtiva();
    if (!c || c.status === 'coleta') { html(el, ''); return; }
    const alvo = c.status === 'coletado' ? c.clienteGeo : c.lojaGeo;
    if (!navAtiva()) {
      html(el, alvo ? `<button class="btn btn-sinal nav-iniciar" data-act="navegar">${ic('nav')}Navegar aqui no MotoExpress</button>
        <p class="sub nav-dica">Com a navegação aqui, o GPS fica sempre ligado e a loja e o cliente veem você o tempo todo, igual no Uber.</p>` : '');
      return;
    }
    const p = painelNav(posicaoAtual()) || {};
    const SETAS = { esq: '↰', dir: '↱', frente: '↑', retorno: '↶', chegada: '⚑' };
    const dist = p.metros == null ? '' : p.metros >= 1000 ? `${km(p.metros / 1000)} km` : `${p.metros} m`;
    html(el, `<div class="nav-faixa" role="status" aria-live="polite">
      ${p.texto ? `<span class="nav-seta" aria-hidden="true">${SETAS[p.seta] || '↑'}</span>
        <div class="nav-txt"><b>${dist ? `${dist} · ` : ''}${esc(p.texto)}</b>${p.depois ? `<small>Depois: ${esc(p.depois)}</small>` : ''}</div>`
        : `<div class="nav-txt"><b>${p.erro ? esc(p.erro) : 'Calculando a rota…'}</b>${posicaoAtual() ? '' : '<small>Esperando o sinal do GPS.</small>'}</div>`}
      <div class="nav-botoes"><button class="nav-b" data-act="vozNav" aria-pressed="${vozLigada()}" aria-label="Voz ${vozLigada() ? 'ligada' : 'desligada'}">${vozLigada() ? '🔊' : '🔇'}</button>
        <button class="nav-b" data-act="sairNav" aria-label="Sair da navegação">✕</button></div>
    </div>${p.erro && p.texto ? `<p class="sub">${esc(p.erro)}</p>` : ''}`);
  },
  'mb-raio': el => {
    if (!S().online || corridaAtiva() || aAvaliar()) { html(el, ''); return; }
    html(el, `<h2 class="rotulo-secao">Raio de corridas</h2><div class="raio segmentado" role="group" aria-label="Raio de atuação: até quantos km você vai buscar">${RAIOS_MOTOBOY.map(n =>
      `<button type="button" data-act="raio" data-r="${n}" aria-pressed="${S().profile.raio === n}">${n} km</button>`).join('')}</div>`);
  },
  'mb-meta': el => {
    // Durante a corrida, a tela é só dela: os ganhos voltam quando o motoboy estiver livre.
    if (corridaAtiva() || aAvaliar()) { html(el, ''); return; }
    const h = resumoDia(S().calls, S().profile), meta = S().profile.meta;
    const pct = meta ? Math.min(100, h.bruto / meta * 100) : 0;
    html(el, `<section class="bloco meta ganhos-hoje">
      <small class="mudo">Ganhos de hoje</small>
      <div class="topo"><b class="num">${brl(h.bruto)}</b><small class="mudo">${h.n} ${h.n === 1 ? 'corrida' : 'corridas'}</small></div>
      <div class="barra" role="progressbar" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100" aria-label="Meta do dia"><i data-w="${pct}"></i></div>
      <div class="meta-rodape"><small class="mudo">Meta do dia: ${brl(meta)}</small><b>${Math.round(pct)}%</b></div>
      <small class="mudo">Lucro depois da gasolina: <b class="claro">${brl(h.bruto - h.comb)}</b>${meta && h.bruto < meta ? `. Faltam umas ${Math.ceil((meta - h.bruto) / ticketMedio(S().calls))} corridas.` : ''}</small>
    </section>`);
  },
  'mb-main': el => {
    const ativa = corridaAtiva();
    if (ultimaAtiva && !ativa) {
      const c = S().calls.find(x => x.id === ultimaAtiva);
      if (c && c.status === 'cancelado' && !c.naoEntregue) toast(`A empresa cancelou. Você recebe ${brl(c.compensacao)}${c.compensacao === c.valor ? ' (o frete inteiro)' : ' pelo deslocamento'}.`);
    }
    ultimaAtiva = ativa ? ativa.id : null;

    if (ativa) { html(el, telaCorrida(ativa)); return; }
    const av = aAvaliar();
    if (av) { html(el, telaAvaliar(av)); return; }
    const livre = S().online && !emPausa();
    const of = livre ? ofertaAtual() : null;
    if (of) {
      if (oferta.id !== of.id) {
        oferta = { id: of.id, ate: Date.now() + TABELA.tempoOferta * 1000 };
        bipe();
        anunciar(`Novo chamado de ${of.empresa}: ${brl(of.valor)}, ${km(of.km)} quilômetros.`);
      }
      html(el, telaOferta(of)); return;
    }
    oferta = { id: null, ate: 0 };
    html(el, `<div class="radar ${livre ? '' : 'parado'}" data-tela="radar-${livre}"><div class="onda">${ic('moto')}</div></div>
      <div class="vazio colado">${livre
        ? `<b>Procurando chamados a até ${S().profile.raio} km de você</b>${posicaoAtual()
            ? 'Quando uma loja perto chamar, o valor aparece aqui antes de você decidir.'
            : 'Sem GPS agora: você vê os chamados da cidade toda. Com o GPS ligado, só os do seu raio.'}`
        : `<b>Você está offline</b>Fica online quando quiser rodar. Ninguém te cobra horário.`}</div>
      ${!S().online ? (S().profile.nome
        ? `<button class="btn btn-sinal btn-online" data-act="online">${ic('moto')}Ficar online</button>`
        : `<button class="btn btn-sinal btn-online" data-act="aba" data-aba="perfil">${ic('perfil')}Cadastrar meus dados pra rodar</button>`) : ''}
      ${livre ? `<button class="btn btn-fantasma btn-sm" data-act="simular">Receber um chamado de teste</button>
      <button class="btn btn-fantasma btn-sm mt8" data-act="pausa">Fazer uma pausa de 15 min</button>` : ''}
      ${turnosMotoboy()}`);
  },
  'mb-ganhos': el => {
    const s = S(), sd = saldo(s.calls, s.saques, s.turnos), h = resumoDia(s.calls, s.profile);
    const todos = meusGanhos().sort((a, b) => quandoGanhou(b) - quandoGanhou(a));
    const dias = [...Array(7)].map((_, i) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - (6 - i)); return d; });
    const vals = dias.map(d => r2(todos.filter(c => mesmoDia(quandoGanhou(c), d)).reduce((a, c) => a + ganho(c), 0)));
    const max = Math.max(...vals, 1);
    const extrato = [
      ...todos.map(c => ({ t: quandoGanhou(c), html: `<li><div>${esc(c.empresa)}<small>${c.status === 'cancelado' ? 'Cancelada pela empresa, deslocamento pago' : `${km(c.km)} km${c.espera ? `, espera ${brl(c.espera)}` : ''}${c.gorjeta ? `, gorjeta ${brl(c.gorjeta)}` : ''}`}, ${dia(quandoGanhou(c))} ${hora(quandoGanhou(c))}</small></div><b>${brl(ganho(c))}</b></li>` })),
      ...s.turnos.filter(t => t.motoboy && ganhoTurno(t) > 0).map(t => ({ t: t.fim, html: `<li><div>Turno na ${esc(t.empresa)}<small>${t.status === 'cancelado' ? 'Desmarcado pela loja, 1 hora paga' : `${diaCurto(t.inicio)}, ${hora(t.inicio)} às ${hora(t.fim)}`}</small></div><b>${brl(ganhoTurno(t))}</b></li>` })),
      ...s.saques.map(q => ({ t: q.em, html: `<li><div>Saque Pix<small>${esc(q.pix)}, ${dia(q.em)} ${hora(q.em)}</small></div><b class="mudo">− ${brl(q.valor)}</b></li>` }))
    ].sort((a, b) => b.t - a.t).slice(0, 40);
    html(el, `<section class="saldo" data-3d="7" data-tela="ganhos">
        <small>Disponível pra sacar</small><b>${brl(sd)}</b>
        <button class="btn" data-act="sacar" ${sd <= 0 ? 'disabled' : ''}>Sacar agora via Pix, sem taxa</button>
      </section>
      <section class="bloco"><h2>Hoje, na ponta do lápis</h2>
        <div class="linha"><span>Ganhos</span><b class="num">${brl(h.bruto)}</b></div>
        <div class="linha"><span>Gasolina (${km(h.km)} km)</span><b class="num">− ${brl(h.comb)}</b></div>
        <div class="linha"><span>Lucro real</span><b class="num lucro">${brl(h.bruto - h.comb)}</b></div>
        <p class="sub mt6">Calculado com ${km(s.profile.consumo)} km/l e gasolina a ${brl(s.profile.gasolina)}. Ajuste no Perfil.</p>
      </section>
      <section class="bloco"><h2>Últimos 7 dias: ${brl(vals.reduce((a, b) => a + b, 0))}</h2>
        <div class="barras" role="img" aria-label="Ganhos por dia: ${dias.map((d, i) => `${d.toLocaleDateString('pt-BR', { weekday: 'long' })} ${brl(vals[i])}`).join(', ')}">${dias.map((d, i) =>
          `<div class="${i === 6 ? 'hoje' : ''}"><i data-h="${vals[i] / max * 100}"></i><small>${d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')}</small></div>`).join('')}</div>
      </section>
      ${(() => {
        const fx = faixasHorario(s.calls);
        if (fx.reduce((a, f) => a + f.n, 0) < 3) return '';
        const topo = fx[0].total;
        return `<section class="bloco"><h2>Seus horários que mais rendem</h2><ul class="horas">${fx.slice(0, 4).map(f =>
          `<li><span><b>${f.nome}</b> <small>${f.de}h–${f.ate}h</small></span><b class="num">${brl(f.total)}</b><small>${f.n} ${f.n === 1 ? 'entrega' : 'entregas'}</small><div class="barra"><i data-w="${f.total / topo * 100}"></i></div></li>`).join('')}</ul>
          <p class="sub mt8">Conta as entregas feitas no app. Use pra decidir quando vale mais a pena rodar.</p></section>`;
      })()}
      <button class="btn btn-fantasma mb14" data-act="informe">${ic('doc')}Informe do mês em PDF</button>
      <section class="bloco"><h2>Extrato</h2>${extrato.length ? `<ul class="hist">${extrato.map(x => x.html).join('')}</ul>`
        : `<div class="vazio"><b>Nenhuma corrida ainda</b>Fica online na aba Corridas e seu extrato começa aqui.</div>`}</section>`);
  },
  'mb-apoio': el => {
    const s = S(), p = s.profile;
    const rodado = r2(s.calls.filter(c => c.motoboy && c.status === 'entregue' && (c.entregueEm || 0) > p.oleoDesde).reduce((a, c) => a + kmCorrida(c), 0));
    const feitos = s.checklist.dia === hojeTxt() ? s.checklist.itens : [];
    const pct = Math.min(100, rodado / p.oleoCada * 100), falta = Math.max(0, p.oleoCada - rodado);
    const tempo = s.online && s.onlineDesde ? (Date.now() - s.onlineDesde) / 60000 : 0;
    html(el, `${tempo >= 120 ? `<div class="aviso">Você está online há ${Math.floor(tempo / 60)}h${String(Math.floor(tempo % 60)).padStart(2, '0')}. Uma pausa de 15 min reduz o cansaço no trânsito. <button class="link" data-act="pausa">Pausar agora</button></div>` : ''}
      <section class="bloco meta"><h2>Manutenção da moto</h2>
        <div class="topo"><span>Óleo: <b class="num">${km(rodado)} km</b> rodados</span><small class="mudo">troca a cada ${km(p.oleoCada)} km</small></div>
        <div class="barra"><i data-w="${pct}" class="${pct >= 90 ? 'alerta' : ''}"></i></div>
        <p class="sub mt8">${falta > 0 ? `Faltam ${km(falta)} km pra próxima troca.` : 'Passou da hora de trocar o óleo.'} Conta os km das entregas feitas no app (medidos pelo GPS quando ele está ligado).</p>
        <button class="btn btn-fantasma btn-sm mt10" data-act="oleo">Troquei o óleo hoje</button>
      </section>
      <section class="bloco"><h2>Antes de sair: ${feitos.length} de ${CHECKLIST.length}</h2>
        <div class="chips" role="group" aria-label="Checklist da moto">${CHECKLIST.map((t, i) => `<button type="button" data-act="checar" data-i="${i}" aria-pressed="${feitos.includes(i)}">${esc(t)}</button>`).join('')}</div>
        <p class="sub">${feitos.length === CHECKLIST.length ? 'Tudo conferido. Boa rodada!' : 'Dois minutos de conferência evitam a maioria das quedas e multas. Zera todo dia.'}</p>
      </section>`);
  },
  'em-preco': el => {
    const f = $('[data-form="chamado"]'); if (!f) return;
    const kmV = numero(f.km.value, LIMITES.kmMin, LIMITES.kmMax, 0), n = paradasExtra.length + 1;
    const v = frete(kmV, f.chuva.checked, f.volta.checked, n), taxa = taxaAgora();
    const t = turnoAgora(S().turnos, S().empresa.nome);
    html(el, `<div class="preco">
      ${t ? `<p class="aviso">Turno de ${esc(t.motoboy)} até ${hora(t.fim)}: o chamado toca primeiro pra ele.</p>` : ''}
      <div class="linha"><span>Frete (vai inteiro pro motoboy)</span><b>${brl(v)}</b></div>
      ${n > 1 ? `<div class="linha"><span>Já inclui ${n - 1} ${n === 2 ? 'entrega a mais' : 'entregas a mais'} na rota</span><b>+${brl((n - 1) * TABELA.paradaExtra)}</b></div>` : ''}
      ${f.volta.checked ? `<div class="linha"><span>Já inclui a volta à loja</span><b>+${brl(v - frete(kmV, f.chuva.checked))}</b></div>` : ''}
      <div class="linha"><span>Taxa do app (plano ${PLANOS[S().empresa.plano].nome})</span><b>${taxa ? brl(taxa) : 'incluída'}</b></div>
      <div class="total"><span>Você paga</span><b>${brl(v + taxa)}</b></div>
    </div>`);
    const cta = $('[data-cta]'); if (cta) cta.textContent = `Chamar motoboy por ${brl(v + taxa)}`;
  },
  'em-inicio': el => {
    const e = S().empresa, minhas = S().calls.filter(c => c.empresa === e.nome && !c.teste).sort((a, b) => b.criadoEm - a.criadoEm);
    const atual = minhas.find(c => c.status === 'aberto' || ATIVOS.includes(c.status));
    const recentes = minhas.filter(c => c !== atual).slice(0, 6);
    const b0 = el.querySelector('[data-busca]'), q = b0?.value || '', foco = document.activeElement === b0;
    html(el, `<div class="cab-inicio">
        <span class="chip-icone">${ic('pin')}</span>
        <div><small>Retirar em</small><b>${esc(e.endereco || 'Cadastre o endereço da loja')}</b></div>
        <button class="chip-icone" data-act="aba" data-aba="chamados" aria-label="Ver pedidos${atual ? ', 1 em andamento' : ''}">${ic('lista')}${atual ? '<i class="ponto"></i>' : ''}</button>
      </div>
      <label class="busca">${ic('busca')}<input type="search" data-busca placeholder="Buscar pedido ou endereço" aria-label="Buscar pedido ou endereço" autocomplete="off"></label>
      <p class="vh" role="status" data-busca-status></p>
      <h2 class="titulo-tipos">O que você precisa?</h2>
      <div class="tipos">${TIPOS.map(v => `<button class="tipo-btn ${v === 'delivery' ? 'destaque' : ''}" data-act="chamarTipo" data-tipo="${v}">
        <span class="tipo-icone">${ic(ICONE_TIPO[v])}</span><b>${NOME_TIPO[v]}</b><small>${DESC_TIPO[v]}</small></button>`).join('')}</div>
      <button class="atalho atalho-linha" data-act="aba" data-aba="rastreio"><b>Rastrear pedido</b><span class="atalho-arte">${ic('caixa')}</span><i class="atalho-seta">${ic('seta')}</i></button>
      ${pertoHtml()}
      <div class="titulo-secao"><h2>Entrega atual</h2><button class="link pq" data-act="aba" data-aba="chamados">Ver todas</button></div>
      ${atual ? cartaoPedido(atual) : `<div class="pedido vazio-pedido"><span class="pedido-icone">${ic('moto')}</span><div><b>Nenhuma entrega em andamento</b><small>Toque no + pra chamar um motoboy.</small></div></div>`}
      ${recentes.length ? `<div class="titulo-secao"><h2>Recentes</h2><button class="link pq" data-act="aba" data-aba="chamados">Ver todas</button></div>
      <ul class="recentes">${recentes.map(c => `<li data-busca-texto="${esc(`${codigoPedido(c)} ${c.cliente} ${c.entrega}`.toLowerCase())}">
        <button class="recente" data-act="verPedido" data-id="${esc(c.id)}"><span class="pedido-icone cinza">${ic('caixa')}</span>
        <span class="recente-txt"><b>${codigoPedido(c)} · ${esc(c.cliente || 'Entrega')}</b><small>${dia(c.criadoEm)}, ${hora(c.criadoEm)} · ${brl(c.valor)}</small></span>
        <span class="pill ${ROTULO_PEDIDO[c.status][1]}">${ROTULO_PEDIDO[c.status][0]}</span></button></li>`).join('')}</ul>` : ''}`);
    const b = el.querySelector('[data-busca]');
    if (q) { b.value = q; b.dispatchEvent(new Event('input', { bubbles: true })); }
    if (foco) { b.focus(); b.setSelectionRange(q.length, q.length); }
  },
  'em-rastreio': el => {
    const e = S().empresa, ativos = S().calls.filter(c => c.empresa === e.nome && !c.teste && (c.status === 'aberto' || ATIVOS.includes(c.status))).sort((a, b) => b.criadoEm - a.criadoEm);
    const c = ativos.find(x => x.id === rastreioId) || ativos[0];
    if (!c) {
      html(el, `<div class="vazio"><b>Nenhuma entrega em andamento</b>Quando um motoboy aceitar, você acompanha ele aqui no mapa.</div>
        <button class="btn btn-sinal" data-act="aba" data-aba="novo">${ic('mais')}Chamar motoboy</button>`);
      return;
    }
    const pos = posDoMotoboy(c), alvo = c.status === 'aceito' ? c.lojaGeo : c.clienteGeo;
    const f = pos && alvo && ['aceito', 'coletado'].includes(c.status) ? faltaAte(c, pos, alvo) : null;
    const [rot, cls] = ROTULO_PEDIDO[c.status];
    html(el, `${ativos.length > 1 ? `<div class="raio segmentado escolha-pedido" role="group" aria-label="Escolher entrega">${ativos.map(x =>
        `<button type="button" data-act="verPedido" data-id="${esc(x.id)}" aria-pressed="${x.id === c.id}">${codigoPedido(x)}</button>`).join('')}</div>` : ''}
      <div class="rastreio-tela">
        ${ATIVOS.includes(c.status) ? mapaCorrida(c, FASE_MAPA[c.status], pos) : `<div class="radar"><div class="onda">${ic('moto')}</div></div>`}
        <section class="folha-escura">
          <div class="folha-topo"><div><small>Pedido</small><b class="codigo-grande">${codigoPedido(c)}</b></div>
            <div class="direita"><small>${f ? `Chega em ~${f.min} min` : c.status === 'aberto' ? `Buscando a até ${raioOnda(c)} km` : ''}</small><span class="pill cheia ${cls}">${rot}</span></div></div>
          ${linhaTempo(c)}
          <dl class="dados">
            <div><dt>De</dt><dd>${esc(c.coleta)}</dd></div>
            <div class="dir"><dt>Para</dt><dd>${esc(c.entrega)}</dd></div>
            <div><dt>Destinatário</dt><dd>${esc(c.cliente || '–')}</dd></div>
            <div class="dir"><dt>Valor da corrida</dt><dd>${brl(c.valor)}</dd></div>
            <div><dt>Código de entrega</dt><dd class="codigo-mini">${c.codigo}</dd></div>
            <div class="dir"><dt>Distância</dt><dd>${km(c.km)} km</dd></div>
          </dl>
          ${c.motoboy ? `<div class="motoboy-linha"><span class="avatar">${esc((c.motoboy[0] || 'M').toUpperCase())}</span>
            <div><b>${esc(c.motoboy)}</b><small>Motoboy${c.moto ? ` · ${esc(c.moto)}` : ''}${c.placa ? ` · ${esc(c.placa)}` : ''}</small></div>
            <a class="redondo" href="${esc(linkCliente(c))}" target="_blank" rel="noopener noreferrer" aria-label="Mandar código e mapa pro cliente no WhatsApp">${ic('balao')}</a>
            ${fone(c.telCliente) ? `<a class="redondo laranja" href="tel:+${fone(c.telCliente)}" aria-label="Ligar pro cliente">${ic('fone')}</a>` : ''}</div>`
          : `<p class="mudo pq">Avisando os motoboys perto da loja. Assim que um aceitar, ele aparece aqui.</p>`}
          ${podeIr(c.status, 'cancelado') ? `<button class="btn btn-fantasma btn-sm mt10" data-act="cancelar" data-id="${esc(c.id)}">Cancelar chamado</button>` : ''}
        </section>
      </div>`);
  },
  'em-perto': el => {
    if (!el) return;
    const loja = S().empresa.geo, raio = S().empresa.raioBusca;
    if (!nuvem.nuvemLigada()) { html(el, ''); return; }
    if (!loja) { html(el, `<div class="perto">${ic('nav')}<span>Salve a localização da loja na aba Empresa pra ver quantos motoboys estão perto.</span></div>`); return; }
    const n = disponiveisNoRaio(nuvem.disponiveisAgora(), loja, raio);
    html(el, `<div class="perto ${n ? 'tem' : ''}">${ic('moto')}<span>${n
      ? `<b>${n} ${n === 1 ? 'motoboy livre' : 'motoboys livres'}</b> a até ${raio} km da loja agora.`
      : `Nenhum motoboy livre a até ${raio} km agora. Pode chamar assim mesmo: quem ficar online recebe.`}</span></div>`);
  },
  'em-planos': el => {
    const atual = S().empresa.plano, n = feitosNoMes(), custos = custoPlanos(Math.max(n, 1));
    const melhor = Object.entries(custos).sort((a, b) => a[1] - b[1])[0][0];
    html(el, `<section class="bloco"><h2>Planos</h2>
      <p class="sub mb14">Quem paga o app é a empresa. O motoboy não paga nada e fica com 100% do frete.</p>
      ${Object.entries(PLANOS).map(([k, p]) => `<article class="plano ${k === atual ? 'atual' : ''}">
        <div class="plano-cab"><b>${p.nome}</b>${k === atual ? '<span class="pill entregue">Seu plano</span>' : ''}</div>
        <div class="plano-preco"><b class="num">${p.mensal ? brl(p.mensal) : brl(p.taxa)}</b><small>${p.mensal ? 'por mês' : 'por chamado'}</small></div>
        <p class="sub">${p.resumo}</p>
        ${k === atual ? '' : `<button class="btn btn-sm ${k === 'loja' ? 'btn-sinal' : 'btn-fantasma'} mt10" data-act="plano" data-p="${k}">Mudar pro ${p.nome}</button>`}
      </article>`).join('')}
      <div class="aviso">Este mês você fez <b>${n}</b> ${n === 1 ? 'chamado' : 'chamados'}. Nesse ritmo: Avulso ${brl(custos.avulso)}, Loja ${brl(custos.loja)}, Pro ${brl(custos.pro)}. O que sai mais barato pra você: <b>${PLANOS[melhor].nome}</b>.</div>
      <p class="sub">Por enquanto a escolha do plano só muda os valores mostrados. A cobrança entra quando o app tiver pagamento online.</p>
    </section>`);
  },
  'conta-status': el => {
    const tel = nuvem.telefoneDaConta(), f = el.parentElement?.querySelector('[data-form="sms"]');
    if (f) f.hidden = !!tel;
    html(el, tel ? `Protegida pelo telefone <b class="claro">${esc(telBonito(tel))}</b>. Trocou de celular? Abra o MotoExpress no novo, vá em ${papel === 'moto' ? 'Perfil' : 'Empresa'} e entre com esse número: tudo continua lá.`
      : `Hoje sua conta fica só neste aparelho: se limpar o navegador ou trocar de celular, ${papel === 'moto' ? 'o histórico e os ganhos somem' : 'os chamados e o relatório somem'}. Ligue seu celular à conta pra não perder nada. Já usa o app em outro aparelho? Coloque o mesmo número pra entrar na conta de lá.`);
  },
  'em-turnos': el => {
    const nome = S().empresa.nome;
    const ts = nome ? S().turnos.filter(t => t.empresa === nome && !t.teste).sort((a, b) => b.inicio - a.inicio).slice(0, 8) : [];
    html(el, ts.length ? `<h3 class="mt14">Seus turnos</h3><ul class="turnos">${ts.map(t => linhaTurno(t, 'empresa')).join('')}</ul>` : '');
  },
  'em-relatorio': el => {
    const nome = S().empresa.nome;
    if (!nome || !S().calls.some(c => c.empresa === nome && !c.teste)) { html(el, ''); return; }
    const { de, ate, nome: rotulo } = datasPeriodo(periodo);
    const r = relatorioEmpresa(S().calls, nome, de, ate, S().turnos);
    const dias = [];
    for (let d = new Date(de); +d < Math.min(ate, Date.now() + 1) && dias.length < 31; d.setDate(d.getDate() + 1)) dias.push(new Date(d));
    const vals = dias.map(d => r.porDia[d.toLocaleDateString('sv')] || 0), max = Math.max(...vals, 1);
    html(el, `<section class="bloco relatorio"><h2>Relatório: ${esc(rotulo)}</h2>
      <div class="raio mb14" role="radiogroup" aria-label="Período do relatório">${[['7d', '7 dias'], ['mes', 'Este mês'], ['passado', 'Mês passado']].map(([k, n]) =>
        `<button type="button" role="radio" data-act="periodo" data-p="${k}" aria-checked="${periodo === k}">${n}</button>`).join('')}</div>
      ${r.chamados ? `<div class="grade2">
        <div class="mini"><b>${r.paradas}</b><small>${r.paradas === 1 ? 'entrega feita' : 'entregas feitas'}${r.paradas !== r.entregues ? ` em ${r.entregues} ${r.entregues === 1 ? 'corrida' : 'corridas'}` : ''}</small></div>
        <div class="mini"><b>${brl(r.gasto)}</b><small>gasto total</small></div>
        <div class="mini"><b>${r.custoPorEntrega != null ? brl(r.custoPorEntrega) : '–'}</b><small>custo por entrega</small></div>
        <div class="mini"><b>${minOuTraco(r.minAceite)}</b><small>até um motoboy aceitar</small></div>
        <div class="mini"><b>${minOuTraco(r.minBalcao)}</b><small>de espera no balcão</small></div>
        <div class="mini"><b>${minOuTraco(r.minTotal)}</b><small>do chamado à entrega</small></div>
      </div>
      ${vals.some(Boolean) ? `<h3 class="mt14">Entregas por dia</h3><div class="barras" role="img" aria-label="Entregas por dia: ${dias.map((d, i) => `${dia(d)} ${vals[i]}`).join(', ')}">${dias.map((d, i) =>
        `<div><i data-h="${vals[i] / max * 100}"></i><small>${dias.length > 10 ? d.getDate() : d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')}</small></div>`).join('')}</div>` : ''}
      <h3 class="mt14">Pra onde foi o dinheiro</h3>
      <div class="linha"><span>Fretes (100% pros motoboys)</span><b>${brl(r.frete)}</b></div>
      ${r.espera ? `<div class="linha"><span>Espera no balcão</span><b>${brl(r.espera)}</b></div>` : ''}
      ${r.gorjeta ? `<div class="linha"><span>Gorjetas</span><b>${brl(r.gorjeta)}</b></div>` : ''}
      ${r.turno ? `<div class="linha"><span>Turnos reservados</span><b>${brl(r.turno)}</b></div>` : ''}
      ${r.cancelamento ? `<div class="linha"><span>Cancelamentos depois do aceite</span><b>${brl(r.cancelamento)}</b></div>` : ''}
      <div class="linha"><span>Taxa do app</span><b>${brl(r.taxa)}</b></div>
      ${r.pico != null ? `<p class="sub mt8">Horário com mais entregas: <b>${r.pico}h às ${r.pico + 1}h</b>. ${r.minAceite != null && r.minAceite > 5 ? 'Um motoboy por turno nesse horário deixa o aceite mais rápido.' : ''}</p>` : ''}
      ${r.km ? `<p class="sub">${km(r.km)} km rodados pelos motoboys nas suas entregas.</p>` : ''}
      ${r.motoboys.length ? `<h3 class="mt14">Quem mais entregou</h3><ul class="hist">${r.motoboys.slice(0, 5).map(m =>
        `<li><div>${esc(m.nome)}<small>${m.n} ${m.n === 1 ? 'entrega' : 'entregas'}</small></div><b>${brl(m.valor)}</b></li>`).join('')}</ul>` : ''}
      ${r.cancelados ? `<p class="aviso">${r.cancelados} ${r.cancelados === 1 ? 'chamado cancelado' : 'chamados cancelados'}${r.semMotoboy ? `, ${r.semMotoboy} sem nenhum motoboy aceitar` : ''}.</p>` : ''}
      <div class="acoes"><button class="btn btn-fantasma btn-sm" data-act="baixarPlanilha">${ic('baixar')}Planilha</button><button class="btn btn-fantasma btn-sm" data-act="imprimirRelatorio">${ic('doc')}PDF</button></div>`
      : '<p class="sub">Nenhum chamado nesse período.</p>'}
      ${S().calls.filter(c => c.nuvem && c.empresa === nome).length >= 200 ? '<p class="sub">O relatório conta os últimos 200 chamados guardados neste aparelho.</p>' : ''}
    </section>`);
  },
  'em-rep': el => {
    const nome = S().empresa.nome;
    if (!nome) { html(el, ''); return; }
    const r = reputacao(S().calls, nome);
    html(el, r ? `<section class="bloco"><h2>O que os motoboys acham de você</h2>
      <div class="grade2"><div class="mini"><b>★ ${r.nota.toFixed(1).replace('.', ',')}</b><small>${r.n} ${r.n === 1 ? 'avaliação' : 'avaliações'}</small></div>
      <div class="mini"><b>${r.espera != null ? Math.round(r.espera) + ' min' : '–'}</b><small>espera média no balcão</small></div></div>
      <div class="rep">${Object.entries(r.tags).sort((a, b) => b[1] - a[1]).map(([t, n]) => `<span class="tag ${TAGS_BOAS.includes(t) ? 'boa' : 'ruim'}">${esc(t)} (${n})</span>`).join('')}</div>
      <p class="sub">Essa nota aparece pros motoboys antes de aceitarem seu chamado.</p></section>` : '');
  },
  'em-lista': el => {
    const nome = S().empresa.nome;
    const cs = nome ? S().calls.filter(c => c.empresa === nome && !c.teste).sort((a, b) => b.criadoEm - a.criadoEm) : [];
    if (!cs.length) { html(el, `<div class="vazio"><b>Nenhum chamado ainda</b>Chame um motoboy na aba Chamar.</div><button class="btn btn-sinal" data-act="aba" data-aba="novo">Chamar motoboy</button>`); return; }
    const ROT = { aberto: ['Procurando motoboy', 'aberto'], aceito: ['Motoboy a caminho da loja', 'andando'], coleta: ['Motoboy no balcão', 'andando'], coletado: ['Saiu pra entrega', 'andando'], entregue: ['Entregue', 'entregue'], cancelado: ['Cancelado', 'cancelado'] };
    html(el, cs.slice(0, 30).map(c => {
      const [rot, cls] = ROT[c.status];
      const emAndamento = c.status === 'aberto' || ATIVOS.includes(c.status);
      const n = c.paradas.length, feitas = c.status === 'entregue' ? n : (c.entregues || 0);
      return `<article class="chamado">
        <div class="cab"><b>${n > 1 ? `${n} entregas` : esc(c.cliente || 'Entrega')}, ${hora(c.criadoEm)}</b><span class="pill ${cls}">${n > 1 && c.status === 'coletado' ? `Entregou ${feitas} de ${n}` : rot}</span></div>
        <div class="mudo pq">${n > 1 ? `Rota de ${km(c.km)} km` : `${esc(c.entrega)} (${km(c.km)} km)`}</div>
        ${c.motoboy ? `<div class="mt6">Motoboy: <b>${esc(c.motoboy)}</b>${c.moto ? `, ${esc(c.moto)}` : ''}${c.placa ? `, placa ${esc(c.placa)}` : ''}</div>` : ''}
        ${c.status === 'aberto' && c.lojaGeo ? `<div class="rastreio">${ic('moto')}<span>Procurando motoboy a até <b class="num" data-onda="${c.criadoEm}|${c.prioridadeAte || 0}|${c.raioKm}">${raioOnda(c)}</b> km da loja</span></div>` : ''}
        ${ATIVOS.includes(c.status) && c.motoboy ? mapaCorrida(c, FASE_MAPA[c.status], posDoMotoboy(c)) : ''}
        ${rastreio(c)}
        ${c.status === 'coletado' && c.tentativas ? `<div class="aviso ${c.tentativas >= LIMITES.tentativasCodigo ? 'freio' : ''}">${c.tentativas >= LIMITES.tentativasCodigo
          ? `O motoboy errou o código ${c.tentativas} vezes e a entrega travou. Ligue pra ele ou pro cliente, confira o código e libere.`
          : `O motoboy digitou um código errado ${c.tentativas === 1 ? '1 vez' : `${c.tentativas} vezes`}.`}</div>
          ${c.tentativas >= LIMITES.tentativasCodigo ? `<button class="btn btn-sinal btn-sm mt8" data-act="liberarCodigo" data-id="${esc(c.id)}">Liberar novas tentativas</button>` : ''}` : ''}
        ${c.status === 'coleta' ? `<div class="aviso">${c.chegadaGps ? 'Chegada confirmada pelo GPS. ' : ''}Esperando há <b class="num" data-desde="${c.chegouEm}">--:--</b>. Depois de ${TABELA.esperaGratisMin} min, a espera custa ${brl(TABELA.esperaPorMin)}/min.</div>` : ''}
        ${n > 1 ? `<ol class="paradas">${c.paradas.map((p, i) => {
          const pc = { ...c, ...p }, feita = i < feitas;
          return `<li class="${feita ? 'feita' : c.status === 'coletado' && i === feitas ? 'agora' : ''}">
            <div class="parada-cab"><b>${i + 1}. ${esc(p.cliente || 'Cliente')}</b>${feita ? `<span class="pill entregue">Entregue${p.entregueEm ? ` ${hora(p.entregueEm)}` : ''}</span>` : ''}</div>
            <small class="mudo">${esc(p.entrega)}${textoCobranca(pc, false) ? `. ${textoCobranca(pc, false)}` : ''}</small>
            ${emAndamento && !feita ? `<div class="parada-codigo"><small class="mudo">Código</small><b class="codigo pq">${p.codigo}</b></div>
              <div class="acoes"><a class="btn btn-ok btn-sm" href="${esc(linkCliente(pc))}" target="_blank" rel="noopener noreferrer">${ic('balao')}Mandar pro cliente</a>
              ${linkMapaCliente(pc) ? `<button class="btn btn-fantasma btn-sm" data-act="copiarRastreio" data-id="${esc(c.id)}" data-i="${i}">${ic('mapa')}Link do mapa</button>` : ''}</div>` : ''}
            ${feita ? `<button class="btn btn-fantasma btn-sm mt6" data-act="verFoto" data-id="${esc(c.id)}" data-i="${i}">${ic('camera')}Ver foto da entrega</button>` : ''}
          </li>`; }).join('')}</ol>${c.volta ? '<div class="mudo pq mt6">Motoboy volta pra loja no fim.</div>' : ''}`
        : `${textoCobranca(c, false) || c.volta ? `<div class="mudo pq mt6">${[textoCobranca(c, false), c.volta ? 'Motoboy volta pra loja.' : ''].filter(Boolean).join(' ')}</div>` : ''}
        ${emAndamento ? `<div class="mt8"><small class="mudo">Código de entrega (passe só pro cliente)</small><div class="codigo">${c.codigo}</div></div>
          <a class="btn btn-ok btn-sm mt10" href="${esc(linkCliente(c))}" target="_blank" rel="noopener noreferrer">${ic('balao')}Mandar código e mapa pro cliente</a>
          ${linkMapaCliente(c) ? `<button class="btn btn-fantasma btn-sm mt8" data-act="copiarRastreio" data-id="${esc(c.id)}" data-i="0">${ic('mapa')}Copiar link do mapa</button>` : ''}` : ''}
        ${c.status === 'entregue' ? `<button class="btn btn-fantasma btn-sm mt8" data-act="verFoto" data-id="${esc(c.id)}" data-i="0">${ic('camera')}Ver foto da entrega</button>` : ''}`}
        ${c.status === 'entregue' ? `<div class="mudo pq mt6">Frete ${brl(c.valor)}${c.espera ? ` + espera ${brl(c.espera)}` : ''}${c.gorjeta ? ` + gorjeta ${brl(c.gorjeta)}` : ''}${c.kmReal ? `. Rodou ${km(c.kmReal)} km (GPS)` : ''}</div>
          ${c.motoboy ? (() => { const fav = S().empresa.favoritos.includes(c.motoboy); return `<button class="btn btn-sm ${fav ? 'btn-sinal' : 'btn-fantasma'} mt10" data-act="favoritar" data-nome="${esc(c.motoboy)}" data-uid="${esc(c.motoboyUid)}" aria-pressed="${fav}">${ic('estrela')}${fav ? `${esc(c.motoboy)} é seu favorito` : `Favoritar ${esc(c.motoboy)}`}</button>`; })() : ''}
          ${c.gorjeta ? '' : `<div class="acoes acoes3">${LIMITES.gorjetas.map(v => `<button class="btn btn-fantasma btn-sm" data-act="gorjeta" data-id="${esc(c.id)}" data-v="${v}">+${brl(v)}</button>`).join('')}</div><small class="mudo">Mandar gorjeta pro motoboy</small>`}` : ''}
        ${c.status === 'cancelado' && c.compensacao ? `<div class="mudo pq mt6">Deslocamento pago ao motoboy: ${brl(c.compensacao)}</div>` : ''}
        ${!emAndamento ? `<button class="btn btn-fantasma btn-sm mt10" data-act="repetir" data-id="${esc(c.id)}">${ic('repetir')}Chamar de novo</button>` : ''}
        ${podeIr(c.status, 'cancelado') ? `<button class="btn btn-fantasma btn-sm mt10" data-act="cancelar" data-id="${esc(c.id)}">Cancelar chamado</button>` : ''}
      </article>`;
    }).join(''));
  }
};

// Código curto do pedido, como "#MA-20481" (sai do id, sempre o mesmo pro mesmo pedido).
function codigoPedido(c) {
  let h = 7;
  for (const ch of String(c.id)) h = (h * 31 + ch.charCodeAt(0)) % 100000;
  return `#MA-${String(h).padStart(5, '0')}`;
}
const bairroDe = end => { const p = String(end || '').split(',').map(x => x.trim()).filter(Boolean); return p.length > 1 ? p[p.length - 1] : (p[0] || ''); };
const ROTULO_PEDIDO = { aberto: ['Procurando', 'aberto'], aceito: ['A caminho', 'andando'], coleta: ['Na loja', 'andando'], coletado: ['Saiu pra entrega', 'andando'], entregue: ['Entregue', 'entregue'], cancelado: ['Cancelado', 'cancelado'] };
// Linha do tempo com bolinhas (Chamado → Aceito → Coletado → Entregue), como no modelo.
function linhaTempo(c) {
  const n = { aberto: 0, aceito: 1, coleta: 1, coletado: 2, entregue: 3, cancelado: 0 }[c.status];
  const nomes = ['Chamado', 'Aceito', 'Saiu', 'Entregue'];
  const lbl = c.status === 'cancelado' ? 'Cancelado' : nomes[n];
  return `<ol class="linha-tempo" aria-label="Situação: ${lbl}">${nomes.map((x, i) => {
    const st = i < n || c.status === 'entregue' ? 'feito' : i === n && c.status !== 'cancelado' ? 'agora' : '';
    return `<li class="${st}" ${st === 'agora' ? 'aria-current="step"' : ''}><i aria-hidden="true"></i><span>${x}${st === 'feito' ? '<span class="vh"> (concluído)</span>' : ''}</span></li>`;
  }).join('')}</ol>`;
}
function cartaoPedido(c) {
  const [rot, cls] = ROTULO_PEDIDO[c.status];
  const prev = (c.aceitoEm || c.criadoEm) + (etaMin(c.km) + 12) * 60000;
  return `<article class="pedido" data-busca-texto="${esc(`${codigoPedido(c)} ${c.cliente} ${c.entrega}`.toLowerCase())}">
    <div class="pedido-cab"><span class="pedido-icone">${ic('moto')}</span><span class="pedido-txt"><b><button class="pedido-abrir" data-act="verPedido" data-id="${esc(c.id)}">Pedido ${codigoPedido(c)}</button></b><small>${esc(c.cliente || 'Cliente')}${c.motoboy ? ` · ${esc(c.motoboy)}` : ''}</small></span><span class="pill ${cls}">${rot}</span></div>
    ${linhaTempo(c)}
    <div class="pedido-pe"><span><small>Chamado · ${hora(c.criadoEm)}</small><b>${esc(bairroDe(c.coleta))}</b></span><span class="dir"><small>Previsão · ${hora(prev)}</small><b>${esc(bairroDe(c.entrega))}</b></span></div>
  </article>`;
}
const pertoHtml = () => {
  const loja = S().empresa.geo, raio = S().empresa.raioBusca;
  if (!nuvem.nuvemLigada()) return '';
  if (!loja) return `<div class="perto">${ic('nav')}<span>Salve a localização da loja no Perfil pra ver quantos motoboys estão perto.</span></div>`;
  const n = disponiveisNoRaio(nuvem.disponiveisAgora(), loja, raio);
  return `<div class="perto ${n ? 'tem' : ''}">${ic('moto')}<span>${n
    ? `<b>${n} ${n === 1 ? 'motoboy livre' : 'motoboys livres'}</b> a até ${raio} km da loja agora.`
    : `Nenhum motoboy livre a até ${raio} km agora. Pode chamar assim mesmo: quem ficar online recebe.`}</span></div>`;
};
let rastreioId = null;

// Onde está o motoboy agora, visto pela empresa (nesta versão, entre abas do mesmo aparelho).
// A última posição vale 15 min, com a idade dita na tela (o motoboy pode ter aberto o Maps/Waze ou apagado a tela).
const POS_VALE_MS = 15 * 60000;
const posDoMotoboy = c => {
  const p = c.posMotoboy;
  if (p && Date.now() - p.em < POS_VALE_MS) return { ...p, minAtras: Math.floor(Math.max(0, Date.now() - p.em) / 60000) };
  return c.nuvem ? null : posicaoAtual();
};
function rastreio(c) {
  const pos = posDoMotoboy(c);
  if (!pos || !['aceito', 'coletado'].includes(c.status)) return '';
  if (pos.minAtras >= 2) return `<div class="rastreio">${ic('nav')}<span>Última posição de <b>${esc(c.motoboy)}</b> há ${pos.minAtras} min. O sinal dele pode ter caído ou ele está com o mapa de navegação aberto.</span></div>`;
  const alvo = c.status === 'aceito' ? c.lojaGeo : c.clienteGeo;
  if (!alvo) return `<div class="rastreio">${ic('nav')}<span>${esc(c.motoboy)} está com o GPS ligado. Salve a localização ${c.status === 'aceito' ? 'da loja' : 'do cliente'} pra ver a distância.</span></div>`;
  if (c.status === 'coletado' && perto(pos, alvo, RAIO_CLIENTE_M)) return `<div class="rastreio chegando">${ic('nav')}<span><b>${esc(c.motoboy)}</b> está chegando no cliente.</span></div>`;
  const f = faltaAte(c, pos, alvo);
  return `<div class="rastreio">${ic('nav')}<span><b>${esc(c.motoboy)}</b> está a ${km(f.km)} km ${c.status === 'aceito' ? 'da loja' : 'do cliente'}, chega em ${minTxt(f.min)}.</span></div>`;
}

// Turnos: os que estão abertos pra pegar e os que ele já pegou (como a "escala" dos apps de entrega).
function turnosMotoboy() {
  const agora = Date.now(), ts = S().turnos.filter(t => t.fim > agora - 86400000);
  const meus = ts.filter(t => t.motoboy && ['aceito'].includes(t.status)).sort((a, b) => a.inicio - b.inicio);
  const abertos = ts.filter(t => t.status === 'aberto' && t.fim > agora).sort((a, b) => a.inicio - b.inicio).slice(0, 6);
  if (!meus.length && !abertos.length) return '';
  return `<section class="bloco mt14"><h2>Turnos</h2>
    <p class="sub mb14">Lojas reservando motoboy por hora no pico. Valor por hora garantido, mais o frete de cada entrega.</p>
    ${meus.length ? `<h3>Seus turnos</h3><ul class="turnos">${meus.map(t => linhaTurno(t, 'moto')).join('')}</ul>` : ''}
    ${abertos.length ? `<h3 class="mt8">Abertos</h3><ul class="turnos">${abertos.map(t => linhaTurno(t, 'moto')).join('')}</ul>` : ''}
  </section>`;
}

function telaOferta(c) {
  const r = reputacao(S().calls, c.empresa);
  const porKm = c.valor / c.km;
  const lucro = c.valor - c.km * custoKm(S().profile);
  const resta = Math.max(0, oferta.ate - Date.now());
  const outras = ofertasAbertas().filter(x => x.id !== c.id).slice(0, 4);
  // Como Uber e 99: o tempo da corrida inteira e quanto ela rende por hora, antes de aceitar.
  const est = estimativaCorrida(c, ateLoja(c));
  return `<section class="oferta cascata" data-tela="oferta-${esc(c.id)}">
    <h2 class="vh">Novo chamado</h2>
    ${mapaCorrida(c, 'oferta', posicaoAtual())}
    <div class="cartao-oferta">
      <div class="oferta-topo"><span class="chip-nova">${ic('alerta')}${c.tipo === 'corrida' ? 'Corrida de moto' : `Novo ${NOME_TIPO[c.tipo] || 'Delivery'}`.replace('Novo Entrega', 'Nova entrega')}</span><span class="cronometro num" data-oferta-resta>${mmss(resta)}</span></div>
      <div class="oferta-valor"><b class="num">${brl(c.valor)}</b><small>${brl(porKm)}/km</small></div>
      <ul class="oferta-rota">
        <li class="loja-ponto"><span><b>${esc(c.empresa)}</b> · ${esc(bairroDe(c.coleta))}</span><small>${ateLoja(c) != null ? `${km(ateLoja(c))} km de você` : 'sem GPS'}</small></li>
        <li><span><b>${esc(c.paradas.length > 1 ? `${c.paradas.length} entregas` : bairroDe(c.entrega))}</b></span><small>${km(c.km)} km total</small></li>
      </ul>
      <div class="contagem"><i data-oferta data-w="${resta / (TABELA.tempoOferta * 10)}"></i></div>
      <div class="deslize">
        <div class="deslize-rastro"></div>
        <div class="deslize-texto"><span>Deslize pra aceitar</span></div>
        <button class="deslize-alca" data-act="armar" data-id="${esc(c.id)}" aria-label="Aceitar corrida de ${brl(c.valor)}. Arraste até o fim ou toque duas vezes.">${ic('seta')}</button>
      </div>
      <div class="contagem-linha"><button class="link recusar" data-act="recusar" data-id="${esc(c.id)}">Recusar sem punição</button><button class="link pq" data-act="maisTempo">+${TABELA.maisTempoOferta} s</button></div>
    </div>
    <p class="oferta-extra mudo pq">Sobra ${brl(lucro)} depois da gasolina · ≈ ${est.min} min no total · <b>${brl(est.porHora)}/hora</b></p>
    <div class="bloco mt14">
      <p class="sub mb12">${esc(c.coleta)} → ${esc(c.entrega)}${(() => { const r = c.lojaGeo && c.clienteGeo && infoRota(c.id); return r ? `. Pelas ruas: ${km(r.km)} km, ${minTxt(r.min)}` : ''; })()}</p>
      <div class="rep">
        ${r ? `<span class="tag ${r.nota >= 4 ? 'boa' : r.nota < 3 ? 'ruim' : ''}">★ ${r.nota.toFixed(1).replace('.', ',')} pelos motoboys</span>${r.espera != null ? `<span class="tag ${r.espera > TABELA.esperaGratisMin ? 'ruim' : 'boa'}">espera média ${Math.round(r.espera)} min</span>` : ''}` : '<span class="tag">Empresa ainda sem avaliação</span>'}
        ${c.chuva ? `<span class="tag info">+${brl(TABELA.chuva)} de chuva incluso</span>` : ''}
        ${c.volta ? '<span class="tag info">Volta pra loja (já incluso no valor)</span>' : ''}
        ${c.paradas.length > 1 ? `<span class="tag info">${c.paradas.length} entregas na rota (+${brl((c.paradas.length - 1) * TABELA.paradaExtra)} incluso)</span>` : ''}
        ${avisoCobranca(c) ? `<span class="tag info">${avisoCobranca(c)}</span>` : ''}
        ${c.preferidos.includes(S().profile.nome) ? '<span class="tag boa">Esta loja te favoritou</span>' : ''}
      </div>
      ${c.tipo === 'corrida' ? '<div class="aviso">Corrida com passageiro: leve o capacete extra.</div>' : ''}
      ${c.obs ? `<div class="aviso">${esc(c.obs)}</div>` : ''}
    </div>
    ${outras.length ? `<div class="outras"><h3>Outros chamados abertos (${outras.length})</h3>${outras.map(o =>
      `<button class="item-oferta" data-act="escolher" data-id="${esc(o.id)}"><span>${esc(o.empresa)}<small>${ateLoja(o) != null ? `Loja a ${km(ateLoja(o))} km de você. ` : ''}Entrega de ${km(o.km)} km, ${brl(o.valor / o.km)} por km</small></span><b>${brl(o.valor)}</b></button>`).join('')}</div>` : ''}
  </section>`;
}

function telaCorrida(c) {
  const passo = { aceito: 0, coleta: 1, coletado: 2 }[c.status];
  const naLoja = c.status !== 'coletado';
  const alvo = naLoja ? c.coleta : c.entrega;
  const tel = fone(c.tel);
  const n = c.paradas.length, feitas = c.entregues || 0;
  const corridaP = c.tipo === 'corrida';
  const titulo = corridaP ? { aceito: 'Vai buscar o passageiro', coleta: 'Esperando o passageiro', coletado: 'Leva o passageiro' }[c.status]
    : { aceito: 'Vai até a loja', coleta: 'Esperando o pedido', coletado: n > 1 ? `Entrega ${feitas + 1} de ${n}` : 'Leva até o cliente' }[c.status];
  const etapas = ['Indo à loja', 'Na loja', 'Entregando', 'Entregue'];
  const alvoGeo = naLoja ? c.lojaGeo : c.clienteGeo, pos = posicaoAtual();
  const destinoNav = alvoGeo ? coordTxt(alvoGeo) : alvo;
  const falta = c.status !== 'coleta' ? faltaAte(c, pos, alvoGeo) : null;
  return `<div class="corrida-cab"><h2>Corrida ${codigoPedido(c)}</h2><button class="redondo sos-mini" data-act="sos" aria-label="SOS, emergência">SOS</button></div>
    <div data-live="mb-gps"></div>
    <div data-live="mb-nav"></div>
    <div class="rastreio-tela">
    ${mapaCorrida(c, FASE_MAPA[c.status], pos)}
    <section class="folha-escura">
      <ol class="passos" data-tela="corrida-${esc(c.id)}-${c.status}" aria-label="Etapa ${passo + 1} de 4: ${etapas[passo]}">${etapas.map((n, i) =>
        `<li class="${i < passo ? 'feito' : i === passo ? 'agora' : ''}" ${i === passo ? 'aria-current="step"' : ''}>${n}</li>`).join('')}</ol>
      <h2 class="sub">${titulo}</h2>
      <p class="destino">${esc(naLoja ? c.empresa : (c.cliente || 'Cliente'))}</p>
      <p class="mudo">${esc(alvo)}</p>
      ${falta ? `<div class="rastreio">${ic('nav')}<span>Faltam uns <b>${km(falta.km)} km</b>, ${falta.min === 1 ? '1 minuto' : `${falta.min} min`}.</span></div>` : ''}
      ${c.status === 'aceito' && c.lojaGeo ? '<p class="sub mt6">Quando você chegar perto da loja, o GPS registra a chegada sozinho e a espera começa a contar.</p>' : ''}
      ${c.status === 'coleta' && c.chegadaGps ? `<span class="tag boa mt6">Chegada registrada pelo GPS às ${hora(c.chegouEm)}</span>` : ''}
      ${c.status === 'coleta' ? `<div class="espera-box"><div class="relogio" data-desde="${c.chegouEm}" role="timer" aria-label="Tempo de espera">--:--</div>
        <p class="sub" data-espera="${esc(c.id)}"></p></div>` : ''}
      ${n > 1 ? `<ol class="paradas mt8" aria-label="Rota com ${n} entregas">${c.paradas.map((p, i) =>
        `<li class="${i < feitas ? 'feita' : c.status === 'coletado' && i === feitas ? 'agora' : ''}"><b>${i + 1}. ${esc(p.cliente || 'Cliente')}</b><small class="mudo">${esc(p.entrega)}</small></li>`).join('')}</ol>` : ''}
      ${c.obs && c.status !== 'coleta' ? `<div class="aviso">${esc(c.obs)}</div>` : ''}
      ${textoCobranca(c, true) ? `<div class="aviso cobranca">${ic('carteira')}<span>${textoCobranca(c, true)}</span></div>` : ''}
      ${c.volta ? `<div class="aviso">Depois de entregar, volte à ${esc(c.empresa)}${c.cobranca === 'maquininha' ? ' com a maquininha' : c.cobranca === 'dinheiro' ? ' com o dinheiro' : ''}. A volta já está no seu frete.</div>` : ''}
      <p class="sub mt8">Prefere o Google Maps ou o Waze? Com eles na frente, o navegador pausa o GPS e a loja e o cliente param de ver você andar. Volte pro MotoExpress de vez em quando.</p>
      <div class="acoes">
        <a class="btn btn-azul btn-sm" href="${esc(mapsUrl(destinoNav))}" target="_blank" rel="noopener noreferrer">${ic('nav')}Google Maps</a>
        <a class="btn btn-azul btn-sm" href="${esc(wazeUrl(destinoNav))}" target="_blank" rel="noopener noreferrer">${ic('nav')}Waze</a>
      </div>
      <dl class="dados"><div><dt>Frete garantido</dt><dd>${brl(c.valor)}</dd></div>
        <div class="dir"><dt>${c.kmReal ? 'Rodados (GPS)' : 'Até o cliente'}</dt><dd>${c.kmReal ? km(c.kmReal) : km(c.km)} km</dd></div></dl>
      ${tel ? `<div class="motoboy-linha"><span class="avatar">${esc((c.empresa[0] || 'L').toUpperCase())}</span><div><b>${esc(c.empresa)}</b><small>Loja</small></div>
        <a class="redondo" href="https://wa.me/${tel}" target="_blank" rel="noopener noreferrer" aria-label="WhatsApp da ${esc(c.empresa)}">${ic('balao')}</a>
        <a class="redondo laranja" href="tel:+${tel}" aria-label="Ligar pra ${esc(c.empresa)}">${ic('fone')}</a></div>` : ''}
    </section>
    </div>
    <div class="cta-fixa">
    ${c.status === 'aceito' ? `<button class="btn btn-sinal" data-act="cheguei" data-id="${esc(c.id)}">${ic('loja')}${corridaP ? 'Cheguei no embarque' : 'Cheguei na loja'}</button>` : ''}
    ${c.status === 'coleta' ? `<button class="btn btn-sinal" data-act="coletei" data-id="${esc(c.id)}">${ic('caixa')}${corridaP ? 'Passageiro embarcou' : 'Peguei o pedido'}</button>` : ''}
    ${c.status === 'coletado' ? `<button class="btn btn-ok" data-act="entregar" data-id="${esc(c.id)}">${ic('check')}${n > 1 && feitas < n - 1 ? `Entreguei pra ${esc(c.cliente || `cliente ${feitas + 1}`)}` : corridaP ? 'Finalizar corrida' : 'Finalizar entrega'}</button>
      <button class="btn btn-fantasma btn-sm mt8" data-act="naoEntregue" data-id="${esc(c.id)}">${corridaP ? 'Não consegui terminar a corrida' : 'Não consegui entregar'}</button>` : ''}
    ${['aceito', 'coleta'].includes(c.status) ? `<button class="btn btn-fantasma btn-sm mt8" data-act="devolver" data-id="${esc(c.id)}">Não vou conseguir fazer esta corrida</button>` : ''}
    </div>`;
}

function telaAvaliar(c) {
  if (avaliacao.id !== c.id) avaliacao = { id: c.id, nota: 0, tags: [] };
  const chip = t => `<button type="button" data-act="tag" data-t="${esc(t)}" aria-pressed="${avaliacao.tags.includes(t)}">${esc(t)}</button>`;
  const minutos = c.aceitoEm && c.entregueEm ? Math.max(1, Math.round((c.entregueEm - c.aceitoEm) / 60000)) : null;
  return `<section class="bloco centro resumo" data-tela="avaliar-${esc(c.id)}">
    <h2 class="sub">Entrega feita</h2>
    <p class="relogio ganho">+${brl(ganho(c))}</p>
    <p class="sub mb14">${c.espera ? `Inclui ${brl(c.espera)} de espera. ` : ''}Já está no seu saldo.</p>
    <div class="grade3">
      <div class="mini"><b>${brl(c.valor)}</b><small>frete</small></div>
      <div class="mini"><b>${km(kmCorrida(c))} km</b><small>${c.kmReal ? 'rodados (GPS)' : 'estimados'}</small></div>
      <div class="mini"><b>${minutos != null ? minutos + ' min' : '–'}</b><small>do aceite à entrega</small></div>
    </div>
  </section>
  <section class="bloco">
    <h2>Como foi com ${esc(c.empresa)}?</h2>
    <p class="sub">Sua nota ajuda outros motoboys a decidir. A empresa não vê quem avaliou.</p>
    <div class="estrelas" role="group" aria-label="Nota de 1 a 5">${[1, 2, 3, 4, 5].map(n => `<button aria-pressed="${avaliacao.nota === n}" aria-label="${n} de 5" class="${n <= avaliacao.nota ? 'on' : ''}" data-act="nota" data-n="${n}">★</button>`).join('')}</div>
    <div class="chips" role="group" aria-label="O que aconteceu">${TAGS_BOAS.map(chip).join('')}${TAGS_RUINS.map(chip).join('')}</div>
    <button class="btn btn-sinal" data-act="avaliar" data-id="${esc(c.id)}" ${avaliacao.nota ? '' : 'disabled'}>Enviar avaliação</button>
    <button class="btn btn-fantasma btn-sm mt8" data-act="pularAval" data-id="${esc(c.id)}">Pular</button>
  </section>`;
}

/* ============ GPS ============ */
// Cada leitura boa do GPS vai pro ciclo da corrida (km, posição e chegada automática ficam lá).
function aoPontoGps(ponto, andou) {
  // Não redesenha a tela no meio de um arraste do deslizador; a próxima leitura chega em segundos.
  if (arrasto) return;
  corridas.noGps(ponto, andou).then(r => {
    if (r.chegouNa) { vibrar([60, 40, 60]); toast(`Chegada na ${r.chegouNa} registrada pelo GPS. A espera começou a contar.`); }
    if (r.chegandoCliente) { vibrar([60, 40, 60]); bipe(); toast('Você está chegando no cliente. Já peça o código de entrega.'); }
  });
  const at = corridaAtiva();
  if (at && navAtiva()) atualizarNav(ponto, at.status === 'coletado' ? at.clienteGeo : at.lojaGeo);
  // Livre e online: a loja vê que tem motoboy perto (posição aproximada, ~1 km, sem nome).
  if (S().online && !emPausa() && !corridaAtiva()) nuvem.publicarDisponivel(ponto); else nuvem.esquecerDisponivel();
}
function alternarOnline() {
    const ligar = !S().online;
    // Offline apaga a última posição: o app não guarda onde o motoboy está quando ele não está trabalhando.
    if (!ligar) { nuvem.armazemNuvem.esquecerPosicao(); nuvem.esquecerDisponivel(); }
    mudar(s => { s.online = ligar; s.onlineDesde = ligar ? Date.now() : null; s.pausaAte = null; if (ligar) s.recusados = []; else s.posicao = null; });
    toast(ligar ? 'Você está online. O GPS liga só enquanto você estiver online.' : 'Você está offline. GPS desligado. Bom descanso.');
    $('[data-act="online"]')?.focus();
}
const ligarOnline = () => { if (!S().online) alternarOnline(); };

/* ============ Permissão do GPS (como o Uber) ============ */
async function permissaoGps() {
  try { return (await navigator.permissions.query({ name: 'geolocation' })).state; } catch { return 'prompt'; }
}
const pedidoGps = () => `<h3 id="dlg-titulo">Ligue a localização</h3>
  <p class="mudo mb14">O MotoExpress usa o GPS pra te mandar os chamados mais perto, marcar sua chegada na loja e mostrar a moto no mapa pra loja e pro cliente, igual Uber e iFood. Só funciona enquanto você está online ou numa corrida.</p>
  <button class="btn btn-sinal" data-act="permitirGps" autofocus>${ic('nav')}Permitir localização</button>
  <button class="link mt8" data-act="fechar">Agora não</button>`;
function passosGpsBloqueado() {
  const iphone = ehIphone();
  return `<h3 id="dlg-titulo">A localização está bloqueada</h3>
  <p class="mudo mb14">Sem ela, você não recebe chamados perto nem aparece no mapa. Pra liberar:</p>
  <ol class="passo-a-passo">${(iphone
    ? ['Abra <b>Ajustes</b> do iPhone → <b>Privacidade e Segurança</b> → <b>Serviços de Localização</b> e deixe ligado.',
       'Ainda em Serviços de Localização, toque em <b>Safari</b> (ou Chrome) e escolha <b>Ao Usar o App</b>.',
       'Volte aqui e toque em <b>Tentar de novo</b>.']
    : ['Toque no <b>cadeado</b> (ou no ícone ⓘ) ao lado do endereço do site, lá em cima.',
       'Toque em <b>Permissões</b> → <b>Localização</b> → <b>Permitir</b>.',
       'Confira se a <b>localização do celular</b> está ligada (puxe a barra de cima e ative o ícone de localização).',
       'Volte aqui e toque em <b>Tentar de novo</b>.']).map(t => `<li>${t}</li>`).join('')}</ol>
  <button class="btn btn-sinal mt14" data-act="permitirGps">Tentar de novo</button>
  <button class="link mt8" data-act="fechar">Fechar</button>`;
}

function sincronizarGps() {
  // Com corrida em andamento o GPS fica ligado mesmo se a chave Online estiver desligada:
  // o motoboy, a loja e o cliente precisam ver onde ele está até a entrega acabar.
  if (papel === 'moto' && (S().online || corridaAtiva())) ligarGps(aoPontoGps);
  else if (estadoGps() !== 'desligado') desligarGps();
}
aoMudarGps(() => document.querySelectorAll('[data-live="mb-status"],[data-live="mb-gps"]').forEach(el => LIVE[el.dataset.live](el)));
aoMudarNav(() => { definirNavegacao(navAtiva()); document.querySelectorAll('[data-live="mb-nav"]').forEach(el => LIVE['mb-nav'](el)); });

function refresh() {
  sincronizarGps();
  manterTelaAcesa(papel === 'moto' && !!corridaAtiva());
  if (navAtiva() && !(papel === 'moto' && corridaAtiva())) pararNav();
  document.querySelectorAll('[data-live]').forEach(el => LIVE[el.dataset.live]?.(el));
  // Partes vivas que nasceram dentro de outra nesta mesma passada (ex.: faixa do GPS dentro da corrida).
  document.querySelectorAll('[data-live="mb-gps"]').forEach(el => LIVE['mb-gps'](el));
  document.querySelectorAll('[data-live="mb-nav"]').forEach(el => LIVE['mb-nav'](el));
  const b = document.querySelector('[data-badge="corridas"]');
  if (b) b.className = aba !== 'corridas' && (corridaAtiva() || (S().online && ofertaAtual())) ? 'dot' : '';
  const e = document.querySelector('[data-badge="chamados"]');
  if (e) e.className = aba !== 'chamados' && S().calls.some(c => c.empresa === S().empresa.nome && ATIVOS.includes(c.status)) ? 'dot' : '';
  tick();
  montarMapas();
}
aoMudar(refresh);
aoMudarRota(refresh);
ligarEfeitos();

/* ============ Relógio (1s) ============ */
function tick() {
  const agora = Date.now();
  document.querySelectorAll('[data-desde]').forEach(el => { el.textContent = mmss(agora - +el.dataset.desde); });
  document.querySelectorAll('[data-ate]').forEach(el => { el.textContent = mmss(+el.dataset.ate - agora); });
  document.querySelectorAll('[data-espera]').forEach(el => {
    const c = S().calls.find(x => x.id === el.dataset.espera); if (!c) return;
    const v = taxaEspera(c, agora);
    html(el, v > 0 ? `Taxa de espera rodando: <b class="lucro">+${brl(v)}</b>` : `A partir de ${TABELA.esperaGratisMin} min, a espera passa a valer ${brl(TABELA.esperaPorMin)}/min pra você.`);
  });
  document.querySelectorAll('[data-onda]').forEach(el => {
    const [criadoEm, prioridadeAte, raioKm] = el.dataset.onda.split('|').map(Number);
    el.textContent = String(raioOnda({ criadoEm, prioridadeAte, raioKm }, agora));
  });
  document.querySelectorAll('[data-oferta-resta]').forEach(el => { if (oferta.id) el.textContent = mmss(Math.max(0, oferta.ate - agora)); });
  const barra = document.querySelector('[data-oferta]');
  if (barra && oferta.id) {
    const resta = oferta.ate - agora;
    barra.style.width = Math.max(0, Math.min(100, resta / (TABELA.tempoOferta * 10))) + '%';
    if (resta <= 0) {
      const id = oferta.id; oferta = { id: null, ate: 0 };
      toast('O chamado passou. Sem problema, nada muda pra você.');
      mudar(s => { s.recusados.push(id); });
    }
  }
  // Só redesenha se a tela de corridas está aberta: é ela que marca a oferta (oferta.id).
  // Em outra aba, chamar refresh aqui voltava pro tick e travava o app (laço infinito).
  if (papel === 'moto' && !oferta.id && document.querySelector('[data-live="mb-main"]') && S().online && !emPausa() && !corridaAtiva() && !aAvaliar() && ofertaAtual()) refresh();
  if (S().pausaAte && S().pausaAte <= agora) {
    mudar(s => { s.pausaAte = null; });
    if (papel === 'moto') toast('Pausa encerrada. Você está online de novo.');
  }
}
setInterval(tick, 1000);

/* ============ Ações ============ */

const vibrar = ms => { try { if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(ms); } catch {} };

// O ciclo da corrida: chamado do servidor vai pro servidor; chamado de teste fica no aparelho.
const armazem = armazemMisto(armazemLocal({ S, transacao: mudar }), nuvem.armazemNuvem, nuvem.nuvemLigada);
const corridas = criarCorridas(armazem);
const escala = criarTurnos(armazem);
const MOTIVOS = {
  indisponivel: 'Esse chamado mudou de situação. A tela já mostra como ele está agora.',
  ocupado: 'Termine a corrida atual antes de aceitar outra.',
  invalido: 'Confira os dados e tente de novo.',
  recusado: 'O servidor recusou essa ação. A tela já mostra a situação atual.',
  'sem-conexao': 'Sem conexão com o servidor. Confira a internet e tente de novo.',
  bloqueado: 'Muitas tentativas erradas. Ligue pra loja: ela confere o código com o cliente e libera novas tentativas.'
};
const avisoFalha = r => toast(MOTIVOS[r.motivo] || MOTIVOS.indisponivel);

async function aceitarChamado(id) {
  oferta = { id: null, ate: 0 }; armado = null; escolhida = null;
  const r = await corridas.aceitar(id, S().profile);
  if (r.ok) { nuvem.esquecerDisponivel(); vibrar(30); scrollTo(0, 0); toast('Corrida aceita. Bora!'); return; }
  toast(r.motivo === 'indisponivel' ? 'Outro motoboy aceitou primeiro. Sem problema, o próximo chamado aparece aqui.' : MOTIVOS[r.motivo]);
}

/* ============ Foto da entrega ============
   JPEG pequeno (até ~300 KB, em geral 60 KB): cabe no banco grátis e abre rápido no celular da loja. */
const FOTO_OK = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
// iPhone antigo não tem createImageBitmap com opções: cai pro <img> comum (que já respeita a rotação da foto).
async function abrirImagem(arquivo) {
  try { return await createImageBitmap(arquivo, { imageOrientation: 'from-image' }); } catch {}
  const url = URL.createObjectURL(arquivo), img = new Image();
  try { img.src = url; await img.decode(); return { width: img.naturalWidth, height: img.naturalHeight, desenhar: img }; }
  finally { URL.revokeObjectURL(url); }
}
async function comprimirFoto(arquivo) {
  const aberta = await abrirImagem(arquivo), img = aberta.desenhar ? { width: aberta.width, height: aberta.height } : aberta, fonte = aberta.desenhar || aberta;
  for (const [lado, q] of [[960, 0.6], [720, 0.55], [540, 0.5]]) {
    const k = Math.min(1, lado / Math.max(img.width, img.height));
    const cv = document.createElement('canvas');
    cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
    cv.getContext('2d').drawImage(fonte, 0, 0, cv.width, cv.height);
    const url = cv.toDataURL('image/jpeg', q);
    if (url.length < 300000) { fonte.close?.(); return url; }
  }
  fonte.close?.();
  throw new Error('foto-grande');
}
async function guardarFoto(c, parada, arquivo) {
  try {
    const url = await comprimirFoto(arquivo);
    if (c.nuvem) await nuvem.enviarFoto(c.id, parada, url);
    else localStorage.setItem(`marcaai:foto:${c.id}:${parada}`, url);
    toast('Foto da entrega guardada. A loja consegue ver.');
  } catch { toast('A entrega valeu, mas a foto não foi enviada. Confira a internet.'); }
}

/* Arrastar a alça até o fim aceita. Soltar antes volta pro começo. */
let arrasto = null, armado = null, ignorarClique = false;
document.addEventListener('pointerdown', e => {
  const alca = e.target.closest('.deslize-alca'); if (!alca) return;
  const trilho = alca.closest('.deslize');
  trilho.classList.remove('solto');
  arrasto = { alca, trilho, x0: e.clientX, max: trilho.clientWidth - alca.offsetWidth - 12, dx: 0, id: alca.dataset.id };
  alca.setPointerCapture?.(e.pointerId);
});
document.addEventListener('pointermove', e => {
  if (!arrasto) return;
  const dx = Math.max(0, Math.min(arrasto.max, e.clientX - arrasto.x0));
  arrasto.dx = dx;
  arrasto.alca.style.transform = 'translateX(' + dx + 'px)';
  arrasto.trilho.querySelector('.deslize-rastro').style.width = (dx + 66) + 'px';
});
function soltar() {
  if (!arrasto) return;
  const { alca, trilho, dx, max, id } = arrasto;
  arrasto = null;
  if (dx > 8) ignorarClique = true;
  if (dx >= max * 0.85) { aceitarChamado(id); return; }
  trilho.classList.add('solto');
  alca.style.transform = '';
  trilho.querySelector('.deslize-rastro').style.width = '';
}
document.addEventListener('pointerup', soltar);
document.addEventListener('pointercancel', soltar);

const ACTS = {
  entrar: el => entrar(el.dataset.papel === 'empresa' ? 'empresa' : 'moto'),
  trocar: () => { papel = null; aba = null; sessao.set('papel', null); lembrarPapel(null); sessao.set('aba', null); montar(); },
  aba: el => irAba(el.dataset.aba),
  chamarTipo: el => { if (!TIPOS.includes(el.dataset.tipo)) return; rascunho = { ...(rascunho || {}), tipo: el.dataset.tipo }; irAba('novo'); },
  tipo: el => {
    const v = el.dataset.v; if (!TIPOS.includes(v)) return;
    const f = el.closest('form'); if (!f) return;
    const tx = TXT_TIPO[v];
    f.tipo.value = v; f.dataset.tipo = v;
    el.closest('[role="radiogroup"]')?.querySelectorAll('button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.v === v)));
    f.querySelector('[data-tipo-txt="h"]').textContent = tx.h;
    f.querySelector('[data-tipo-txt="cta"]').textContent = tx.cta;
    for (const [n, k] of [['coleta', 'coleta'], ['entrega', 'entrega'], ['cliente', 'cliente'], ['telCliente', 'tel']]) {
      const s = f[n]?.closest('label')?.querySelector('span'); if (s) s.textContent = tx[k];
    }
    if (f.obs) f.obs.placeholder = tx.obs;
    const mais = f.querySelector('[data-act="maisParada"]');
    if (mais) mais.hidden = v === 'corrida' || paradasExtra.length + 1 >= MAX_PARADAS;
    if (v === 'corrida') {
      if (paradasExtra.length) { paradasExtra = []; desenharParadasExtra(f); }
      if (f.volta) { f.volta.checked = false; f.volta.closest('label').hidden = true; }
    } else if (f.volta) f.volta.closest('label').hidden = false;
    el.focus();
  },
  fechar: () => fecharDialogo(),
  tema: () => {
    tema = tema === 'sol' ? 'noite' : 'sol';
    try { localStorage.setItem('marcaai:tema', tema); } catch {}
    // Só troca as cores: não redesenha a tela, pra não apagar formulário em andamento.
    aplicarTema();
    document.querySelectorAll('[data-act="tema"]').forEach(b => b.setAttribute('aria-checked', String(tema === 'sol')));
    // Sem aviso flutuante: ele cobria o próprio botão. A chavinha já mostra se está ligado; leitor de tela anuncia pelo aria-checked.
  },
  repetir: el => {
    const c = S().calls.find(x => x.id === el.dataset.id); if (!c) return;
    const [p0, ...resto] = c.paradas;
    const local = g => (g ? `${g.lat},${g.lon}` : '');
    rascunho = { entrega: p0.entrega, km: c.km, cliente: p0.cliente, telCliente: p0.telCliente, obs: c.obs, localCliente: local(p0.clienteGeo),
      tipo: c.tipo, cobranca: p0.cobranca || c.cobranca, cobrar: p0.cobrar || c.cobrar, troco: p0.troco || c.troco };
    paradasExtra = resto.map(p => ({ entrega: p.entrega, local: local(p.clienteGeo), cliente: p.cliente, tel: p.telCliente, cobranca: 'pago' }));
    irAba('novo');
    toast('Dados da entrega copiados. Confira e chame o motoboy.');
  },
  informe: () => {
    const s = S(), p = s.profile, inf = informeMes(s.calls, s.saques, p);
    if (!inf.linhas.length) { toast('Ainda não tem corrida paga este mês pra entrar no informe.'); return; }
    const mes = new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    html(document.getElementById('impressao'), `<h1>Informe de ganhos: ${esc(mes)}</h1>
      <p>${esc(p.nome)}${p.placa ? `, placa ${esc(p.placa)}` : ''}${p.moto ? `, ${esc(p.moto)}` : ''}. Gerado pelo MotoExpress em ${dia(Date.now())} às ${hora(Date.now())}.</p>
      <table><thead><tr><th>Data</th><th>Empresa</th><th class="v">Km</th><th class="v">Valor</th></tr></thead><tbody>
      ${inf.linhas.map(l => `<tr><td>${dia(l.em)} ${hora(l.em)}</td><td>${esc(l.empresa)}${l.cancelada ? ' (cancelada, deslocamento)' : ''}</td><td class="v">${km(l.km)}</td><td class="v">${brl(l.valor)}</td></tr>`).join('')}
      <tr class="tot"><td colspan="2">${inf.corridas} ${inf.corridas === 1 ? 'entrega' : 'entregas'}</td><td class="v">${km(inf.km)}</td><td class="v">${brl(inf.bruto)}</td></tr>
      </tbody></table>
      <p>Gasolina estimada (${km(p.consumo)} km/l a ${brl(p.gasolina)}): ${brl(inf.comb)}. Lucro estimado: <b>${brl(inf.bruto - inf.comb)}</b>. Sacado no mês: ${brl(inf.sacado)}.</p>
      <p class="nota">Documento de controle pessoal. Não substitui nota fiscal nem declaração oficial; use como apoio pra declarar sua renda como MEI.</p>`);
    print();
  },
  km: el => {
    const inp = el.closest('form').km;
    inp.value = String(r2(Math.min(LIMITES.kmMax, Math.max(LIMITES.kmMin, numero(inp.value, 0, LIMITES.kmMax, 3) + +el.dataset.d))));
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  },
  online: async () => {
    if (!S().profile.nome) { toast('Preencha seu nome no Perfil antes de ficar online.'); irAba('perfil'); return; }
    if (!S().online) {
      // Como o Uber: antes de ficar online, explica e pede a localização.
      const perm = await permissaoGps();
      if (perm === 'denied') { dialogo(passosGpsBloqueado()); return; }
      if (perm === 'prompt') { dialogo(pedidoGps()); return; }
    }
    alternarOnline();
  },
  raio: el => {
    const n = +el.dataset.r;
    if (!RAIOS_MOTOBOY.includes(n)) return;
    mudar(s => { s.profile.raio = n; });
    anunciar(`Raio de ${n} quilômetros.`);
    $(`[data-act="raio"][data-r="${n}"]`)?.focus();
  },
  religarGps: () => { religarGps(); refresh(); },
  navegar: () => {
    iniciarNav();
    const c = corridaAtiva(), pos = posicaoAtual();
    if (c && pos) atualizarNav(pos, c.status === 'coletado' ? c.clienteGeo : c.lojaGeo);
    manterTelaAcesa(true);
  },
  sairNav: () => pararNav(),
  vozNav: () => alternarVoz(),
  permitirGps: async () => {
    fecharDialogo();
    try { await pegarPosicao(); ligarOnline(); }
    catch (e) { if (e.message === 'negado') dialogo(passosGpsBloqueado()); else { toast('Não achei o sinal agora, mas o GPS continua tentando.'); ligarOnline(); } }
  },
  fecharInstalar: () => {
    try { localStorage.setItem(CHAVE_INSTALAR, String(Date.now())); } catch {}
    document.querySelectorAll('[data-barra-instalar]').forEach(el => el.remove());
  },
  instalar: async () => {
    const r = await instalar();
    if (r === 'aceitou') { toast('Pronto. O MotoExpress está na sua tela inicial.'); document.querySelectorAll('[data-barra-instalar]').forEach(el => el.remove()); }
    else if (r === 'manual') dialogo(passoAPasso());
  },
  simKm: el => {
    const k = +el.dataset.k; if (![2, 4, 6, 8].includes(k)) return;
    el.closest('[role="radiogroup"]')?.querySelectorAll('button').forEach(b => b.setAttribute('aria-checked', String(+b.dataset.k === k)));
    const v = $('[data-sim-valor]'), vt = $('[data-sim-volta]');
    if (v) v.textContent = brl(frete(k));
    if (vt) vt.textContent = brl(frete(k, false, true));
  },
  cobranca: el => {
    const v = el.dataset.v; if (!COBRANCAS.includes(v)) return;
    const f = el.closest('form'); if (!f) return;
    f.cobranca.value = v;
    el.closest('[role="radiogroup"]')?.querySelectorAll('button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.v === v)));
    f.querySelector('[data-cobrar]').hidden = v === 'pago';
    f.querySelector('[data-troco]').hidden = v !== 'dinheiro';
    // Cobrou na maquininha ou em dinheiro: quase sempre o motoboy volta com a maquininha/o dinheiro.
    if (v !== 'pago' && !f.volta.dataset.mexeu && f.tipo?.value !== 'corrida') f.volta.checked = true;
    if (v === 'pago' && !f.volta.dataset.mexeu) f.volta.checked = false;
    LIVE['em-preco']($('[data-live="em-preco"]'));
  },
  copiarRastreio: async el => {
    const c = S().calls.find(x => x.id === el.dataset.id); const p = c?.paradas[+el.dataset.i || 0];
    const link = c && p && linkMapaCliente(p);
    if (!link) return;
    try { await navigator.clipboard.writeText(link); toast('Link do mapa copiado. Cole na conversa com o cliente.'); }
    catch { toast(link); }
  },
  maisParada: el => {
    const f = el.closest('form'); if (!f) return;
    lerParadasExtra(f);
    if (paradasExtra.length + 1 >= MAX_PARADAS) return;
    paradasExtra.push({ cobranca: 'pago' });
    desenharParadasExtra(f);
    f[`p${paradasExtra.length - 1}_entrega`]?.focus();
  },
  tirarParada: el => {
    const f = el.closest('form'); if (!f) return;
    lerParadasExtra(f);
    paradasExtra.splice(+el.dataset.i, 1);
    desenharParadasExtra(f);
    if (!paradasExtra.length) lerLocalCliente(f);
  },
  verFoto: async el => {
    const c = S().calls.find(x => x.id === el.dataset.id), i = +el.dataset.i || 0;
    if (!c) return;
    let img = null;
    try { img = c.nuvem ? await nuvem.lerFoto(c.id, i) : localStorage.getItem(`marcaai:foto:${c.id}:${i}`); } catch { toast(MOTIVOS['sem-conexao']); return; }
    if (!img || !FOTO_OK.test(img)) { toast('O motoboy não tirou foto nesta entrega.'); return; }
    const p = c.paradas[i];
    dialogo(`<h3 id="dlg-titulo">Foto da entrega${c.paradas.length > 1 ? ` ${i + 1}` : ''}</h3>
      <p class="mudo mb14">${esc(p?.cliente || 'Cliente')}, ${esc(p?.entrega || '')}${p?.entregueEm ? `. Entregue às ${hora(p.entregueEm)}` : ''}${c.motoboy ? ` por ${esc(c.motoboy)}` : ''}.</p>
      <img class="foto-entrega" src="${img}" alt="Foto tirada pelo motoboy na entrega">
      <button class="btn btn-fantasma btn-sm mt10" data-act="fechar">Fechar</button>`);
  },
  periodo: el => {
    if (!['7d', 'mes', 'passado'].includes(el.dataset.p)) return;
    periodo = el.dataset.p;
    LIVE['em-relatorio']($('[data-live="em-relatorio"]'));
  },
  baixarPlanilha: () => {
    const { de, ate, nome } = datasPeriodo(periodo);
    // \uFEFF faz o Excel abrir os acentos certinho.
    const url = URL.createObjectURL(new Blob(['\uFEFF' + csvEmpresa(S().calls, S().empresa.nome, de, ate)], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = `motoexpress-entregas-${nome.replace(/\W+/g, '-')}.csv`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },
  imprimirRelatorio: () => {
    const { de, ate, nome } = datasPeriodo(periodo), emp = S().empresa;
    const r = relatorioEmpresa(S().calls, emp.nome, de, ate, S().turnos);
    html(document.getElementById('impressao'), `<h1>Relatório de entregas: ${esc(nome)}</h1>
      <p>${esc(emp.nome)}${emp.endereco ? `, ${esc(emp.endereco)}` : ''}. Gerado pelo MotoExpress em ${dia(Date.now())} às ${hora(Date.now())}.</p>
      <table><tbody>
        <tr><td>Chamados</td><td class="v">${r.chamados}</td></tr>
        <tr><td>Entregas feitas</td><td class="v">${r.paradas}</td></tr>
        <tr><td>Cancelados (sem motoboy)</td><td class="v">${r.cancelados} (${r.semMotoboy})</td></tr>
        <tr><td>Fretes</td><td class="v">${brl(r.frete)}</td></tr>
        <tr><td>Espera no balcão</td><td class="v">${brl(r.espera)}</td></tr>
        <tr><td>Gorjetas</td><td class="v">${brl(r.gorjeta)}</td></tr>
        <tr><td>Turnos reservados</td><td class="v">${brl(r.turno)}</td></tr>
        <tr><td>Cancelamentos depois do aceite</td><td class="v">${brl(r.cancelamento)}</td></tr>
        <tr><td>Taxa do app</td><td class="v">${brl(r.taxa)}</td></tr>
        <tr class="tot"><td>Total gasto</td><td class="v">${brl(r.gasto)}</td></tr>
        <tr><td>Custo por entrega</td><td class="v">${r.custoPorEntrega != null ? brl(r.custoPorEntrega) : '–'}</td></tr>
        <tr><td>Tempo até o aceite / no balcão / total</td><td class="v">${minOuTraco(r.minAceite)} / ${minOuTraco(r.minBalcao)} / ${minOuTraco(r.minTotal)}</td></tr>
      </tbody></table>
      ${r.motoboys.length ? `<table><thead><tr><th>Motoboy</th><th class="v">Entregas</th><th class="v">Recebeu</th></tr></thead><tbody>${r.motoboys.map(m =>
        `<tr><td>${esc(m.nome)}</td><td class="v">${m.n}</td><td class="v">${brl(m.valor)}</td></tr>`).join('')}</tbody></table>` : ''}
      <p class="nota">Documento de controle da loja. Não substitui nota fiscal.</p>`);
    print();
  },
  aceitarTurno: async el => {
    if (!S().profile.nome) { toast('Preencha seu nome no Perfil antes de pegar um turno.'); irAba('perfil'); return; }
    const r = await escala.aceitar(el.dataset.id, S().profile);
    toast(r.ok ? 'Turno é seu. A loja já sabe. Chegue um pouco antes do horário.'
      : r.motivo === 'ocupado' ? 'Você já tem um turno nesse horário.' : r.motivo === 'indisponivel' ? 'Outro motoboy pegou esse turno primeiro.' : MOTIVOS[r.motivo]);
  },
  cancelarTurno: async el => {
    const t = S().turnos.find(x => x.id === el.dataset.id); if (!t) return;
    const paga = t.status === 'aceito', valor = compensacaoTurno(t, Date.now() + 120000);
    const sim = await confirmar('Desmarcar o turno?', !paga ? 'Nenhum motoboy pegou ainda, então não há custo.'
      : Date.now() < t.inicio ? `${t.motoboy} já confirmou e recebe ${brl(valor)} (1 hora) por ter reservado o horário.`
      : `O turno já começou: ${t.motoboy} recebe ${brl(valor)} (as horas até agora + 1 hora).`, 'Desmarcar turno', 'Manter turno');
    if (!sim) return;
    const r = await escala.cancelar(t.id);
    toast(r.ok ? 'Turno desmarcado.' : r.motivo === 'indisponivel' ? 'Esse turno já terminou: feche e pague na lista.' : MOTIVOS[r.motivo]);
  },
  faltouTurno: async el => {
    const t = S().turnos.find(x => x.id === el.dataset.id); if (!t) return;
    const sim = await confirmar('O motoboy não apareceu?', `O turno é encerrado sem pagamento pra ${t.motoboy}. Use só se ele realmente não veio: isso fica registrado.`, 'Ele não apareceu', 'Voltar');
    if (!sim) return;
    const r = await escala.faltou(t.id);
    toast(r.ok ? 'Turno encerrado como falta.' : r.motivo === 'cedo' ? 'Espere 20 minutos depois do início pra marcar falta.' : MOTIVOS[r.motivo]);
  },
  devolver: async el => {
    const c = S().calls.find(x => x.id === el.dataset.id); if (!c) return;
    const sim = await confirmar('Devolver a corrida?', 'Ela volta pra fila e outro motoboy pode aceitar. Avise a loja pelo WhatsApp. Devolver muitas corridas baixa sua reputação com as lojas.', 'Devolver corrida', 'Continuar');
    if (!sim) return;
    const r = await corridas.devolver(c.id);
    if (r.ok) { mudar(s => { s.recusados.push(c.id); }); toast('Corrida devolvida. Ela voltou pra fila.'); }
    else toast(MOTIVOS[r.motivo] || MOTIVOS.indisponivel);
  },
  naoEntregue: async el => {
    const c = S().calls.find(x => x.id === el.dataset.id); if (!c) return;
    const falta = (c.coletouEm || 0) + TENTAR_ENTREGA_MS - Date.now();
    if (falta > 0) { toast(`Tente mais um pouco e ligue pra loja. Dá pra desistir depois de ${Math.ceil(falta / 60000)} min tentando.`); return; }
    const sim = await confirmar('Não conseguiu entregar?', `A corrida é encerrada e você recebe ${brl(TABELA.deslocamentoCancelado)} pelo deslocamento. Combine com a ${c.empresa} a devolução do pedido.`, 'Encerrar corrida', 'Continuar tentando');
    if (!sim) return;
    const r = await corridas.naoEntregue(c.id);
    toast(r.ok ? 'Corrida encerrada. Devolva o pedido na loja.' : MOTIVOS[r.motivo] || MOTIVOS.indisponivel);
  },
  concluirTurno: async el => {
    const t = S().turnos.find(x => x.id === el.dataset.id); if (!t) return;
    const r = await escala.concluir(t.id);
    toast(r.ok ? `Turno fechado: ${brl(valorTurno(t))} pro motoboy.` : MOTIVOS[r.motivo]);
  },
  raioBusca: el => {
    const n = +el.dataset.r;
    if (!RAIOS_BUSCA.includes(n)) return;
    mudar(s => { s.empresa.raioBusca = n; });
    el.closest('[role="radiogroup"]')?.querySelectorAll('button').forEach(b => b.setAttribute('aria-checked', String(+b.dataset.r === n)));
    LIVE['em-perto']($('[data-live="em-perto"]'));
  },
  pausa: () => {
    nuvem.esquecerDisponivel();
    mudar(s => { s.pausaAte = Date.now() + 15 * 60000; });
    toast('Pausa de 15 min. Nenhum chamado vai tocar.');
    if (aba !== 'corridas') irAba('corridas');
  },
  minhaLocal: async el => {
    const f = el.closest('form'); if (!f) return;
    const aviso = f.querySelector('[data-geo-coleta]');
    el.disabled = true; aviso.textContent = 'Pegando sua localização…';
    try {
      const p = await pegarPosicao();
      f.coletaGeo.value = `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
      aviso.textContent = p.precisao > 100 ? `Marcado, com precisão de ${p.precisao} m. Se puder, tente de novo num lugar aberto.` : 'Marcado no mapa. O motoboy vem direto nesse ponto.';
      const end = await enderecoDoPonto(p);
      if (end && f.isConnected) f.coleta.value = end;
      if (f.localCliente.value.trim()) lerLocalCliente(f);
      else if (f.entrega.value.trim()) acharEntrega(f);
    } catch (e) {
      aviso.textContent = e.message === 'negado' ? 'O navegador bloqueou a localização. Libere nas configurações do site e tente de novo.' : 'Não deu pra pegar a localização agora. Tente de novo num lugar aberto.';
    } finally { el.disabled = false; }
  },
  geoLoja: async el => {
    el.disabled = true;
    const aviso = document.querySelector('[data-geo-loja]');
    if (aviso) aviso.textContent = 'Pegando a localização…';
    try {
      const p = await pegarPosicao();
      mudar(s => { s.empresa.geo = geo(p); });
      const msg = p.precisao > 100 ? `Salva, mas com precisão de ${p.precisao} m. Se puder, tente de novo perto da porta.` : 'Salva. O motoboy recebe a rota exata e o GPS registra a chegada dele.';
      if (aviso) aviso.textContent = msg;
      toast('Localização da loja salva.');
    } catch (e) {
      if (aviso) aviso.textContent = e.message === 'negado' ? 'O navegador bloqueou a localização. Libere nas configurações do site e tente de novo.' : 'Não deu pra pegar a localização agora. Tente de novo em um lugar aberto.';
    } finally { el.disabled = false; }
  },
  plano: el => {
    const k = el.dataset.p;
    if (!Object.hasOwn(PLANOS, k)) return;
    mudar(s => { s.empresa.plano = k; });
    toast(`Plano ${PLANOS[k].nome} escolhido.`);
  },
  favoritar: el => {
    const nome = el.dataset.nome; let agora = false;
    mudar(s => {
      const f = s.empresa.favoritos;
      agora = !f.includes(nome);
      s.empresa.favoritos = agora ? [...f, nome] : f.filter(x => x !== nome);
      const fu = s.empresa.favoritosUid, id = el.dataset.uid;
      if (id) s.empresa.favoritosUid = agora ? [...new Set([...fu, id])] : fu.filter(x => x !== id);
    });
    toast(agora ? `${nome} agora é seu favorito. Seus chamados aparecem primeiro pra ele.` : `${nome} saiu dos favoritos.`);
  },
  checar: el => {
    const i = +el.dataset.i;
    mudar(s => {
      const hoje = hojeTxt();
      const itens = s.checklist.dia === hoje ? s.checklist.itens : [];
      s.checklist = { dia: hoje, itens: itens.includes(i) ? itens.filter(x => x !== i) : [...itens, i] };
    });
  },
  cartao: () => {
    const p = S().profile, n = S().calls.filter(c => c.motoboy && c.status === 'entregue').length;
    const txt = `${p.nome}, motoboy no MotoExpress.${p.moto ? ` Moto ${p.moto}` : ''}${p.placa ? `, placa ${p.placa}` : ''}.${n ? ` ${n} entregas feitas pelo app.` : ''} Precisa de entrega? Me chama pelo MotoExpress: ${location.origin}${location.pathname}`;
    if (navigator.share) navigator.share({ text: txt }).catch(() => {});
    else location.href = `https://wa.me/?text=${encodeURIComponent(txt)}`;
  },
  maisTempo: () => { if (oferta.id) { oferta.ate += TABELA.maisTempoOferta * 1000; toast(`Mais ${TABELA.maisTempoOferta} segundos pra decidir.`); } },
  simular: () => {
    const lojas = [['Lanchonete Teste', 'Rua de Teste, 100, Centro'], ['Farmácia Teste', 'Av. Exemplo, 250, Centro'], ['Pizzaria Teste', 'Praça Modelo, 12']];
    const [empresa, coleta] = lojas[+novoCodigo() % lojas.length];
    corridas.chamar({ empresa, coleta, entrega: `Rua do Cliente, ${10 + (+novoCodigo() % 900)}, Bairro Teste`, cliente: 'Cliente teste',
      km: r2(1.5 + (+novoCodigo() % 600) / 100), chuva: +novoCodigo() % 10 < 3, teste: true });
  },
  aceitar: el => aceitarChamado(el.dataset.id),
  // Deslizador: toque na alça arma, segundo toque em até 4 s aceita (alternativa a arrastar).
  armar: el => {
    if (ignorarClique) { ignorarClique = false; return; }
    const id = el.dataset.id, trilho = el.closest('.deslize');
    if (armado === id) { aceitarChamado(id); return; }
    armado = id;
    trilho.classList.add('armado');
    trilho.querySelector('.deslize-texto span').textContent = 'Toque de novo pra aceitar';
    setTimeout(() => {
      if (armado !== id) return;
      armado = null;
      trilho.classList.remove('armado');
      const t = trilho.querySelector('.deslize-texto span'); if (t) t.textContent = 'Deslize pra aceitar';
    }, 4000);
  },
  escolher: el => { escolhida = el.dataset.id; oferta = { id: escolhida, ate: Date.now() + TABELA.tempoOferta * 1000 }; armado = null; refresh(); scrollTo(0, 0); },
  recusar: el => { oferta = { id: null, ate: 0 }; mudar(s => { s.recusados.push(el.dataset.id); }); toast('Recusado. Nada muda pra você.'); },
  cheguei: async el => {
    const c = S().calls.find(x => x.id === el.dataset.id), pos = posicaoAtual();
    // Como Uber/99: "cheguei" longe da loja pede confirmação (a espera só deve contar no balcão).
    if (c?.lojaGeo && pos && !perto(pos, c.lojaGeo, RAIO_CONFERE_CHEGADA_M)) {
      const sim = await confirmar('Você já está na loja?', `O GPS mostra você a uns ${km(kmEstimado(pos, c.lojaGeo))} km da ${c.empresa}. A espera só deve contar quando você estiver no balcão.`, 'Estou na loja', 'Ainda não');
      if (!sim) return;
    }
    const r = await corridas.avancar(el.dataset.id); if (!r.ok) avisoFalha(r);
  },
  coletei: async el => {
    const r = await corridas.avancar(el.dataset.id);
    if (!r.ok) avisoFalha(r);
    else if (r.espera) toast(`Espera de ${brl(r.espera)} somada ao seu ganho.`);
  },
  entregar: el => {
    const id = el.dataset.id;
    const c = S().calls.find(x => x.id === id);
    if (!c) return;
    const n = c.paradas.length, i = c.entregues || 0;
    dialogo(`<h3 id="dlg-titulo">Código de entrega${n > 1 ? ` ${i + 1} de ${n}` : ''}</h3><p class="mudo mb14">Peça ${c.cliente ? `a ${esc(c.cliente)}` : 'ao cliente'} os 4 números que a loja passou${n > 1 ? '. Cada cliente da rota tem o seu' : ''}.</p>
      <form data-form="codigo" novalidate><input class="inp codigo-inp" name="cod" inputmode="numeric" maxlength="4" autocomplete="one-time-code" spellcheck="false" aria-label="Código de 4 números" aria-describedby="cod-erro" autofocus>
      <label class="foto-campo mt10"><input type="file" name="foto" accept="image/*" capture="environment" class="vh" data-foto>
        <span class="btn btn-fantasma btn-sm">${ic('camera')}<span data-foto-rot>Tirar foto da entrega (opcional)</span></span></label>
      <img class="foto-previa" alt="Prévia da foto da entrega" hidden data-foto-previa>
      <p id="cod-erro" class="erro" role="alert"></p>
      <button class="btn btn-ok" type="submit">Confirmar entrega</button></form>
      ${c.teste ? `<p class="sub mt10">Chamado de teste: o código é ${c.codigo}.</p>` : ''}`,
      d => {
        // Foto: prévia na hora (blob local, não sai do aparelho até confirmar a entrega).
        let previa = null;
        d.querySelector('[data-foto]').addEventListener('change', ev => {
          const arq = ev.target.files?.[0], img = d.querySelector('[data-foto-previa]');
          if (previa) URL.revokeObjectURL(previa);
          previa = arq ? URL.createObjectURL(arq) : null;
          img.hidden = !previa; if (previa) img.src = previa;
          d.querySelector('[data-foto-rot]').textContent = arq ? 'Trocar a foto' : 'Tirar foto da entrega (opcional)';
        });
        d.addEventListener('close', () => { if (previa) URL.revokeObjectURL(previa); }, { once: true });
        d.querySelector('form').addEventListener('submit', async e => {
        e.preventDefault();
        const erro = d.querySelector('#cod-erro'), botao = e.target.querySelector('button[type="submit"]');
        const arquivo = e.target.foto.files?.[0];
        botao.disabled = true;
        const r = await corridas.avancar(id, { codigo: String(e.target.cod.value).replace(/\D/g, '') });
        botao.disabled = false;
        if (r.ok) {
          fecharDialogo(); bipe(); vibrar([40, 60, 40]); scrollTo(0, 0);
          if (arquivo) guardarFoto(c, i, arquivo);
          if (r.etapa === 'parada') {
            const prox = S().calls.find(x => x.id === id);
            toast(`Entrega ${r.feitas} de ${r.total} feita. Próxima: ${prox?.cliente || prox?.entrega || 'cliente seguinte'}.`);
            anunciar(`Entrega ${r.feitas} de ${r.total} confirmada.`);
          } else anunciar('Entrega confirmada.');
          return;
        }
        if (r.motivo === 'indisponivel') { fecharDialogo(); toast(MOTIVOS.indisponivel); return; }
        e.target.cod.setAttribute('aria-invalid', 'true');
        erro.textContent = r.motivo === 'codigo-errado' ? `Código não confere. Confira com o cliente. Restam ${r.restam} tentativas.`
          : r.motivo === 'invalido' ? 'O código tem 4 números.' : MOTIVOS[r.motivo];
      });
      });
  },
  nota: el => { avaliacao.nota = Math.min(5, Math.max(1, +el.dataset.n)); refresh(); $(`[data-act="nota"][data-n="${avaliacao.nota}"]`)?.focus(); },
  tag: el => {
    const t = el.dataset.t;
    avaliacao.tags = avaliacao.tags.includes(t) ? avaliacao.tags.filter(x => x !== t) : [...avaliacao.tags, t];
    refresh(); $(`[data-act="tag"][data-t="${CSS.escape(t)}"]`)?.focus();
  },
  avaliar: async el => {
    const r = await corridas.avaliar(el.dataset.id, avaliacao.nota, avaliacao.tags);
    if (r.ok) toast('Avaliação enviada. Valeu!'); else avisoFalha(r);
  },
  pularAval: async el => { const r = await corridas.avaliar(el.dataset.id, 0, []); if (!r.ok) avisoFalha(r); },
  sacar: () => {
    const sd = saldo(S().calls, S().saques, S().turnos);
    if (!S().profile.pix) { toast('Cadastre sua chave Pix no Perfil.'); irAba('perfil'); return; }
    dialogo(`<h3 id="dlg-titulo">Sacar ${brl(sd)}</h3><p class="mudo mb14">Vai pra chave <b class="claro">${esc(S().profile.pix)}</b>. Sem taxa.</p>
      <div class="pilha"><button class="btn btn-sinal" data-act="confirmaSaque">Sacar ${brl(sd)}</button>
      <button class="btn btn-fantasma btn-sm" data-act="fechar">Agora não</button></div>
      <p class="sub mt10">Na versão de demonstração o saque é simulado.</p>`);
  },
  confirmaSaque: () => {
    let valor = 0;
    mudar(s => { valor = saldo(s.calls, s.saques, s.turnos); if (valor <= 0 || !s.profile.pix) return false; s.saques.push({ valor, pix: s.profile.pix, em: Date.now() }); });
    fecharDialogo();
    if (valor > 0) toast(`Saque de ${brl(valor)} enviado.`);
  },
  oleo: () => { mudar(s => { s.profile.oleoDesde = Date.now(); }); toast('Contador do óleo zerado.'); },
  verPedido: el => {
    const c = S().calls.find(x => x.id === el.dataset.id); if (!c) return;
    if (c.status === 'aberto' || ATIVOS.includes(c.status)) { rastreioId = c.id; if (aba === 'rastreio') refresh(); else irAba('rastreio'); }
    else irAba('chamados');
  },
  sos: () => {
    const c = fone(S().profile.contato);
    dialogo(`<h3 id="dlg-titulo" class="h-freio">Emergência</h3><p class="mudo mb14">Toque pra ligar direto.</p>
      <div class="pilha">
        <a class="btn btn-freio" href="tel:190">Polícia, 190</a>
        <a class="btn btn-freio" href="tel:192">SAMU, 192</a>
        <a class="btn btn-fantasma" href="tel:193">Bombeiros, 193</a>
        <button class="btn btn-sinal" data-act="localizacao">${c ? 'Mandar minha localização pro meu contato' : 'Compartilhar minha localização'}</button>
        <button class="btn btn-fantasma btn-sm" data-act="fechar">Fechar</button>
      </div>
      ${c ? '' : `<p class="sub mt10">Cadastre um contato de emergência no Perfil pra mandar direto no WhatsApp dele.</p>`}`);
  },
  localizacao: () => {
    if (!navigator.geolocation) { toast('Este aparelho não informa a localização.'); return; }
    toast('Pegando sua localização…');
    navigator.geolocation.getCurrentPosition(pos => {
      const lat = pos.coords.latitude.toFixed(6), lon = pos.coords.longitude.toFixed(6);
      const txt = `Preciso de ajuda. Minha localização agora: https://maps.google.com/?q=${lat},${lon}`;
      const c = fone(S().profile.contato);
      if (c) location.href = `https://wa.me/${c}?text=${encodeURIComponent(txt)}`;
      else if (navigator.share) navigator.share({ text: txt }).catch(() => {});
      else navigator.clipboard?.writeText(txt).then(() => toast('Link da localização copiado.'), () => toast(txt));
    }, () => toast('Não deu pra pegar a localização. Libere o GPS e tente de novo.'), { enableHighAccuracy: true, timeout: 10000 });
  },
  cancelar: async el => {
    const id = el.dataset.id;
    const c = S().calls.find(x => x.id === id); if (!c) return;
    const sim = await confirmar('Cancelar chamado?', c.status === 'aberto' ? 'Nenhum motoboy aceitou ainda, então não há custo.'
      : c.status === 'coletado' ? `O motoboy já saiu com o pedido e recebe o frete inteiro (${brl(c.valor)}). Combine com ele a devolução.`
      : `O motoboy já está a caminho e recebe ${brl(TABELA.deslocamentoCancelado)} pelo deslocamento.`, 'Cancelar chamado', 'Manter chamado');
    if (!sim) return;
    const r = await corridas.cancelar(id);
    toast(r.ok ? 'Chamado cancelado.' : MOTIVOS[r.motivo]);
  },
  liberarCodigo: async el => {
    const r = await corridas.liberarCodigo(el.dataset.id);
    if (r.ok) toast('Novas tentativas liberadas. O motoboy já pode digitar o código de novo.'); else avisoFalha(r);
  },
  gorjeta: async el => {
    const c = S().calls.find(x => x.id === el.dataset.id);
    const r = await corridas.gorjeta(el.dataset.id, +el.dataset.v);
    if (r.ok) toast(`Gorjeta de ${brl(+el.dataset.v)} enviada pra ${c?.motoboy || 'o motoboy'}.`); else avisoFalha(r);
  }
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled && Object.hasOwn(ACTS, el.dataset.act)) { e.preventDefault(); ACTS[el.dataset.act](el); }
});

/* ============ Formulários ============ */
function lerLocalCliente(f) {
  const aviso = f.querySelector('[data-geo-cliente]');
  const valor = f.localCliente.value.trim();
  if (!valor) { aviso.textContent = 'Com o link, o app calcula a distância e o motoboy vai direto no ponto certo.'; return; }
  const g = extrairGeo(valor);
  if (!g) { aviso.textContent = 'Não achei a localização nesse link. Peça pro cliente mandar a localização pelo WhatsApp e cole aqui.'; return; }
  const loja = origemGeo(f);
  if (!loja) { aviso.textContent = 'Localização do cliente lida. Toque em "Usar minha localização agora" ou salve a da loja no Perfil pra calcular a distância sozinho.'; return; }
  const d = kmEstimado(loja, g);
  if (d > LIMITES.kmMax) { aviso.textContent = `Esse ponto fica a ${km(d)} km da partida. Confira se está certo.`; return; }
  f.km.value = String(d);
  aviso.textContent = `${f.dataset.achou ? `Achei no mapa: ${f.dataset.achou}. ` : ''}Distância: uns ${km(d)} km. Calculando pelas ruas…`;
  // Como no Uber: o preço sai da rota de verdade pelas ruas, não da linha reta.
  const pedido = (f.dataset.rotaPedido = String(Date.now()));
  buscarRota(loja, g).then(r => {
    if (f.dataset.rotaPedido !== pedido || !f.isConnected) return;
    if (!r || !(r.km > 0) || r.km > LIMITES.kmMax) { aviso.textContent = `${f.dataset.achou ? `Achei no mapa: ${f.dataset.achou}. ` : ''}Distância estimada: ${km(d)} km.`; return; }
    f.km.value = String(Math.max(LIMITES.kmMin, Math.round(r.km * 10) / 10));
    aviso.textContent = `${f.dataset.achou ? `Achei no mapa: ${f.dataset.achou}. ` : ''}Pelas ruas: ${km(r.km)} km, ${minTxt(Math.max(1, Math.round(r.min)))} de moto.`;
    LIVE['em-preco']($('[data-live="em-preco"]'));
  });
}
// Endereço digitado: o app acha o ponto no mapa sozinho (quando não colaram o link do cliente).
async function acharEntrega(f) {
  const campoLocal = f.localCliente, texto = f.entrega.value.trim();
  if (!texto || (campoLocal.value.trim() && !campoLocal.dataset.auto)) return;
  const aviso = f.querySelector('[data-geo-cliente]');
  aviso.textContent = 'Procurando o endereço no mapa…';
  const cidade = (f.coleta.value.split(',').slice(-1)[0] || '').trim();
  const p = await pontoDoEndereco(texto.length < 40 && cidade && !texto.includes(cidade) ? `${texto}, ${cidade}` : texto, origemGeo(f))
    || await pontoDoEndereco(texto, origemGeo(f));
  if (!f.isConnected || f.entrega.value.trim() !== texto) return;
  if (!p) { delete f.dataset.achou; aviso.textContent = 'Não achei esse endereço no mapa. Confira o número e o bairro, ou cole o link da localização do cliente.'; return; }
  campoLocal.value = `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`; campoLocal.dataset.auto = '1';
  f.dataset.achou = p.nome || texto;
  lerLocalCliente(f);
  LIVE['em-preco']($('[data-live="em-preco"]'));
}
document.addEventListener('change', e => {
  const f = e.target.closest('[data-form="chamado"]');
  if (f && e.target.name === 'entrega') acharEntrega(f);
});
const atualizaPreco = e => {
  const f = e.target.closest('[data-form="chamado"]');
  if (!f) return;
  if (e.target.name === 'volta' && e.isTrusted) e.target.dataset.mexeu = '1';
  if (e.target.name === 'coleta' && e.isTrusted && f.coletaGeo?.value) { f.coletaGeo.value = ''; const a = f.querySelector('[data-geo-coleta]'); if (a) a.textContent = 'Endereço trocado à mão: toque em "Usar minha localização agora" de novo se estiver no local.'; }
  if (e.target.name === 'localCliente') { if (e.isTrusted) { delete e.target.dataset.auto; delete f.dataset.achou; } lerLocalCliente(f); calcularRota(f); }
  if (/^p\d_local$/.test(e.target.name)) calcularRota(f);
  LIVE['em-preco']($('[data-live="em-preco"]'));
};
// Turno: mostra quanto fica antes de reservar.
document.addEventListener('input', e => {
  const f = e.target.closest('[data-form="turno"]'); if (!f) return;
  const h = +f.horas.value, v = numero(f.valorHora.value, 0, 1000, 0);
  f.querySelector('[data-turno-preco]').textContent = `${h} horas a ${brl(v)}: ${brl(r2(h * v))} garantidos pro motoboy.`;
});
document.addEventListener('change', e => { if (e.target.name === 'horas') e.target.dispatchEvent(new Event('input', { bubbles: true })); });
document.addEventListener('input', atualizaPreco);
document.addEventListener('input', e => {
  if (!e.target.matches('[data-busca]')) return;
  const q = e.target.value.trim().toLowerCase();
  document.querySelectorAll('[data-busca-texto]').forEach(li => { li.hidden = !!q && !li.dataset.buscaTexto.includes(q); });
  const vis = [...document.querySelectorAll('[data-busca-texto]')].filter(li => !li.hidden).length;
  const st = document.querySelector('[data-busca-status]');
  if (st) st.textContent = q ? (vis ? `${vis} ${vis === 1 ? 'pedido encontrado' : 'pedidos encontrados'}` : 'Nenhum pedido encontrado') : '';
});
document.addEventListener('change', atualizaPreco);

function erroForm(f, msg, campoNome) {
  f.querySelector('[data-erro]').textContent = msg;
  f.querySelectorAll('[aria-invalid]').forEach(n => n.removeAttribute('aria-invalid'));
  const alvo = campoNome && f.elements[campoNome];
  if (alvo) { alvo.setAttribute('aria-invalid', 'true'); alvo.focus(); }
}

document.addEventListener('submit', e => {
  const f = e.target, tipo = f.dataset.form;
  if (!tipo || tipo === 'codigo') return;
  e.preventDefault();
  const d = Object.fromEntries(new FormData(f));

  if (tipo === 'sms') return enviarFormSms(f, d);
  if (tipo === 'turno') {
    const [ano, mes, di] = String(d.dia || '').split('-').map(Number), [hh, mm] = String(d.hora || '').split(':').map(Number);
    const inicio = new Date(ano, mes - 1, di, hh, mm).getTime();
    if (!Number.isFinite(inicio)) return erroForm(f, 'Escolha o dia e a hora do turno.', 'dia');
    const botao = f.querySelector('[type="submit"]'); botao.disabled = true;
    escala.reservar({ empresa: S().empresa.nome, coleta: S().empresa.endereco, tel: S().empresa.tel, lojaGeo: S().empresa.geo,
      inicio, fim: inicio + (+d.horas || 4) * 3600000, valorHora: numero(d.valorHora, 0, 1000, 0) }).then(r => {
      botao.disabled = false;
      if (r.ok) { f.querySelector('[data-erro]').textContent = ''; toast('Turno aberto. Os motoboys já podem pegar.'); return; }
      erroForm(f, r.texto || (r.motivo === 'recusado' ? 'O servidor recusou o turno. Confira os dados.' : MOTIVOS[r.motivo]));
    });
    return;
  }

  if (tipo === 'perfil') {
    const p = limparPerfil({ ...S().profile, ...d });
    if (!p.nome) return erroForm(f, 'Escreva seu nome.', 'nome');
    if (d.contato && !fone(p.contato)) return erroForm(f, 'Contato de emergência precisa ter DDD e número.', 'contato');
    mudar(s => { s.profile = { ...p, oleoDesde: s.profile.oleoDesde }; });
    toast('Dados salvos.'); montar();
  }
  if (tipo === 'empresa') {
    const emp = limparEmpresa({ ...S().empresa, ...d });
    if (!emp.nome) return erroForm(f, 'Escreva o nome da empresa.', 'nome');
    mudar(s => { s.empresa = emp; });
    toast('Dados salvos.'); montar();
  }
  if (tipo === 'chamado') {
    if (!S().empresa.nome) { toast('Preencha o nome da empresa antes.'); irAba('loja'); return; }
    const coleta = texto(d.coleta, LIMITES.endereco), entrega = texto(d.entrega, LIMITES.endereco);
    const dist = numero(d.km, 0, Infinity, NaN);
    if (!coleta) return erroForm(f, 'Informe o endereço de retirada.', 'coleta');
    if (!entrega) return erroForm(f, 'Informe o endereço de entrega.', 'entrega');
    if (!(dist >= LIMITES.kmMin && dist <= LIMITES.kmMax)) return erroForm(f, `A distância precisa ficar entre ${km(LIMITES.kmMin)} e ${LIMITES.kmMax} km.`, 'km');
    const clienteGeo = extrairGeo(d.localCliente);
    // O frete sai do km: não pode ser menor que a distância em linha reta até o cliente (o servidor confere também).
    const partidaGeo = extrairGeo(d.coletaGeo) || S().empresa.geo;
    if (partidaGeo && clienteGeo && dist < distanciaKm(partidaGeo, clienteGeo) * 0.8)
      return erroForm(f, `O destino fica a pelo menos ${km(distanciaKm(partidaGeo, clienteGeo))} km da partida em linha reta. Ajuste a distância.`, 'km');
    const cobranca = COBRANCAS.includes(d.cobranca) ? d.cobranca : 'pago';
    const cobrar = numero(d.cobrar, 0, 5000, 0), troco = numero(d.troco, 0, 5000, 0);
    if (cobranca !== 'pago' && !(cobrar > 0)) return erroForm(f, 'Informe quanto o motoboy deve cobrar do cliente.', 'cobrar');
    if (cobranca === 'dinheiro' && troco > 0 && troco < cobrar) return erroForm(f, 'O "troco pra" precisa ser maior que o valor a cobrar.', 'troco');
    // Entregas a mais da mesma corrida, cada uma com o seu pagamento.
    lerParadasExtra(f);
    const extras = [];
    for (const [i, p] of paradasExtra.entries()) {
      const entregaP = texto(p.entrega, LIMITES.endereco), cob = COBRANCAS.includes(p.cobranca) ? p.cobranca : 'pago';
      const cobrarP = numero(p.cobrar, 0, 5000, 0), trocoP = numero(p.troco, 0, 5000, 0);
      if (!entregaP) return erroForm(f, `Informe o endereço da entrega ${i + 2}, ou tire ela da rota.`, `p${i}_entrega`);
      if (cob !== 'pago' && !(cobrarP > 0)) return erroForm(f, `Informe quanto cobrar na entrega ${i + 2}.`, `p${i}_cobrar`);
      if (cob === 'dinheiro' && trocoP > 0 && trocoP < cobrarP) return erroForm(f, `Na entrega ${i + 2}, o "troco pra" precisa ser maior que o valor.`, `p${i}_troco`);
      extras.push({ entrega: entregaP, cliente: texto(p.cliente, LIMITES.nome), telCliente: texto(p.tel, LIMITES.tel), clienteGeo: extrairGeo(p.local), cobranca: cob, cobrar: cobrarP, troco: trocoP });
    }
    const paradas = ordenarParadas(S().empresa.geo, [{ entrega, cliente: texto(d.cliente, LIMITES.nome), telCliente: texto(d.telCliente, LIMITES.tel), clienteGeo, cobranca, cobrar, troco }, ...extras]);
    const usarFav = d.soFavoritos === 'on' && PLANOS[S().empresa.plano].favoritos;
    // Motoboy do turno em andamento recebe primeiro (independe do plano: a loja já paga o turno).
    const turno = turnoAgora(S().turnos, S().empresa.nome);
    const prefs = [...new Set([...(usarFav ? S().empresa.favoritos : []), ...(turno?.motoboy ? [turno.motoboy] : [])])];
    const prefsUid = [...new Set([...(usarFav ? S().empresa.favoritosUid : []), ...(turno?.motoboyUid ? [turno.motoboyUid] : [])])];
    if (nuvem.nuvemLigada() && nuvem.estadoNuvem().estado !== 'conectado') return erroForm(f, nuvem.estadoNuvem().detalheErro || 'Ainda conectando ao servidor. Espere um instante e tente de novo.');
    const botao = f.querySelector('[type="submit"]'); botao.disabled = true;
    const tipoServ = TIPOS.includes(d.tipo) ? d.tipo : 'delivery';
    if (tipoServ === 'corrida' && !fone(d.telCliente)) { botao.disabled = false; return erroForm(f, 'Informe o WhatsApp do passageiro: o código da corrida vai pra ele.', 'telCliente'); }
    corridas.chamar({ tipo: tipoServ, empresa: S().empresa.nome, coleta, tel: S().empresa.tel, entrega, cliente: texto(d.cliente, LIMITES.nome), telCliente: texto(d.telCliente, LIMITES.tel),
      km: dist, obs: texto(d.obs, LIMITES.obs), chuva: d.chuva === 'on', volta: d.volta === 'on' && d.tipo !== 'corrida', cobranca, cobrar, troco, taxa: taxaAgora(), lojaGeo: partidaGeo, clienteGeo, raioKm: S().empresa.raioBusca,
      paradas, preferidos: prefs, preferidosUid: prefsUid, turno: !!turno })
      .then(r => {
        botao.disabled = false;
        if (r.ok) { paradasExtra = []; toast(turno ? `Chamado enviado. Tocando primeiro pra ${turno.motoboy}, do seu turno.` : paradas.length > 1 ? `Chamado com ${paradas.length} entregas enviado.` : 'Chamado enviado. Avisando os motoboys online.'); irAba('chamados'); return; }
        erroForm(f, r.motivo === 'recusado' ? 'O servidor recusou o chamado. Confira os dados e tente de novo.' : MOTIVOS[r.motivo]);
      });
  }
});

// Login por telefone: 1º toque manda o SMS; 2º confirma o código.
async function enviarFormSms(f, d) {
  const botao = f.querySelector('[type="submit"]'), erro = f.querySelector('[data-erro]');
  erro.textContent = '';
  botao.disabled = true;
  try {
    if (f.dataset.etapa !== 'codigo') {
      if (nuvem.estadoNuvem().estado !== 'conectado') { erroForm(f, 'Ainda conectando ao servidor. Espere um instante.'); return; }
      const numero = await nuvem.enviarSms(d.tel, 'recaptcha-sms');
      f.dataset.etapa = 'codigo';
      f.querySelector('[data-sms-codigo]').hidden = false;
      html(botao, `${ic('check')}Confirmar código`);
      f.codigo.focus();
      toast(`Código enviado por SMS pra ${telBonito(numero)}.`);
      return;
    }
    if (!/^\d{6}$/.test(String(d.codigo).replace(/\D/g, ''))) { erroForm(f, 'O código tem 6 números.', 'codigo'); return; }
    const r = await nuvem.confirmarSms(d.codigo);
    toast(r === 'entrou' ? 'Pronto: você entrou na sua conta. Seus dados estão de volta.' : 'Conta protegida. Agora seu número guarda seus dados.');
    montar();
  } catch (e) {
    erroForm(f, nuvem.erroSms(e), f.dataset.etapa === 'codigo' ? 'codigo' : 'tel');
    if (e?.code === 'auth/code-expired') { f.dataset.etapa = ''; f.querySelector('[data-sms-codigo]').hidden = true; html(botao, `${ic('fone')}Receber código por SMS`); }
  } finally { botao.disabled = false; }
}

// Erros inesperados viram aviso claro, sem expor detalhe técnico na tela.
addEventListener('error', () => toast('Essa tela travou. Feche e abra o app de novo.'));
addEventListener('unhandledrejection', () => toast('Essa tela travou. Feche e abra o app de novo.'));

montar();
if (papel) nuvem.conectar(papel);
nuvem.aoMudarNuvem(() => refresh());
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  const tinhaControle = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register(urlScript('sw.js')).catch(() => {});
  // Versão nova publicada: recarrega pra rodar o código novo (no meio de uma corrida, espera ela acabar).
  let recarregou = false, pendente = false;
  const tentarRecarregar = () => { if (recarregou || corridaAtiva()) return; recarregou = true; location.reload(); };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!tinhaControle) return; // primeira instalação: nada de recarregar
    if (corridaAtiva()) { if (!pendente) toast('Atualização pronta. Ela entra quando você terminar a corrida.'); pendente = true; return; }
    tentarRecarregar();
  });
  aoMudar(() => { if (pendente && !corridaAtiva()) tentarRecarregar(); });
}
