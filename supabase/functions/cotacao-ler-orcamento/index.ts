// ERP NOX · cotacao-ler-orcamento — lê o orçamento que o fornecedor mandou (PDF, planilha ou print do WhatsApp),
// anexado na cotação OU na ordem de compra, e devolve o nº do orçamento, preço de cada item, IPI, frete, prazo, condição e validade.
// Na ordem de compra ({ pedido_anexo_id }): grava a leitura no anexo e preenche o nº do orçamento na OC (se vazio);
// a conferência de preço (OC × orçamento) aparece nas pendências do pedido (pc_pendencias).
// O resultado NÃO é gravado como preço: a tela preenche a coluna do fornecedor e o comprador confere antes de salvar.
// Chamado pela tela Cotações (usuário logado com permissão de criar cotação). Chave só no servidor:
// segredo ANTHROPIC_API_KEY (modelo em ANTHROPIC_MODELO).
//   { anexo_id } (cotação) ou { pedido_anexo_id } (ordem de compra) →
//   { ok, leitura: { numero_orcamento, itens: [{ item_id, valor_unitario, ipi_pct, observacao }], frete, prazo_entrega_dias,
//                     condicao_pagamento, forma_pagamento, validade, observacao } }
//   { montar: true, caminho, nome, mime, fornecedor_id? } (OC nova pelo orçamento: arquivo já enviado ao bucket "compras", em pedidos/…) →
//   { ok, montagem: { fornecedor_id, fornecedor_cnpj, fornecedor_nome, numero_orcamento, linhas: [{ produto_id, descricao, codigo_fornecedor,
//                     unidade, quantidade, valor_unitario, ipi_pct, observacao }], frete, prazo_entrega_dias, condicao_pagamento,
//                     forma_pagamento, validade, observacao } }   — nada é gravado: a tela preenche a OC e o comprador confere e salva.
import { createClient } from 'npm:@supabase/supabase-js@2';
import * as XLSX from 'npm:xlsx@0.18.5';
import { chaveServidor, chavePublica } from '../_shared/chaves.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const resp = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const REGRAS = `Você lê orçamentos que fornecedores mandaram para a NOX (indústria de peças automotivas em inox) — PDF, planilha ou print de conversa de WhatsApp — e extrai os dados para o comprador conferir. Regras:
- Relacione cada linha do orçamento a um item da LISTA DA COTAÇÃO (pelo código, descrição, medida, material). Use o item_id da lista. Se um item da lista não aparece no orçamento, não o inclua. Nunca invente preço.
- valor_unitario = preço por unidade NA UNIDADE DA COTAÇÃO, sem IPI. Se o fornecedor cotou em outra unidade (preço por metro e a cotação em barra, preço do cento, por kg…), converta e explique em "observacao". Se só houver o total da linha, divida pela quantidade cotada.
- ipi_pct = IPI em % quando informado. Se o preço já inclui o IPI e não dá para separar, deixe ipi_pct vazio e diga na observação do item.
- frete em R$ (0 se for CIF/frete grátis/entrega por conta do fornecedor; vazio se não informado; se for FOB/retirar, deixe vazio e diga em "observacao").
- prazo_entrega_dias em dias corridos (se vier em dias úteis, multiplique por 1,4 e arredonde; diga isso em "observacao").
- condicao_pagamento como texto curto (ex.: "28 DDL", "30/60/90", "À VISTA", "50% ENTRADA + 50% NA ENTREGA"); forma_pagamento (ex.: "BOLETO", "PIX", "CARTÃO") se informada.
- validade da proposta como data AAAA-MM-DD (se vier "válida por N dias", some à data do orçamento; se não houver data, deixe vazio).
- numero_orcamento = o número ou código do orçamento/proposta do fornecedor como aparece no documento (ex.: "ORÇ 4521", "PROPOSTA 112/2026", "PV 00981"). Não use CNPJ, telefone, CEP, número de pedido da NOX nem data. Se não houver, deixe vazio.
- Números com ponto decimal (1.234,56 vira 1234.56).
Responda chamando a ferramenta "registrar_orcamento".`;

const FERRAMENTA = {
  name: 'registrar_orcamento',
  description: 'Registra os dados lidos do orçamento do fornecedor para o comprador conferir.',
  input_schema: {
    type: 'object',
    properties: {
      itens: { type: 'array', items: { type: 'object', properties: {
        item_id: { type: 'integer' }, valor_unitario: { type: 'number' }, ipi_pct: { type: 'number' }, observacao: { type: 'string' } },
        required: ['item_id', 'valor_unitario'] } },
      numero_orcamento: { type: 'string', description: 'Número/código do orçamento ou proposta do fornecedor' },
      frete: { type: 'number' }, prazo_entrega_dias: { type: 'integer' },
      condicao_pagamento: { type: 'string' }, forma_pagamento: { type: 'string' },
      validade: { type: 'string', description: 'AAAA-MM-DD' },
      observacao: { type: 'string', description: 'O que o comprador precisa saber (conversões, itens não cotados, condições especiais).' }
    },
    required: ['itens']
  }
};

// base64 em blocos (arquivo grande estoura o String.fromCharCode de uma vez só)
function encodeBase64(b: Uint8Array) { let t = ''; for (let i = 0; i < b.length; i += 0x8000) t += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(t); }
const IMAGENS = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : null; };

// ---------- OC nova pelo orçamento: 1) lê as linhas do documento  2) relaciona cada linha a um produto do cadastro ----------
const REGRAS_MONTAR = `Você lê o orçamento ou pedido que um fornecedor mandou para a NOX (indústria de peças automotivas em inox) — PDF, planilha ou foto — e extrai TODAS as linhas de itens, para montar a ordem de compra. Regras:
- Uma entrada por linha de item, na ordem do documento. descricao = o texto do item como está no documento (com medidas, material, código do desenho/peça se houver). codigo_fornecedor = o código do item no documento do fornecedor, se houver.
- quantidade e unidade como estão no documento (UN, PC, KG, M, CENTO…). valor_unitario = preço por unidade, sem IPI. Se só houver o total da linha, divida pela quantidade. Nunca invente preço: sem preço, deixe vazio.
- ipi_pct em % quando informado (se o preço já inclui IPI e não dá para separar, deixe vazio e diga na observação do item).
- fornecedor_cnpj = CNPJ de quem EMITIU o orçamento (o fornecedor), nunca o da NOX (31.921.290/0001-30 ou 37.360.527/0001-37). fornecedor_nome = razão social ou nome dele.
- numero_orcamento = número/código do orçamento, proposta ou pedido do fornecedor (não use CNPJ, telefone, CEP nem data).
- frete em R$ (0 se CIF/grátis; vazio se não informado; FOB/retirar: vazio e diga em observacao). prazo_entrega_dias em dias corridos (dias úteis × 1,4).
- condicao_pagamento curta (ex.: "28 DDL", "30/60/90", "À VISTA"); forma_pagamento (BOLETO, PIX, CARTÃO…) se informada; validade AAAA-MM-DD.
- Números: 1.234,56 vira 1234.56.
Responda chamando a ferramenta "registrar_itens".`;
const FERRAMENTA_MONTAR = {
  name: 'registrar_itens',
  description: 'Registra as linhas e os dados do orçamento do fornecedor.',
  input_schema: { type: 'object', properties: {
    linhas: { type: 'array', items: { type: 'object', properties: {
      descricao: { type: 'string' }, codigo_fornecedor: { type: 'string' }, unidade: { type: 'string' },
      quantidade: { type: 'number' }, valor_unitario: { type: 'number' }, ipi_pct: { type: 'number' }, observacao: { type: 'string' } },
      required: ['descricao'] } },
    fornecedor_cnpj: { type: 'string' }, fornecedor_nome: { type: 'string' }, numero_orcamento: { type: 'string' },
    frete: { type: 'number' }, prazo_entrega_dias: { type: 'integer' }, condicao_pagamento: { type: 'string' },
    forma_pagamento: { type: 'string' }, validade: { type: 'string' }, observacao: { type: 'string' } },
    required: ['linhas'] }
};
const REGRAS_LIGAR = `Relacione cada linha do orçamento de um fornecedor a um produto do cadastro da NOX. Use SÓ os produto_id da lista de candidatos daquela linha.
- Só ligue quando for claramente a mesma peça: mesmo modelo de carro/aplicação, mesma medida, mesmo material e mesma função (base, caixa, suporte, orelha…). Código do desenho/peça igual (ex.: 2000350) decide.
- Linha de SERVIÇO (pintura, tratamento, frete) nunca é a peça: produto_id = null.
- Na dúvida, ou se nenhum candidato serve, produto_id = null (o comprador escolhe). Não force.
Responda chamando a ferramenta "ligar_produtos".`;
const FERRAMENTA_LIGAR = {
  name: 'ligar_produtos', description: 'Produto do cadastro de cada linha (ou null).',
  input_schema: { type: 'object', properties: { ligacoes: { type: 'array', items: { type: 'object', properties: {
    linha: { type: 'integer' }, produto_id: { type: ['integer', 'null'] } }, required: ['linha'] } } }, required: ['ligacoes'] }
};
const normal = (t: string) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
const palavras = (t: string) => new Set(normal(t).split(/[^A-Z0-9]+/).filter(w => w.length >= 2 && !['DE', 'DA', 'DO', 'COM', 'PARA', 'EM', 'CORTE', 'LASER', 'MM'].includes(w)));
const soDig = (t: unknown) => String(t || '').replace(/\D/g, '');

async function chamarIA(chave: string, regras: string, ferramenta: Record<string, unknown>, conteudo: unknown[], maxTokens = 8000) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': chave, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: Deno.env.get('ANTHROPIC_MODELO') || 'claude-sonnet-5-5', max_tokens: maxTokens, system: regras,
      tools: [ferramenta], tool_choice: { type: 'auto' }, messages: [{ role: 'user', content: conteudo }] })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`A leitura automática falhou (${r.status}): ${j?.error?.message ?? ''}`.trim());
  const uso = (j.content ?? []).find((c: { type: string; name?: string }) => c.type === 'tool_use' && c.name === ferramenta.name);
  if (!uso) throw new Error('Não consegui ler os itens deste arquivo');
  return uso.input ?? {};
}

// deno-lint-ignore no-explicit-any
async function montarPeloOrcamento(db: any, chave: string, bloco: Record<string, unknown>, fornecedorId: number | null) {
  const e = await chamarIA(chave, REGRAS_MONTAR, FERRAMENTA_MONTAR, [bloco, { type: 'text', text: 'Leia o documento acima e registre todas as linhas de itens e os dados do orçamento.' }]);
  const linhas = (Array.isArray(e.linhas) ? e.linhas : []).map((x: Record<string, unknown>) => ({
    descricao: String(x.descricao || '').trim().toUpperCase().slice(0, 300), codigo_fornecedor: String(x.codigo_fornecedor || '').trim().slice(0, 60) || null,
    unidade: String(x.unidade || '').trim().toUpperCase().slice(0, 10) || null, quantidade: num(x.quantidade), valor_unitario: num(x.valor_unitario),
    ipi_pct: num(x.ipi_pct), observacao: x.observacao ? String(x.observacao).slice(0, 300) : null, produto_id: null as number | null
  })).filter((x: { descricao: string }) => x.descricao);
  // fornecedor: o escolhido na tela; senão, pelo CNPJ do documento
  const cnpj = soDig(e.fornecedor_cnpj);
  let forn = fornecedorId;
  if (!forn && cnpj.length === 14 && !['31921290000130', '37360527000137'].includes(cnpj)) {
    const { data: fs } = await db.from('fornecedores').select('id, cnpj, situacao');
    const f = (fs ?? []).filter((x: { cnpj: string }) => soDig(x.cnpj) === cnpj).sort((a: { situacao: string }, b: { situacao: string }) => (a.situacao === 'ativo' ? 0 : 1) - (b.situacao === 'ativo' ? 0 : 1))[0];
    forn = f?.id ?? null;
  }
  // candidatos: produtos ligados ao fornecedor + os mais parecidos do cadastro todo (por palavras), por linha
  const prods: { id: number; codigo: string; descricao: string }[] = [];
  for (let i = 0; ; i += 1000) {
    const { data } = await db.from('produtos').select('id, codigo, descricao').eq('situacao', 'ativo').or('aprovacao.is.null,aprovacao.eq.aprovado').range(i, i + 999);
    prods.push(...(data ?? [])); if (!data || data.length < 1000) break;
  }
  const pf = forn ? ((await db.from('produto_fornecedores').select('produto_id, codigo_fornecedor').eq('fornecedor_id', forn)).data ?? []) : [];
  const doForn = new Set(pf.map((x: { produto_id: number }) => x.produto_id));
  const porId = new Map(prods.map(p => [p.id, p]));
  const porCodigo = new Map(prods.filter(p => String(p.codigo || '').length >= 4).map(p => [normal(p.codigo), p.id]));
  const pw = prods.map(p => ({ p, w: palavras(`${p.codigo} ${p.descricao}`) }));
  const blocos: string[] = [];
  linhas.forEach((l: { descricao: string; codigo_fornecedor: string | null; produto_id: number | null }, i: number) => {
    // código do fornecedor já gravado no vínculo produto × fornecedor: liga direto
    const porCod = l.codigo_fornecedor ? pf.find((x: { codigo_fornecedor: string | null }) => x.codigo_fornecedor && normal(x.codigo_fornecedor) === normal(l.codigo_fornecedor!)) : null;
    if (/PINTURA|PINTAR|ELETROST/.test(normal(l.descricao))) return;   // serviço de pintura do fornecedor: a tela põe como serviço, não como peça
    if (porCod && porId.has(porCod.produto_id)) { l.produto_id = porCod.produto_id; return; }
    // fornecedor que usa o nosso código (ex.: SBM com 2000074): liga direto pelo código do cadastro
    const nosso = [l.codigo_fornecedor, ...normal(l.descricao).split(/[^A-Z0-9-]+/)].map(t => normal(t || '')).find(t => porCodigo.has(t));
    if (nosso) { l.produto_id = porCodigo.get(nosso)!; return; }
    const w = palavras(`${l.descricao} ${l.codigo_fornecedor || ''}`);
    const nota = (x: { p: { id: number }; w: Set<string> }) => { let n = 0; w.forEach(t => { if (x.w.has(t)) n += /\d/.test(t) ? 2 : 1; }); return n + (doForn.has(x.p.id) ? 1.5 : 0); };
    const cands = pw.map(x => ({ p: x.p, n: nota(x) })).filter(x => x.n >= 2).sort((a, b) => b.n - a.n).slice(0, 12);
    if (cands.length) blocos.push(`LINHA ${i}: ${l.descricao}${l.codigo_fornecedor ? ' (cód. fornecedor ' + l.codigo_fornecedor + ')' : ''}\n` +
      cands.map(c => `  [produto_id=${c.p.id}] ${c.p.codigo || '—'} · ${c.p.descricao}${doForn.has(c.p.id) ? ' (já compramos deste fornecedor)' : ''}`).join('\n'));
  });
  if (blocos.length) {
    const lg = await chamarIA(chave, REGRAS_LIGAR, FERRAMENTA_LIGAR, [{ type: 'text', text: blocos.join('\n\n') }], 4000);
    (Array.isArray(lg.ligacoes) ? lg.ligacoes : []).forEach((x: { linha: number; produto_id: number | null }) => {
      const l = linhas[Number(x.linha)]; if (l && !l.produto_id && x.produto_id && porId.has(Number(x.produto_id))) l.produto_id = Number(x.produto_id);
    });
  }
  return {
    fornecedor_id: forn, fornecedor_cnpj: cnpj || null, fornecedor_nome: e.fornecedor_nome ? String(e.fornecedor_nome).slice(0, 120) : null,
    numero_orcamento: String(e.numero_orcamento || '').trim().toUpperCase().slice(0, 60) || null, linhas,
    frete: num(e.frete), prazo_entrega_dias: num(e.prazo_entrega_dias) == null ? null : Math.round(Number(e.prazo_entrega_dias)),
    condicao_pagamento: e.condicao_pagamento || null, forma_pagamento: e.forma_pagamento || null,
    validade: /^\d{4}-\d{2}-\d{2}$/.test(String(e.validade || '')) ? e.validade : null, observacao: e.observacao || null
  };
}

// arquivo do bucket "compras" → bloco que a IA entende (PDF e imagem como estão; planilha vira texto)
async function blocoDoArquivo(arq: Blob, mimeInf: string, nomeInf: string) {
  const buf = new Uint8Array(await arq.arrayBuffer());
  if (buf.length > 20 * 1024 * 1024) throw new Error('Arquivo grande demais para ler (máx. 20 MB)');
  const mime = String(mimeInf || arq.type || '').toLowerCase(), nome = String(nomeInf || '').toLowerCase();
  if (mime === 'application/pdf' || nome.endsWith('.pdf')) return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: encodeBase64(buf) } };
  if (IMAGENS.includes(mime)) return { type: 'image', source: { type: 'base64', media_type: mime, data: encodeBase64(buf) } };
  if (/\.(jpe?g)$/.test(nome)) return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: encodeBase64(buf) } };
  if (/\.png$/.test(nome)) return { type: 'image', source: { type: 'base64', media_type: 'image/png', data: encodeBase64(buf) } };
  if (/\.(xlsx|xlsm|xls|ods|csv)$/.test(nome) || /sheet|excel|csv|spreadsheet/.test(mime)) {
    const wb = XLSX.read(buf, { type: 'array' });
    const texto = wb.SheetNames.map(n => `## Aba ${n}\n` + XLSX.utils.sheet_to_csv(wb.Sheets[n], { blankrows: false })).join('\n\n').slice(0, 150000);
    return { type: 'text', text: `PLANILHA DO FORNECEDOR (${nomeInf}):\n${texto}` };
  }
  throw new Error('Tipo de arquivo que a leitura automática não entende. Use PDF, planilha (Excel/CSV) ou imagem PNG/JPG.');
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...cors, 'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') ?? cors['Access-Control-Allow-Headers'] } });
  try {
    const usuario = createClient(Deno.env.get('SUPABASE_URL')!, chavePublica(), { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
    const corpo = await req.json().catch(() => ({}));
    const { anexo_id, pedido_anexo_id } = corpo;
    if (corpo.montar) {   // OC nova pelo orçamento do fornecedor
      const { data: podeC } = await usuario.rpc('pode', { p_modulo: 'compras', p_nivel: 'criar' });
      if (!podeC) return resp({ erro: 'Sem permissão para incluir pedidos de compra' }, 403);
      const caminho = String(corpo.caminho || '');
      if (!caminho.startsWith('pedidos/') || caminho.includes('..')) return resp({ erro: 'Arquivo inválido' }, 400);
      const chaveM = Deno.env.get('ANTHROPIC_API_KEY');
      if (!chaveM) return resp({ erro: 'Leitura automática desligada: falta a chave da API da Anthropic no servidor' }, 400);
      const dbM = createClient(Deno.env.get('SUPABASE_URL')!, chaveServidor(), { auth: { persistSession: false } });
      const { data: arqM, error: erM } = await dbM.storage.from('compras').download(caminho);
      if (erM || !arqM) return resp({ erro: 'Não consegui abrir o arquivo enviado' }, 400);
      try {
        const bloco = await blocoDoArquivo(arqM, String(corpo.mime || ''), String(corpo.nome || caminho));
        const montagem = await montarPeloOrcamento(dbM, chaveM, bloco, Number(corpo.fornecedor_id) || null);
        if (!montagem.linhas.length) return resp({ erro: 'Não achei itens neste arquivo. Confira se é o orçamento/pedido do fornecedor.' }, 422);
        return resp({ ok: true, montagem });
      } catch (e) { return resp({ erro: String((e as Error).message ?? e).slice(0, 400) }, 422); }
    }
    const naOC = !!pedido_anexo_id;   // orçamento anexado na ordem de compra (senão: na cotação)
    const { data: pode } = await usuario.rpc('pode', naOC ? { p_modulo: 'compras', p_nivel: 'criar' } : { p_modulo: 'cotacoes_compra', p_nivel: 'criar' });
    if (!pode) return resp({ erro: naOC ? 'Sem permissão para ler orçamentos da ordem de compra' : 'Sem permissão para ler orçamentos de cotação' }, 403);
    const db = createClient(Deno.env.get('SUPABASE_URL')!, chaveServidor(), { auth: { persistSession: false } });
    const { data: a } = await db.from(naOC ? 'pedidos_compra_anexos' : 'cotacoes_compra_anexos').select('*').eq('id', Number(naOC ? pedido_anexo_id : anexo_id) || 0).maybeSingle();
    if (!a) return resp({ erro: 'Anexo não encontrado' }, 404);
    const chave = Deno.env.get('ANTHROPIC_API_KEY');
    if (!chave) return resp({ erro: 'Leitura automática desligada: falta a chave da API da Anthropic no servidor' }, 400);

    // itens da cotação ou da OC (para a IA relacionar as linhas do orçamento)
    const { data: itens } = naOC
      ? await db.from('pedidos_compra_itens').select('id, produto_id, descricao, unidade, quantidade').eq('pedido_id', a.pedido_id).order('id')
      : await db.from('cotacoes_compra_itens').select('id, produto_id, descricao, unidade, quantidade').eq('cotacao_id', a.cotacao_id).order('id');
    const pids = [...new Set((itens ?? []).map(i => i.produto_id).filter(Boolean))];
    const { data: prods } = pids.length ? await db.from('produtos').select('id, codigo').in('id', pids) : { data: [] };
    const cod = Object.fromEntries((prods ?? []).map(p => [p.id, p.codigo]));
    const lista = (itens ?? []).map(i => `[item_id=${i.id}] ${cod[i.produto_id] ? cod[i.produto_id] + ' · ' : ''}${i.descricao ?? ''} — ${i.quantidade} ${i.unidade ?? ''}`).join('\n');

    // arquivo: PDF e imagem vão como estão; planilha vira texto (CSV por aba)
    const { data: arq, error } = await db.storage.from('compras').download(a.caminho);
    if (error || !arq) return resp({ erro: 'Não consegui abrir o arquivo anexado' }, 400);
    const buf = new Uint8Array(await arq.arrayBuffer());
    if (buf.length > 20 * 1024 * 1024) return resp({ erro: 'Arquivo grande demais para ler (máx. 20 MB)' }, 400);
    const mime = String(a.mime || arq.type || '').toLowerCase(), nome = String(a.nome || '').toLowerCase();
    let bloco: Record<string, unknown>;
    if (mime === 'application/pdf' || nome.endsWith('.pdf')) bloco = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: encodeBase64(buf) } };
    else if (IMAGENS.includes(mime)) bloco = { type: 'image', source: { type: 'base64', media_type: mime, data: encodeBase64(buf) } };
    else if (/\.(xlsx|xlsm|xls|ods|csv)$/.test(nome) || /sheet|excel|csv|spreadsheet/.test(mime)) {
      const wb = XLSX.read(buf, { type: 'array' });
      const texto = wb.SheetNames.map(n => `## Aba ${n}\n` + XLSX.utils.sheet_to_csv(wb.Sheets[n], { blankrows: false })).join('\n\n').slice(0, 150000);
      bloco = { type: 'text', text: `PLANILHA DO FORNECEDOR (${a.nome}):\n${texto}` };
    } else return resp({ erro: 'Tipo de arquivo que a leitura automática não entende. Use PDF, planilha (Excel/CSV) ou imagem PNG/JPG.' }, 400);

    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': chave, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: Deno.env.get('ANTHROPIC_MODELO') || 'claude-sonnet-5-5', max_tokens: 4000, system: REGRAS,
        tools: [FERRAMENTA], tool_choice: { type: 'auto' },
        messages: [{ role: 'user', content: [bloco, { type: 'text', text: `${naOC ? 'ITENS DA ORDEM DE COMPRA' : 'LISTA DA COTAÇÃO'} (itens que a NOX pediu; use os item_id desta lista):\n${lista}\n\nLeia o orçamento acima e registre os dados.` }] }]
      })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return resp({ erro: `A leitura automática falhou (${r.status}): ${j?.error?.message ?? ''}`.trim() }, 502);
    const uso = (j.content ?? []).find((c: { type: string; name?: string }) => c.type === 'tool_use' && c.name === 'registrar_orcamento');
    if (!uso) return resp({ erro: 'Não consegui identificar os preços neste arquivo. Lance os valores à mão.' }, 422);

    // limpa: só itens desta cotação e números válidos
    const ids = new Set((itens ?? []).map(i => i.id));
    const e = uso.input ?? {};
    const numero = String(e.numero_orcamento || '').trim().toUpperCase().slice(0, 60) || null;
    const leitura = {
      numero_orcamento: numero,
      itens: (Array.isArray(e.itens) ? e.itens : []).filter((x: { item_id: number }) => ids.has(Number(x.item_id)))
        .map((x: { item_id: number; valor_unitario: unknown; ipi_pct: unknown; observacao?: string }) => ({ item_id: Number(x.item_id), valor_unitario: num(x.valor_unitario), ipi_pct: num(x.ipi_pct), observacao: x.observacao || null }))
        .filter((x: { valor_unitario: number | null }) => x.valor_unitario),
      frete: num(e.frete), prazo_entrega_dias: num(e.prazo_entrega_dias) == null ? null : Math.round(Number(e.prazo_entrega_dias)),
      condicao_pagamento: e.condicao_pagamento || null, forma_pagamento: e.forma_pagamento || null,
      validade: /^\d{4}-\d{2}-\d{2}$/.test(String(e.validade || '')) ? e.validade : null, observacao: e.observacao || null
    };
    const agora = new Date().toISOString();
    if (naOC) {
      await db.from('pedidos_compra_anexos').update({ leitura, lido_em: agora }).eq('id', a.id);
      if (numero) await db.from('pedidos_compra').update({ orcamento_numero: numero }).eq('id', a.pedido_id).is('orcamento_numero', null);
    } else {
      await db.from('cotacoes_compra_anexos').update({ leitura, lido_em: agora }).eq('id', a.id);
      if (numero && a.cotacao_forn_id) await db.from('cotacoes_compra_fornecedores').update({ orcamento_numero: numero }).eq('id', a.cotacao_forn_id).is('orcamento_numero', null);
    }
    return resp({ ok: true, leitura });
  } catch (e) {
    return resp({ erro: String((e as Error).message ?? e).slice(0, 400) }, 500);
  }
});
