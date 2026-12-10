// ERP NOX · itau-extrato — API de Extrato Conta Corrente do Itaú (SQL 244).
//  · acao "ativar": o administrador envia na tela Integrações a planilha "Credencial e Token.xlsx" do Itaú.
//    Para cada CNPJ: gera a chave e o pedido de certificado (CSR), manda ao Itaú com o token temporário,
//    recebe o certificado e o secret e guarda tudo no cofre. Nada volta para a tela.
//  · acao "buscar": pega o token de acesso (com o certificado) e grava o extrato das contas Itaú na conciliação.
//    Chamada pelo agendamento (cabeçalho x-nox-chave) ou pelo botão "Buscar agora".
//  · Faltando 30 dias para o certificado vencer, a busca pede a renovação sozinha.
import { createClient } from 'npm:@supabase/supabase-js@2';
import forge from 'npm:node-forge@1.3.1';
import * as XLSX from 'npm:xlsx@0.18.5';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-nox-chave', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const resp = (c: unknown, s = 200) => new Response(JSON.stringify(c), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const STS = 'https://sts.itau.com.br';
const EXTRATO = 'https://account-statement.api.itau.com/account-statement/v1/statements/';
const digitos = (t: unknown) => String(t ?? '').replace(/\D/g, '');
const hojeBR = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const somaDias = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const curto = (t: unknown, n = 300) => String(t ?? '').replace(/\s+/g, ' ').slice(0, n);

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

/* ---------- certificado ---------- */
// Chave RSA 2048 (gerada pelo WebCrypto, rápido) + pedido de certificado assinado em SHA-512, como o Itaú pede
async function gerarCsr(clientId: string) {
  const par = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', par.privateKey));
  const priv = forge.pki.privateKeyFromAsn1(forge.asn1.fromDer(forge.util.binary.raw.encode(pkcs8)));
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = forge.pki.setRsaPublicKey(priv.n, priv.e);
  csr.setSubject([{ name: 'commonName', value: clientId }, { shortName: 'OU', value: 'NOX PECAS INDUSTRIA E COMERCIO' },
    { name: 'localityName', value: 'MOGI DAS CRUZES' }, { shortName: 'ST', value: 'SP' }, { name: 'countryName', value: 'BR' }]);
  csr.sign(priv, forge.md.sha512.create());
  return { priv, csrPem: forge.pki.certificationRequestToPem(csr).replace(/\r\n/g, '\n'), keyPem: forge.pki.privateKeyToPem(priv).replace(/\r\n/g, '\n') };
}

// Resposta do Itaú: o secret na 1ª linha e o certificado (BEGIN … END) em seguida. Aceita também JSON.
export function lerRespostaCert(texto: string) {
  let corpo = String(texto || '').trim();
  try { const j = JSON.parse(corpo); if (j && typeof j === 'object') corpo = Object.values(j).map(v => String(v)).join('\n'); } catch { /* texto puro */ }
  const cert = (corpo.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/) || [])[0];
  const antes = cert ? corpo.slice(0, corpo.indexOf(cert)) : corpo;
  const secret = antes.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    .map(l => l.replace(/^["'{\s]*(client[_\s-]?)?secret["'\s]*[:=]\s*/i, '').replace(/^["']+/, '').replace(/["',}\s]+$/, '').trim()).find(Boolean) || '';
  return { secret, cert: cert ? cert.replace(/\r\n/g, '\n') : '' };
}

function conferirCert(certPem: string, priv: any) {
  const c = forge.pki.certificateFromPem(certPem);
  if (c.publicKey.n.compareTo(priv.n) !== 0) throw new Error('o certificado devolvido não corresponde à chave gerada');
  return { de: (c.validity.notBefore as Date).toISOString(), ate: (c.validity.notAfter as Date).toISOString() };
}

const guardar = async (emp: number, nome: string, valor: string) => {
  const { error } = await db.rpc('itau_cred_guardar', { p_empresa: emp, p_nome: nome, p_valor: valor });
  if (error) throw new Error('Não guardou no cofre (' + nome + '): ' + error.message);
};

function expJwt(tok: string): number | null {
  try { const p = tok.split('.')[1]; return JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - p.length % 4) % 4))).exp ?? null; } catch { return null; }
}

// Conta Itaú corrente da empresa e o "statement id": agência (4) + 00 + conta (5) + DAC (1)
async function contaItau(emp: number) {
  const { data } = await db.from('contas_bancarias').select('id, agencia, conta').eq('empresa_id', emp).ilike('banco', 'ita%').eq('tipo', 'corrente').eq('situacao', 'ativo');
  const c = (data || [])[0]; if (!c) return null;
  const ag = digitos(c.agencia).padStart(4, '0').slice(-4), ct = digitos(c.conta).padStart(6, '0').slice(-6);
  return { id: c.id as number, statement: ag + '00' + ct };
}

async function ativarEmpresa(emp: number, clientId: string, tokenTemp: string, por: string) {
  const exp = expJwt(tokenTemp);
  if (exp && exp * 1000 < Date.now()) throw new Error('o token temporário venceu em ' + new Date(exp * 1000).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + ' — peça um novo ao Itaú');
  const { priv, csrPem, keyPem } = await gerarCsr(clientId);
  await guardar(emp, 'key_pendente', keyPem);              // a chave vai para o cofre antes de pedir o certificado
  const r = await fetch(STS + '/seguranca/v1/certificado/solicitacao', { method: 'POST', headers: { 'Content-Type': 'text/plain', Authorization: 'Bearer ' + tokenTemp }, body: csrPem });
  const texto = await r.text();
  if (!r.ok) throw new Error(`o Itaú recusou o pedido do certificado (HTTP ${r.status}): ${curto(texto.replace(/[A-Za-z0-9_-]{30,}/g, '…'), 250)}`);
  await guardar(emp, 'resposta', texto);                   // resposta completa guardada antes de qualquer conferência
  const { secret, cert } = lerRespostaCert(texto);
  if (!cert) throw new Error('o Itaú respondeu sem certificado — a resposta ficou guardada no cofre para conferência');
  const val = conferirCert(cert, priv);
  if (!secret) throw new Error('o Itaú respondeu sem o secret — a resposta ficou guardada no cofre para conferência');
  await guardar(emp, 'client_id', clientId); await guardar(emp, 'key', keyPem); await guardar(emp, 'cert', cert); await guardar(emp, 'secret', secret);
  const conta = await contaItau(emp);
  // começa no dia seguinte ao último extrato importado por arquivo (o que veio antes já está no sistema)
  let inicio = somaDias(hojeBR(), -30);
  if (conta) {
    const { data: u } = await db.from('extrato_lancamentos').select('data').eq('conta_bancaria_id', conta.id).not('hash', 'like', 'itau:%').order('data', { ascending: false }).limit(1);
    if (u?.[0]?.data) inicio = somaDias(u[0].data, 1);
  }
  await db.from('itau_api').upsert({ empresa_id: emp, conta_bancaria_id: conta?.id ?? null, statement_id: conta?.statement ?? null, situacao: 'ativo',
    certificado_de: val.de, certificado_ate: val.ate, ativado_em: new Date().toISOString(), ativado_por: por, inicio_api: inicio,
    ultimo_status: 'Certificado instalado. O Itaú libera o acesso ao extrato em até 2 dias úteis.', atualizado_em: new Date().toISOString() });
  return { certificado_ate: val.ate, conta: !!conta, inicio_api: inicio };
}

async function ativar(planilhaB64: string, por: string) {
  const bytes = Uint8Array.from(atob(planilhaB64), ch => ch.charCodeAt(0));
  const wb = XLSX.read(bytes, { type: 'array' });
  const linhas: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
  const ic = linhas.findIndex(l => l.some(x => /client/i.test(String(x))) && l.some(x => /token/i.test(String(x))));
  if (ic < 0) throw new Error('Planilha sem as colunas Client-id e TOKEN. Envie a "Credencial e Token.xlsx" que o Itaú mandou.');
  const cab = linhas[ic].map(x => String(x).toLowerCase());
  const col = (re: RegExp) => cab.findIndex(x => re.test(x));
  const cE = col(/empresa|cnpj/), cC = col(/client/), cT = col(/token/);
  const { data: emps } = await db.from('empresas').select('id, nome, cnpj');
  const out = [];
  for (const l of linhas.slice(ic + 1)) {
    const cnpj = digitos(l[cE]), clientId = String(l[cC] || '').trim(), tok = String(l[cT] || '').trim();
    if (!cnpj || !clientId || !tok) continue;
    const e = (emps || []).find(x => digitos(x.cnpj) === cnpj);
    if (!e) { out.push({ cnpj, erro: 'CNPJ não cadastrado em Empresas' }); continue; }
    try { out.push({ empresa: e.nome, ok: true, ...(await ativarEmpresa(e.id, clientId, tok, por)) }); }
    catch (err) {
      const msg = curto((err as Error).message ?? err, 400);
      // se a empresa já estava ativa, o certificado anterior continua valendo: só registra o erro
      const { data: ja } = await db.from('itau_api').select('situacao').eq('empresa_id', e.id).maybeSingle();
      await db.from('itau_api').upsert({ empresa_id: e.id, situacao: ja?.situacao === 'ativo' ? 'ativo' : 'erro', ultimo_status: 'Ativação: ' + msg, atualizado_em: new Date().toISOString() });
      out.push({ empresa: e.nome, erro: msg });
    }
  }
  if (!out.length) throw new Error('Nenhuma linha com CNPJ, Client-id e TOKEN na planilha');
  return out;
}

/* ---------- chamadas com certificado (mTLS) ---------- */
// 1º pelo banco (extensão http com certificado de cliente); se falhar a conexão, direto pela função (Deno.createHttpClient)
async function chamar(emp: number, metodo: string, url: string, cab: Record<string, string>, tipo: string | null, corpo: string | null) {
  const { data, error } = await db.rpc('itau_http', { p_empresa: emp, p_metodo: metodo, p_url: url, p_cabecalhos: cab, p_tipo: tipo, p_corpo: corpo });
  if (!error) { const r = Array.isArray(data) ? data[0] : data; return { status: Number(r?.status), texto: String(r?.conteudo ?? '') }; }
  const criar = (Deno as any).createHttpClient;
  if (!criar) throw new Error(error.message);
  const { data: c } = await db.rpc('itau_cred_ler', { p_empresa: emp }); const k = Array.isArray(c) ? c[0] : c;
  const cliente = criar({ cert: k.cert, key: k.chave, certChain: k.cert, privateKey: k.chave });   // nomes novos e antigos do Deno
  try {
    const r = await fetch(url, { method: metodo, headers: { ...cab, ...(tipo ? { 'Content-Type': tipo } : {}) }, body: corpo ?? undefined, client: cliente } as any);
    return { status: r.status, texto: await r.text() };
  } catch (e2) { throw new Error(`${error.message} / ${(e2 as Error).message}`); }
  finally { cliente.close?.(); }
}

async function tokenAcesso(emp: number) {
  const { data: c } = await db.rpc('itau_cred_ler', { p_empresa: emp }); const k = Array.isArray(c) ? c[0] : c;
  if (!k?.client_id || !k?.secret) throw new Error('credenciais do Itaú não encontradas — ative pela tela Integrações');
  const corpo = new URLSearchParams({ grant_type: 'client_credentials', client_id: k.client_id, client_secret: k.secret }).toString();
  const r = await chamar(emp, 'POST', STS + '/api/oauth/token', { 'x-itau-flowID': '1', 'x-itau-correlationID': crypto.randomUUID() }, 'application/x-www-form-urlencoded', corpo);
  let tok = ''; try { tok = JSON.parse(r.texto).access_token; } catch { /* segue */ }
  if (!tok) throw new Error(`o Itaú não entregou o token de acesso (HTTP ${r.status}): ${curto(r.texto, 200)}`);
  return { tok, clientId: k.client_id as string };
}

async function renovar(emp: number) {
  const { tok, clientId } = await tokenAcesso(emp);
  const { priv, csrPem, keyPem } = await gerarCsr(clientId);
  const r = await chamar(emp, 'POST', STS + '/seguranca/v1/certificado/renovacao', { Authorization: 'Bearer ' + tok }, 'text/plain', csrPem);
  if (r.status < 200 || r.status >= 300) throw new Error(`renovação recusada (HTTP ${r.status}): ${curto(r.texto, 200)}`);
  await guardar(emp, 'resposta', r.texto);
  const { secret, cert } = lerRespostaCert(r.texto);
  if (!cert) throw new Error('renovação sem certificado na resposta');
  const val = conferirCert(cert, priv);
  await guardar(emp, 'key', keyPem); await guardar(emp, 'cert', cert); if (secret) await guardar(emp, 'secret', secret);
  await db.from('itau_api').update({ certificado_de: val.de, certificado_ate: val.ate, atualizado_em: new Date().toISOString() }).eq('empresa_id', emp);
  return val.ate;
}

/* ---------- leitura do extrato ---------- */
const sem = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const campo = (o: any, re: RegExp, fora?: RegExp) => { for (const [k, v] of Object.entries(o || {})) { const n = sem(k); if (re.test(n) && !(fora && fora.test(n)) && v !== null && v !== '' && typeof v !== 'object') return v; } return undefined; };
const dataDe = (v: unknown) => { const s = String(v ?? ''); let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/); if (m) return `${m[3]}-${m[2]}-${m[1]}`; return null; };
const num = (v: unknown) => { if (typeof v === 'number') return v; let s = String(v ?? '').trim().replace(/[R$\s]/g, '');
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); const n = Number(s); return Number.isFinite(n) ? n : null; };

// O maior conjunto de lançamentos dentro da resposta (o formato exato do Itaú ainda será conferido na 1ª leitura)
function acharLancamentos(j: any): any[] {
  // formato do Itaú (conferido em 08/12/2026): { data: [ { events: [...], balances: [...] } ], pagination: {...} }
  if (Array.isArray(j?.data) && j.data.some((d: any) => Array.isArray(d?.events))) return j.data.flatMap((d: any) => d?.events || []);
  let melhor: any[] = [];
  const visitar = (x: any) => {
    if (Array.isArray(x)) {
      const objs = x.filter(o => o && typeof o === 'object' && !Array.isArray(o));
      const bons = objs.filter(o => campo(o, /data|date/) !== undefined && campo(o, /valor|amount|value/, /saldo|balance/) !== undefined);
      if (bons.length > melhor.length) melhor = bons;
      x.forEach(visitar);
    } else if (x && typeof x === 'object') Object.values(x).forEach(visitar);
  };
  visitar(j); return melhor;
}

// Lançamento do Itaú: date.accounting, amount.value (já com sinal), operation C/D, literal.complete, counterpart.
// "agrupamento" (ex.: SISPAG SALARIOS) é um débito único sem os lançamentos individuais: entra como uma linha.
function mapearItau(e: any) {
  const data = dataDe(e?.date?.accounting ?? e?.date?.event); if (!data) return null;
  let valor = num(e?.amount?.value); if (valor == null) return null;
  if (e.operation === 'D') valor = -Math.abs(valor); else if (e.operation === 'C') valor = Math.abs(valor);
  const lit = String(e?.literal?.complete || e?.literal?.shortened || '').trim();
  // aplicação/resgate automático (APL/RES APLIC AUT): o extrato em arquivo do Itaú não traz essas linhas e o histórico
  // da NOX 37 foi conciliado sem elas (conta + aplicação vistas como um saldo só). O rendimento (REND PAGO) continua.
  if (/^(APL|RES) APLIC AUT/i.test(lit)) return null;
  const cp = e?.counterpart || {};
  const nome = String(cp.name || '').trim(), doc = String(cp.document || '').trim();
  const descricao = [lit, nome && !lit.toUpperCase().includes(nome.toUpperCase()) ? nome : '', doc].filter(Boolean).join(' · ')
    + (e.reversal === true ? ' · ESTORNO' : '') + (e.type === 'agrupamento' && e.number_events ? ` · ${e.number_events} pagamentos` : '');
  const id = e.id || e?.origin?.identifier || (e.code ? 'agrup:' + e.code : null);
  const origem = [e?.origin?.type, e?.origin?.operation].filter(Boolean).join(' ');
  // rendimento da aplicação automática: o Itaú lança "APR" (provisório) e depois troca por "MAIS" com outro id;
  // chave pelo dia + valor para a troca não virar linha duplicada
  const rend = /^REND PAGO APLIC AUT/i.test(lit);
  return { data, data_hora: e.type === 'lancamento' && /T\d{2}:/.test(String(e?.date?.event || '')) ? e.date.event : null,
    valor: Math.round(valor * 100) / 100, tipo: e.type === 'agrupamento' ? 'agrupamento' : (origem || e.type || null), descricao: descricao || null,
    id_operacao: id ? String(id) : null, saldo_apos: null,
    hash: rend ? `itau:rend:${data}:${Math.round(valor * 100)}` : 'itau:' + (id ? id : data + ':' + lit + ':' + Math.round(valor * 100)), linha_original: e };
}
const ehItau = (o: any) => o && typeof o === 'object' && o.amount && typeof o.amount === 'object' && o.date && typeof o.date === 'object';

export function mapear(lista: any[]) {
  const seq: Record<string, number> = {};
  return lista.map(o => {
    if (ehItau(o)) return mapearItau(o);
    const dv = campo(o, /^(data|date)|datalancamento|datamovimento|transactiondate|bookingdate|dataoperacao/) ?? campo(o, /data|date/);
    const data = dataDe(dv); if (!data) return null;
    let valor = num(campo(o, /valor|amount|value/, /saldo|balance|anterior/)); if (valor == null) return null;
    // crédito/débito: só quando o campo diz exatamente isso (um "tipo" como DOC ou DEPÓSITO não muda o sinal)
    const sinais = Object.entries(o).filter(([k, v]) => /tipo|type|indicador|natureza|credit|debit|sinal/.test(sem(k)) && typeof v === 'string').map(([, v]) => sem(String(v)));
    if (sinais.some(x => /^(d|deb|debito|debit|saida|out)$/.test(x))) valor = -Math.abs(valor);
    else if (sinais.some(x => /^(c|cred|credito|credit|entrada|in)$/.test(x))) valor = Math.abs(valor);
    const ind = String(campo(o, /tipo|type|operacao|categoria/) ?? '');
    const textos = Object.entries(o).filter(([k, v]) => typeof v === 'string' && /descri|histor|detal|lancamento|nome|complemento|memo|favorecido|pagador|recebedor|documento|cpf|cnpj/.test(sem(k)) && !/data|date|valor|amount/.test(sem(k)))
      .map(([, v]) => String(v).trim()).filter(Boolean);
    const descricao = [...new Set(textos)].join(' ') || null;
    if (descricao && /^SALDO\b|^S A L D O/i.test(descricao.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase())) return null;
    const id = campo(o, /^(id|identificador|idlancamento|idtransacao|transactionid|codigo|nsu|numerodocumento|numero)$/);
    seq[data] = (seq[data] || 0) + 1;
    const dh = String(dv ?? ''); const temHora = /T\d{2}:\d{2}/.test(dh);
    return { data, data_hora: temHora ? dh : null, valor: Math.round(valor * 100) / 100, tipo: ind || null, descricao,
      id_operacao: id != null ? String(id) : data.replace(/-/g, '') + String(seq[data]).padStart(3, '0'),
      saldo_apos: num(campo(o, /saldo|balance/)), hash: 'itau:' + (id != null ? data + ':' + id : data + ':' + seq[data] + ':' + Math.round(valor * 100)),
      linha_original: o };
  }).filter(Boolean) as any[];
}

function proximaPagina(j: any, urlAtual: string, pag: number): string | null {
  const nx = j?.links?.next ?? j?._links?.next?.href ?? j?._links?.next ?? j?.paginacao?.proxima ?? j?.pagination?.next;
  if (typeof nx === 'string' && /^https:\/\/[a-z0-9.-]+\.itau\.com(\.br)?\//.test(nx)) return nx;
  const tot = Number(j?.total_pages ?? j?.totalPages ?? j?.pagination?.total_pages ?? j?.paginacao?.total_paginas ?? j?.paginacao?.totalPaginas ?? 0);
  if (tot && pag < tot) { const u = new URL(urlAtual); u.searchParams.set('page', String(pag + 1)); return u.toString(); }
  return null;
}

async function buscarEmpresa(emp: number, conferir?: { de: string; ate: string }) {
  const { data: st } = await db.from('itau_api').select('*').eq('empresa_id', emp).maybeSingle();
  if (!st || st.situacao !== 'ativo') return { empresa: emp, pulou: 'sem certificado do Itaú' };
  if (!st.statement_id || !st.conta_bancaria_id) throw new Error('conta Itaú desta empresa não encontrada em Contas bancárias (agência e conta)');
  let aviso = '';
  if (st.certificado_ate && Date.parse(st.certificado_ate) - Date.now() < 30 * 864e5) {
    try { aviso = ' · certificado renovado até ' + new Date(await renovar(emp)).toLocaleDateString('pt-BR'); }
    catch (e) { aviso = ' · RENOVAR CERTIFICADO: ' + curto((e as Error).message, 120); }
  }
  const { tok, clientId } = await tokenAcesso(emp);
  let ate = hojeBR();
  let de = st.ultima_data ? somaDias(st.ultima_data, -3) : st.inicio_api || somaDias(ate, -30);
  if (st.inicio_api && de < st.inicio_api) de = st.inicio_api;
  if (conferir) { de = conferir.de; ate = conferir.ate; }
  if (de > ate) de = ate;
  const todos: any[] = [];
  const cab = { Authorization: 'Bearer ' + tok, 'x-itau-apikey': clientId, 'x-itau-correlationID': crypto.randomUUID(), 'x-itau-flowID': '1',
    type: 'current_account', start_date: de, end_date: ate };
  let url: string | null = `${EXTRATO}${st.statement_id}?type=current_account&start_date=${de}&end_date=${ate}`;
  let lidos = 0, novos = 0, pag = 1, ultima = st.ultima_data as string | null;
  while (url && pag <= 20) {
    const r = await chamar(emp, 'GET', url, cab, null, null);
    let j: any = null; try { j = JSON.parse(r.texto); } catch { j = { texto: curto(r.texto, 2000) }; }
    if (r.status === 401 || r.status === 403) throw new Error(`o Itaú ainda não liberou o acesso ao extrato (HTTP ${r.status}). A liberação leva até 2 dias úteis depois do certificado.`);
    if (r.status < 200 || r.status >= 300) {
      await db.from('itau_extrato_bruto').insert({ empresa_id: emp, de, ate, pagina: pag, status_http: r.status, resposta: j, linhas: 0 });
      throw new Error(`extrato recusado (HTTP ${r.status}): ${curto(j?.message ?? j?.mensagem ?? r.texto, 200)}`);
    }
    const regs = mapear(acharLancamentos(j));
    if (conferir) { todos.push(...regs); url = proximaPagina(j, url, pag); pag++; continue; }
    await db.from('itau_extrato_bruto').insert({ empresa_id: emp, de, ate, pagina: pag, status_http: r.status, resposta: j, linhas: regs.length });
    lidos += regs.length;
    for (let i = 0; i < regs.length; i += 500) {
      const lote = regs.slice(i, i + 500).map(x => ({ ...x, conta_bancaria_id: st.conta_bancaria_id, arquivo: 'API Itaú' }));
      const { data, error } = await db.from('extrato_lancamentos').upsert(lote, { onConflict: 'conta_bancaria_id,hash', ignoreDuplicates: true }).select('id');
      if (error) throw new Error('não gravou o extrato: ' + error.message);
      novos += data?.length || 0;
    }
    regs.forEach(x => { if (!ultima || x.data > ultima) ultima = x.data; });
    url = proximaPagina(j, url, pag); pag++;
  }
  if (conferir) {   // Itaú × sistema por dia, sem gravar nada
    const { data: sis } = await db.from('extrato_lancamentos').select('data, valor, hash').eq('conta_bancaria_id', st.conta_bancaria_id).gte('data', de).lte('data', ate);
    const dias: Record<string, any> = {};
    for (const x of todos) { const d = dias[x.data] ??= { itau_n: 0, itau_soma: 0, sis_n: 0, sis_soma: 0 }; d.itau_n++; d.itau_soma += x.valor; }
    for (const x of sis || []) { const d = dias[x.data] ??= { itau_n: 0, itau_soma: 0, sis_n: 0, sis_soma: 0 }; d.sis_n++; d.sis_soma += Number(x.valor); }
    for (const d of Object.values(dias)) { d.itau_soma = Math.round(d.itau_soma * 100) / 100; d.sis_soma = Math.round(d.sis_soma * 100) / 100; }
    return { empresa: emp, de, ate, dias };
  }
  const status = (lidos ? `OK · ${de.split('-').reverse().join('/')} a ${ate.split('-').reverse().join('/')}: ${lidos} lançamento(s), ${novos} novo(s)`
    : `Resposta recebida sem lançamentos reconhecidos (${de} a ${ate})`) + aviso;
  await db.from('itau_api').update({ ultima_busca: new Date().toISOString(), ultima_data: ultima, ultimo_status: status, atualizado_em: new Date().toISOString() }).eq('empresa_id', emp);
  return { empresa: emp, de, ate, lidos, novos };
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...cors, 'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') ?? cors['Access-Control-Allow-Headers'], 'Access-Control-Max-Age': '600' } });
  try {
    const body = await req.json().catch(() => ({}));
    const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
    const interno = !!cfg?.valor && req.headers.get('x-nox-chave') === cfg.valor;
    let por: string | null = null;
    if (!interno) {
      const usuario = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
      const { data: quem } = await usuario.auth.getUser(); por = quem?.user?.id ?? null;
      if (!por) return resp({ erro: 'Entre no sistema' }, 401);
      if (body.acao === 'ativar') {
        const { data: admin } = await usuario.rpc('eh_admin');
        if (admin !== true) return resp({ erro: 'Só o administrador ativa a ligação com o Itaú' }, 403);
      } else {
        const { data: pode } = await usuario.rpc('pode', { p_modulo: 'conciliacao', p_nivel: 'editar' });
        if (pode !== true) return resp({ erro: 'Sem permissão para buscar o extrato' }, 403);
      }
    }
    if (body.acao === 'ativar') {
      if (!body.planilha_b64 || String(body.planilha_b64).length > 300_000) return resp({ erro: 'Envie a planilha "Credencial e Token.xlsx" do Itaú' }, 400);
      return resp({ ok: true, empresas: await ativar(String(body.planilha_b64), por!) });
    }
    if (body.acao === 'buscar') {
      const { data: lista } = await db.from('itau_api').select('empresa_id').eq('situacao', 'ativo');
      const emps = body.empresa ? [Number(body.empresa)] : (lista || []).map(x => x.empresa_id);
      const out = [];
      for (const e of emps) {
        if (body.conferir) { try { out.push(await buscarEmpresa(e, { de: String(body.de), ate: String(body.ate) })); } catch (err) { out.push({ empresa: e, erro: curto((err as Error).message, 300) }); } continue; }
        try { out.push(await buscarEmpresa(e)); }
        catch (err) {
          const msg = curto((err as Error).message ?? err, 400); console.error('itau-extrato', e, msg);
          await db.from('itau_api').update({ ultima_busca: new Date().toISOString(), ultimo_status: 'Erro: ' + msg, atualizado_em: new Date().toISOString() }).eq('empresa_id', e);
          out.push({ empresa: e, erro: msg });
        }
      }
      return resp({ ok: true, empresas: out });
    }
    return resp({ erro: 'Ação desconhecida' }, 400);
  } catch (e) {
    return resp({ erro: curto((e as Error).message ?? e, 300) }, 500);
  }
});
