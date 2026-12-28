// ERP NOX · btg-planilha — extrato do BTG pela planilha do Google (SQL 262).
//  · O BTG (Tarefas automatizadas, plano Básico) escreve cada movimentação da conta PJ na planilha "Extrato BTG 30".
//  · acao "script" (administrador, pela tela Integrações): gera uma chave nova para a empresa, guarda só o hash no cofre
//    e devolve o Apps Script pronto para colar na planilha. Gerar de novo invalida a chave anterior.
//  · chamada do script (cabeçalho x-btg-chave, a cada 15 min): recebe as linhas da aba "Extrato" e grava na
//    conciliação, sem duplicar (chave = Identificador do BTG). Sem login do Supabase (verify_jwt desligado):
//    a própria chave é a autenticação e só serve para isto.
//  · cartão de crédito (SQL 269): mesma ideia, com chave própria (começa com "c") e a planilha "Cartão BTG 30 para ERP";
//    as linhas da aba "Lancamentos" vão para cartao_receber, que liga cada compra à conta a pagar do cartão.
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const resp = (c: unknown, s = 200) => new Response(JSON.stringify(c), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const URL_FUNCAO = `${Deno.env.get('SUPABASE_URL')}/functions/v1/btg-planilha`;
const digitos = (t: unknown) => String(t ?? '').replace(/\D/g, '');
const curto = (t: unknown, n = 300) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const agora = () => new Date().toISOString();
const br = (d: string) => d.split('-').reverse().join('/');

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

async function sha256(t: string) {
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}
function igual(a: string, b: string) {   // comparação em tempo constante
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function contaBtg(emp: number) {
  const { data } = await db.from('contas_bancarias').select('id').eq('empresa_id', emp).ilike('banco', '%btg%').eq('tipo', 'corrente').eq('situacao', 'ativo');
  return (data || [])[0]?.id as number | undefined;
}

async function contaCartao(emp: number) {
  const { data } = await db.from('contas_bancarias').select('id').eq('empresa_id', emp).ilike('banco', '%btg%').eq('tipo', 'cartao').eq('situacao', 'ativo');
  return (data || [])[0]?.id as number | undefined;
}

/* ---------- script para colar na planilha ---------- */
function montarScript(chave: string) {
  return `// ERP NOX · manda o extrato do BTG desta planilha para o sistema (a cada 15 minutos).
// Instalação: cole tudo em Extensões › Apps Script, salve, escolha a função "instalar" e clique em Executar.
// Esta chave só serve para mandar o extrato do BTG. Não compartilhe este script.
const NOX_URL = '${URL_FUNCAO}';
const NOX_CHAVE = '${chave}';

function instalar() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('enviar').timeBased().everyMinutes(15).create();
  enviar();
}

function enviar() {
  const aba = SpreadsheetApp.getActive().getSheetByName('Extrato');
  if (!aba) throw new Error('Aba "Extrato" não encontrada');
  const dados = aba.getDataRange().getDisplayValues();
  const cab = dados.findIndex(l => String(l[0]).trim() === 'Data' && /cr[ée]dito/i.test(String(l[1])));
  if (cab < 0) throw new Error('Cabeçalho do BTG não encontrado');
  // manda a aba inteira (o sistema não duplica), em blocos de 2000 linhas
  const linhas = dados.slice(cab + 1).filter(l => /^\\d{2}\\/\\d{2}\\/\\d{4}/.test(String(l[0]).trim()));
  for (let i = 0; i === 0 || i < linhas.length; i += 2000) {
    const r = UrlFetchApp.fetch(NOX_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-btg-chave': NOX_CHAVE }, payload: JSON.stringify({ cabecalho: dados[cab], inicio: i, linhas: linhas.slice(i, i + 2000) }) });
    if (r.getResponseCode() !== 200) throw new Error('Sistema recusou (' + r.getResponseCode() + '): ' + r.getContentText().slice(0, 300));
  }
}
`;
}

function montarScriptCartao(chave: string) {
  return `// ERP NOX · manda as compras do cartão BTG desta planilha para o sistema (a cada 15 minutos).
// Instalação: cole tudo em Extensões › Apps Script, salve, escolha a função "instalar" e clique em Executar.
// Esta chave só serve para mandar as compras do cartão. Não compartilhe este script.
const NOX_URL = '${URL_FUNCAO}';
const NOX_CHAVE = '${chave}';

function instalar() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('enviar').timeBased().everyMinutes(15).create();
  enviar();
}

function enviar() {
  const aba = SpreadsheetApp.getActive().getSheetByName('Lancamentos');
  if (!aba) throw new Error('Aba "Lancamentos" não encontrada');
  const dados = aba.getDataRange().getDisplayValues();
  const cab = dados.findIndex(l => String(l[0]).trim() === 'Data' && l.some(c => /estabelecimento/i.test(String(c))));
  if (cab < 0) throw new Error('Cabeçalho do BTG não encontrado');
  // manda a aba inteira (o sistema não duplica), em blocos de 1000 linhas
  const linhas = dados.slice(cab + 1).filter(l => /^\\d{2}\\/\\d{2}\\/\\d{4}/.test(String(l[0]).trim()));
  for (let i = 0; i === 0 || i < linhas.length; i += 1000) {
    const r = UrlFetchApp.fetch(NOX_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-btg-chave': NOX_CHAVE }, payload: JSON.stringify({ cabecalho: dados[cab], inicio: i, linhas: linhas.slice(i, i + 1000) }) });
    if (r.getResponseCode() !== 200) throw new Error('Sistema recusou (' + r.getResponseCode() + '): ' + r.getContentText().slice(0, 300));
  }
}
`;
}

async function gerarScriptCartao(body: any, por: string) {
  const emp = Number(body.empresa_id);
  if (!emp) throw new Error('Escolha a empresa');
  const conta = await contaCartao(emp);
  if (!conta) throw new Error('Cartão de crédito do BTG desta empresa não encontrado em Contas bancárias');
  const segredo = [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join('');
  const chave = `c${emp}.${segredo}`;
  const { error } = await db.rpc('btg_cartao_chave_guardar', { p_empresa: emp, p_hash: await sha256(chave) });
  if (error) throw new Error('Não guardou a chave no cofre: ' + error.message);
  const { data: ja } = await db.from('btg_cartao_planilha').select('situacao').eq('empresa_id', emp).maybeSingle();
  const { error: e2 } = await db.from('btg_cartao_planilha').upsert({ empresa_id: emp, conta_bancaria_id: conta, situacao: ja?.situacao === 'ativo' ? 'ativo' : 'aguardando',
    chave_gerada_em: agora(), chave_gerada_por: por, ultimo_status: 'Chave nova gerada. Cole o script na planilha do cartão e rode "instalar".', atualizado_em: agora() });
  if (e2) throw new Error('Não gravou a situação: ' + e2.message);
  return { script: montarScriptCartao(chave) };
}

async function gerarScript(body: any, por: string) {
  const emp = Number(body.empresa_id);
  if (!emp) throw new Error('Escolha a empresa');
  const conta = await contaBtg(emp);
  if (!conta) throw new Error('Conta corrente do BTG desta empresa não encontrada em Contas bancárias');
  const segredo = [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join('');
  const chave = `${emp}.${segredo}`;
  const { error } = await db.rpc('btg_planilha_chave_guardar', { p_empresa: emp, p_hash: await sha256(chave) });
  if (error) throw new Error('Não guardou a chave no cofre: ' + error.message);
  const { data: ja } = await db.from('btg_planilha').select('situacao').eq('empresa_id', emp).maybeSingle();
  const { error: e2 } = await db.from('btg_planilha').upsert({ empresa_id: emp, conta_bancaria_id: conta, situacao: ja?.situacao === 'ativo' ? 'ativo' : 'aguardando',
    chave_gerada_em: agora(), chave_gerada_por: por, ultimo_status: 'Chave nova gerada. Cole o script na planilha e rode "instalar".', atualizado_em: agora() });
  if (e2) throw new Error('Não gravou a situação: ' + e2.message);
  return { script: montarScript(chave) };
}

/* ---------- leitura das linhas ---------- */
const mascara = (d: string) => d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : d;

// "1", "1,00", "1.234,56", "R$ 1.234,56", "-12,30", "1234.56"
export function numeroBR(t: unknown) {
  let s = String(t ?? '').replace(/[R$\s\u00a0]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

// Colunas do BTG: Data | Crédito/Débito | Valor | Descrição | Mensagem | Documento Pagador/Recebedor |
// Nome Pagador/Recebedor | Banco | Agência | Conta | Identificador. Acha cada uma pelo nome do cabeçalho.
export function mapearLinhas(cabecalho: string[], linhas: string[][], inicio = 0) {
  const norm = (s: string) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const c = (cabecalho || []).map(norm);
  const col = (re: RegExp, padrao: number) => { const i = c.findIndex(x => re.test(x)); return i >= 0 ? i : padrao; };
  const iData = col(/^data/, 0), iTipo = col(/credito|debito/, 1), iValor = col(/^valor/, 2), iDesc = col(/^descricao/, 3), iMsg = col(/^mensagem/, 4),
    iDoc = col(/^documento/, 5), iNome = col(/^nome/, 6), iId = col(/^identificador/, 10);
  const regs: any[] = []; let rejeitadas = 0, n = inicio;
  for (const l of linhas || []) {
    n++;
    const m = String(l[iData] ?? '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    let valor = numeroBR(l[iValor]);
    if (!m || !Number.isFinite(valor)) { rejeitadas++; continue; }
    const data = `${m[3]}-${m[2]}-${m[1]}`;
    const tipo = norm(l[iTipo]);
    valor = tipo.startsWith('deb') ? -Math.abs(valor) : tipo.startsWith('cred') ? Math.abs(valor) : valor;
    valor = Math.round(valor * 100) / 100;
    const des = curto(l[iDesc], 200), msg = curto(l[iMsg], 200), nome = curto(l[iNome], 120), doc = digitos(l[iDoc]);
    const partes = [des, msg, nome && !des.toUpperCase().includes(nome.toUpperCase()) ? nome : '', doc ? mascara(doc) : ''];
    const id = curto(l[iId], 80) || null;
    const k = data + ':' + Math.round(valor * 100);   // sem Identificador (raro): dia + valor + número da linha na aba
    const original: Record<string, string> = {}; (cabecalho || []).forEach((n, i) => { if (n) original[n] = String(l[i] ?? ''); });
    regs.push({ data, data_hora: null, valor, tipo: tipo.startsWith('deb') ? 'Débito' : 'Crédito', descricao: partes.filter(Boolean).join(' · ') || null,
      id_operacao: id, saldo_apos: null, hash: 'btg:' + (id ?? `${k}:L${n}`), linha_original: original });
  }
  return { regs, rejeitadas };
}

// Colunas do cartão: Data | Nome do estabelecimento | Valor total da compra | Valor da parcela | Modalidade | Tipo do cartão | Últimos 4 dígitos |
// Nome do portador | Nome impresso | Descrição | Identificador | Moeda | Valor do IOF | Valor Em Real. Em compra no exterior os valores vêm na
// moeda da compra e o real vem em "Valor Em Real". O nome do portador não é guardado.
export function mapearCartao(cabecalho: string[], linhas: string[][], inicio = 0) {
  const norm = (s: string) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const c = (cabecalho || []).map(norm);
  const col = (re: RegExp) => c.findIndex(x => re.test(x));
  const iData = col(/^data/), iEst = col(/estabelecimento/), iTot = col(/^valor total/), iPar = col(/^valor da parcela/), iMod = col(/^modalidade/), iFim = col(/4 digitos/),
    iDes = col(/^descricao/), iId = col(/^identificador/), iMoe = col(/^moeda/), iReal = col(/^valor em rea/);
  const faltam = [[iData, 'Data'], [iEst, 'Nome do estabelecimento'], [iTot, 'Valor total da compra'], [iId, 'Identificador'], [iMoe, 'Moeda'], [iReal, 'Valor Em Real']].filter(x => (x[0] as number) < 0).map(x => x[1]);
  if (faltam.length) return { regs: [] as any[], rejeitadas: 0, faltam };
  const cent = (n: number) => Math.round(n * 100) / 100, val = (l: string[], i: number) => i < 0 || String(l[i] ?? '').trim() === '' ? null : numeroBR(l[i]);
  const regs: any[] = []; let rejeitadas = 0, n = inicio;
  for (const l of linhas || []) {
    n++;
    const m = String(l[iData] ?? '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})/), total = val(l, iTot), parcela = val(l, iPar), real = val(l, iReal);
    if (!m || total === null || [total, parcela, real].some(x => Number.isNaN(x))) { rejeitadas++; continue; }
    const data = `${m[3]}-${m[2]}-${m[1]}`, moeda = curto(l[iMoe], 10).toUpperCase() || 'BRL', nacional = /^(BRL|R\$|REAL|REAIS)$/.test(moeda);
    // nacional sem "Valor Em Real": vale o total; no exterior sem o real, fica vazio e a equipe confere
    const valor = real ? real : nacional || total === 0 ? total : null;
    const original: Record<string, string> = {}; cabecalho.forEach((h, i) => { if (h && !/portador|impresso/.test(norm(h))) original[h] = String(l[i] ?? ''); });
    const id = curto(l[iId], 80) || null;
    regs.push({ hash: 'btg:' + (id ?? `${data}:${Math.round(total * 100)}:L${n}`), data, estabelecimento: curto(l[iEst], 120) || null, descricao: iDes < 0 ? null : curto(l[iDes], 200) || null,
      modalidade: iMod < 0 ? null : curto(l[iMod], 40) || null, final_cartao: iFim < 0 ? null : digitos(l[iFim]).slice(-4) || null, moeda,
      valor_moeda: cent(total), valor_parcela: parcela === null ? null : cent(parcela), valor: valor === null ? null : cent(valor), linha_original: original });
  }
  return { regs, rejeitadas, faltam };
}

async function lerEnvio(req: Request) {
  const texto = await req.text();
  if (texto.length > 2_000_000) return { erro: resp({ erro: 'Envio grande demais' }, 413) };
  let body: any = {}; try { body = JSON.parse(texto); } catch { return { erro: resp({ erro: 'Envio inválido' }, 400) }; }
  if (Array.isArray(body?.linhas) && body.linhas.length > 2500) return { erro: resp({ erro: 'Mande no máximo 2500 linhas por vez' }, 413) };
  return { linhas: (Array.isArray(body?.linhas) ? body.linhas : []).map((l: unknown) => Array.isArray(l) ? l.slice(0, 30).map(x => String(x ?? '').slice(0, 500)) : []) as string[][],
    inicio: Math.max(0, Math.min(1e7, Math.floor(Number(body?.inicio) || 0))),
    cab: (Array.isArray(body?.cabecalho) ? body.cabecalho.map((x: unknown) => String(x ?? '').slice(0, 60)).slice(0, 30) : []) as string[] };
}

async function receberCartao(chave: string, req: Request) {
  const m = chave.match(/^c(\d{1,9})\.[0-9a-f]{48}$/);
  if (!m) return resp({ erro: 'Chave inválida' }, 401);
  const emp = Number(m[1]);
  const { data: hash } = await db.rpc('btg_cartao_chave_ler', { p_empresa: emp });
  if (!hash || !igual(String(hash), await sha256(chave))) return resp({ erro: 'Chave inválida' }, 401);
  const { data: st } = await db.from('btg_cartao_planilha').select('*').eq('empresa_id', emp).maybeSingle();
  if (!st?.conta_bancaria_id || st.situacao === 'desligado') return resp({ erro: 'Ligação do cartão BTG desligada no sistema' }, 403);
  const falhou = async (t: string) => { await db.from('btg_cartao_planilha').update({ ultimo_status: 'Erro: ' + t, ultima_conexao: agora(), atualizado_em: agora() }).eq('empresa_id', emp); };
  const envio = await lerEnvio(req);
  if (envio.erro) return envio.erro;
  const { regs, rejeitadas, faltam } = mapearCartao(envio.cab!, envio.linhas!, envio.inicio);
  if (faltam.length) { await falhou('o BTG mudou as colunas da planilha (falta: ' + faltam.join(', ') + ')'); return resp({ erro: 'Colunas da planilha mudaram' }, 400); }
  let novas = 0, ultima = st.ultima_data as string | null;
  if (regs.length) {
    const { data, error } = await db.rpc('cartao_receber', { p_conta: st.conta_bancaria_id, p_linhas: regs });
    if (error) { await falhou('não gravou as compras: ' + curto(error.message, 200)); return resp({ erro: 'não gravou as compras' }, 500); }
    novas = Number(data) || 0;
  }
  regs.forEach(x => { if (!ultima || x.data > ultima) ultima = x.data; });
  const velho = !st.ultima_conexao || Date.parse(st.ultima_conexao) < Date.now() - 3600e3;
  if (novas || velho || st.situacao !== 'ativo' || !/^OK/.test(st.ultimo_status || '')) {
    const status = `OK · planilha conectada · ${regs.length} compra(s) lida(s), ${novas} nova(s)` + (rejeitadas ? ` · ${rejeitadas} linha(s) sem data/valor ignorada(s)` : '')
      + (ultima ? ` · compras até ${br(ultima)}` : '');
    await db.from('btg_cartao_planilha').update({ situacao: 'ativo', ultima_conexao: agora(), ultima_data: ultima,
      linhas_recebidas: (st.linhas_recebidas || 0) + novas, ultimo_status: status, atualizado_em: agora() }).eq('empresa_id', emp);
  }
  return resp({ ok: true, lidas: regs.length, novas });
}

async function receber(chave: string, req: Request) {
  const m = chave.match(/^(\d{1,9})\.[0-9a-f]{48}$/);
  if (!m) return resp({ erro: 'Chave inválida' }, 401);
  const emp = Number(m[1]);
  const { data: hash } = await db.rpc('btg_planilha_chave_ler', { p_empresa: emp });
  if (!hash || !igual(String(hash), await sha256(chave))) return resp({ erro: 'Chave inválida' }, 401);
  const { data: st } = await db.from('btg_planilha').select('*').eq('empresa_id', emp).maybeSingle();
  if (!st?.conta_bancaria_id || st.situacao === 'desligado') return resp({ erro: 'Ligação do BTG desligada no sistema' }, 403);
  const texto = await req.text();
  if (texto.length > 2_000_000) return resp({ erro: 'Envio grande demais' }, 413);
  let body: any = {}; try { body = JSON.parse(texto); } catch { return resp({ erro: 'Envio inválido' }, 400); }
  if (Array.isArray(body?.linhas) && body.linhas.length > 2500) return resp({ erro: 'Mande no máximo 2500 linhas por vez' }, 413);
  const linhas = Array.isArray(body?.linhas) ? body.linhas : [];
  const inicio = Math.max(0, Math.min(1e7, Math.floor(Number(body?.inicio) || 0)));
  const cab = Array.isArray(body?.cabecalho) ? body.cabecalho.map((x: unknown) => String(x ?? '').slice(0, 60)).slice(0, 30) : [];
  const { regs, rejeitadas } = mapearLinhas(cab, linhas.map((l: unknown) => Array.isArray(l) ? l.slice(0, 30).map(x => String(x ?? '').slice(0, 500)) : []), inicio);
  let novos = 0, ultima = st.ultima_data as string | null;
  for (let i = 0; i < regs.length; i += 500) {
    const lote = regs.slice(i, i + 500).map(x => ({ ...x, conta_bancaria_id: st.conta_bancaria_id, arquivo: 'Planilha BTG' }));
    const { data, error } = await db.from('extrato_lancamentos').upsert(lote, { onConflict: 'conta_bancaria_id,hash', ignoreDuplicates: true }).select('id');
    if (error) { await db.from('btg_planilha').update({ ultimo_status: 'Erro: não gravou o extrato: ' + curto(error.message, 200), atualizado_em: agora() }).eq('empresa_id', emp);
      return resp({ erro: 'não gravou o extrato' }, 500); }
    novos += data?.length || 0;
  }
  regs.forEach(x => { if (!ultima || x.data > ultima) ultima = x.data; });
  // grava a situação quando chegou linha nova, mudou algo ou passou 1 hora (evita uma alteração a cada 15 min na auditoria)
  const velho = !st.ultima_conexao || Date.parse(st.ultima_conexao) < Date.now() - 3600e3;
  if (novos || velho || st.situacao !== 'ativo' || !/^OK/.test(st.ultimo_status || '')) {
    const status = `OK · planilha conectada · ${regs.length} linha(s) lida(s), ${novos} nova(s)` + (rejeitadas ? ` · ${rejeitadas} linha(s) sem data/valor ignorada(s)` : '')
      + (ultima ? ` · movimento até ${br(ultima)}` : '');
    await db.from('btg_planilha').update({ situacao: 'ativo', ultima_conexao: agora(), ultima_data: ultima,
      linhas_recebidas: (st.linhas_recebidas || 0) + novos, ultimo_status: status, atualizado_em: agora() }).eq('empresa_id', emp);
  }
  return resp({ ok: true, lidas: regs.length, novas: novos });
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...cors, 'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') ?? cors['Access-Control-Allow-Headers'], 'Access-Control-Max-Age': '600' } });
  if (req.method !== 'POST') return resp({ erro: 'Método não permitido' }, 405);
  try {
    if (Number(req.headers.get('content-length') || 0) > 2_000_000) return resp({ erro: 'Envio grande demais' }, 413);
    const chave = req.headers.get('x-btg-chave');
    if (chave) return chave.trim().startsWith('c') ? await receberCartao(chave.trim(), req) : await receber(chave.trim(), req);
    const body = await req.json().catch(() => ({}));

    // tela Integrações: só o administrador gera o script
    const usuario = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
    const { data: quem } = await usuario.auth.getUser(); const por = quem?.user?.id;
    if (!por) return resp({ erro: 'Entre no sistema' }, 401);
    const { data: admin } = await usuario.rpc('eh_admin');
    if (admin !== true) return resp({ erro: 'Só o administrador gera o script da planilha do BTG' }, 403);
    if (body.acao === 'script') {
      try { return resp({ ok: true, ...(await (body.tipo === 'cartao' ? gerarScriptCartao(body, por) : gerarScript(body, por))) }); }
      catch (e) { return resp({ erro: curto((e as Error).message, 300) }, 400); }
    }
    return resp({ erro: 'Ação desconhecida' }, 400);
  } catch (e) {
    console.error('btg-planilha', (e as Error).message);
    return resp({ erro: 'Erro interno' }, 500);
  }
});
