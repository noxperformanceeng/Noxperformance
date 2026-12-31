// ERP NOX · boletos-email — boletos em PDF que chegam no e-mail, anexados sozinhos na conta certa (SQL 275).
//  · acao "script" (administrador, tela Integrações): gera uma chave, guarda só o hash no cofre e devolve o Apps Script.
//  · chamada do script (cabeçalho x-leitor-chave, 1 vez por dia): diz quais e-mails são novos, lê os PDFs, guarda só os
//    que têm boleto e pede ao banco para achar a conta (boleto_email_receber). Sem login do Supabase (verify_jwt
//    desligado): a chave é a autenticação e só serve para isto. Não paga, não cria conta e não muda valor.
//  · fila de pedidos de boleto (SQL 276): o script do financeiro (chave própria) pega e confirma os e-mails que ele envia.
//  · respostas dos fornecedores ao pedido de cancelamento (SQL 283): o mesmo script procura de hora em hora só quem tem
//    pedido em aberto; a IA classifica e o banco aplica (boleto_resposta_gravar).
//  · acao "cpf" (administrador): guarda no cofre o CPF que abre faturas com senha.
//  · acao "aceitar" (quem altera o contas a pagar): a pessoa confirmou quem recebe; tenta anexar de novo.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { encodeBase64 } from 'jsr:@std/encoding@1/base64';
import { chavePublica, chaveServidor } from '../_shared/chaves.ts';
import { boletosDoTexto, cpfValido, lerTexto, nfDaChave, senhasPossiveis } from './codigo.ts';
import { type Achado, lerPdf } from './pdf.ts';
import { confirmado as doFornecedor, lerResposta, limpar } from './respostas.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const resp = (c: unknown, s = 200) => new Response(JSON.stringify(c), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const curto = (t: unknown, n = 300) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const agora = () => new Date().toISOString();
const LIMITE = 14_000_000, ID = /^[\w-]{6,64}$/;
const db = createClient(Deno.env.get('SUPABASE_URL')!, chaveServidor(), { auth: { persistSession: false } });

async function sha256(t: string) {
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}
function igual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const montarScript = (chave: string) => `// ERP NOX · lê os boletos em PDF do e-mail e manda para o sistema, 1 vez por dia. Só lê: não apaga nem envia e-mail.
// Esta chave só serve para mandar boletos. Não compartilhe este script.
const NOX_URL = '${Deno.env.get('SUPABASE_URL')}/functions/v1/boletos-email';
const NOX_CHAVE = '${chave}';
const BUSCA = 'has:attachment filename:pdf newer_than:30d -in:sent -in:drafts {boleto boletos cobranca duplicata vencimento fatura parcela "nota fiscal"}';

function instalar() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('enviar').timeBased().everyDays(1).atHour(6).create();
  ScriptApp.newTrigger('respostas').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('comprovantes').timeBased().everyHours(1).create();
  enviar(); respostas(); comprovantes();
}

function enviar() {
  const inicio = Date.now(), ids = []; let pagina = null, falhas = [];
  do {
    const r = Gmail.Users.Messages.list('me', { q: BUSCA, maxResults: 100, pageToken: pagina });
    (r.messages || []).forEach(x => ids.push(x.id)); pagina = r.nextPageToken;
  } while (pagina && ids.length < 500);
  const novas = ids.length ? mandar({ mensagens: ids }).novas : [];
  for (const id of novas.reverse()) {
    if (Date.now() - inicio > 270000) break;   // o que sobrar vai amanhã
    try { mandar({ mensagem: lerMensagem(id) }); } catch (e) { falhas.push(e.message); }
  }
  mandar({ fim: true, falhas: falhas.length });
  if (falhas.length) throw new Error(falhas.length + ' e-mail(s) com erro: ' + falhas[0]);
}

// De hora em hora: resposta dos fornecedores ao pedido de cancelar boleto já pago. O sistema diz quem procurar; sem pedido em aberto, não lê nada
function respostas() {
  const busca = mandar({ respostas: true }).busca; if (!busca) return;
  const ids = (Gmail.Users.Messages.list('me', { q: busca, maxResults: 50 }).messages || []).map(x => x.id);
  const novas = ids.length ? mandar({ respostas_ids: ids }).novas : [], falhas = [];
  novas.reverse().forEach(id => { try { mandar({ resposta: lerMensagem(id, true) }); } catch (e) { falhas.push(e.message); } });
  if (falhas.length) throw new Error(falhas.length + ' resposta(s) com erro: ' + falhas[0]);
}

// De hora em hora: comprovantes de pagamento em PDF que a equipe manda do aplicativo do banco. O sistema diz de quem procurar
function comprovantes() {
  const url = NOX_URL.replace('boletos-email', 'comprovantes'), falhas = [];
  const ids = (Gmail.Users.Messages.list('me', { q: mandar({ busca: true }, url).busca, maxResults: 100 }).messages || []).map(x => x.id);
  const novas = ids.length ? mandar({ ids: ids }, url).novas : [];
  novas.reverse().forEach(id => { try { mandar({ mensagem: lerMensagem(id) }, url); } catch (e) { falhas.push(e.message); } });
  if (falhas.length) throw new Error(falhas.length + ' comprovante(s) com erro: ' + falhas[0]);
}

// Texto do e-mail, sem formatação: alguns fornecedores escrevem o código do boleto ou o vencimento só nele
function texto(p) {
  let t = '';
  (function andar(x) {
    if (/^text\\/(plain|html)$/.test(x.mimeType || '') && !x.filename && x.body && x.body.data && t.length < 40000) {
      const d = x.body.data, s = Utilities.newBlob(typeof d === 'string' ? Utilities.base64DecodeWebSafe(d) : d).getDataAsString('UTF-8');
      t += '\\n' + s.replace(/<(style|script)[\\s\\S]*?<\\/\\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/[ \\t]+/g, ' ');
    }
    (x.parts || []).forEach(andar);
  })(p);
  return t.slice(0, 40000);
}

function lerMensagem(id, semPdf) {
  const m = Gmail.Users.Messages.get('me', id, { format: 'full' });
  const cab = n => ((m.payload.headers || []).filter(h => h.name.toLowerCase() === n)[0] || { value: '' }).value;
  const pdfs = []; let total = 0;
  (function andar(p) {
    if (/\\.pdf$/i.test(p.filename || '') && p.body && !semPdf && pdfs.length < 30) {
      const tam = p.body.size || 0;
      if (tam < 5000000 && total + tam < 9000000) {
        total += tam;
        const d = p.body.data || Gmail.Users.Messages.Attachments.get('me', id, p.body.attachmentId).data;
        pdfs.push({ nome: p.filename, dados: Utilities.base64Encode(typeof d === 'string' ? Utilities.base64DecodeWebSafe(d) : d) });
      }
    }
    (p.parts || []).forEach(andar);
  })(m.payload);
  return { id: id, recebido: Number(m.internalDate), de: (cab('from').match(/[^<\\s]+@[^>\\s]+/) || [''])[0].toLowerCase(), assunto: cab('subject').slice(0, 300), assinatura: cab('authentication-results').slice(0, 2000), texto: texto(m.payload), pdfs: pdfs };
}

function mandar(o, url) {
  const r = UrlFetchApp.fetch(url || NOX_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: { 'x-leitor-chave': NOX_CHAVE }, payload: JSON.stringify(o) });
  if (r.getResponseCode() !== 200) throw new Error('Sistema recusou (' + r.getResponseCode() + '): ' + r.getContentText().slice(0, 300));
  return JSON.parse(r.getContentText());
}
`;
// Só leitura do Gmail: o Google mostra exatamente isto na autorização
const MANIFESTO = JSON.stringify({ timeZone: 'America/Sao_Paulo', exceptionLogging: 'STACKDRIVER', runtimeVersion: 'V8',
  dependencies: { enabledAdvancedServices: [{ userSymbol: 'Gmail', serviceId: 'gmail', version: 'v1' }] },
  oauthScopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/script.external_request', 'https://www.googleapis.com/auth/script.scriptapp'] }, null, 2);

const situar = (o: Record<string, unknown>) => db.from('leitor_boletos').update({ ...o, atualizado_em: agora() }).eq('id', 1);

// Script da conta do financeiro: só envia. Não tem permissão de ler nem apagar e-mail
const montarEnvio = (chave: string) => `// ERP NOX · envia pelo e-mail do financeiro os pedidos que o sistema prepara (boleto em PDF, cancelamento e comprovante). Só envia: não lê a caixa de entrada.
// Esta chave só serve para isto. Não compartilhe este script.
const NOX_URL = '${Deno.env.get('SUPABASE_URL')}/functions/v1/boletos-email';
const NOX_CHAVE = '${chave}';

function instalar() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('enviar').timeBased().everyHours(1).create();
  enviar();
}

function enviar() {
  mandar({ pegar: true }).pedidos.forEach(p => {
    try { MailApp.sendEmail({ to: p.para, subject: p.assunto, body: p.texto, name: 'NOX Performance Engineering · Financeiro',
      attachments: (p.anexos || []).map(a => Utilities.newBlob(Utilities.base64Decode(a.dados), a.mime, a.nome)) }); }
    catch (e) { return mandar({ confirmar: p.id, ok: false, erro: String(e.message).slice(0, 200) }); }
    mandar({ confirmar: p.id, ok: true });
  });
}

function mandar(o) {
  const r = UrlFetchApp.fetch(NOX_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: { 'x-leitor-chave': NOX_CHAVE }, payload: JSON.stringify(o) });
  if (r.getResponseCode() !== 200) throw new Error('Sistema recusou (' + r.getResponseCode() + '): ' + r.getContentText().slice(0, 300));
  return JSON.parse(r.getContentText());
}
`;
const MANIFESTO_ENVIO = JSON.stringify({ timeZone: 'America/Sao_Paulo', exceptionLogging: 'STACKDRIVER', runtimeVersion: 'V8',
  oauthScopes: ['https://www.googleapis.com/auth/script.send_mail', 'https://www.googleapis.com/auth/script.external_request', 'https://www.googleapis.com/auth/script.scriptapp'] }, null, 2);

async function gerarEnvio() {
  const chave = 'E.' + [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join('');
  const { error } = await db.rpc('leitor_faturas_chave_guardar', { p_conta: -1, p_hash: await sha256(chave) });   // conta -1 = envio pelo financeiro
  if (error) throw new Error('Não guardou a chave no cofre: ' + error.message);
  const { error: e2 } = await situar({ envio_situacao: 'aguardando', envio_status: 'Chave nova gerada. Falta instalar o script na conta do financeiro.' });
  if (e2) throw new Error(e2.message);
  return { script: montarEnvio(chave), manifesto: MANIFESTO_ENVIO };
}

async function gerarScript(por: string) {
  const chave = 'B.' + [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join('');
  const { error } = await db.rpc('leitor_faturas_chave_guardar', { p_conta: 0, p_hash: await sha256(chave) });   // conta 0 = leitor de boletos
  if (error) throw new Error('Não guardou a chave no cofre: ' + error.message);
  const { error: e2 } = await situar({ situacao: 'aguardando', chave_gerada_em: agora(), chave_gerada_por: por, ultimo_status: 'Chave nova gerada. Falta instalar o script.' });
  if (e2) throw new Error(e2.message);
  const { error: e3 } = await db.rpc('boletos_email_reler'); if (e3) console.error('reler', e3.message);
  return { script: montarScript(chave), manifesto: MANIFESTO };
}

// Copia o PDF para cada conta que ainda não tem boleto anexado
async function anexar(id: number, titulos: number[]) {
  const { data: b } = await db.from('boletos_email').select('linha, valor, vencimento, caminho').eq('id', id).single();
  const { data: ts } = await db.from('titulos_pagar').select('id, empresa_id, origem_ref').in('id', titulos);
  const { data: tem } = await db.from('titulos_anexos').select('titulo_id').eq('tipo', 'pagar').eq('categoria', 'boleto').in('titulo_id', titulos);
  if (!b?.caminho) return;   // código veio escrito no e-mail, sem PDF
  const nome = `BOLETO_${b!.vencimento}_${Number(b!.valor).toFixed(2).replace('.', '-')}.pdf`;
  for (const t of ts || []) {
    if (t.origem_ref?.fonte || tem?.some(x => x.titulo_id === t.id)) continue;
    const caminho = `pagar/${t.empresa_id}/${t.id}/${Date.now()}_${nome}`;
    const c = await db.storage.from('financeiro').copy(b!.caminho, caminho); if (c.error) throw new Error(c.error.message);
    const { error } = await db.from('titulos_anexos').insert({ tipo: 'pagar', titulo_id: t.id, categoria: 'boleto', nome, caminho, mime: 'application/pdf' });
    if (error) { await db.storage.from('financeiro').remove([caminho]); throw new Error(error.message); }
  }
}
const comPdf = (r: any) => ['anexado', 'ja_tinha'].includes(r?.resultado) && r.titulos?.length;

async function lerMensagem(e: any) {
  e.de = String(e.de ?? '').replace(/["'<>\s]/g, '').toLowerCase();
  const pdfs = Array.isArray(e.pdfs) ? e.pdfs.slice(0, 30) : [];
  const { data: cpf } = await db.rpc('leitor_boletos_cpf_ler'), senhas = senhasPossiveis(cpf || null);
  const ruim = /\b(dkim|dmarc)=fail\b/i.test(String(e.assinatura ?? '')) && !/\b(dkim|dmarc)=pass\b/i.test(e.assinatura);
  const corpo = String(e.texto ?? '').slice(0, 40000), confirmado = /\b(dkim|dmarc)=pass\b/i.test(String(e.assinatura ?? ''));
  let boletos = 0, senha = 0, empresa: number | null = null; const vistos = new Set<string>(), chaves = new Set<string>();
  const registrar = async (b: Achado, arquivo: string | null, bytes: Uint8Array | null, problema: string | null) => {
    boletos++; vistos.add(b.linha);
    let caminho = '';
    if (bytes) {
      caminho = `pagar/boletos-email/${b.linha}.pdf`;
      const { data: ja } = await db.from('boletos_email').select('id, caminho').eq('linha', b.linha).maybeSingle();
      if (!ja?.caminho) { const up = await db.storage.from('financeiro').upload(caminho, bytes, { contentType: 'application/pdf', upsert: true }); if (up.error) throw new Error(up.error.message); }
      if (ja && !ja.caminho) { const { error } = await db.from('boletos_email').update({ caminho, arquivo }).eq('id', ja.id); if (error) throw new Error(error.message); }   // antes só tinha o código
    }
    const comum = { p_mensagem: e.id, p_recebido: new Date(e.recebido).toISOString(), p_remetente: curto(e.de, 200), p_arquivo: arquivo, p_caminho: caminho, p_empresa: b.empresa, p_cnpjs: b.cnpjs, p_numeros: b.numeros, p_problema: problema };
    const { data: r, error } = b.codigo ? await db.rpc('boleto_consumo_receber', { p_codigo: b.codigo, p_valor: b.valor, p_vencimento: b.vencimento, ...comum }) : await db.rpc('boleto_email_receber', { p_linha: b.linha, ...comum });
    if (error) throw new Error(error.message);
    if (comPdf(r)) await anexar(r.id, r.titulos);
  };
  for (const p of pdfs) {
    let bytes: Uint8Array; try { bytes = Uint8Array.from(atob(String(p.dados)), c => c.charCodeAt(0)); } catch { continue; }
    if (new TextDecoder('latin1').decode(bytes.slice(0, 5)) !== '%PDF-') continue;
    const lido = await lerPdf(bytes, senhas, corpo); if (lido.erro === 'senha') senha++;
    lido.chaves.forEach(k => chaves.add(k)); empresa ??= lido.empresa;
    for (const b of lido.achados) await registrar(b, curto(p.nome, 200), bytes, ruim ? 'ATENÇÃO, o e-mail não passou na checagem de remetente (pode ser golpe)' : !b.cnpjs.length ? 'o boleto não mostra o CNPJ de quem recebe' : null);
  }
  // código escrito no e-mail, sem o PDF: quem recebe vem da nota em anexo, e o remetente precisa estar confirmado
  const t = lerTexto(corpo), cnpjs = [...new Set([...t.cnpjs, ...[...chaves].map(k => k.slice(6, 20))])], numeros = [...new Set([...[...chaves].map(k => String(Number(k.slice(25, 34)))), ...t.numeros])];
  for (const b of boletosDoTexto(corpo).slice(0, 30)) if (!vistos.has(b.linha))
    await registrar({ ...b, cnpjs, numeros, empresa: t.empresa ?? empresa }, null, null, !confirmado ? 'ATENÇÃO, o código veio escrito no e-mail e o remetente não foi confirmado (pode ser golpe)' : !cnpjs.length ? 'o código veio escrito no e-mail, sem o CNPJ de quem recebe' : null);
  if (!boletos && !senha && !ruim) {   // veio a nota sem o boleto em PDF: pede, se o fornecedor estiver na lista
    const nfs = [...new Set(pdfs.map((p: any) => nfDaChave(String(p.nome ?? ''))).filter(Boolean))];
    const { error } = await db.rpc('boleto_pedido_criar', { p_mensagem: e.id, p_recebido: new Date(e.recebido).toISOString(), p_remetente: curto(e.de, 200), p_assunto: curto(e.assunto, 300), p_nfs: nfs });
    if (error) throw new Error(error.message);
  }
  const { error } = await db.from('boletos_email_mensagens').insert({ mensagem_id: e.id, recebido_em: new Date(e.recebido).toISOString(), remetente: curto(e.de, 200), assunto: curto(e.assunto, 300), pdfs: pdfs.length, boletos, com_senha: senha });
  if (error && error.code !== '23505') throw new Error(error.message);
}

// Resposta de fornecedor: a IA diz o que ele respondeu sobre cada boleto; quem decide o que muda é o banco
async function resposta(e: any) {
  const de = String(e.de ?? '').replace(/["'<>\s]/g, '').toLowerCase(), { data: abertos, error } = await db.rpc('boleto_resposta_contexto', { p_remetente: de });
  if (error) throw new Error(error.message);
  const texto = String(e.texto ?? '').slice(0, 40000), r = abertos?.length ? await lerResposta(limpar(texto), curto(e.assunto, 300), abertos) : { decisoes: [], resumo: 'Sem boleto em aberto deste remetente', trecho: '' };
  const { data, error: e2 } = await db.rpc('boleto_resposta_gravar', { p_mensagem: e.id, p_recebido: new Date(e.recebido).toISOString(), p_remetente: de, p_confirmado: doFornecedor(String(e.assinatura ?? ''), texto, de), p_decisoes: r.decisoes, p_resumo: r.resumo, p_trecho: r.trecho });
  if (e2) throw new Error(e2.message);
  return data;
}

// Fim do dia: tenta de novo os que ficaram sem conta, completa PDF que faltou, avisa e grava a situação
async function fechar(falhas: number) {
  const { data: ab } = await db.from('boletos_email').select('id').in('resultado', ['conferir', 'sem_conta']).is('resolvido_em', null).gte('vencimento', new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10));
  for (const x of ab || []) { const { data: r, error } = await db.rpc('boleto_email_avaliar', { p_id: x.id }); if (error) { console.error(x.id, error.message); falhas++; } else if (comPdf(r)) await anexar(x.id, r.titulos); }
  const { data: rec } = await db.from('boletos_email').select('id, titulos').in('resultado', ['anexado', 'ja_tinha']).gte('atualizado_em', new Date(Date.now() - 3 * 864e5).toISOString());
  for (const x of rec || []) if (x.titulos.length) await anexar(x.id, x.titulos);
  const { data: n, error } = await db.rpc('boletos_email_avisar'); if (error) throw new Error(error.message);
  const { count: novos } = await db.from('boletos_email').select('id', { count: 'exact', head: true }).eq('resultado', 'anexado').gte('criado_em', new Date(Date.now() - 20 * 3600e3).toISOString());
  await situar({ situacao: 'ativo', ultima_conexao: agora(), ultimo_status: `${falhas ? `Erro: ${falhas} e-mail(s) não lidos, tento de novo amanhã` : 'OK'} · ${novos || 0} boleto(s) anexado(s) hoje · ${n || 0} para conferir` });
}

// Script do financeiro: entrega a fila e anota o que saiu
async function envio(chave: string, req: Request) {
  const { data: hash } = await db.rpc('leitor_faturas_chave_ler', { p_conta: -1 });
  if (!hash || !igual(String(hash), await sha256(chave))) return resp({ erro: 'Chave inválida' }, 401);
  const { data: cfg } = await db.from('leitor_boletos').select('envio_situacao').eq('id', 1).maybeSingle();
  if (!cfg || cfg.envio_situacao === 'desligado') return resp({ erro: 'Envio desligado no sistema' }, 403);
  const body = await req.json().catch(() => ({})), anotar = (s: string) => situar({ envio_situacao: 'ativo', envio_ultima_conexao: agora(), envio_status: s });
  if (body.pegar) {
    const { data, error } = await db.rpc('boletos_pedidos_pegar'); if (error) { console.error(error.message); return resp({ erro: 'Não leu a fila' }, 500); }
    const pedidos = [];
    for (const { anexos, ...p } of data || []) {   // comprovante que não abrir não segura o e-mail: os dados do Pix vão no texto
      const arq = [];
      for (const a of anexos || []) { const d = await db.storage.from('financeiro').download(a.caminho); if (d.error) { console.error('comprovante', d.error.message); continue; }
        arq.push({ nome: a.nome, mime: a.mime || 'application/octet-stream', dados: encodeBase64(await d.data.arrayBuffer()) }); }
      pedidos.push({ ...p, texto: arq.length ? p.texto : p.texto.replace(/, com o (comprovante|demonstrativo do pagamento) em anexo/, ''), anexos: arq });
    }
    await anotar('OK · fila conferida'); return resp({ ok: true, pedidos });
  }
  if (Number.isInteger(body.confirmar)) {
    const { error } = await db.rpc('boleto_pedido_confirmar', { p_id: body.confirmar, p_ok: body.ok === true, p_erro: body.ok === true ? null : curto(body.erro, 200) });
    if (error) { console.error(error.message); return resp({ erro: 'Não confirmou' }, 500); }
    await anotar(body.ok === true ? 'OK · pedido enviado' : 'Erro: ' + curto(body.erro, 200)); return resp({ ok: true });
  }
  return resp({ erro: 'Envio inválido' }, 400);
}

async function receber(chave: string, req: Request) {
  if (/^E\.[0-9a-f]{48}$/.test(chave)) return await envio(chave, req);
  if (!/^B\.[0-9a-f]{48}$/.test(chave)) return resp({ erro: 'Chave inválida' }, 401);
  const { data: hash } = await db.rpc('leitor_faturas_chave_ler', { p_conta: 0 });
  if (!hash || !igual(String(hash), await sha256(chave))) return resp({ erro: 'Chave inválida' }, 401);
  const { data: cfg } = await db.from('leitor_boletos').select('situacao').eq('id', 1).maybeSingle();
  if (!cfg || cfg.situacao === 'desligado') return resp({ erro: 'Leitor desligado no sistema' }, 403);
  const texto = await req.text(); if (texto.length > LIMITE) return resp({ erro: 'Envio grande demais' }, 413);
  let body: any; try { body = JSON.parse(texto); } catch { return resp({ erro: 'Envio inválido' }, 400); }
  try {
    if (Array.isArray(body?.mensagens)) {
      const ids = [...new Set(body.mensagens.filter((x: unknown) => typeof x === 'string' && ID.test(x)))].slice(0, 500) as string[], lidas = new Set<string>();
      for (let i = 0; i < ids.length; i += 100) { const { data, error } = await db.from('boletos_email_mensagens').select('mensagem_id').in('mensagem_id', ids.slice(i, i + 100)); if (error) throw new Error(error.message); data.forEach(x => lidas.add(x.mensagem_id)); }
      return resp({ ok: true, novas: ids.filter(x => !lidas.has(x)) });
    }
    if (body?.mensagem) {
      const e = body.mensagem; if (!ID.test(String(e.id ?? '')) || !Number.isFinite(e.recebido)) return resp({ erro: 'Envio inválido' }, 400);
      await lerMensagem(e); return resp({ ok: true });
    }
    if (body?.respostas) { const { data, error } = await db.rpc('boletos_respostas_busca'); if (error) throw new Error(error.message); return resp({ ok: true, busca: data || null }); }
    if (Array.isArray(body?.respostas_ids)) {
      const ids = body.respostas_ids.filter((x: unknown) => typeof x === 'string' && ID.test(x)).slice(0, 50), { data, error } = await db.from('boletos_respostas').select('mensagem_id').in('mensagem_id', ids);
      if (error) throw new Error(error.message); return resp({ ok: true, novas: ids.filter((x: string) => !data.some(y => y.mensagem_id === x)) });
    }
    if (body?.resposta) {
      const e = body.resposta; if (!ID.test(String(e.id ?? '')) || !Number.isFinite(e.recebido)) return resp({ erro: 'Envio inválido' }, 400);
      return resp({ ok: true, ...(await resposta(e)) });
    }
    if (body?.fim) { await fechar(Math.max(0, Math.min(500, Number(body.falhas) || 0))); return resp({ ok: true }); }
    return resp({ erro: 'Envio inválido' }, 400);
  } catch (x) {
    console.error('boletos-email', (x as Error).message);
    await situar({ situacao: 'ativo', ultima_conexao: agora(), ultimo_status: 'Erro: ' + curto((x as Error).message, 200) });
    return resp({ erro: 'Não processou o envio' }, 500);
  }
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...cors, 'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') ?? cors['Access-Control-Allow-Headers'] } });
  if (req.method !== 'POST') return resp({ erro: 'Método não permitido' }, 405);
  try {
    if (Number(req.headers.get('content-length') || 0) > LIMITE) return resp({ erro: 'Envio grande demais' }, 413);
    const chave = req.headers.get('x-leitor-chave'); if (chave) return await receber(chave.trim(), req);
    const interna = req.headers.get('x-nox-chave');
    if (interna) {   // chamada do próprio banco: confere como a IA lê uma resposta de exemplo, sem gravar nada
      const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle(), b = await req.json().catch(() => ({}));
      if (!cfg?.valor || !igual(interna, String(cfg.valor))) return resp({ erro: 'Chave inválida' }, 401);
      if (b.acao !== 'testar_resposta' || !Array.isArray(b.casos)) return resp({ erro: 'Ação desconhecida' }, 400);
      return resp({ ok: true, casos: await Promise.all(b.casos.slice(0, 15).map(async (c: any) => { try { return { n: c.n, ...(await lerResposta(limpar(String(c.texto ?? '')), String(c.assunto ?? ''), b.abertos)) }; } catch (e) { return { n: c.n, erro: curto((e as Error).message) }; } })) });
    }
    const usuario = createClient(Deno.env.get('SUPABASE_URL')!, chavePublica(), { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
    const { data: quem } = await usuario.auth.getUser(); if (!quem?.user?.id) return resp({ erro: 'Entre no sistema' }, 401);
    const body = await req.json().catch(() => ({}));
    if (body.acao === 'aceitar') {
      const { data: r, error } = await usuario.rpc('boleto_email_decidir', { p_id: Number(body.id), p_acao: 'aceitar' });   // com o login da pessoa: o banco confere a permissão
      if (error) return resp({ erro: curto(error.message) }, 400);
      try { if (comPdf(r)) await anexar(Number(body.id), r.titulos); } catch (e) { console.error('anexar', (e as Error).message); return resp({ ...r, aviso: 'O código entrou na conta, mas o PDF só será anexado na próxima leitura' }); }
      return resp(r);
    }
    const { data: admin } = await usuario.rpc('eh_admin'); if (admin !== true) return resp({ erro: 'Só o administrador gera o script' }, 403);
    if (body.acao === 'cpf') {
      const cpf = String(body.cpf ?? '').replace(/\D/g, ''); if (!cpfValido(cpf)) return resp({ erro: 'CPF inválido' }, 400);
      const { error } = await db.rpc('leitor_boletos_cpf_guardar', { p_cpf: cpf }); if (error) { console.error('cpf', error.code); return resp({ erro: 'Não guardou' }, 500); }
      return resp({ ok: true });
    }
    if (body.acao === 'envio') { try { return resp({ ok: true, ...(await gerarEnvio()) }); } catch (e) { return resp({ erro: curto((e as Error).message) }, 400); } }
    if (body.acao !== 'script') return resp({ erro: 'Ação desconhecida' }, 400);
    try { return resp({ ok: true, ...(await gerarScript(quem.user.id)) }); } catch (e) { return resp({ erro: curto((e as Error).message) }, 400); }
  } catch (e) { console.error('boletos-email', (e as Error).message); return resp({ erro: 'Erro interno' }, 500); }
});
