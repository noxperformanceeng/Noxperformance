/* =====================================================================
   ERP NOX · ui.js — peças reutilizáveis em todas as telas
   ===================================================================== */

// Aviso no canto da tela: aviso('Salvo') ou aviso('Falhou', true)
// Fica o tempo de ler (mais tempo quanto maior o texto, até 30 s), não some com o mouse em cima e fecha no clique.
function aviso(texto, erro = false) {
  const el = document.createElement('div');
  el.className = 'aviso' + (erro ? ' erro' : '');
  el.textContent = texto;
  el.title = 'Clique para fechar';
  const fecha = document.createElement('span'); fecha.className = 'aviso-x'; fecha.textContent = '×';
  el.appendChild(fecha);
  document.body.appendChild(el);
  const tempo = Math.min(30000, Math.max(erro ? 8000 : 5000, String(texto).length * 90));
  let t = setTimeout(() => el.remove(), tempo);
  el.addEventListener('mouseenter', () => clearTimeout(t));
  el.addEventListener('mouseleave', () => { t = setTimeout(() => el.remove(), 4000); });
  el.addEventListener('click', () => el.remove());
}

// Protege texto antes de colocar no HTML
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Filtra linhas de uma tabela pelo texto digitado num campo de busca
function ligarBusca(inputId, tbodyId) {
  document.getElementById(inputId).addEventListener('input', e => {
    const t = e.target.value.toLowerCase();
    document.querySelectorAll('#' + tbodyId + ' tr').forEach(tr => {
      tr.style.display = tr.textContent.toLowerCase().includes(t) ? '' : 'none';
    });
  });
}

// Janela simples: abrirModal('<h2>Título</h2>...') → devolve o elemento
function abrirModal(html) {
  const fundo = document.createElement('div');
  fundo.className = 'modal-fundo';
  fundo.innerHTML = '<div class="modal">' + html + '</div>';
  // Fecha só com clique que começa e termina no fundo: selecionar texto num campo e soltar fora não fecha
  let noFundo = false;
  fundo.addEventListener('mousedown', e => { noFundo = e.target === fundo; });
  fundo.addEventListener('click', e => { if (noFundo && e.target === fundo) fundo.remove(); noFundo = false; });
  document.body.appendChild(fundo);
  return fundo;
}

function dataBR(v) {
  return v ? new Date(v).toLocaleDateString('pt-BR') : '';
}

/* ---------- RELATÓRIOS (regra: toda tela tem filtros + Exportar + Imprimir) ----------
   botoesRelatorio('idDoContainer', () => ({ arquivo, colunas, linhas }))
   - colunas: ['Nome', 'E-mail', ...]   linhas: [['Ana', 'ana@...'], ...]  (só o que está filtrado)
   - "Imprimir" usa a própria tela: sai com logo, título, data/hora e usuário. */
function exportarExcel(arquivo, colunas, linhas) {
  const cel = v => {
    const t = String(v ?? '').replace(/\r?\n/g, ' ');
    return /[";]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };
  const csv = [colunas, ...linhas].map(l => l.map(cel).join(';')).join('\r\n');
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });   // ﻿ = acentos corretos no Excel
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${arquivo}_${new Date().toLocaleDateString('sv-SE')}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function botoesRelatorio(containerId, obterDados) {
  const el = document.getElementById(containerId);
  el.classList.add('relatorio-acoes');
  el.innerHTML = '<button class="btn" type="button" data-r="excel">Exportar Excel</button><button class="btn" type="button" data-r="imprimir">Imprimir / PDF</button>';
  el.querySelector('[data-r="excel"]').onclick = () => {
    const d = obterDados();
    if (!d.linhas.length) return aviso('Nada para exportar com esses filtros', true);
    exportarExcel(d.arquivo, d.colunas, d.linhas);
  };
  el.querySelector('[data-r="imprimir"]').onclick = () => {
    const d = obterDados();
    if (!d.linhas.length) return aviso('Nada para imprimir com esses filtros', true);
    imprimirRelatorio(d);
  };
}

// Impressão / PDF: monta um relatório limpo (só a tabela filtrada) num quadro oculto e abre a janela de impressão.
// Não imprime a tela inteira: com milhares de linhas a pré-visualização do navegador travava.
function imprimirRelatorio({ arquivo, colunas, linhas, titulo }) {
  const MAX = 3000, ls = linhas.slice(0, MAX), raiz = typeof RAIZ !== 'undefined' ? RAIZ : '../../';
  let usuario = '';
  try { usuario = (parent.document.querySelector('.menu-usuario b') || document.querySelector('.menu-usuario b'))?.textContent || ''; } catch { /* outra origem */ }
  const empresa = (() => { try { return document.querySelector('.empresa-chips .ativa, .empresa-chips .on')?.textContent || ''; } catch { return ''; } })();
  const num = v => /^-?R?\$?\s?-?[\d.]+,\d{2}$/.test(String(v).trim());
  const nome = titulo || document.body.dataset.titulo || arquivo || 'Relatório';
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(nome)}</title><style>
    @page { size: A4 landscape; margin: 10mm; }
    body { font: 10px Inter, Arial, sans-serif; color: #111; margin: 0; }
    .cab { display: flex; align-items: center; gap: 10px; border-bottom: 2px solid #111; padding-bottom: 6px; margin-bottom: 8px; }
    .cab img { height: 28px; } .cab h1 { font-size: 15px; margin: 0; } .cab .info { margin-left: auto; text-align: right; color: #555; }
    table { width: 100%; border-collapse: collapse; } thead { display: table-header-group; }
    th { text-align: left; font-size: 9px; text-transform: uppercase; border-bottom: 1px solid #999; padding: 3px 4px; }
    td { border-bottom: 1px solid #e3e3e3; padding: 2px 4px; vertical-align: top; } td.n { text-align: right; white-space: nowrap; }
    tr { page-break-inside: avoid; } .rod { margin-top: 6px; color: #555; }
  </style></head><body>
    <div class="cab"><img src="${raiz}assets/img/logo-nox.png" alt=""><h1>${esc(nome)}</h1>
      <div class="info">${esc(empresa)}${empresa ? ' · ' : ''}${new Date().toLocaleString('pt-BR')}${usuario ? '<br>' + esc(usuario) : ''}</div></div>
    <table><thead><tr>${colunas.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${ls.map(l => `<tr>${l.map(v => `<td${num(v) ? ' class="n"' : ''}>${esc(v ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <div class="rod">${ls.length} linha(s)${linhas.length > MAX ? ` · mostrando as primeiras ${MAX} de ${linhas.length} — filtre um período menor ou use Exportar Excel` : ''}</div>
  </body></html>`;
  document.getElementById('quadroImpressao')?.remove();
  const f = document.createElement('iframe');
  f.id = 'quadroImpressao'; f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(f);
  f.onload = () => setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch { aviso('Não abriu a impressão', true); } }, 300);
  f.srcdoc = html;
}

// Linhas visíveis de uma tabela (respeita busca/filtros já aplicados na tela)
function linhasVisiveis(tbodyId) {
  return [...document.querySelectorAll('#' + tbodyId + ' tr')].filter(tr => tr.style.display !== 'none' && !tr.querySelector('.vazio'));
}

// Busca TODAS as linhas (o banco entrega no máximo 1000 por vez).
// Uso: const lista = await buscarTodos(() => db.from('produtos').select('*').order('codigo'));
async function buscarTodos(montar) {
  // 1ª página; se vier cheia, busca as próximas em paralelo (lotes de 8) — evita 1 ida ao servidor por página
  const tam = 1000, LOTE = 8;
  const pag = async de => { const { data, error } = await montar().range(de, de + tam - 1); if (error) throw error; return data; };
  let tudo = await pag(0);
  if (tudo.length < tam) return tudo;
  for (let de = tam; ; de += tam * LOTE) {
    const partes = await Promise.all(Array.from({ length: LOTE }, (_, k) => pag(de + k * tam)));
    for (const p of partes) { tudo = tudo.concat(p); if (p.length < tam) return tudo; }
  }
}

// Texto sem acento e minúsculo, para buscas "inteligentes"
function semAcento(t) {
  return String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

// Números de documento escritos de vários jeitos viram uma chave só, para a busca achar o número exato:
// "Ref. a ordem de compra nº 529", "REF OC 529", "OC529" → "oc:529;"   "NF nº 205291" → "nf:205291;"
// "PC-00052" → "pc:52;"   "pedido de venda nº 1352" → "pv:1352;". OC = ordem de compra (Tiny), PC = pedido do ERP.
const PADROES_DOC = [
  ['oc', /\b(?:o\.?c|ordem(?!\s+de\s+serv)(?:\s+de\s+compras?)?)\s*(?:n[º°o]?\.?\s*)?[:#-]?\s*(\d+)/gi],
  ['nf', /\b(?:nfs?-?e?|nota\s+fiscal)\s*(?:n[º°o]?\.?\s*)?[:#-]?\s*(\d+)/gi],
  ['pc', /\bpc\s*-?\s*(\d+)/gi],
  ['pv', /\b(?:pv|pedido\s+de\s+venda)\s*(?:n[º°o]?\.?\s*)?[:#-]?\s*(\d+)/gi]
];
const chaveDoc = (k, n) => ` ${k}:${String(n).replace(/^0+(?=\d)/, '')}; `;
// Chaves achadas num texto (vão junto do texto de busca de cada linha)
function chavesDocumento(texto) {
  const t = semAcento(texto); let s = '';
  for (const [k, re] of PADROES_DOC) for (const m of t.matchAll(re)) s += chaveDoc(k, m[1]);
  return s;
}
// O que a pessoa digitou: "oc 529" vira "oc:529;" (acha a OC 529, não a 5290 nem a NF 205291)
function buscaComChaves(busca) {
  let t = semAcento(busca);
  for (const [k, re] of PADROES_DOC) t = t.replace(re, (_, n) => chaveDoc(k, n));
  return t;
}

// Cliente/fornecedor com o nome fantasia junto: "ACME COMERCIO LTDA (ACME FILTROS)". Fica igual se não houver
// fantasia ou se ela já estiver dentro da razão social. Serve para listas, selects (a busca acha pelos dois) e PDFs.
function nomeComFantasia(x) {
  const n = x?.nome || '', f = String(x?.nome_fantasia || '').trim();
  return f && !semAcento(n).includes(semAcento(f)) ? `${n} (${f})` : n;
}

// Busca por palavras em qualquer ordem: "abr inox 25" encontra "ABRAÇADEIRA INOX - 25X44"
function combinaBusca(texto, busca) {
  const t = semAcento(texto);
  return semAcento(busca).split(/\s+/).filter(Boolean).every(p => t.includes(p));
}

// Campo de busca das listas: só refaz a lista quando a pessoa para de digitar (ms), para a digitação não travar.
// Campo vazio (apagou tudo ou clicou no X) e Enter respondem na hora. Desliga o histórico do navegador, que
// abria uma lista de buscas antigas por cima do campo.
function ligarBusca(el, fn, ms = 250) {
  if (typeof el === 'string') el = document.getElementById(el);
  if (!el) return;
  el.setAttribute('autocomplete', 'off');
  let t;
  const ja = () => { clearTimeout(t); fn(); };
  el.addEventListener('input', () => { clearTimeout(t); if (el.value.trim()) t = setTimeout(fn, ms); else fn(); });
  el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ja(); } });
}

// Local de estoque: mostra o endereço (rua-prateleira-posição) e a descrição; o código só quando não há outro nome
const CAMPOS_LOCAL = 'id, codigo, descricao, rua, prateleira, posicao, situacao';
function nomeLocal(l) {
  if (!l) return '';
  return [[l.rua, l.prateleira, l.posicao].filter(Boolean).join('-'), l.descricao].filter(Boolean).join(' · ') || l.codigo || '';
}

function dataHoraBR(v) {
  return v ? new Date(v).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}

// Lê número digitado no padrão brasileiro: "1.234,5" → 1234.5 · "0,5" → 0.5 · "1.000" → 1000 · "0.5" → 0.5
function lerNumero(v) {
  v = String(v ?? '').trim().replace(/R\$/gi, '').replace(/\s/g, '');
  if (!v) return null;
  if (v.includes(',')) v = v.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, '');
  return Number(v);
}

/* ---------- Barra de filtros compacta (comum a todas as telas) ---------- */
// Painel de filtros recolhível: lembra se estava aberto (por tela) e mostra quantos filtros estão ativos
function ligarPainelFiltros(raiz, chave, aoMudar) {
  const painel = raiz.querySelector('.painel-filtros'), btn = raiz.querySelector('#cFiltBtn, #btnFiltros');
  const k = 'nox_filtros_' + chave;
  try { if (localStorage.getItem(k) === '1') painel.hidden = false; } catch {}
  btn.classList.toggle('ativo', !painel.hidden);
  btn.onclick = () => { painel.hidden = !painel.hidden; btn.classList.toggle('ativo', !painel.hidden); try { localStorage.setItem(k, painel.hidden ? '0' : '1'); } catch {} };
  const limpar = painel.querySelector('#cLimpar, #btnLimpar');
  if (limpar) limpar.onclick = () => {
    painel.querySelectorAll('select').forEach(s => { if (!s.dataset.fixo) s.selectedIndex = 0; });
    painel.querySelectorAll('input').forEach(i => i.value = '');
    aoMudar();
  };
}
function contarFiltros(raiz) {
  const painel = raiz.querySelector('.painel-filtros'); if (!painel) return;
  const n = [...painel.querySelectorAll('select')].filter(s => !s.dataset.fixo && s.selectedIndex > 0).length
          + [...painel.querySelectorAll('input[type=date]')].filter(i => i.value).length;
  const el = raiz.querySelector('#cFiltN, #nFiltros'); if (el) el.textContent = n ? ` · ${n}` : '';
  raiz.querySelector('#cFiltBtn, #btnFiltros')?.classList.toggle('com-filtro', n > 0);
}
// Pendências: mostra só as que têm itens (e a selecionada), numa linha discreta
function desenharPendencias(lista, atual) {
  const vis = lista.filter(p => p.n || p.id === atual);
  if (!lista.length) return '';
  if (!vis.length) return '<span class="ok-pend">✓ Sem pendências nesta lista</span>';
  return '<span>Pendências</span>' + vis.map(p =>
    `<button class="pend${atual === p.id ? ' ativa' : ''}" data-p="${p.id}"><i class="c-${p.cor}"></i>${esc(p.nome)} <b>${p.n}</b></button>`).join('');
}

/* ---------- SELEÇÃO INTELIGENTE (todas as listas de escolha do sistema) ----------
   Qualquer <select> com 5 opções ou mais vira uma lista com busca: ao clicar (ou digitar com ele
   focado) abre uma caixa de busca que filtra por qualquer parte do texto, sem acento, várias palavras.
   O <select> original continua sendo o valor (as telas leem .value e escutam 'change' como antes).
   Para não usar num campo específico: <select data-simples>. No celular fica a lista nativa. */
(function () {
  if (window.__selecaoInteligente) return; window.__selecaoInteligente = true;
  const MIN = 5;
  const toque = () => window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  const usar = s => s && s.tagName === 'SELECT' && !s.multiple && !s.disabled && !s.hasAttribute('data-simples') && s.options.length >= MIN && !toque();
  let aberto = null;

  function fechar(focar) {
    if (!aberto) return;
    const { caixa, sel } = aberto; caixa.remove(); aberto = null;
    if (focar) sel.focus();
  }

  function abrir(sel, texto = '') {
    fechar();
    const caixa = document.createElement('div');
    caixa.className = 'sel-busca';
    caixa.innerHTML = '<input type="search" autocomplete="off" placeholder="Digite para filtrar…"><div class="sel-lista" role="listbox"></div>';
    document.body.appendChild(caixa);
    const r = sel.getBoundingClientRect();
    const larg = Math.max(r.width, 260);
    caixa.style.minWidth = larg + 'px';
    caixa.style.left = Math.min(r.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - larg - 8) + 'px';
    caixa.style.top = (r.bottom + window.scrollY + 2) + 'px';
    const posicionar = () => {   // sem espaço embaixo: abre para cima
      const h = caixa.offsetHeight;
      if (r.bottom + h + 4 > window.innerHeight && r.top > window.innerHeight - r.bottom) caixa.style.top = (r.top + window.scrollY - h - 2) + 'px';
    };
    const inp = caixa.querySelector('input'), lista = caixa.querySelector('.sel-lista');
    let itens = [], ativo = 0;
    const opcoes = [...sel.options].map((o, i) => ({ i, o, grupo: o.parentElement.tagName === 'OPTGROUP' ? o.parentElement.label : '' }));
    const desenhar = () => {
      const b = inp.value;
      itens = opcoes.filter(x => !x.o.disabled && !x.o.hidden && (!b || combinaBusca(x.o.textContent + ' ' + x.grupo, b)));
      if (ativo >= itens.length) ativo = Math.max(itens.length - 1, 0);
      let g = null;
      lista.innerHTML = itens.length ? itens.map((x, k) => {
        const cab = x.grupo && x.grupo !== g ? `<div class="sel-grupo">${esc(g = x.grupo)}</div>` : '';
        return cab + `<div class="sel-item${k === ativo ? ' ativo' : ''}${x.o.selected ? ' marcado' : ''}" data-k="${k}">${esc(x.o.textContent) || '&nbsp;'}</div>`;
      }).join('') : '<div class="sel-vazio">Nada encontrado</div>';
      lista.querySelector('.ativo')?.scrollIntoView({ block: 'nearest' });
    };
    const escolher = k => {
      const x = itens[k]; if (!x) return;
      if (sel.selectedIndex !== x.i) {
        sel.selectedIndex = x.i;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      fechar(true);
    };
    inp.value = texto;
    ativo = Math.max(0, opcoes.findIndex(x => x.o.selected));
    desenhar();
    posicionar();
    inp.focus({ preventScroll: true });
    inp.addEventListener('input', () => { ativo = 0; desenhar(); });
    inp.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { ativo = Math.min(ativo + 1, itens.length - 1); desenhar(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { ativo = Math.max(ativo - 1, 0); desenhar(); e.preventDefault(); }
      else if (e.key === 'Enter') { escolher(ativo); e.preventDefault(); }
      else if (e.key === 'Escape') { fechar(true); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === 'Tab') fechar();
    });
    lista.addEventListener('mousedown', e => { const it = e.target.closest('.sel-item'); if (it) { e.preventDefault(); escolher(+it.dataset.k); } });
    aberto = { caixa, sel, desde: Date.now() };
  }

  document.addEventListener('mousedown', e => {
    if (aberto && !aberto.caixa.contains(e.target)) fechar();
    const sel = e.target.closest && e.target.closest('select');
    if (e.button !== 0 || !usar(sel)) return;
    e.preventDefault();
    sel.focus();
    abrir(sel);
  }, true);
  document.addEventListener('keydown', e => {
    const sel = e.target;
    if (!usar(sel) || aberto) return;
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); abrir(sel, e.key); }
    else if ((e.key === 'Enter' || e.key === ' ' || (e.altKey && e.key === 'ArrowDown'))) { e.preventDefault(); abrir(sel); }
  }, true);
  window.addEventListener('resize', () => fechar());
  // Fecha só se a tela rolar de verdade (não pela própria abertura) e se o campo saiu do lugar
  document.addEventListener('scroll', e => {
    if (!aberto || aberto.caixa.contains(e.target) || Date.now() - aberto.desde < 400) return;
    if (e.target === document || e.target.contains?.(aberto.sel)) fechar();
  }, true);
})();

/* ---------- Empresa como etiqueta (NOX 30 / NOX 37) — mesma cor em todas as telas ---------- */
function etiquetaEmpresa(id, nome) {
  const curto = String(nome || id).split('·')[0].trim();
  return `<span class="tg-emp e${Number(id) % 4}" title="${esc(nome || '')}">${esc(curto)}</span>`;
}

/* ---------- Rastreio completo de um título (mesma linha do tempo em todas as telas) ----------
   abrirRastreio('pagar' | 'receber', idDoTitulo)  ·  abrirRastreio('pagamento' | 'recebimento', idDaBaixa)
   Mostra: origem (pedido de compra e aprovações, folha, Tiny, pedido de venda), quem lançou e quando,
   alterações, revisão, pagamentos/recebimentos e conciliação com o extrato. */
async function abrirRastreio(tipo, id) {
  if (tipo === 'pagamento' || tipo === 'recebimento') {
    const { data } = await db.from(tipo === 'pagamento' ? 'pagamentos' : 'recebimentos').select('titulo_id').eq('id', id).maybeSingle();
    if (!data) return aviso('Baixa não encontrada', true);
    tipo = tipo === 'pagamento' ? 'pagar' : 'receber'; id = data.titulo_id;
  }
  const { data, error } = await db.rpc('rastreio_titulo', { p_tipo: tipo, p_id: id });
  if (error) return aviso('Sem rastreio: ' + error.message, true);
  const t = data.titulo, ps = data.passos || [], raiz = typeof RAIZ !== 'undefined' ? RAIZ : '../../';
  const dia = v => v ? String(v).slice(0, 10).split('-').reverse().join('/') : '';
  const quando = v => !v ? '' : String(v).length <= 10 ? dia(v) : dataHoraBR(v);
  const moeda = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const CAMPOS = { data_vencimento: 'vencimento', data_programada: 'programado para', data_emissao: 'emissão', data_competencia: 'competência',
    conta_bancaria_id: 'conta', forma_pagamento_id: 'forma de pagamento', categoria_financeira_id: 'categoria', fornecedor_id: 'fornecedor',
    cliente_id: 'cliente', empresa_id: 'empresa', codigo_barras: 'código de barras', descricao: 'descrição', documento: 'documento', valor: 'valor',
    observacoes: 'observações', projecao: 'projeção', parcela: 'parcela', parcelas: 'parcelas', origem_ref: 'dados de origem', revisado_em: 'revisão', revisado_por: 'revisão' };
  ps.forEach(p => { if (p.detalhe?.startsWith('campos: ')) p.detalhe = 'campos: ' + [...new Set(p.detalhe.slice(8).split(', ').map(c => CAMPOS[c] || c.replace(/_/g, ' ')))].join(', '); });
  let grupo = null;
  const itens = ps.map(p => {
    const cab = p.grupo !== grupo ? `<li class="rastro-grupo">${esc(p.grupo)}</li>` : ''; grupo = p.grupo;
    return cab + `<li class="rastro-item ${esc(p.cor || '')}"><b>${esc(p.etapa)}</b>${p.detalhe ? ` <span>${esc(p.detalhe)}</span>` : ''}
      <small>${[quando(p.quando), p.quem].filter(Boolean).map(esc).join(' · ')}${p.link ? ` · <a href="${raiz}${esc(p.link)}">abrir ›</a>` : ''}</small></li>`;
  }).join('');
  const m = abrirModal(`<h2>Rastreio · ${esc(t.documento || (t.tipo === 'pagar' ? 'título a pagar' : 'título a receber') + ' #' + t.id)}</h2>
    <p class="sub" style="margin:0 0 8px">${esc([t.pessoa, t.empresa].filter(Boolean).join(' · '))} · <b>${moeda(t.valor)}</b> · ${esc(t.situacao)}${t.projecao ? ' (previsão)' : ''}<br>
      Emissão ${dia(t.emissao)} · vencimento ${dia(t.vencimento)}${t.competencia ? ' · competência ' + dia(t.competencia).slice(3) : ''}${t.descricao ? '<br>' + esc(t.descricao) : ''}</p>
    <ul class="rastro">${itens || '<li>Sem eventos registrados.</li>'}</ul>
    <div class="acoes"><a class="btn" href="${raiz}pages/financeiro/${t.tipo === 'pagar' ? 'contas-pagar' : 'contas-receber'}.html?abrir=${t.id}">Abrir o título</a><button class="btn" type="button" data-fechar>Fechar</button></div>`);
  m.querySelector('.modal').style.maxWidth = '720px';
  m.querySelector('[data-fechar]').onclick = () => m.remove();
  return m;
}

/* ---------- Padrão NOX: tudo o que é digitado fica em CAIXA ALTA ----------
   Vale para campos de texto e observações de todas as telas.
   Ficam como digitados: e-mail, site/links, senhas, buscas, chaves e campos marcados com data-livre. */
(function () {
  const LIVRE = /e-?mail|site|link|url|senha|password|token|busca|pesquisa|chave|codigo_barras|pix|xml/i;
  const alvo = el => {
    if (!el || el.readOnly || el.disabled) return false;
    if (el.tagName === 'INPUT') { if (!['text', 'search', ''].includes(el.type) || el.type === 'search') return false; }
    else if (el.tagName !== 'TEXTAREA') return false;
    if (['decimal', 'numeric', 'email', 'url'].includes(el.getAttribute('inputmode'))) return false;
    if (el.dataset.livre !== undefined || el.closest('[data-livre], .sel-busca')) return false;
    return !LIVRE.test(`${el.id} ${el.name} ${el.placeholder}`);
  };
  document.addEventListener('input', e => {
    const el = e.target; if (!alvo(el)) return;
    const v = el.value, u = v.toLocaleUpperCase('pt-BR'); if (v === u) return;
    const a = el.selectionStart, b = el.selectionEnd; el.value = u;
    try { el.setSelectionRange(a, b); } catch { /* campo sem cursor */ }
  }, true);
})();

/* ---------- Ícones (Lucide, traço fino; licença ISC) ---------- */
const ICONES = {
  recado: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  mesa: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h5v-6h4v6h5V9.5"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/><path d="M8 12h.01"/><path d="M12 12h.01"/><path d="M16 12h.01"/>',
  loja: '<path d="M3 9 4.5 4h15L21 9"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/><path d="M5 12v8h14v-8"/><path d="M10 20v-5h4v5"/>',
  sistema: '<rect width="18" height="7" x="3" y="3" rx="1.5"/><rect width="18" height="7" x="3" y="14" rx="1.5"/><path d="M7 6.5h.01"/><path d="M7 17.5h.01"/>',
  livro: '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  ideia: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  estrela: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9Z"/>',
  busca: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  painel: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
  aprovar: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  vendas: '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>',
  estoque: '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  compras: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
  producao: '<path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M17 18h1"/><path d="M12 18h1"/><path d="M7 18h1"/>',
  financeiro: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  pessoas: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  cadastros: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/>',
  integracoes: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  grafico: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
  config: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
  mais: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  baixo: '<path d="m6 9 6 6 6-6"/>',
  direita: '<path d="m9 18 6-6-6-6"/>',
  esquerda: '<path d="m15 18-6-6 6-6"/>',
  menu: '<line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/>',
  despesa: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 17.5v-11"/>',
  pedido: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
  entrada: '<path d="M12 3v12"/><path d="m8 11 4 4 4-4"/><path d="M8 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-4"/>',
  receber: '<path d="M17 7 7 17"/><path d="M17 17H7V7"/>',
  pagar: '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
  caminhao: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
  alerta: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  ok: '<path d="M20 6 9 17l-5-5"/>',
  sair: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
  atualizar: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>'
};
function icone(nome, tam = 18) {
  return `<svg class="ico" width="${tam}" height="${tam}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONES[nome] || ''}</svg>`;
}

/* ---------- DICAS "?" ----------
   O balão nativo (title) não aparece direito dentro das telas (abrem num iframe) e corta texto longo.
   Qualquer .dica com title mostra um balão próprio ao passar o mouse, focar ou tocar. */
(function () {
  if (window.__dicas) return; window.__dicas = true;
  let caixa = null;
  const fechar = () => { caixa?.remove(); caixa = null; };
  const abrir = el => {
    if (el.title) { el.dataset.dica = el.title; el.removeAttribute('title'); }
    const txt = el.dataset.dica; if (!txt) return;
    fechar();
    caixa = document.createElement('div'); caixa.className = 'dica-caixa'; caixa.textContent = txt;
    document.body.appendChild(caixa);
    const r = el.getBoundingClientRect(), w = caixa.offsetWidth, h = caixa.offsetHeight;
    const x = Math.max(8, Math.min(r.left, document.documentElement.clientWidth - w - 8));
    const y = r.bottom + h + 8 > window.innerHeight && r.top > h + 8 ? r.top - h - 6 : r.bottom + 6;
    caixa.style.left = x + window.scrollX + 'px'; caixa.style.top = y + window.scrollY + 'px';
  };
  document.addEventListener('mouseover', e => { const d = e.target.closest?.('.dica'); if (d) abrir(d); });
  document.addEventListener('mouseout', e => { if (e.target.closest?.('.dica') && !e.target.contains(document.activeElement)) fechar(); });
  document.addEventListener('focusin', e => { const d = e.target.closest?.('.dica'); if (d) abrir(d); });
  document.addEventListener('focusout', e => { if (e.target.closest?.('.dica')) fechar(); });
  document.addEventListener('click', e => { const d = e.target.closest?.('.dica'); if (d) { e.preventDefault(); caixa ? fechar() : abrir(d); } });
  document.addEventListener('scroll', fechar, true);
})();

/* ---------- Campos de valor em dinheiro: formatam sozinhos como R$ 90.500,00 ---------- */
// Vale para todas as telas: ao sair do campo (e para valores já preenchidos), o número vira moeda.
// Campo de dinheiro = data-moeda, ou rótulo com "R$" / começando por Valor, Preço, Custo (sem %, quantidade, dias…).
const MOEDA_CHAVES = new Set(['valor', 'valor_unitario', 'valor_minimo', 'desconto', 'liquido_contabilidade', 'preco', 'preco_servico', 'custo', 'frete']);
function ehCampoMoeda(el) {
  if (!el || el.tagName !== 'INPUT' || el.type === 'hidden' || el.type === 'checkbox' || el.type === 'date' || el.type === 'number') return false;
  if (el._moeda !== undefined) return el._moeda;
  let sim = el.dataset.moeda !== undefined || [el.dataset.k, el.dataset.c, el.name].some(k => k && MOEDA_CHAVES.has(k));
  if (!sim && el.getAttribute('inputmode') === 'decimal') {
    const box = el.closest('.campo') || el.parentElement, lb = box?.querySelector('label');
    const t = semAcento((lb && lb.contains(el) ? '' : lb?.textContent || '') + ' ' + (el.placeholder || '') + ' ' + (el.title || '')).toLowerCase();
    sim = (/r\$/.test(t) || /^\s*(valor|preco|custo)\b/.test(t)) && !/%|quant|qtd|fator|dias|horas|peso|\(mm\)|\(cm\)|\(kg\)/.test(t);
  }
  return (el._moeda = sim);
}
function formatarCampoMoeda(el) {
  const v = el.value.trim(); if (!v) return;
  const n = lerNumero(v); if (n === null || !isFinite(n)) return;
  const f = n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  if (f !== v) el.value = f;
}
document.addEventListener('focusout', e => { if (ehCampoMoeda(e.target)) formatarCampoMoeda(e.target); }, true);
// valores que a tela preenche sozinha (edição, sugestão de preço): formata quando o campo não está em uso
setInterval(() => document.querySelectorAll('input[inputmode="decimal"], input[data-moeda]').forEach(el => {
  if (el !== document.activeElement && ehCampoMoeda(el)) formatarCampoMoeda(el); }), 700);

// Sem sugestões do navegador (preenchimento automático) nos campos das telas: elas misturam o que foi digitado em
// outros campos (ex.: um código de produto oferecido no código do local). O login (sem data-modulo) continua com elas.
document.addEventListener('focusin', e => {
  const el = e.target;
  if (!document.body?.dataset.modulo || !/^(INPUT|TEXTAREA)$/.test(el.tagName) || el.type === 'password' || el.dataset.autoOk) return;
  el.setAttribute('autocomplete', 'off'); el.setAttribute('autocorrect', 'off');
  if (el.form) el.form.setAttribute('autocomplete', 'off');
}, true);

/* ---------- Ordenação clicando no cabeçalho da coluna ----------
   Ordena os DADOS antes de a tela cortar o que mostra (400/600 primeiros), então vale para todos os registros
   carregados, não só os que aparecem. 1º clique: do menor para o maior (A→Z, data mais antiga); 2º: o contrário.
   Vazios ficam sempre no fim. Números em ordem numérica; textos sem diferença de acento/maiúscula e com os
   números de dentro em ordem natural ("NF 20" antes de "NF 100").
   Uso: ordem = { campo: 'codigo', asc: true };  no desenhar(): ordenarLista(lista, ordem, CHAVES) e
   ligarOrdenacao(thead, ordem, desenhar) — cada <th data-ord="campo"> vira clicável e mostra a seta. */
const _colOrd = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
const _vazioOrd = v => v === null || v === undefined || v === '' || (typeof v === 'number' && isNaN(v));
function compararOrdem(x, y, asc = true, cru = false) {
  const vx = _vazioOrd(x), vy = _vazioOrd(y);
  if (vx || vy) return vx === vy ? 0 : vx ? 1 : -1;               // vazio no fim, nos dois sentidos
  const r = typeof x === 'number' && typeof y === 'number' ? x - y
    : cru ? (x > y ? 1 : x < y ? -1 : 0) : _colOrd.compare(String(x), String(y));
  return asc ? r : -r;
}
// chaves: { campo: linha => valor } — sem chave própria, usa linha[campo]. Ordena no lugar e devolve a lista.
function ordenarLista(lista, ordem, chaves = {}) {
  if (!ordem?.campo) return lista;
  const f = chaves[ordem.campo] || (r => r[ordem.campo]);
  const ch = new Map(lista.map(r => [r, f(r)]));                  // chave calculada uma vez por linha
  return lista.sort((a, b) => compararOrdem(ch.get(a), ch.get(b), ordem.asc));
}
// Liga os <th data-ord> de raiz (thead/tabela/tela) à ordem e mostra a seta da coluna ativa.
// Pode ser chamada a cada desenho (não duplica nada).
function ligarOrdenacao(raiz, ordem, redesenhar) {
  raiz.querySelectorAll('th[data-ord]').forEach(th => {
    th.classList.add('ord');
    th.classList.toggle('ord-asc', ordem.campo === th.dataset.ord && ordem.asc);
    th.classList.toggle('ord-desc', ordem.campo === th.dataset.ord && !ordem.asc);
    th.title ||= 'Clique para ordenar (de novo para inverter)';
    th.onclick = e => {
      if (e.target.closest('input, button, select, a')) return;
      ordem.asc = ordem.campo === th.dataset.ord ? !ordem.asc : true; ordem.campo = th.dataset.ord; redesenhar();
    };
  });
}

// Link de venda que não abre a venda direto (ex.: Shopee): modelo "https://…#copiar={pedido}" abre a lista
// da plataforma e copia o número da venda, para colar na busca dela.
document.addEventListener('click', ev => {
  const a = ev.target.closest && ev.target.closest('a[href*="#copiar="]'); if (!a) return;
  const n = decodeURIComponent(a.getAttribute('href').split('#copiar=')[1] || ''); if (!n) return;
  navigator.clipboard?.writeText(n).then(() => aviso(`Número ${n} copiado: cole na busca da plataforma`), () => {});
}, true);

// Resposta ao cliente sem CAPS LOCK (soa grosseiro): palavra toda em MAIÚSCULAS vira minúscula e a 1ª letra de cada
// frase (início, depois de . ! ? ou quebra de linha) fica maiúscula. Ficam como estão: links, códigos com número
// (EA111, N20, 1.4, HB20), siglas conhecidas e palavras já escritas com só a inicial maiúscula (Astra, Golf).
const SIGLAS_CLIENTE = new Set('NOX TSI TFSI GTI AMG BMW VW GM JAC AP RS SP RJ MG PR SC KN K&N MAF ML MLB SKU NF NFE PIX CV HP CC ABS UP THP TBI ECOBOOST CNPJ CPF OK'.split(' '));
function semCaps(t) {
  return String(t ?? '').split(/(https?:\/\/\S+)/).map((parte, i) => i % 2 ? parte : parte
      .replace(/[\p{L}&]+[\p{L}\d&]*/gu, w => /\d/.test(w) || SIGLAS_CLIENTE.has(w.toUpperCase()) || w !== w.toUpperCase() ? w : w.toLowerCase())
      .replace(/(^\s*|[.!?]\s+|\n\s*)(\p{L})/gu, (m, a, c) => a + c.toUpperCase()))
    .join('');
}

/* ---------- Escolha de categoria financeira: lista em grupos, sem números ----------
   Todo <select data-categoria> vira um botão que abre a lista agrupada (grupo em negrito, maior) com busca.
   O <select> continua por baixo (valor, change e envio do formulário não mudam). */
let _catArvore = null;
function categoriasArvore() {
  return _catArvore ||= (async () => {
    const { data } = await db.from('categorias_financeiras').select('id, codigo, nome, aceita_lancamento, situacao');
    const porCod = new Map((data || []).map(c => [c.codigo, c]));
    const ord = c => String(c).split('.').map(n => n.padStart(4, '0')).join('.');
    return new Map((data || []).map(c => { const seg = c.codigo.split('.');
      return [String(c.id), { ...c, ord: ord(c.codigo), grupo: porCod.get(seg.slice(0, 2).join('.'))?.nome || '', topo: porCod.get(seg[0])?.nome || '' }]; }));
  })();
}
const nomeCategoria = c => c ? c.nome : '';
function seletorCategoria(sel) {
  if (sel._cat) return; sel._cat = true;
  const bt = document.createElement('button'); bt.type = 'button'; bt.className = 'cat-sel';
  sel.style.display = 'none'; sel.insertAdjacentElement('afterend', bt);
  let arv = new Map();
  const rotulo = () => { const o = sel.selectedOptions[0], c = arv.get(sel.value);
    bt.innerHTML = c ? `<span>${esc(c.nome)}</span><small>${esc(c.grupo)}</small>` : `<span class="vazio">${esc(o?.text || '— categoria —')}</span>`;
    bt.disabled = sel.disabled; bt.title = sel.title || (c ? `${c.topo} › ${c.grupo} › ${c.nome}` : ''); sel._ult = sel.value + '|' + sel.disabled; };
  categoriasArvore().then(a => { arv = a; rotulo(); }); rotulo();
  bt.onclick = () => abrirListaCategoria(sel, arv, rotulo);
  (window._catSels ||= new Set()).add(sel);
  window._catSync ||= setInterval(() => window._catSels.forEach(s => { if (!s.isConnected) return window._catSels.delete(s);
    if (s._ult !== s.value + '|' + s.disabled) s._rotulo?.(); }), 400);
  sel._rotulo = rotulo;
}
function abrirListaCategoria(sel, arv, rotulo) {
  document.querySelector('.cat-pop')?.remove();
  const ops = [...sel.options].map(o => ({ v: o.value, t: o.text, c: arv.get(o.value) }));
  const vazias = ops.filter(o => !o.c), cats = ops.filter(o => o.c).sort((a, b) => a.c.ord.localeCompare(b.c.ord));
  const pop = document.createElement('div'); pop.className = 'cat-pop';
  pop.innerHTML = `<input type="search" placeholder="Buscar categoria…" autocomplete="off"><div class="cat-lista"></div>`;
  document.body.appendChild(pop);
  const r = sel.nextElementSibling.getBoundingClientRect(), larg = Math.max(r.width, 340);
  pop.style.width = larg + 'px'; pop.style.left = Math.min(r.left, innerWidth - larg - 8) + 'px';
  const abaixo = innerHeight - r.bottom; pop.style.maxHeight = Math.max(Math.max(abaixo, r.top) - 16, 220) + 'px';
  if (abaixo >= 300 || abaixo >= r.top) pop.style.top = r.bottom + 4 + 'px'; else pop.style.bottom = innerHeight - r.top + 4 + 'px';
  const busca = pop.querySelector('input'), lista = pop.querySelector('.cat-lista');
  const desenhar = () => {
    const b = busca.value.trim(); let topo = null, grupo = null, h = '';
    vazias.filter(o => !b).forEach(o => h += `<button type="button" class="cat-op${o.v === sel.value ? ' atual' : ''}" data-v="${esc(o.v)}">${esc(o.t)}</button>`);
    cats.filter(o => !b || combinaBusca(`${o.c.nome} ${o.c.grupo} ${o.c.topo}`, b)).forEach(o => {
      if (o.c.topo !== topo) { topo = o.c.topo; grupo = null; h += `<div class="cat-topo">${esc(topo)}</div>`; }
      if (o.c.grupo !== grupo) { grupo = o.c.grupo; if (grupo && grupo !== topo) h += `<div class="cat-grupo">${esc(grupo)}</div>`; }
      h += `<button type="button" class="cat-op${o.v === sel.value ? ' atual' : ''}${o.c.situacao !== 'ativo' ? ' inativa' : ''}" data-v="${esc(o.v)}">${esc(o.c.nome)}</button>`;
    });
    lista.innerHTML = h || '<p class="sub" style="padding:10px">Nenhuma categoria com esse nome.</p>';
  };
  const fechar = () => { pop.remove(); document.removeEventListener('mousedown', fora, true); };
  const fora = e => { if (!pop.contains(e.target)) fechar(); };
  const escolher = v => { sel.value = v; sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true })); rotulo(); fechar(); };
  lista.onclick = e => { const b = e.target.closest('.cat-op'); if (b) escolher(b.dataset.v); };
  busca.oninput = desenhar;
  busca.onkeydown = e => { if (e.key === 'Escape') fechar(); if (e.key === 'Enter') { e.preventDefault(); const b = lista.querySelector('.cat-op'); if (b) escolher(b.dataset.v); } };
  setTimeout(() => document.addEventListener('mousedown', fora, true));
  desenhar(); busca.focus();
  lista.querySelector('.cat-op.atual')?.scrollIntoView({ block: 'center' });
}
// liga sozinho em todo <select data-categoria> que aparecer na tela
(() => { const ligar = raiz => raiz.querySelectorAll?.('select[data-categoria]').forEach(seletorCategoria);
  const ir = () => { ligar(document); new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => { if (n.nodeType !== 1) return;
    if (n.matches?.('select[data-categoria]')) seletorCategoria(n); else ligar(n); }))).observe(document.body, { childList: true, subtree: true }); };
  if (document.body) ir(); else document.addEventListener('DOMContentLoaded', ir);
})();
