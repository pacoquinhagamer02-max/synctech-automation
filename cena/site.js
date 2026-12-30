'use strict';
/* Site SyncTech: a rolagem conduz um filme de quadros pré-renderizados (cena/pc e cena/cel).
   marcas.json traz, por quadro, onde cada objeto da maquete caiu na imagem (0..1). */
const WPP = '5531986551626';
const LEADS_WEBHOOK = 'https://hook.eu1.make.com/c3qeo8m738xliljs1vn8th1bea340ggg';
const wa = (msg) => 'https://wa.me/' + WPP + '?text=' + encodeURIComponent(msg);
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const limite = (x, a, b) => Math.max(a, Math.min(b, x));

/* ── Filme ── */
const rede = navigator.connection || {};
const parado = matchMedia('(prefers-reduced-motion: reduce)').matches || rede.saveData || /2g/.test(rede.effectiveType || '');
const emPe = matchMedia('(max-width:860px),(max-aspect-ratio:1/1)');
const tela = $('#filme'), ctx = tela.getContext('2d');
const cenas = $$('.cena').map((el) => ({ el, a: +el.dataset.a, b: +el.dataset.b, k: +el.dataset.k, volta: el.dataset.volta,
  itens: $$('.itens button', el), pontos: [] }));
const ULTIMO = 188;
let passo, pasta, marcas = null, bitmaps = new Map(), pedidos = new Map(), geracao = 0;
let paradas = [], vw = 0, vh = 0, dw = 0, dh = 0, dx = 0, dy = 0, quadro = 0, desenhado = -1, manual = null, manualY = 0, mx = 0, my = 0, px = 0, py = 0;

/* Cada item da lista ganha um ponto tocável em cima do objeto da maquete. */
cenas.forEach((c) => {
  c.itens.forEach((b) => {
    const p = document.createElement('button');
    Object.assign(p, { type: 'button', className: 'ponto', tabIndex: -1 });
    p.setAttribute('aria-hidden', 'true');
    p.append(Object.assign(document.createElement('i'), { textContent: b.textContent }));
    p.dataset.m = b.dataset.m;
    p.onclick = () => b.click();
    b.onclick = () => irPara(c, +b.dataset.f);
    $('.fixo', c.el).append(p); c.pontos.push(p);
  });
  if (c.itens[0]) c.itens[0].parentNode.classList.add('on');
});
const pino = $('.pino');
pino.onclick = () => pino.classList.toggle('on');

function irPara(c, f) {
  if (parado) { manual = f; manualY = scrollY; return pedir(); }
  scrollTo({ top: c.top + (c.fim - c.top) * (f - c.a) / (c.b - c.a), behavior: 'smooth' });
}

function medir() {
  const cel = emPe.matches, nova = cel ? 'cena/cel/' : 'cena/pc/';
  vw = innerWidth; vh = innerHeight;
  cenas.forEach((c) => { c.el.style.height = parado ? '100svh' : `calc(100svh + ${c.el.dataset.l}vh)`; });
  const y = scrollY;
  paradas = [];
  cenas.forEach((c) => {
    const r = c.el.getBoundingClientRect();
    c.top = r.top + y; c.texto = $('.texto', c.el).offsetTop; c.fim = Math.max(c.top + 1, c.top + r.height - $('.fixo', c.el).offsetHeight);
    if (c.volta) paradas.push([c.top - vh, paradas.at(-1)[1]], [c.top - vh + 1, +c.volta]);
    paradas.push([c.top, c.a], [c.fim, c.b]);
  });
  const w = tela.clientWidth, h = tela.clientHeight, iw = cel ? 540 : 1440, ih = cel ? 960 : 810;
  const e = Math.max(w / iw, h / ih) * 1.02;
  dw = iw * e; dh = ih * e; dx = (w - dw) / 2; dy = (h - dh) / 2;
  const nitidez = Math.min(devicePixelRatio || 1, Math.max(.75, 1.25 / e));
  tela.width = Math.round(w * nitidez); tela.height = Math.round(h * nitidez);
  ctx.setTransform(nitidez, 0, 0, nitidez, 0, 0); ctx.imageSmoothingQuality = 'high';
  desenhado = -1;
  if (nova !== pasta) {
    pasta = nova; passo = cel ? 2 : 1; geracao++;
    bitmaps.forEach((b) => b.close()); bitmaps.clear(); pedidos.clear(); marcas = null;
    const g = geracao;
    fetch(pasta + 'marcas.json').then((r) => r.json()).then((m) => { if (g === geracao) { marcas = m; pedir(); } }).catch(() => {});
  }
  pedir();
}

function alvoDaRolagem(y) {
  if (parado) {
    if (manual !== null) return manual;
    let c = cenas[0]; cenas.forEach((x) => { if (y > x.top - vh / 2) c = x; });
    return c.k;
  }
  if (y <= paradas[0][0]) return paradas[0][1];
  for (let i = 1; i < paradas.length; i++) {
    const [y1, f1] = paradas[i], [y0, f0] = paradas[i - 1];
    if (y <= y1) return f0 + (f1 - f0) * (y - y0) / (y1 - y0 || 1);
  }
  return paradas.at(-1)[1];
}

/* Só guarda decodificados os quadros em volta do atual; baixa o mais perto primeiro. */
const JANELA = 9, JUNTOS = 5;
function carregar(centro) {
  const ultimo = Math.floor(ULTIMO / passo);
  bitmaps.forEach((b, i) => { if (Math.abs(i - centro) > JANELA + 3) { b.close(); bitmaps.delete(i); } });
  for (let d = 0; d <= (parado ? 0 : JANELA) && pedidos.size < JUNTOS; d++) for (const i of d ? [centro + d, centro - d] : [centro]) {
    if (i < 0 || i > ultimo || bitmaps.has(i) || pedidos.has(i) || pedidos.size >= JUNTOS) continue;
    const g = geracao; pedidos.set(i, 1);
    fetch(pasta + String(i * passo).padStart(3, '0') + '.webp').then((r) => { if (!r.ok) throw r.status; return r.blob(); }).then(createImageBitmap)
      .then((b) => { if (g !== geracao) return b.close(); bitmaps.set(i, b); pedidos.delete(i); desenhado = -1; pedir(); })
      .catch(() => { if (g === geracao) setTimeout(() => pedidos.delete(i), 3000); });
  }
}
function perto(i) {
  for (let d = 0; d <= JANELA + 3; d++) { if (bitmaps.has(i - d)) return bitmaps.get(i - d); if (bitmaps.has(i + d)) return bitmaps.get(i + d); }
}
function marca(f, m) {
  if (!marcas) return null;
  const t = f / passo, i = Math.floor(t), u = t - i, a = marcas[i * passo], b = marcas[(i + 1) * passo];
  if (!a || !a[m]) return null;
  const corte = !b || (i * passo < 118 && (i + 1) * passo >= 118) || (i * passo < 151 && (i + 1) * passo >= 151);
  const q = corte ? a[m] : [a[m][0] + (b[m][0] - a[m][0]) * u, a[m][1] + (b[m][1] - a[m][1]) * u];
  return [dx + px + q[0] * dw, dy + py + q[1] * dh];
}

const cx = { tela: $('#tela'), fone: $('#fone'), tarde: $('.veu.tarde'), topo: $('#cabeca'), zap: $('#zap') };
const cBusca = cenas.find((c) => c.el.id === 'busca'), cSite = cenas.find((c) => c.el.id === 'site'), cFim = cenas.at(-1);
let agendado = 0, yAntes = 0, tAntes = 0;
function pedir() { if (!agendado) agendado = requestAnimationFrame(pintar); }

function pintar(agora) {
  agendado = 0;
  const y = scrollY, dt = Math.min(60, agora - tAntes || 16), vel = Math.abs(y - yAntes) / dt;
  tAntes = agora;
  if (y > yAntes + 4 && y > 200) cx.topo.classList.add('some'); else if (y < yAntes - 4 || y < 200) cx.topo.classList.remove('some');
  cx.zap.classList.toggle('on', y > vh * .7 && y < cFim.top - vh * .4);
  yAntes = y;

  const bruto = alvoDaRolagem(y), alvo = vel < .02 ? Math.round(bruto / passo) * passo : bruto; // parou: assenta num quadro inteiro, sem fantasma
  const salto = Math.abs(alvo - quadro) > 30 || parado;
  quadro = salto ? alvo : quadro + (alvo - quadro) * (1 - Math.pow(.86, dt / 16));
  if (Math.abs(alvo - quadro) < .01) quadro = alvo;
  px += (mx - px) * .08; py += (my - py) * .08;

  const coberto = y > cenas.at(-2).fim + vh && y < cFim.top - vh;
  const t = quadro / passo, i = Math.floor(t), u = t - i;
  if (!coberto) {
    carregar(Math.round(t));
    const chave = t + '|' + px.toFixed(1) + '|' + py.toFixed(1);
    if (chave !== desenhado) {
      const a = bitmaps.get(i) || perto(i), b = bitmaps.get(i + 1);
      if (a) {
        ctx.globalAlpha = 1; ctx.drawImage(a, dx + px, dy + py, dw, dh);
        if (b && u > .02 && vel < 4) { ctx.globalAlpha = u; ctx.drawImage(b, dx + px, dy + py, dw, dh); }
        desenhado = chave;
      }
    }
    camadas(y);
  }
  if (quadro !== alvo || pedidos.size || Math.abs(mx - px) + Math.abs(my - py) > .3 || vel > .02) pedir();
}

function camadas(y) {
  cx.tarde.style.opacity = limite((quadro - 167) / 3, 0, 1);
  for (const c of cenas) {
    const visivel = y > c.top - vh && y < c.fim + vh;
    if (!visivel) continue;
    const desloca = Math.max(0, c.top - y) + Math.min(0, c.fim - y);   // quanto o bloco fixo já saiu da tela
    const dentro = Math.abs(desloca) < vh * .3 && quadro >= c.a - 3 && quadro <= c.b + 3;
    let ativo = 0;
    c.itens.forEach((b, n) => { if (quadro >= +b.dataset.f - 2) ativo = n; });
    c.itens.forEach((b, n) => { const li = b.parentNode; if (li.classList.contains('on') !== (n === ativo)) { li.classList.toggle('on', n === ativo); b.setAttribute('aria-expanded', n === ativo); } });
    c.pontos.forEach((p, n) => { p.classList.toggle('on', n === ativo); por(p, dentro, desloca, c.texto); });
  }
  const c0 = cenas[0]; por(pino, y < c0.fim + vh * .3 && quadro < 26, Math.min(0, c0.fim - y), c0.texto);

  if (Math.abs(y - cBusca.top) < vh * 2) {
    const p = parado ? .5 : limite((y - cBusca.top + vh * .5) / (cBusca.fim - cBusca.top + vh), 0, 1);
    cx.fone.style.transform = `rotateY(${(emPe.matches ? -14 : -30) * (1 - p) + 4 + mx * .5}deg) rotateX(${8 - 10 * p - my * .4}deg)`;
  }
  /* O site de exemplo encaixa no retângulo da tela na parede. */
  const a = marca(quadro, 4), b = marca(quadro, 5), o = a && b ? limite((quadro - 101.5) / 2.5, 0, 1) * limite((114 - quadro) / 2, 0, 1) : 0;
  cx.tela.style.visibility = o ? 'visible' : 'hidden';
  if (o) {
    const d = Math.max(0, cSite.top - y) + Math.min(0, cSite.fim - y);
    cx.tela.style.opacity = o;
    cx.tela.style.transform = `translate(${a[0]}px,${a[1] - d}px) scale(${(b[0] - a[0]) / cx.tela.offsetWidth},${(b[1] - a[1]) / cx.tela.offsetHeight})`;
  }
}
function por(p, mostra, desloca, texto) {
  const m = mostra && marca(quadro, +p.dataset.m);
  const livre = m && m[0] > (emPe.matches ? 24 : vw * .43) && m[0] < vw - 24 && m[1] > 70 && m[1] < (emPe.matches ? texto - 24 : vh * .95);
  p.style.visibility = livre ? 'visible' : 'hidden'; p.style.opacity = livre ? 1 : 0;
  if (livre) p.style.transform = `translate(${m[0]}px,${m[1] - desloca}px)`;
}

addEventListener('scroll', () => { if (Math.abs(scrollY - manualY) > vh * .3) manual = null; pedir(); }, { passive: true });
let larg = 0;
addEventListener('resize', () => { if (innerWidth !== larg || !emPe.matches) { larg = innerWidth; medir(); } }); // no celular a barra do navegador muda só a altura
if (!parado && matchMedia('(hover:hover)').matches) addEventListener('pointermove', (e) => { mx = (.5 - e.clientX / vw) * 12; my = (.5 - e.clientY / vh) * 7; pedir(); }, { passive: true });
larg = innerWidth; medir();
quadro = alvoDaRolagem(scrollY);
addEventListener('load', medir); document.fonts && document.fonts.ready.then(medir);
new ResizeObserver(() => { const alt = document.body.scrollHeight; if (Math.abs(alt - (medir.alt || 0)) > 2) { medir.alt = alt; medir(); } }).observe($('.papel'));

/* ── Escolhas de ramo ── */
function abas(grupo, ao) {
  const bs = $$('button', grupo);
  bs.forEach((b, i) => { b.onclick = () => { bs.forEach((x) => x.setAttribute('aria-pressed', x === b)); ao(i, b); }; });
}
const BUSCAS = [['clínica perto de mim', 'Outra clínica da rua', 'Sua clínica'], ['estética em Ouro Preto', 'Outro espaço do bairro', 'Seu espaço'], ['barbearia aberta agora', 'Outra barbearia', 'Sua barbearia']];
let digita;
abas($('#ramoBusca'), (i) => {
  const [t, outro, seu] = BUSCAS[i]; $('#outro').textContent = outro; $('#seu').textContent = seu;
  clearInterval(digita); let n = parado ? t.length : 0; const el = $('#termo'); el.textContent = t.slice(0, n);
  if (!parado) digita = setInterval(() => { el.textContent = t.slice(0, ++n); if (n >= t.length) clearInterval(digita); }, 38);
});
const SITES = [
  ['Clínica da Ladeira', 'Consulta com hora marcada, perto de você.', 'fachada', '#2F6F8F', ['Especialidades e preparo', 'Horário e como chegar', 'Marcar pelo WhatsApp']],
  ['Espaço Aurora', 'Um tempo só seu, no centro da cidade.', 'estetica', '#A9532F', ['Procedimentos explicados', 'Fotos do espaço', 'Escolher o horário']],
  ['Cozinha da Praça', 'Comida de fogão a lenha, servida até as 15h.', 'restaurante', '#8A3B24', ['Cardápio do dia', 'Mesa para grupo', 'Pedir pelo WhatsApp']],
  ['Armazém do Bairro', 'Do queijo ao café, tudo num balcão só.', 'balcao', '#4F6B35', ['Produtos com foto', 'Entrega no bairro', 'Aberto agora?']]
];
let siteAtual = 0;
function mostrarSite() {
  const [nome, frase, foto, cor, itens] = SITES[siteAtual];
  $('[data-nome]').textContent = $('#nomeTeste').value.trim() || nome;
  $('#telaFrase').textContent = frase; $('#telaFoto').src = `cena/fotos/${foto}-m.webp`;
  $('#tela').style.setProperty('--cor', cor);
  $('#telaItens').replaceChildren(...itens.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
}
abas($('#ramoSite'), (i) => { siteAtual = i; mostrarSite(); });
$('#nomeTeste').oninput = mostrarSite; mostrarSite();

abas($('#ramos'), (i, b) => {
  const f = $('#ramoFoto'), nova = new Image(); nova.src = `cena/fotos/${b.dataset.foto}-m.webp`;
  f.style.opacity = 0;
  const troca = () => { if (b.getAttribute('aria-pressed') !== 'true') return; f.src = nova.src; f.alt = b.dataset.alt; f.style.opacity = 1; };
  nova.decode().then(troca, troca);
  $('#ramoDor').textContent = b.dataset.dor;
});

const comp = $('#compara'), faixa = $('input', comp);
faixa.oninput = () => comp.style.setProperty('--x', faixa.value + '%');

/* ── Teste do Google ── */
const ARRUMAR = ['horário', 'fotos novas', 'lista de serviços', 'site para celular', 'botão de WhatsApp', 'resposta às avaliações'];
const campos = $$('#formTeste fieldset');
campos.forEach((f, i) => ['Sim', 'Não'].forEach((r) => {
  const l = document.createElement('label'), e = Object.assign(document.createElement('input'), { type: 'radio', name: 'q' + i, value: r });
  l.append(e, Object.assign(document.createElement('span'), { textContent: r })); f.append(l);
}));
$('#formTeste').onchange = () => {
  const r = campos.map((f) => ($('input:checked', f) || {}).value), sim = r.filter((x) => x === 'Sim').length, resp = r.filter(Boolean).length;
  const falta = ARRUMAR.filter((_, i) => r[i] === 'Não');
  $('.placar b').textContent = sim;
  $('#falta').textContent = falta.length ? 'Para arrumar: ' + falta.join(', ') + '.' : resp === 6 ? 'Seu perfil está bem cuidado. Se quiser, a gente confere os detalhes.' : 'Até aqui, tudo certo.';
  $('#waTeste').href = wa('Quero a análise gratuita do meu Google.' + (falta.length ? ' Fiz o teste no site e preciso arrumar: ' + falta.join(', ') + '.' : ''));
};

/* ── Volta na maquete ── */
const giro = $('#giro'), gc = $('canvas', giro).getContext('2d'), voltas = [];
let gi = 18, gx = null, gBase = 0;
function girar(n) {
  gi = limite(n, 0, 35); const k = Math.round(gi), im = voltas[k];
  giro.setAttribute('aria-valuenow', k);
  if (im && im.complete && im.naturalWidth) gc.drawImage(im, 0, 0, 960, 720);
}
new IntersectionObserver(([e], ob) => {
  if (!e.isIntersecting) return;
  ob.disconnect();
  const ordem = [...Array(36).keys()].sort((a, b) => Math.abs(a - 18) - Math.abs(b - 18));
  (function proximo() {
    const i = ordem.shift(); if (i === undefined) return;
    const im = voltas[i] = new Image(); im.onload = im.onerror = () => { if (i === Math.round(gi)) girar(gi); proximo(); };
    im.src = `cena/giro/${String(i).padStart(3, '0')}.webp`;
  })();
}, { rootMargin: '900px' }).observe(giro);
giro.onpointerdown = (e) => { gx = e.clientX; gBase = gi; giro.setPointerCapture(e.pointerId); giro.classList.add('mexeu'); };
giro.onpointermove = (e) => { if (gx !== null) girar(gBase - (e.clientX - gx) / giro.clientWidth * 40); };
giro.onpointerup = giro.onpointercancel = () => { gx = null; };
giro.onkeydown = (e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); giro.classList.add('mexeu'); girar(Math.round(gi) + d); } };

/* ── Formulário: avisa o Make e abre o WhatsApp com a mensagem pronta ── */
const lead = $('#lead'), nasceu = Date.now(), digitos = (s) => s.replace(/\D/g, '').slice(0, 11);
const mascara = (v) => { const d = digitos(v), m = d.length > 10 ? 7 : 6; return d.length <= 2 ? d : `(${d.slice(0, 2)}) ${d.slice(2, m)}${d.length > m ? '-' + d.slice(m) : ''}`; };
lead.tel.oninput = () => { lead.tel.value = mascara(lead.tel.value); };
lead.onsubmit = (e) => {
  e.preventDefault();
  const nome = lead.nome.value.trim(), d = digitos(lead.tel.value), pronto = () => { $('#aviso').textContent = 'Abrimos o WhatsApp com sua mensagem pronta. É só enviar.'; };
  if (lead.site.value.trim() || Date.now() - nasceu < 1500) return pronto(); // robô de spam: finge que deu certo e não manda nada
  const eN = nome.length < 2 ? 'Escreva seu nome para a gente saber com quem fala.' : '', eT = d.length < 10 ? 'Coloque o WhatsApp com DDD.' : '';
  $('#erroNome').textContent = eN; $('#erroTel').textContent = eT;
  lead.nome.setAttribute('aria-invalid', !!eN); lead.tel.setAttribute('aria-invalid', !!eT);
  if (eN || eT) return (eN ? lead.nome : lead.tel).focus();
  fetch(LEADS_WEBHOOK, { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
    body: JSON.stringify({ tipo: 'lead', nome, telefone: d, timestamp: new Date().toISOString(), origem: 'Site SyncTech' }) }).catch((err) => console.error('Falha ao enviar lead:', err));
  pronto();
  const url = wa(`Olá! Vim pelo site da SyncTech.\n\nNome: ${nome}\nWhatsApp: ${mascara(d)}\n\nQuero a análise gratuita do meu Google.`);
  const j = window.open(url, '_blank'); if (j) j.opener = null; else location.href = url;
};
