/* =====================================================================
   ERP NOX · cadastro.js — motor comum das telas de cadastro
   Cada tela descreve seus campos; o motor monta lista, abas, pendências,
   filtros (campo + período), formulário, revisão, histórico e relatórios.
   Uso: montarCadastro({ tabela, modulo, titulo, singular, campos: [...] })
   ===================================================================== */

const UFS = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];

/* ---------- Documentos ---------- */
const soDigitos = v => String(v ?? '').replace(/\D/g, '');
function cpfValido(c) {
  c = soDigitos(c);
  if (c.length !== 11 || /^(\d)\1+$/.test(c)) return false;
  for (let t = 9; t < 11; t++) {
    let s = 0;
    for (let i = 0; i < t; i++) s += +c[i] * (t + 1 - i);
    if (((s * 10) % 11) % 10 !== +c[t]) return false;
  }
  return true;
}
function cnpjValido(c) {
  c = soDigitos(c);
  if (c.length !== 14 || /^(\d)\1+$/.test(c)) return false;
  const dig = n => { let s = 0, p = n - 7; for (let i = 0; i < n; i++) { s += +c[i] * p--; if (p < 2) p = 9; } const r = s % 11; return r < 2 ? 0 : 11 - r; };
  return dig(12) === +c[12] && dig(13) === +c[13];
}
function fmtDoc(v) {
  const d = soDigitos(v);
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  return v || '';
}
const fmtCEP = v => { const d = soDigitos(v); return d.length === 8 ? d.replace(/(\d{5})(\d{3})/, '$1-$2') : (v || ''); };
// Horas decimais ↔ "h:mm": 1.5 → "1:30"; "1:30" ou "1,5" → 1.5
const fmtHoras = v => { if (v === null || v === undefined || v === '') return ''; const t = Math.round(Math.abs(Number(v)) * 60); return (Number(v) < 0 ? '-' : '') + Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
const lerHorasTexto = v => { v = String(v ?? '').trim(); if (!v) return null; const m = v.match(/^(\d+):(\d{1,2})$/); return m ? +m[1] + +m[2] / 60 : lerNumero(v); };
const dataCurta = v => v ? String(v).slice(0, 10).split('-').reverse().join('/') : '';

/* ---------- Campos que vêm de outro cadastro ----------
   Pelo id do campo (cliente_id, fornecedor_id, produto_id…) o formulário mostra "+ cadastrar" ao lado do
   rótulo: abre o cadastro em outra aba (já no formulário novo). Ao voltar, a lista do campo é recarregada
   sem perder o que foi digitado. Um campo pode trocar o destino com { cadastro: { tela, modulo, nome } } ou
   desligar com { cadastro: false }. Com { rapido: { tabela, campo } } aparece também "+ só o nome": cadastra ali
   mesmo, sem sair do formulário, gravando só o nome (o resto do cadastro é completado depois). */
const CADASTROS_LIGADOS = {
  cliente_id: { tela: 'pages/cadastros/clientes.html', modulo: 'clientes', nome: 'cliente' },
  representante_id: { tela: 'pages/cadastros/clientes.html', modulo: 'clientes', nome: 'representante' },
  fornecedor_id: { tela: 'pages/cadastros/fornecedores.html', modulo: 'fornecedores', nome: 'fornecedor', rapido: { tabela: 'fornecedores', campo: 'nome' } },
  produto_id: { tela: 'pages/cadastros/produtos.html', modulo: 'produtos', nome: 'produto' },
  categoria_financeira_id: { tela: 'pages/cadastros/categorias-financeiras.html', modulo: 'categorias_fin', nome: 'categoria' },
  canal_id: { tela: 'pages/cadastros/canais-venda.html', modulo: 'canais_venda', nome: 'canal' },
  condicao_pagamento_id: { tela: 'pages/financeiro/condicoes-pagamento.html', modulo: 'condicoes_pagamento', nome: 'condição' },
  forma_pagamento_id: { tela: 'pages/financeiro/formas-pagamento.html', modulo: 'condicoes_pagamento', nome: 'forma' },
  conta_bancaria_id: { tela: 'pages/financeiro/contas-bancarias.html', modulo: 'contas_bancarias', nome: 'conta' },
  funcionario_id: { tela: 'pages/cadastros/funcionarios.html', modulo: 'funcionarios', nome: 'colaborador' },
  local_id: { tela: 'pages/cadastros/locais.html', modulo: 'locais', nome: 'local' }
};
const cadastroDoCampo = c => c.cadastro === false ? null : c.cadastro || (['select'].includes(c.tipo) || !c.tipo ? CADASTROS_LIGADOS[c.id] : null);
function linkCadastro(cad, ctx, campoId) {
  if (!cad || !ctx.pode(cad.modulo, 'criar')) return '';
  const raiz = typeof RAIZ !== 'undefined' ? RAIZ : '../../';
  return ` <a class="link-cad" data-link-cad href="${raiz}${cad.tela}?novo=1" title="Abre o cadastro em outra aba; ao voltar, a lista é atualizada">+ cadastrar</a>`
    + (cad.rapido && campoId ? ` <a class="link-cad" href="#" data-rapido-cad="${campoId}" title="Cadastra aqui mesmo só com o nome; o resto é completado depois">+ só o nome</a>` : '');
}

/* ---------- Motor ---------- */
/* ---------- Mesma empresa como cliente e fornecedor ----------
   Nas telas de Clientes e de Fornecedores o formulário mostra se a empresa (mesmo CPF/CNPJ, ou mesmo nome se não
   tiver documento) já está no outro cadastro. Se não estiver, o botão "Cadastrar também como …" cria lá com os dados
   em comum; no cadastro novo, a caixa "Também é …" faz o mesmo ao salvar. Cada cadastro continua independente. */
const _endereco = r => Object.fromEntries(['email', 'cep', 'endereco', 'numero', 'complemento', 'bairro', 'cidade', 'uf', 'condicao_pagamento'].map(k => [k, r[k] || null]));
const OUTRO_CADASTRO = {
  clientes: { tabela: 'fornecedores', modulo: 'fornecedores', nome: 'fornecedor', tela: 'pages/cadastros/fornecedores.html', doc: 'cnpj', meuDoc: 'cpf_cnpj',
    dados: r => ({ ..._endereco(r), nome: r.nome, nome_fantasia: r.nome_fantasia || null, tipo_pessoa: r.tipo_pessoa === 'F' ? 'PF' : 'PJ',
      cnpj: soDigitos(r.cpf_cnpj) || null, ie: r.rg_ie || null, telefone: r.celular || r.telefone || null,
      contato: (r.contatos || [])[0]?.nome || null, situacao: 'ativo', observacoes: 'Criado a partir do cadastro de cliente' }) },
  fornecedores: { tabela: 'clientes', modulo: 'clientes', nome: 'cliente', tela: 'pages/cadastros/clientes.html', doc: 'cpf_cnpj', meuDoc: 'cnpj',
    dados: r => ({ ..._endereco(r), nome: r.nome, nome_fantasia: r.nome_fantasia || null, tipo_pessoa: r.tipo_pessoa === 'PF' ? 'F' : 'J',
      cpf_cnpj: soDigitos(r.cnpj) || null, rg_ie: r.ie || null, telefone: r.telefone || null,
      tipo_cliente: 'outro', situacao: 'ativo', observacoes: 'Criado a partir do cadastro de fornecedor' }) }
};
async function acharNoOutro(o, r) {
  const d = soDigitos(r[o.meuDoc]);
  if (!d && !r.nome) return null;
  const q = db.from(o.tabela).select('id, nome').limit(1);
  const { data } = await (d ? q.or(`${o.doc}.eq.${d},${o.doc}.eq.${fmtDoc(d)}`) : q.eq('nome', r.nome));
  return data?.[0] || null;
}
async function criarNoOutro(o, r) {
  const achado = await acharNoOutro(o, r);
  if (achado) return { id: achado.id, jaExistia: true };
  const { data, error } = await db.from(o.tabela).insert(o.dados(r)).select('id').single();
  if (error) throw error.code === '23505' ? new Error(`já existe ${o.nome} com este CPF/CNPJ`) : error;
  return { id: data.id };
}
async function ligarOutroCadastro(cfg, m, r, ctx) {
  const o = OUTRO_CADASTRO[cfg.tabela];
  if (!o) return;
  const raiz = typeof RAIZ !== 'undefined' ? RAIZ : '../../', pode = ctx.pode(o.modulo, 'criar');
  const box = document.createElement('div');
  box.className = 'info nao-imprimir'; box.style.marginTop = '12px';
  m.querySelector('.acoes').before(box);
  const link = id => `<a href="${raiz}${o.tela}?abrir=${id}" target="_blank" style="color:var(--destaque)">abrir o cadastro de ${o.nome} →</a>`;
  if (!r) {   // cadastro novo: caixa marcada aqui, criação no depoisSalvar
    if (pode) box.innerHTML = `<label class="chk"><input type="checkbox" id="cOutroChk"> Também é ${o.nome} (cria o mesmo cadastro em ${o.tabela === 'clientes' ? 'Clientes' : 'Fornecedores'})</label>`;
    else box.remove();
    return;
  }
  const desenhar = async () => {
    const achado = await acharNoOutro(o, r);
    if (!box.isConnected) return;
    if (achado) box.innerHTML = `Também é ${o.nome}: ${link(achado.id)}`;
    else if (pode) {
      box.innerHTML = `<button type="button" class="btn" id="cOutroBtn">Cadastrar também como ${o.nome}</button> <span class="sub">usa os dados já salvos deste cadastro</span>`;
      box.querySelector('#cOutroBtn').onclick = async e => {
        e.target.disabled = true;
        try { const x = await criarNoOutro(o, r); aviso(x.jaExistia ? `Já era ${o.nome}` : `Cadastrado também como ${o.nome}`); desenhar(); }
        catch (err) { e.target.disabled = false; aviso(`Não cadastrou como ${o.nome}: ` + (err.message || err), true); }
      };
    } else box.remove();
  };
  box.textContent = `Conferindo se também é ${o.nome}…`;
  desenhar();
}
async function outroCadastroAoSalvar(cfg, m, dados) {
  const o = OUTRO_CADASTRO[cfg.tabela];
  if (!o || !m.querySelector('#cOutroChk')?.checked) return;
  try { const x = await criarNoOutro(o, dados); aviso(x.jaExistia ? `Já era ${o.nome}` : `Cadastrado também como ${o.nome}`); }
  catch (err) { aviso(`Salvo, mas não cadastrou como ${o.nome}: ` + (err.message || err), true); }
}

async function montarCadastro(cfg) {
  const ctx = await iniciarTela();
  if (!ctx) return;
  // antesMontar: a tela ajusta campos/colunas conforme quem entrou (ex.: almoxarifado não vê preços em Pedidos de compra)
  if (cfg.antesMontar) cfg.antesMontar(ctx);
  // somenteLeitura: tela só de consulta (ex.: histórico importado) — sem novo, sem edição, sem ações em lote
  const podeCriar = !cfg.somenteLeitura && ctx.pode(cfg.modulo, 'criar'), podeAlterar = !cfg.somenteLeitura && ctx.pode(cfg.modulo, 'alterar'), podeTotal = ctx.pode(cfg.modulo, 'total');
  const podeEditar = podeAlterar;   // seleção em lote e edição de existentes
  const INATIVA = /inativ|reativ|exclu|cancel|deslig/i;
  const campos = cfg.campos;
  const C = Object.fromEntries(campos.map(c => [c.id, c]));
  const cont = document.getElementById('conteudo');
  let linhas = [], extra = {}, nomes = {};
  let formAberto = null;   // { id, m, assinatura, salvando }: formulário aberto, para avisar se outra pessoa mexer no mesmo registro
  let aba = cfg.abas ? cfg.abas.padrao ?? '' : '', pendAtual = '', visiveis = [], selecionados = new Set();
  let ordem = { campo: cfg.ordem || campos.find(c => c.lista)?.id, asc: !cfg.ordemDesc };
  // Árvore (opcional): cfg.arvore = { chave: r => '3.01.002', pai: chave => '3.01' | null }
  // Grupos recolhíveis; o estado fica salvo por tela. Com busca/filtro ativo, mostra tudo que bate.
  const chaveArv = 'nox_arvore_' + cfg.tabela;
  let fechados = null;
  try { const v = localStorage.getItem(chaveArv); if (v) fechados = new Set(JSON.parse(v)); } catch {}
  const gravarArvore = () => { try { localStorage.setItem(chaveArv, JSON.stringify([...fechados])); } catch {} };
  const ancestrais = k => { const out = []; let p = cfg.arvore.pai(k); while (p) { out.push(p); p = cfg.arvore.pai(p); } return out; };

  const opcoes = c => (typeof c.opcoes === 'function' ? c.opcoes(ctx) : c.opcoes || []).map(o => typeof o === 'object' ? o : { v: o, n: o });
  const rotulo = (c, v) => (opcoes(c).find(o => String(o.v) === String(v))?.n) ?? v;
  const mostrar = (c, v) => {
    if (v === null || v === undefined || v === '') return '';
    switch (c.tipo) {
      case 'select': case 'empresa': return rotulo(c, v);
      case 'bool': return v ? 'Sim' : 'Não';
      case 'data': return dataCurta(v);
      case 'mes': return String(v).slice(5, 7) + '/' + String(v).slice(0, 4);
      case 'horas': return fmtHoras(v);
      case 'cpf': case 'cnpj': case 'cpfcnpj': return fmtDoc(v);
      case 'cep': return fmtCEP(v);
      case 'moeda': return Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      case 'numero': return Number(v).toLocaleString('pt-BR');
      default: return v;
    }
  };
  // Célula da lista: html próprio do campo (listaHtml) ou empresa como etiqueta curta e colorida (NOX 30 / NOX 37)
  const celula = (c, r) => {
    if (c.listaHtml) return c.listaHtml(r, extra);
    if (c.tipo === 'empresa' && r[c.id]) return etiquetaEmpresa(r[c.id], rotulo(c, r[c.id]));
    return esc(mostrar(c, r[c.id]));
  };
  const statusRev = r => !cfg.revisao ? null : !r.revisado_em ? { cls: 'neutro', t: 'Não revisado' }
    : new Date(r.atualizado_em) > new Date(r.revisado_em) ? { cls: 'alerta', t: 'Alterado após revisão' } : { cls: 'ok', t: 'Revisado' };
  const PEND = [...(cfg.pendencias || []), ...(cfg.revisao ? [
    { id: '_alterado', nome: 'Alterado após revisão', cor: 'alerta', teste: r => statusRev(r).cls === 'alerta' },
    { id: '_nao_rev', nome: 'Não revisado', cor: 'neutro', teste: r => statusRev(r).cls === 'neutro' }] : [])];
  const pendDe = r => PEND.filter(p => p.teste(r, extra, ctx)).map(p => p.id);
  // Aba: igual ao valor do campo, ou regra própria (ex.: "Em aberto" = aberto + programado + parcial)
  const naAba = (r, v) => { const o = cfg.abas.opcoes.find(x => String(x.v) === v); return o?.teste ? o.teste(r) : String(r[cfg.abas.campo]) === v; };

  /* ---------- Esqueleto da tela ---------- */
  const filtrosCampo = campos.filter(c => c.filtro);
  cont.innerHTML = `
    <div class="cab-tela"><div style="min-width:0"><h1>${esc(cfg.titulo)}</h1><p class="sub uma-linha" title="${esc(cfg.subtitulo || '')}"><b id="cContCab" class="cont-cab"></b>${esc(cfg.subtitulo || '')}</p></div>
      ${podeCriar ? `<button class="btn primario" id="cNovo">${esc(cfg.textoNovo || '+ Novo ' + cfg.singular)}</button>` : ''}</div>
    <div class="barra-ferr">
      ${cfg.abas ? '<div class="abas" id="cAbas"></div>' : '<div></div>'}
      <div class="ferr">
        <input id="fBusca" class="busca" type="search" placeholder="Buscar: ${esc(cfg.dicaBusca || 'nome, documento, cidade…')}" title="Palavras em qualquer ordem">
        <button class="btn fino" type="button" id="cFiltBtn">Filtros<span class="nfilt" id="cFiltN"></span></button>
        <div id="cRel"></div>
      </div>
    </div>
    <div class="cartao filtros painel-filtros" id="cFilt" hidden>
      ${(cfg.filtrosExtras || []).map(f => `<div><label>${esc(f.label)}</label><select data-filtro-extra="${f.id}"><option value="">Todos</option>${f.opcoes.map(o => `<option value="${esc(o.v)}"${o.v === f.padrao ? ' selected' : ''}>${esc(o.n)}</option>`).join('')}</select></div>`).join('')}
      ${filtrosCampo.map(c => `<div><label>${esc(c.label)}</label><select data-filtro="${c.id}"${/categoria_financeira_id$/.test(c.id) ? ' data-categoria' : ''}><option value="">Todos</option></select></div>`).join('')}
      ${cfg.revisao ? '<div><label>Revisão</label><select id="fRev"><option value="">Todas</option><option value="neutro">Não revisado</option><option value="ok">Revisado</option><option value="alerta">Alterado após revisão</option></select></div>' : ''}
      <div><label>Período por</label><select id="fPerCampo" data-fixo="1">${(cfg.periodos || [{ campo: 'atualizado_em', label: 'Última alteração' }]).map(p => `<option value="${p.campo}">${esc(p.label)}</option>`).join('')}</select></div>
      <div><label>De</label><input type="date" id="fDe"></div>
      <div><label>Até</label><input type="date" id="fAte"></div>
      <div class="limpar"><button class="btn discreto fino" type="button" id="cLimpar">Limpar filtros</button></div>
    </div>
    <div class="pendencias" id="cPend"></div>
    <div class="barra-lista"><span id="cCont"></span><div class="lote" id="cLote" hidden></div></div>
    <div class="cartao tabela-rolagem"><table><thead><tr id="cHead"></tr></thead><tbody id="cLista"><tr><td class="vazio">Carregando…</td></tr></tbody><tfoot id="cTotais"></tfoot></table></div>
    <p class="sub" id="cRodape" style="margin-top:8px"></p>`;
  const $ = s => cont.querySelector(s);
  if (podeCriar) $('#cNovo').onclick = () => abrir(null);
  ligarBusca($('#fBusca'), desenhar);
  cont.querySelectorAll('.filtros select, .filtros input[type=date]').forEach(e => e.addEventListener('change', desenhar));
  ligarPainelFiltros(cont, cfg.tabela, desenhar);
  if (cfg.buscaNumero) $('#cFiltBtn').addEventListener('click', () => { filtrosRecolhidos = false; });   // mexeu no botão: vale a escolha da pessoa
  if (cfg.porEmpresa) window.addEventListener('empresa', desenhar);
  // Voltou para esta aba: atualiza os dados (sem mexer em filtros) se não houver formulário aberto
  let ultimaCarga = Date.now();
  let foiCadastrar = false;
  document.addEventListener('click', e => { const a = e.target.closest('[data-link-cad]'); if (!a) return;
    foiCadastrar = true; a.href = a.href.replace(/[?&]t=\d+/, '') + '&t=' + Date.now(); }, true);
  window.addEventListener('aba-ativa', async () => {
    if (foiCadastrar && document.querySelector('.modal-fundo')) { foiCadastrar = false; await recarregarListasDoFormulario(); return; }
    // com o tempo real ligado a lista já está em dia; a recarga ao voltar fica só de reserva
    if (tempoReal.aoVivo() || document.querySelector('.modal-fundo') || Date.now() - ultimaCarga < 15000) return;
    ultimaCarga = Date.now(); carregar();
  });

  const colunas = cfg.colunasLista ? cfg.colunasLista.map(id => C[id]) : campos.filter(c => c.lista);   // colunasLista: ordem própria da lista
  const listaExtras = (cfg.colunasExtras || []).filter(x => !x.soExportar);   // soExportar: só no Excel, fora da lista
  botoesRelatorio('cRel', () => ({
    arquivo: cfg.tabela,
    colunas: [...campos.filter(c => !c.semExportar).map(c => c.label), ...(cfg.colunasExtras || []).map(x => x.label),
      ...(cfg.revisao ? ['Revisão', 'Revisado por', 'Revisado em'] : []), 'Última alteração', 'Alterado por', 'Pendências'],
    linhas: visiveis.map(r => [...campos.filter(c => !c.semExportar).map(c => mostrar(c, r[c.id])),
      ...(cfg.colunasExtras || []).map(x => x.texto(r, extra)),
      ...(cfg.revisao ? [statusRev(r).t, nomes[r.revisado_por] || '', dataHoraBR(r.revisado_em)] : []),
      dataHoraBR(r.atualizado_em), nomes[r.atualizado_por] || '',
      r._pend.filter(p => !p.startsWith('_')).map(p => PEND.find(x => x.id === p).nome).join(', ')])
  }));

  /* ---------- Dados ---------- */
  async function carregar() {
    try {
      const [lista, nm] = await Promise.all([
        buscarTodos(() => db.from(cfg.tabela).select('*').order('id')),
        db.rpc('usuarios_nomes')
      ]);
      linhas = lista; ultimaCarga = Date.now();
      nomes = Object.fromEntries((nm.data || []).map(u => [u.id, u.nome]));
      await processar();
    } catch (e) { aviso('Erro ao carregar: ' + (e.message || e), true); }
  }
  // Depois de trocar as linhas: dados auxiliares, pendências, opções dos filtros e a lista (filtros e seleção ficam)
  async function processar() {
    txtBusca = new WeakMap();
    extra = cfg.carregarExtra ? await cfg.carregarExtra(linhas, ctx) : {};
    linhas.forEach(r => r._pend = pendDe(r));
    filtrosCampo.forEach(c => {
      const el = cont.querySelector(`[data-filtro="${c.id}"]`), atual = el.value;
      const vals = opcoes(c).length ? opcoes(c) : [...new Set(linhas.map(r => r[c.id]).filter(v => v !== null && v !== ''))].sort().map(v => ({ v, n: v }));
      el.innerHTML = '<option value="">Todos</option>' + (c.filtroVazio ? '<option value="__vazio">(em branco)</option>' : '') +
        vals.map(o => `<option value="${esc(o.v)}">${esc(o.n)}</option>`).join('');
      el.value = atual;
    });
    cfg.depoisCarregar?.(linhas, extra);
    desenhar();
  }

  // Depois de cadastrar em outra aba: busca de novo as listas auxiliares e refaz os <select> do formulário aberto
  async function recarregarListasDoFormulario(silencioso) {
    try {
      extra = cfg.carregarExtra ? await cfg.carregarExtra(linhas, ctx) : extra;
      txtBusca = new WeakMap();
      if (!refazerSelects()) return;
      if (!silencioso) aviso('Listas atualizadas com o cadastro novo');
    } catch (e) { aviso('Não atualizou as listas: ' + (e.message || e), true); }
  }
  // Refaz as opções dos <select> do formulário aberto mantendo o que está escolhido
  function refazerSelects() {
    const m = document.querySelector('.modal-fundo'); if (!m) return false;
    campos.filter(c => ['select', 'empresa'].includes(c.tipo)).forEach(c => {
      const el = m.querySelector('#f_' + c.id); if (!el || el.disabled) return;
      const v = el.value, ops = opcoes(c);
      el.innerHTML = (c.obrig && ops.length && v !== '' ? '' : `<option value="">${c.obrig ? '— escolha —' : '—'}</option>`) + ops.map(o => `<option value="${esc(o.v)}">${esc(o.n)}</option>`).join('');
      el.value = v;
    });
    cfg.aoRecarregarListas?.(m);
    return true;
  }

  // Atualiza só o registro salvo na lista (resposta imediata)
  async function atualizarUm(id) {
    if (!id) return;
    try {
      const { data } = await db.from(cfg.tabela).select('*').eq('id', id).maybeSingle();
      if (!data) return;
      const i = linhas.findIndex(x => x.id === id);
      i >= 0 ? (linhas[i] = data) : linhas.push(data);
      data._pend = pendDe(data); desenhar();
    } catch { /* a recarga completa resolve */ }
  }

  /* ---------- Lista ---------- */
  // ignorarExtra: id de um filtro extra que não entra na conta (ex.: botões de situação contam sem o próprio filtro)
  // Texto de busca de cada linha (já sem acento), montado uma vez e guardado até os dados mudarem:
  // refazer isso a cada tecla, para milhares de linhas, era o que travava a digitação.
  let txtBusca = new WeakMap();
  const textoBusca = r => {
    let t = txtBusca.get(r);
    if (t === undefined) {
      // buscaNumero: o código interno das listas (fornecedor 5133…) fica fora, para não trazer resultado sem explicação
      t = semAcento(campos.map(c => `${cfg.buscaNumero && ['select', 'empresa'].includes(c.tipo) ? '' : r[c.id] ?? ''} ${mostrar(c, r[c.id])}`).join(' ') + ' ' + (cfg.textoBuscaExtra?.(r, extra) || ''));
      if (cfg.chavesBusca) t += chavesDocumento(t);   // "oc:529;", "nf:1234;", "pc:52;" (ver ui.js)
      txtBusca.set(r, t);
    }
    return t;
  };
  /* Busca pelo número do registro (cfg.buscaNumero): "5133" acha também o nº 5133, que vem primeiro; "#5133" acha só ele.
     Mostra em amarelo onde achou (ou diz o campo, quando ele não está à vista) e avisa o que ficou fora da
     empresa escolhida ou dos filtros. */
  function lerBusca() {
    const busca = $('#fBusca').value.trim(), m = cfg.buscaNumero ? busca.match(/^(?:t[ií]tulo\s*)?(#?)\s*(\d+)$/i) : null;
    return { termos: (cfg.chavesBusca ? buscaComChaves(busca) : semAcento(busca)).split(/\s+/).filter(Boolean),
      num: m ? Number(m[2]) : null, soNum: !!m && (m[1] === '#' || /^t/i.test(busca)) };
  }
  const bateBusca = (r, b) => (b.num !== null && r.id === b.num) || (!b.soNum && (t => b.termos.every(p => t.includes(p)))(textoBusca(r)));
  let filtrosRecolhidos = false;
  // Buscando: o painel de filtros se recolhe para a lista subir; apagou a busca, volta como estava (os filtros continuam valendo)
  function recolherFiltros(buscando) {
    const painel = $('#cFilt'), btn = $('#cFiltBtn');
    if (buscando && !recolherFiltros.antes && !painel.hidden) { painel.hidden = true; filtrosRecolhidos = true; }
    else if (!buscando && filtrosRecolhidos) { painel.hidden = false; filtrosRecolhidos = false; }
    recolherFiltros.antes = buscando;
    btn.classList.toggle('ativo', !painel.hidden);
  }
  // "Não está aqui, mas está na NOX 37" / "escondido pelos filtros"
  function avisarForaDaLista(b) {
    let el = $('#cFora');
    if (!el) { $('.barra-lista').insertAdjacentHTML('beforebegin', '<div class="busca-fora nao-imprimir" id="cFora"></div>'); el = $('#cFora'); }
    const dentro = new Set(visiveis), fora = b.termos.length ? linhas.filter(r => !dentro.has(r) && bateBusca(r, b)) : [];
    el.hidden = !fora.length;
    if (!fora.length) { el.innerHTML = ''; return; }
    const daEmp = r => !cfg.porEmpresa || !ctx.empresa || r.empresa_id === ctx.empresa;
    const nomeEmp = id => String(ctx.empresas.find(e => e.id === id)?.nome || 'outra empresa').split('·')[0].trim();
    const n = q => `${q.toLocaleString('pt-BR')} ${q === 1 ? cfg.singular : (cfg.plural || cfg.singular + 's')}`;
    const exato = b.num !== null && fora.find(r => r.id === b.num), partes = [];
    if (exato) partes.push(`<span>O ${esc(cfg.singular)} <b>#${exato.id}</b> existe, mas está ${daEmp(exato) ? 'escondido pelos filtros' : 'na <b>' + esc(nomeEmp(exato.empresa_id)) + '</b>'}: ${esc(cfg.tituloRegistro ? cfg.tituloRegistro(exato) : '')}</span><button type="button" class="btn fino" data-abrir-fora="${exato.id}">Abrir #${exato.id}</button>`);
    const resto = fora.filter(r => r !== exato), aqui = resto.filter(daEmp).length, porEmp = new Map();
    resto.filter(r => !daEmp(r)).forEach(r => porEmp.set(r.empresa_id, (porEmp.get(r.empresa_id) || 0) + 1));
    const inicio = visiveis.length || exato ? 'Também tem' : 'Não achei nesta lista, mas tem';
    if (aqui) partes.push(`<span>${inicio} <b>${n(aqui)}</b> fora dos filtros escolhidos</span><button type="button" class="btn fino" data-sem-filtro>Limpar filtros e mostrar</button>`);
    porEmp.forEach((q, id) => partes.push(`<span>${inicio} <b>${n(q)}</b> na ${esc(nomeEmp(id))}</span><button type="button" class="btn fino" data-ir-emp="${id}">Ver na ${esc(nomeEmp(id))}</button>`));
    el.innerHTML = partes.map(p => `<div>${p}</div>`).join('');
    const limpar = () => { pendAtual = ''; $('#cLimpar').click(); };
    el.querySelectorAll('[data-abrir-fora]').forEach(x => x.onclick = () => abrir(linhas.find(r => r.id === +x.dataset.abrirFora)));
    el.querySelectorAll('[data-sem-filtro]').forEach(x => x.onclick = limpar);
    el.querySelectorAll('[data-ir-emp]').forEach(x => x.onclick = () => { limpar(); window.top.postMessage({ nox: 'empresa-escolher', valor: +x.dataset.irEmp }, location.origin); });
  }
  // Pinta os trechos achados num elemento; devolve os termos que ficaram à vista
  function pintarTrechos(raiz, termos, vistos) {
    const nos = [], w = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) nos.push(w.currentNode);
    nos.forEach(no => {
      const txt = no.nodeValue, t = semAcento(txt); if (t.length !== txt.length) return;
      const pos = [];
      termos.forEach(p => { for (let i = t.indexOf(p); i >= 0; i = t.indexOf(p, i + p.length)) pos.push([i, i + p.length, p]); });
      if (!pos.length) return;
      pos.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
      const f = document.createDocumentFragment(); let k = 0;
      pos.forEach(([i, j, p]) => { if (i < k) { vistos?.set(p, vistos.get(p) || null); return; }
        const m = document.createElement('mark'); m.className = 'achado'; m.textContent = txt.slice(i, j);
        f.append(txt.slice(k, i), m); k = j; if (vistos && !vistos.get(p)) vistos.set(p, m); else if (vistos) (vistos.extras ||= []).push([p, m]); });
      f.append(txt.slice(k)); no.replaceWith(f);
    });
  }
  function marcarBusca(b) {
    if (!b.termos.length) return;
    // "oc:529;" vira "529" para pintar; na explicação vale o documento certo
    const termos = b.soNum ? [] : [...new Set(b.termos)], limpo = p => p.match(/^(?:oc|nf|pc|pv):(\d+);$/)?.[1] || p;
    const cortado = m => { const c = m.closest('.texto-curto'); return !!c && m.getBoundingClientRect().right > c.getBoundingClientRect().right + 1; };
    const porId = new Map(visiveis.map(r => [r.id, r])), itens = [];
    cont.querySelectorAll('#cLista tr[data-id]').forEach(tr => {
      const r = porId.get(+tr.dataset.id); if (!r) return;
      if (r.id === b.num) { tr.classList.add('achado-exato'); return; }
      const vistos = new Map(); pintarTrechos(tr, termos.map(limpo).filter(p => p.length > 1), vistos);
      itens.push([tr, r, vistos]);
    });
    // primeiro mede todas as linhas, depois escreve: intercalar as duas coisas deixaria a digitação lenta
    itens.forEach(it => { const vistos = it[2];
      it[3] = termos.filter(p => { const l = limpo(p); if (l.length < 2) return false;
        const ms = [vistos.get(l), ...(vistos.extras || []).filter(x => x[0] === l).map(x => x[1])].filter(Boolean); return !vistos.has(l) || (ms.length > 0 && ms.every(cortado)); });
    });
    itens.forEach(([tr, r, , faltam]) => {
      if (!faltam.length) return;
      const lugares = [...campos.filter(c => !['empresa', 'select', 'bool'].includes(c.tipo)).flatMap(c => [[c.label, mostrar(c, r[c.id])], [c.label, r[c.id]]]),
        ...campos.filter(c => ['empresa', 'select'].includes(c.tipo)).map(c => [c.label, mostrar(c, r[c.id])]), ...(cfg.lugaresBusca?.(r, extra) || [])];
      const achou = new Map();
      faltam.forEach(p => { const l = limpo(p);
        const x = lugares.find(([, v]) => { const t = semAcento(v); return l !== p ? chavesDocumento(t).includes(p) : t.includes(p); });
        if (!x) return;
        const cv = colunas.find(c => c.tipo === 'moeda' && c.label === x[0]);   // digitou 27500 e a lista mostra 27.500,00: pinta o valor
        const tdv = cv && tr.querySelector(`td[data-col="${cv.id}"]`);
        if (tdv) { tdv.classList.add('achado'); return; }
        const v = String(x[1]).replace(/\s+/g, ' '), i = Math.max(0, semAcento(v).indexOf(l));
        achou.set(x[0], `${i > 22 ? '…' : ''}${v.slice(Math.max(0, i - 22), i + l.length + 22)}${v.length > i + l.length + 22 ? '…' : ''}`); });
      if (!achou.size) return;
      const s = document.createElement('small'); s.className = 'sub2 onde-achou';
      s.innerHTML = 'Achado em ' + [...achou].map(([k, v]) => `${esc(k)}: ${esc(v)}`).join(' · ');
      pintarTrechos(s, faltam.map(limpo));
      (tr.querySelector(`td[data-col="${cfg.colunaAchado || colunas[0].id}"]`) || tr.cells[1]).append(s);
    });
  }
  function filtrar(ignorarPend, ignorarExtra) {
    const de = $('#fDe').value, ate = $('#fAte').value, pc = $('#fPerCampo').value, rev = cfg.revisao ? $('#fRev').value : '';
    const b = lerBusca(), termos = b.termos;
    // valores dos filtros lidos uma vez (antes era uma consulta à tela por linha)
    const extras = (cfg.filtrosExtras || []).filter(f => f.id !== ignorarExtra)
      .map(f => [f, cont.querySelector(`[data-filtro-extra="${f.id}"]`).value]).filter(([, v]) => v);
    const porCampo = filtrosCampo.map(c => [c, cont.querySelector(`[data-filtro="${c.id}"]`).value]).filter(([, v]) => v);
    // com texto na busca, procura em todas as abas (a aba só vale sem busca)
    return linhas.filter(r => {
      if (cfg.abas && aba !== '' && !termos.length && !naAba(r, aba)) return false;
      if (cfg.porEmpresa && ctx.empresa && r.empresa_id !== ctx.empresa) return false;
      for (const [f, v] of extras) if (!f.teste(r, v, extra)) return false;
      for (const [c, v] of porCampo) {
        if (v === '__vazio' ? (r[c.id] !== null && r[c.id] !== '') : String(r[c.id]) !== v) return false;
      }
      if (rev && statusRev(r).cls !== rev) return false;
      const dv = r[pc];
      if ((de || ate) && !dv) return false;
      if (de && String(dv).slice(0, 10) < de) return false;
      if (ate && String(dv).slice(0, 10) > ate) return false;
      if (termos.length && !bateBusca(r, b)) return false;
      if (!ignorarPend && pendAtual && !r._pend.includes(pendAtual)) return false;
      return true;
    });
  }

  function desenhar() {
    if (cfg.abas) {
      const bq = $('#fBusca').value.trim(), tq = bq ? (cfg.chavesBusca ? buscaComChaves(bq) : semAcento(bq)).split(/\s+/).filter(Boolean) : [];
      const base = linhas.filter(r => (!cfg.porEmpresa || !ctx.empresa || r.empresa_id === ctx.empresa) && (!tq.length || tq.every(x => textoBusca(r).includes(x))));
      // buscando: os números mostram quantos resultados há em cada aba e nenhuma aba fica marcada
      $('#cAbas').innerHTML = cfg.abas.opcoes.map(o => `<button class="aba${!tq.length && String(o.v) === aba ? ' ativa' : ''}" data-v="${esc(o.v)}">${esc(o.n)}<span class="n">${base.filter(r => o.v === '' || naAba(r, String(o.v))).length}</span></button>`).join('')
        + (tq.length ? '<span class="sub" style="align-self:center;margin-left:6px">🔎 buscando em todas as abas</span>' : '');
      cont.querySelectorAll('#cAbas .aba').forEach(b => b.onclick = () => { aba = b.dataset.v; selecionados.clear(); if (tq.length) { $('#fBusca').value = ''; } desenhar(); });
    }
    const base = filtrar(true);
    $('#cPend').innerHTML = desenharPendencias(PEND.map(p => ({ ...p, n: base.filter(r => r._pend.includes(p.id)).length })), pendAtual);
    cont.querySelectorAll('.pend').forEach(b => b.onclick = () => { pendAtual = pendAtual === b.dataset.p ? '' : b.dataset.p; desenhar(); });

    const b = lerBusca();
    if (cfg.buscaNumero) recolherFiltros(b.termos.length > 0);
    visiveis = filtrar(false);
    contarFiltros(cont);
    // Ordenação (ui.js): valor/número em ordem numérica, fornecedor/empresa/lista pelo nome que aparece, vazios no fim
    const k = ordem.campo, cru = !!cfg.ordenarPor?.[k], ck = C[k];
    const rots = ck && ['select', 'empresa'].includes(ck.tipo) ? new Map(opcoes(ck).map(o => [String(o.v), o.n])) : null;
    const chaveOrdem = (c, v) => {
      if (!c || v === null || v === undefined || v === '') return null;
      if (['moeda', 'numero', 'horas'].includes(c.tipo)) return Number(v);
      if (c.tipo === 'bool') return v ? 1 : 0;
      return semAcento(rots ? rots.get(String(v)) ?? v : v);
    };
    const setaOrd = id => ordem.campo === id ? (ordem.asc ? ' ord-asc' : ' ord-desc') : '';
    const chave = r => k === '_rev' ? ({ alerta: 0, neutro: 1, ok: 2 }[statusRev(r).cls]) : cru ? cfg.ordenarPor[k](r) : chaveOrdem(ck, r[k]);
    const ch = new Map(visiveis.map(r => [r, chave(r)]));   // chave calculada uma vez por linha, não a cada comparação
    visiveis.sort((a, b) => compararOrdem(ch.get(a), ch.get(b), ordem.asc, cru));
    if (b.num !== null) { const i = visiveis.findIndex(r => r.id === b.num); if (i > 0) visiveis.unshift(...visiveis.splice(i, 1)); }   // número exato primeiro
    let mostrados = visiveis, temFilhos = new Set();
    if (cfg.arvore) {
      linhas.forEach(r => { const p = cfg.arvore.pai(cfg.arvore.chave(r)); if (p) temFilhos.add(p); });
      if (!fechados) fechados = new Set([...temFilhos]);            // primeira vez: tudo recolhido nos grupos principais
      const filtrando = $('#fBusca').value || pendAtual || $('#cFiltBtn').classList.contains('com-filtro');
      if (!filtrando) mostrados = visiveis.filter(r => !ancestrais(cfg.arvore.chave(r)).some(a => fechados.has(a)));
    }

    $('#cHead').innerHTML = (podeEditar ? '<th style="width:28px" class="nao-imprimir"><input type="checkbox" id="cTodos"></th>' : '') +
      colunas.map(c => `<th class="ord${setaOrd(c.id)}" data-ord="${c.id}">${esc(c.label)}</th>`).join('') +
      listaExtras.map(x => `<th>${esc(x.label)}</th>`).join('') +
      (cfg.revisao ? `<th class="ord${setaOrd('_rev')}" data-ord="_rev">Revisão</th>` : '') + '<th>Pendências</th>';
    cont.querySelectorAll('th.ord').forEach(th => th.onclick = () => { ordem = { campo: th.dataset.ord, asc: ordem.campo === th.dataset.ord ? !ordem.asc : true }; desenhar(); });

    const LIM = 400, ncol = colunas.length + listaExtras.length + (cfg.revisao ? 1 : 0) + 1 + (podeEditar ? 1 : 0);
    const api = { semFiltro: id => filtrar(false, id), extra, ctx, selecionados, podeEditar, ncol, busca: b, ordem,
      selecionar: (ids, sim) => { ids.forEach(id => sim ? selecionados.add(id) : selecionados.delete(id)); desenhar(); },
      ordenar: (campo, asc) => { ordem = { campo, asc }; desenhar(); }, redesenhar: desenhar };
    // linhasHtml: a tela desenha o corpo da lista do jeito dela (grupos, linhas juntas); clique, seleção e busca continuam aqui
    $('#cLista').innerHTML = mostrados.length && cfg.linhasHtml ? cfg.linhasHtml(mostrados, api) : mostrados.length ? mostrados.slice(0, LIM).map(r => {
      const rv = statusRev(r);
      const pend = r._pend.filter(p => !p.startsWith('_')).map(p => { const d = PEND.find(x => x.id === p); return `<span class="tg ${d.cor}">${esc(d.nome)}</span>`; }).join('');
      return `<tr data-id="${r.id}" class="${cfg.apagado?.(r) ? 'apagado' : ''}" style="cursor:pointer">
        ${podeEditar ? `<td class="nao-imprimir"><input type="checkbox" class="sel" data-id="${r.id}" ${selecionados.has(r.id) ? 'checked' : ''}></td>` : ''}
        ${colunas.map((c, i) => `<td data-col="${c.id}" class="${i === 0 ? 'forte' : ''}${['moeda', 'numero'].includes(c.tipo) ? ' num' : ''}${['data', 'moeda', 'empresa', 'mes'].includes(c.tipo) ? ' nw' : ''}">${i === 0 && cfg.arvore ? seta(r) : ''}${celula(c, r)}${i === 0 && cfg.subtituloLinha && cfg.subtituloLinha(r, extra) ? `<small class="sub2">${esc(cfg.subtituloLinha(r, extra))}</small>` : ''}</td>`).join('')}
        ${listaExtras.map(x => `<td>${x.html ? x.html(r, extra) : esc(x.texto(r, extra))}</td>`).join('')}
        ${rv ? `<td class="rev"><span class="tg ${rv.cls}">${rv.t}</span>${rv.cls === 'ok' ? `<small>${dataBR(r.revisado_em)} · ${esc(nomes[r.revisado_por] || '')}</small>` : rv.cls === 'alerta' ? `<small>alterado ${dataBR(r.atualizado_em)} · ${esc(nomes[r.atualizado_por] || '')}</small>` : ''}</td>` : ''}
        <td>${pend}</td></tr>`;
    }).join('') : `<tr><td colspan="${ncol}" class="vazio">Nenhum registro com esses filtros.</td></tr>`;
    if (cfg.buscaNumero) { marcarBusca(b); avisarForaDaLista(b); }
    if (cfg.totais && !cfg.linhasHtml) {
      const tot = c => visiveis.reduce((s, r) => s + Number(cfg.valorTotal ? cfg.valorTotal(r, c.id) : r[c.id] || 0), 0);
      $('#cTotais').innerHTML = visiveis.length ? `<tr>${podeEditar ? '<td class="nao-imprimir"></td>' : ''}${colunas.map((c, i) => `<td class="${cfg.totais.includes(c.id) ? 'num' : ''}">${i === 0 ? 'Total' : cfg.totais.includes(c.id) ? esc(mostrar(c, tot(c))) : ''}</td>`).join('')}<td colspan="${listaExtras.length + (cfg.revisao ? 1 : 0) + 1}"></td></tr>` : '';
    }
    $('#cCont').textContent = `${visiveis.length} ${visiveis.length === 1 ? cfg.singular : (cfg.plural || cfg.singular + 's')}`;
    $('#cContCab').textContent = `${visiveis.length.toLocaleString('pt-BR')} ${visiveis.length === 1 ? cfg.singular : (cfg.plural || cfg.singular + 's')}${cfg.subtitulo ? ' · ' : ''}`;
    if (cfg.resumo) { let el = $('#cResumo'); if (!el) { $('#cCont').insertAdjacentHTML('afterend', '<span class="resumo" id="cResumo"></span>'); el = $('#cResumo'); } el.innerHTML = cfg.resumo(visiveis, extra); }
    if (cfg.arvore) $('#cCont').textContent += mostrados.length < visiveis.length ? ` · ${mostrados.length} à vista (grupos recolhidos)` : '';
    $('#cRodape').textContent = mostrados.length > LIM && !cfg.linhasHtml ? `Mostrando os ${LIM} primeiros. Use os filtros para refinar (o Exportar Excel leva todos).` : '';
    cont.querySelectorAll('#cLista .seta').forEach(b => b.onclick = e => {
      e.stopPropagation(); const k = b.dataset.k;
      fechados.has(k) ? fechados.delete(k) : fechados.add(k); gravarArvore(); desenhar();
    });
    cont.querySelectorAll('#cLista tr[data-id]').forEach(tr => tr.onclick = e => {
      if (e.target.classList.contains('sel') || (cfg.linhasHtml && e.target.closest('button, a, label'))) return;
      abrir(linhas.find(r => r.id === +tr.dataset.id));
    });
    if (podeEditar) {
      $('#cTodos').checked = visiveis.length > 0 && visiveis.every(r => selecionados.has(r.id));
      $('#cTodos').onchange = e => { visiveis.forEach(r => e.target.checked ? selecionados.add(r.id) : selecionados.delete(r.id)); desenhar(); };
      cont.querySelectorAll('#cLista .sel').forEach(c => c.onchange = () => { c.checked ? selecionados.add(+c.dataset.id) : selecionados.delete(+c.dataset.id); desenharLote(); });
    }
    desenharLote();
    cfg.depoisDesenhar?.(visiveis, api);
  }

  function seta(r) {
    const k = cfg.arvore.chave(r);
    if (!temFilhosGlobal().has(k)) return '<span class="seta vazia"></span>';
    return `<button type="button" class="seta" data-k="${esc(k)}" title="${fechados?.has(k) ? 'Abrir' : 'Recolher'}">${fechados?.has(k) ? '▸' : '▾'}</button>`;
  }
  function temFilhosGlobal() { const s = new Set(); linhas.forEach(r => { const p = cfg.arvore.pai(cfg.arvore.chave(r)); if (p) s.add(p); }); return s; }
  if (cfg.arvore) {
    $('.barra-lista').insertAdjacentHTML('beforeend', '<span class="arv-acoes nao-imprimir"><button type="button" class="btn discreto fino" id="cAbrirTudo">Abrir tudo</button><button type="button" class="btn discreto fino" id="cFecharTudo">Recolher tudo</button></span>');
    $('#cAbrirTudo').onclick = () => { fechados = new Set(); gravarArvore(); desenhar(); };
    $('#cFecharTudo').onclick = () => { fechados = temFilhosGlobal(); gravarArvore(); desenhar(); };
  }

  function desenharLote() {
    const el = $('#cLote');
    el.hidden = !(podeEditar && selecionados.size);
    if (el.hidden) return;
    // soma das linhas selecionadas (as mesmas colunas do total da lista)
    const selL = linhas.filter(r => selecionados.has(r.id));
    const somaSel = (cfg.totais || []).map(id => { const c = campos.find(x => x.id === id); if (!c) return '';
      const v = selL.reduce((s, r) => s + Number(cfg.valorTotal ? cfg.valorTotal(r, id) : r[id] || 0), 0);
      return `<span class="soma-sel-item">${esc(String(c.label).replace(/\s*\(R\$\)\s*$/, ''))} <b>${esc(mostrar(c, v))}</b></span>`; }).filter(Boolean).join('');
    el.innerHTML = `<span>${selecionados.size} selecionado(s)</span>${somaSel ? `<span class="soma-sel" title="Soma dos itens selecionados">${somaSel}</span>` : ''}
      ${cfg.revisao ? '<button class="btn primario" id="lRev">Marcar como revisados</button>' : ''}
      ${(cfg.acoesLote || []).map((a, i) => (!podeTotal && INATIVA.test(a.nome)) || (a.serve && !a.serve(selL)) ? '' : `<button class="btn" data-lote="${i}">${esc(a.nome)}</button>`).join('')}
      <button class="btn discreto" id="lLimpa">Limpar</button>`;
    if (cfg.revisao) el.querySelector('#lRev').onclick = async () => {
      const sel = linhas.filter(r => selecionados.has(r.id));
      const ok = sel.filter(r => !PEND.some(p => p.bloqueia && r._pend.includes(p.id))).map(r => r.id);
      const fora = sel.length - ok.length;
      if (!ok.length) return aviso('Nenhum pode ser revisado: todos têm pendência que precisa ser resolvida antes.', true);
      if (fora && !confirm(`${ok.length} serão marcados como revisados.\n${fora} ficam de fora por ainda terem pendência. Continuar?`)) return;
      const { error } = await db.rpc('marcar_revisado', { p_tabela: cfg.tabela, p_ids: ok });
      if (error) return aviso('Não salvou: ' + error.message, true);
      aviso(`${ok.length} revisado(s)` + (fora ? ` · ${fora} com pendência ficaram de fora` : '')); selecionados.clear(); carregar();
    };
    (cfg.acoesLote || []).forEach((a, i) => { const bt = el.querySelector(`[data-lote="${i}"]`); if (bt) bt.onclick = async () => {   // serve: a ação só aparece para as linhas em que funciona
      if (a.executar) {   // ação com janela própria: recebe as linhas e uma função para recarregar
        const sel = linhas.filter(r => selecionados.has(r.id));
        return a.executar(sel, () => { selecionados.clear(); carregar(); }, ctx);
      }
      if (!confirm(`${a.nome}: ${selecionados.size} registro(s)?`)) return;
      const { error } = await db.from(cfg.tabela).update(a.dados).in('id', [...selecionados]);
      if (error) return aviso('Não salvou: ' + error.message, true);
      aviso('Atualizado'); selecionados.clear(); carregar();
    }; });
    el.querySelector('#lLimpa').onclick = () => { selecionados.clear(); desenhar(); };
  }

  /* ---------- Formulário ---------- */
  function entrada(c, v, ro) {
    const id = `f_${c.id}`, dis = ro || c.somenteLeitura ? 'disabled' : '';
    const val = v === null || v === undefined ? '' : v;
    switch (c.tipo) {
      case 'select': case 'empresa': {
        const ops = opcoes(c);
        const vazio = !ops.length && cadastroDoCampo(c) ? `<option value="">— nenhum ${esc(cadastroDoCampo(c).nome)} cadastrado: use "+ cadastrar" —</option>` : '';
        return `<select id="${id}" ${dis}${/categoria_financeira_id$/.test(c.id) ? ' data-categoria' : ''}>${vazio || (c.obrig && ops.length && val !== '' ? '' : `<option value="">${c.obrig ? '— escolha —' : '—'}</option>`)}${ops.map(o => `<option value="${esc(o.v)}"${String(o.v) === String(val) ? ' selected' : ''}>${esc(o.n)}</option>`).join('')}</select>`;
      }
      case 'uf': return `<select id="${id}" ${dis}><option value="">—</option>${UFS.map(u => `<option${u === val ? ' selected' : ''}>${u}</option>`).join('')}</select>`;
      case 'textarea': return `<textarea id="${id}" rows="2" ${dis}>${esc(val)}</textarea>`;
      case 'bool': return `<label class="chk"><input type="checkbox" id="${id}" ${val ? 'checked' : ''} ${dis}> ${esc(c.textoBool || 'Sim')}</label>`;
      case 'data': return `<input type="date" id="${id}" value="${esc(String(val).slice(0, 10))}" ${dis}>`;
      case 'mes': return `<input type="month" id="${id}" value="${esc(String(val).slice(0, 7))}" ${dis}>`;
      case 'horas': return `<input id="${id}" inputmode="numeric" placeholder="h:mm" value="${esc(fmtHoras(val))}" ${dis}>`;
      case 'numero': case 'moeda': return `<input id="${id}" inputmode="decimal"${c.tipo === 'moeda' ? ' data-moeda' : ''} value="${val === '' ? '' : esc(c.tipo === 'moeda' ? Number(val).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(val).replace('.', ','))}" ${dis}>`;
      case 'cpf': case 'cnpj': case 'cpfcnpj': return `<input id="${id}" inputmode="numeric" value="${esc(fmtDoc(val))}" ${dis}>`;
      case 'cep': return `<input id="${id}" inputmode="numeric" value="${esc(fmtCEP(val))}" placeholder="00000-000" ${dis}>`;
      default: return `<input id="${id}" type="${c.tipo === 'email' ? 'email' : c.tipo === 'tel' ? 'tel' : 'text'}" value="${esc(val)}" ${c.lista_sugestoes ? `list="dl_${c.id}"` : ''} placeholder="${esc(c.placeholder || '')}" ${dis}>`;
    }
  }

  function abrir(r) {
    const novo = !r;
    r = r || Object.fromEntries(campos.filter(c => c.padrao !== undefined).map(c => [c.id, typeof c.padrao === 'function' ? c.padrao(ctx) : c.padrao]));
    const ro = novo ? !podeCriar : !podeAlterar, podeGravar = !ro;
    let html = '', secao = null, aberto = false;
    for (const c of campos) {
      if (c.oculto?.(r)) continue;
      if (c.secao && c.secao !== secao) {
        html += `${aberto ? '</div>' : ''}<div class="secao${aberto ? '' : ' primeira'}">${esc(c.secao)}</div><div class="grade-campos">`;
        secao = c.secao; aberto = true;
      } else if (!aberto) { html += '<div class="grade-campos">'; aberto = true; }
      html += `<div class="campo l${c.col || 1}" data-campo="${c.id}"><label for="f_${c.id}">${esc(c.label)}${c.obrig ? ' <span class="obrig">*</span>' : ''}${c.ajuda ? ` <span class="dica" title="${esc(c.ajuda)}" tabindex="0">?</span>` : ''}${ro ? '' : linkCadastro(cadastroDoCampo(c), ctx, c.id)}</label>${entrada(c, r[c.id], ro || (c.id === 'situacao' && !podeTotal && !novo))}</div>`;
    }
    html += '</div>';
    const dls = campos.filter(c => c.lista_sugestoes).map(c => `<datalist id="dl_${c.id}">${[...new Set([...(c.lista_sugestoes || []), ...linhas.map(x => x[c.id]).filter(Boolean)])].sort().map(v => `<option value="${esc(v)}">`).join('')}</datalist>`).join('');
    const hist = novo ? '' : `<div class="secao">Histórico</div><div class="info">
      <div>Criado: <b>${dataHoraBR(r.criado_em)}</b>${r.criado_por ? ' · ' + esc(nomes[r.criado_por] || '') : ''}</div>
      <div>Última alteração: <b>${dataHoraBR(r.atualizado_em)}</b>${r.atualizado_por ? ' · ' + esc(nomes[r.atualizado_por] || '') : ''}</div>
      ${cfg.revisao ? `<div>Revisão: <b>${r.revisado_em ? dataHoraBR(r.revisado_em) + ' · ' + esc(nomes[r.revisado_por] || '') : 'não revisado'}</b>${statusRev(r).cls === 'alerta' ? ' <span class="tg alerta">alterado depois</span>' : ''}</div>` : ''}
      ${ctx.pode('auditoria') ? `<div><a href="${RAIZ}pages/config/auditoria.html?busca=${encodeURIComponent(cfg.chaveHistorico ? cfg.chaveHistorico(r) : (r.nome || r.codigo || r.id))}" style="color:var(--destaque)">Ver histórico completo →</a></div>` : ''}
    </div>`;
    const m = abrirModal(`<h2>${novo ? esc(cfg.textoNovo ? cfg.textoNovo.replace('+ ', '') : 'Novo ' + cfg.singular) : esc(cfg.tituloRegistro ? cfg.tituloRegistro(r) : r.nome || r.codigo)}</h2>
      <div id="cAviso"></div>${html}${dls}
      ${cfg.secaoExtra && !novo ? cfg.secaoExtra(r, extra) : ''}${hist}
      <div class="acoes" style="margin-top:18px"><button class="btn" id="mFechar">${podeGravar ? 'Cancelar' : 'Fechar'}</button>
      ${podeGravar ? `<button class="btn" id="mSalvar">Salvar</button>${cfg.revisao ? '<button class="btn primario" id="mRevisar">Salvar e marcar revisado</button>' : ''}` : ''}</div>`);
    m.querySelector('.modal').classList.add('form');
    formAberto = { id: novo ? null : r.id, m, assinatura: novo ? null : assinatura(r) };
    const q = s => m.querySelector(s);
    q('#mFechar').onclick = () => m.remove();
    // só leitura: a tela pode pedir para montar o resto mesmo assim (itens, botões de ação como PDF e entrada da NF)
    if (!podeGravar) { if (cfg.aoAbrirSemEdicao) { try { cfg.aoAbrir?.(m, r, ctx); } catch (e) { console.error(e); } } cfg.depoisAbrir?.(m, r, ctx, false); return; }

    // Cadastro rápido (cfg.rapido = ids dos campos): o formulário novo abre só com o essencial
    if (novo && cfg.rapido) {
      const md = q('.modal'), vis = new Set([...cfg.rapido, ...campos.filter(c => c.obrig && c.padrao === undefined).map(c => c.id)]);
      md.querySelectorAll('.campo[data-campo]').forEach(el => { if (!vis.has(el.dataset.campo)) el.classList.add('so-completo'); });
      md.classList.add('rapido');
      q('#cAviso').insertAdjacentHTML('afterend', `<p class="sub" style="margin:0 0 8px">Cadastro rápido: só o nome é obrigatório. Os outros dados podem ser completados depois. <a href="#" id="mCompleto" class="link-cad">Mostrar todos os campos</a></p>`);
      q('#mCompleto').onclick = e => { e.preventDefault(); md.classList.remove('rapido'); e.target.parentElement.remove(); };
    }

    // "+ só o nome": grava o registro ligado com o nome e já o escolhe no campo
    m.querySelectorAll('[data-rapido-cad]').forEach(a => a.onclick = e => {
      e.preventDefault();
      const c = C[a.dataset.rapidoCad], cad = cadastroDoCampo(c), campo = a.closest('.campo');
      if (campo.querySelector('.rapido-cad')) return campo.querySelector('.rapido-cad input').focus();
      campo.insertAdjacentHTML('beforeend', `<div class="rapido-cad" style="display:flex;gap:6px;margin-top:6px"><input placeholder="Nome do ${esc(cad.nome)}" style="flex:1"><button class="btn" type="button">Cadastrar</button></div>`);
      const box = campo.querySelector('.rapido-cad'), inp = box.querySelector('input'), bt = box.querySelector('button');
      inp.focus();
      const gravar = async () => {
        const nome = inp.value.trim().replace(/\s+/g, ' ');
        if (!nome) return aviso(`Informe o nome do ${cad.nome}`, true);
        bt.disabled = true;
        try {
          const { data: ja } = await db.from(cad.rapido.tabela).select('id').ilike(cad.rapido.campo, nome.replace(/[%_\\]/g, '\\$&')).limit(1);
          let id = ja?.[0]?.id;
          if (!id) {
            const { data, error } = await db.from(cad.rapido.tabela).insert({ [cad.rapido.campo]: nome }).select('id').single();
            if (error) throw error; id = data.id;
          }
          await recarregarListasDoFormulario(true);
          const sel = q('#f_' + c.id); sel.value = String(id); sel.dispatchEvent(new Event('change', { bubbles: true }));
          box.remove(); aviso(ja?.[0] ? `Já existia ${cad.nome} com esse nome: escolhido` : `${cad.nome[0].toUpperCase() + cad.nome.slice(1)} cadastrado`);
        } catch (er) { bt.disabled = false; aviso('Não cadastrou: ' + (er.message || er), true); }
      };
      bt.onclick = gravar;
      inp.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); gravar(); } if (ev.key === 'Escape') box.remove(); };
    });

    // CEP → endereço (ViaCEP)
    campos.filter(c => c.tipo === 'cep').forEach(c => q(`#f_${c.id}`).addEventListener('blur', async e => {
      const d = soDigitos(e.target.value); e.target.value = fmtCEP(d);
      if (d.length !== 8) return;
      try {
        const j = await (await fetch(`https://viacep.com.br/ws/${d}/json/`)).json();
        if (j.erro) return aviso('CEP não encontrado', true);
        const set = (id, v) => { const el = q(`#f_${id}`); if (el && v && !el.value) el.value = v; };
        set('endereco', j.logradouro); set('bairro', j.bairro); set('cidade', j.localidade); set('uf', j.uf);
        q('#f_numero')?.focus();
      } catch { /* sem internet: segue manual */ }
    }));
    campos.filter(c => ['cpf', 'cnpj', 'cpfcnpj'].includes(c.tipo)).forEach(c => q(`#f_${c.id}`).addEventListener('blur', e => {
      e.target.value = fmtDoc(soDigitos(e.target.value));
      const d = soDigitos(e.target.value), ok = !d || (d.length === 11 ? cpfValido(d) : d.length === 14 ? cnpjValido(d) : false);
      e.target.style.borderColor = ok ? '' : 'var(--erro)';
    }));
    cfg.aoAbrir?.(m, r, ctx);
    ligarOutroCadastro(cfg, m, novo ? null : r, ctx);
    cfg.depoisAbrir?.(m, r, ctx, true);

    const salvar = async revisar => {
      const dados = {};
      for (const c of campos) {
        if (c.somenteLeitura || c.oculto?.(r)) continue;
        const el = q(`#f_${c.id}`); if (!el) continue;
        let v = c.tipo === 'bool' ? el.checked : el.value.trim();
        if (['cpf', 'cnpj', 'cpfcnpj', 'cep'].includes(c.tipo)) v = soDigitos(v);
        if (['numero', 'moeda'].includes(c.tipo)) v = lerNumero(v);
        if (c.tipo === 'empresa' && v) v = Number(v);
        if (c.tipo === 'mes' && v) v += '-01';                 // competência: sempre o dia 1º
        if (c.tipo === 'horas') v = lerHorasTexto(v);
        if (c.maiusculo && typeof v === 'string') v = v.toUpperCase();
        if (v === '') v = null;
        dados[c.id] = v;
      }
      for (const c of campos) {
        if (!(c.id in dados)) continue;
        const v = dados[c.id];
        if (c.obrig && (v === null || v === undefined)) return aviso(`Informe: ${c.label}`, true);
        if (['numero', 'moeda', 'horas'].includes(c.tipo) && v !== null && isNaN(v)) return aviso(`Número inválido em: ${c.label}`, true);
        if (c.tipo === 'cpf' && v && !cpfValido(v)) return aviso(`CPF inválido em: ${c.label}`, true);
        if (c.tipo === 'cnpj' && v && !cnpjValido(v)) return aviso(`CNPJ inválido em: ${c.label}`, true);
        if (c.tipo === 'cpfcnpj' && v && !(v.length === 11 ? cpfValido(v) : cnpjValido(v))) return aviso(`CPF/CNPJ inválido em: ${c.label}`, true);
        if (c.tipo === 'email' && v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return aviso(`E-mail inválido em: ${c.label}`, true);
      }
      cfg.antesSalvar?.(dados, r, ctx);
      const erro = cfg.validar?.(dados, r, ctx);
      if (erro) return aviso(erro, true);
      if (revisar) {
        const tmp = { ...r, ...dados }; tmp._pend = [];
        const bloq = PEND.filter(p => p.bloqueia && p.teste(tmp, extra, ctx));
        if (bloq.length) return aviso('Para marcar como revisado, resolva: ' + bloq.map(p => p.nome).join(', '), true);
      }
      m.querySelectorAll('.acoes .btn').forEach(b => b.disabled = true);
      if (formAberto?.m === m) formAberto.salvando = true;   // o aviso da própria gravação não é "outra pessoa mexeu"
      try {
        let id = r.id;
        if (cfg.salvar) {          // gravação própria da tela (ex.: título + rateio numa transação)
          id = await cfg.salvar(dados, r, m, novo);
        } else if (novo) {
          const { data, error } = await db.from(cfg.tabela).insert(dados).select('id').single();
          if (error) throw error; id = data.id;
        } else {
          const { error } = await db.from(cfg.tabela).update(dados).eq('id', id);
          if (error) throw error;
        }
        if (cfg.depoisSalvar) await cfg.depoisSalvar(id, dados, r, m);
        if (novo) await outroCadastroAoSalvar(cfg, m, dados);
        if (revisar) { const { error } = await db.rpc('marcar_revisado', { p_tabela: cfg.tabela, p_ids: [id] }); if (error) throw error; }
        m.remove(); aviso(revisar ? 'Salvo e revisado' : 'Salvo');
        await atualizarUm(id); carregar();   // mostra a linha na hora; o resto (pagamentos, rateio...) atualiza em segundo plano
      } catch (e) {
        if (formAberto?.m === m) formAberto.salvando = false;
        m.querySelectorAll('.acoes .btn').forEach(b => b.disabled = false);
        aviso(e.code === '23505' ? (cfg.msgDuplicado || 'Já existe um registro com esse documento/código') : 'Não salvou: ' + (e.message || e), true);
      }
    };
    q('#mSalvar').onclick = () => salvar(false);
    if (cfg.revisao) q('#mRevisar').onclick = () => salvar(true);
  }

  /* ---------- Tempo real ----------
     Alguém criou, alterou ou excluiu (nesta ou em outra tela, por qualquer usuário ou integração):
     poucos registros da própria tabela → busca só esses; muitos, ou outra tabela ligada → recarrega.
     Filtros, aba, ordenação, busca, seleção e rolagem continuam como estão. */
  const assinatura = r => r.atualizado_em ?? JSON.stringify(campos.map(c => r[c.id] ?? null));
  ouvirMudancas(null, async ev => {
    const p = ev.porTabela[cfg.tabela];
    if (ev.tudo || p?.todos || (p && p.ids.size > 50)) await carregar();
    else {
      try {
        if (p) {
          const { data, error } = await db.from(cfg.tabela).select('*').in('id', [...p.ids]);
          if (error) throw error;
          const novos = new Map(data.map(x => [String(x.id), x]));
          linhas = linhas.filter(x => !p.ids.has(String(x.id)) || novos.has(String(x.id))).map(x => novos.get(String(x.id)) || x);
          const tem = new Set(linhas.map(x => String(x.id)));
          novos.forEach((x, k) => { if (!tem.has(k)) linhas.push(x); });
          p.ids.forEach(k => { if (!novos.has(k)) selecionados.delete(+k); });   // excluído: sai da seleção
        }
        await processar(); ultimaCarga = Date.now();
      } catch { await carregar(); }
    }
    if (Object.keys(ev.porTabela).some(t => t !== cfg.tabela) || ev.tudo) refazerSelects();   // ex.: fornecedor novo aparece no formulário aberto
    conferirFormulario();
  });
  // Formulário aberto e outra pessoa mexeu no mesmo registro: avisa (não apaga o que está sendo digitado)
  function conferirFormulario() {
    const f = formAberto;
    if (!f || !document.body.contains(f.m)) { formAberto = null; return; }
    if (f.id == null || f.salvando) return;
    const atual = linhas.find(x => String(x.id) === String(f.id));
    if (atual && assinatura(atual) === f.assinatura) return;
    if (!atual) { tempoReal.avisarFormulario('Este registro foi excluído (ou saiu do seu acesso) enquanto o formulário estava aberto. Não dá mais para salvar: feche e confira a lista.'); return; }
    const quem = atual.atualizado_por ? (atual.atualizado_por === tempoReal.eu() ? 'você, em outra tela' : nomes[atual.atualizado_por] || 'outra pessoa') : 'outra pessoa';
    const quando = atual.atualizado_em ? ' às ' + new Date(atual.atualizado_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
    const el = tempoReal.avisarFormulario(`Este registro foi alterado por <b>${esc(quem)}</b>${quando} enquanto estava aberto aqui. Se salvar agora, o que está neste formulário substitui a alteração.`,
      '<button type="button" class="btn fino" data-tr-ver>Ver a versão atual</button><span class="sub">(descarta o que foi digitado aqui)</span>');
    el?.querySelector('[data-tr-ver]')?.addEventListener('click', () => { f.m.remove(); formAberto = null; abrir(atual); });
  }

  cfg.recarregar = carregar;
  cfg.abrirRegistro = abrir;
  await carregar();
  // Filtros vindos no endereço (ex.: atalhos da página inicial):
  // ?aba=v  ?pend=id  ?f_<campo ou filtro extra>=v  ?per=campo&de=AAAA-MM-DD&ate=AAAA-MM-DD  ?busca=texto
  { const qs = new URLSearchParams(location.search); let mudou = false;
    if (cfg.abas && qs.has('aba')) { aba = qs.get('aba'); mudou = true; }
    if (qs.has('pend')) { pendAtual = qs.get('pend'); mudou = true; }
    for (const [k, v] of qs) {
      if (!k.startsWith('f_')) continue;
      const el = cont.querySelector(`[data-filtro="${k.slice(2)}"], [data-filtro-extra="${k.slice(2)}"]`);
      if (el) { el.value = v; mudou = true; }
    }
    if (qs.has('per') && [...$('#fPerCampo').options].some(o => o.value === qs.get('per'))) { $('#fPerCampo').value = qs.get('per'); mudou = true; }
    if (qs.has('de')) { $('#fDe').value = qs.get('de'); mudou = true; }
    if (qs.has('ate')) { $('#fAte').value = qs.get('ate'); mudou = true; }
    if (qs.has('busca')) { $('#fBusca').value = qs.get('busca'); mudou = true; }
    if (mudou) { if (!cfg.linhasHtml && [...qs.keys()].some(k => k.startsWith('f_') || ['per', 'de', 'ate'].includes(k))) $('#cFilt').hidden = false; desenhar(); } }
  // Endereço com ?abrir=ID (vindo do fluxo de caixa, de outra tela…): abre o registro direto, mesmo fora da lista visível
  const abrirId = new URLSearchParams(location.search).get('abrir');
  if (abrirId) { const r = linhas.find(x => String(x.id) === abrirId); if (r) abrir(r); else aviso('Registro não encontrado nesta tela', true); }
  // ?novo=1 (vindo do "+ cadastrar" de outra tela): já abre o formulário de inclusão
  if (new URLSearchParams(location.search).get('novo') && podeCriar) abrir(null);
}
