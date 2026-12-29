// ERP NOX · faturas-email — conta de luz lançada sozinha pelo e-mail da EDP (SQL 272).
//  · acao "script" (administrador, tela Integrações): gera uma chave, guarda só o hash no cofre e devolve o Apps Script.
//  · chamada do script (cabeçalho x-leitor-chave, 1 vez por dia): recebe as faturas do e-mail, confere instalação e Pix,
//    lança em contas a pagar (fatura_email_receber) e anexa o PDF. Sem login do Supabase (verify_jwt desligado): a chave
//    é a autenticação e só serve para isto.
//  · acao "conferir" (botão da conta, quem vê o contas a pagar): lê de novo o PDF anexado (fatura ou guia do Onvio), compara e grava o resultado.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { extractText, getDocumentProxy } from 'npm:unpdf@0.12.1';
import { chavePublica, chaveServidor } from '../_shared/chaves.ts';
import { conferirDocumento } from './barras.ts';
import { conferir, lerBoleto, lerFatura } from './leitura.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const resp = (c: unknown, s = 200) => new Response(JSON.stringify(c), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const curto = (t: unknown, n = 300) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const agora = () => new Date().toISOString();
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

const montarScript = (chave: string, remetente: string) => `// ERP NOX · lê as faturas da EDP no e-mail e manda para o sistema, 1 vez por dia. Só lê: não apaga nem envia e-mail.
// Esta chave só serve para mandar a conta de luz. Não compartilhe este script.
const NOX_URL = '${Deno.env.get('SUPABASE_URL')}/functions/v1/faturas-email';
const NOX_CHAVE = '${chave}';
const REMETENTE = '${remetente}';

function instalar() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('enviar').timeBased().everyDays(1).atHour(7).create();
  enviar();
}

function enviar() {
  const lista = Gmail.Users.Messages.list('me', { q: 'from:' + REMETENTE + ' subject:FATURAS has:attachment newer_than:35d', maxResults: 5 }).messages || [];
  const faturas = lista.map(x => lerMensagem(x.id)).filter(Boolean);
  if (!faturas.length) return mandar({ vazio: true });
  faturas.reverse().forEach(f => mandar({ fatura: f }));
}

function lerMensagem(id) {
  const m = Gmail.Users.Messages.get('me', id, { format: 'full' });
  const cab = n => (m.payload.headers || []).filter(h => h.name.toLowerCase() === n).map(h => h.value).join(' ');
  const de = (cab('from').match(/[^<\\s]+@[^>\\s]+/) || [''])[0].toLowerCase();
  if (de !== REMETENTE) return null;
  let corpo = '', pdf = null;
  (function andar(p) {
    if (/^text\\//.test(p.mimeType || '') && !p.filename && p.body && p.body.data && (p.mimeType === 'text/html' || !corpo)) corpo = Utilities.newBlob(bytes(p.body.data)).getDataAsString('UTF-8');
    if (/\\.pdf$/i.test(p.filename || '') && !pdf) pdf = { nome: p.filename, dados: Utilities.base64Encode(bytes(p.body.data || Gmail.Users.Messages.Attachments.get('me', id, p.body.attachmentId).data)) };
    (p.parts || []).forEach(andar);
  })(m.payload);
  return { id: id, recebido: Number(m.internalDate), assinatura: cab('authentication-results').slice(0, 2000), corpo: corpo.slice(0, 300000), pdf: pdf };
}

function bytes(d) { return typeof d === 'string' ? Utilities.base64DecodeWebSafe(d) : d; }

function mandar(o) {
  const r = UrlFetchApp.fetch(NOX_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: { 'x-leitor-chave': NOX_CHAVE }, payload: JSON.stringify(o) });
  if (r.getResponseCode() !== 200) throw new Error('Sistema recusou (' + r.getResponseCode() + '): ' + r.getContentText().slice(0, 300));
}
`;
// Só leitura do Gmail: o Google mostra exatamente isto na autorização
const MANIFESTO = JSON.stringify({ timeZone: 'America/Sao_Paulo', exceptionLogging: 'STACKDRIVER', runtimeVersion: 'V8',
  dependencies: { enabledAdvancedServices: [{ userSymbol: 'Gmail', serviceId: 'gmail', version: 'v1' }] },
  oauthScopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/script.external_request', 'https://www.googleapis.com/auth/script.scriptapp'] }, null, 2);

async function gerarScript(conta: number, por: string) {
  const { data: cfg } = await db.from('leitor_faturas').select('*').eq('conta_variavel_id', conta).maybeSingle();
  if (!cfg) throw new Error('Leitor não encontrado');
  if (!cfg.instalacao || !cfg.pix_chave) throw new Error('Falta cadastrar a instalação e a chave Pix da EDP');
  const chave = `${conta}.` + [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join('');
  const { error } = await db.rpc('leitor_faturas_chave_guardar', { p_conta: conta, p_hash: await sha256(chave) });
  if (error) throw new Error('Não guardou a chave no cofre: ' + error.message);
  const { error: e2 } = await db.from('leitor_faturas').update({ situacao: 'aguardando', chave_gerada_em: agora(), chave_gerada_por: por,
    ultimo_status: 'Chave nova gerada. Falta instalar o script.', atualizado_em: agora() }).eq('conta_variavel_id', conta);
  if (e2) throw new Error(e2.message);
  return { script: montarScript(chave, cfg.remetente), manifesto: MANIFESTO };
}

async function anexar(titulo: number, empresa: number, nome: string, bytes: Uint8Array) {
  const limpo = nome.replace(/[^\w.-]+/g, '_').slice(-120);
  const { data: ja } = await db.from('titulos_anexos').select('id').eq('tipo', 'pagar').eq('titulo_id', titulo).eq('nome', limpo).is('criado_por', null).limit(1);   // cópia posta por pessoa não conta: a conferência usa só a que veio do e-mail
  if (ja?.length) return;
  const caminho = `pagar/${empresa}/${titulo}/${Date.now()}_${limpo}`;
  const up = await db.storage.from('financeiro').upload(caminho, bytes, { contentType: 'application/pdf' });
  if (up.error) throw new Error(up.error.message);
  const { error } = await db.from('titulos_anexos').insert({ tipo: 'pagar', titulo_id: titulo, categoria: 'boleto', nome: limpo, caminho, mime: 'application/pdf', tamanho: bytes.length });
  if (error) { await db.storage.from('financeiro').remove([caminho]); throw new Error(error.message); }
}

const textoPdf = async (b: Uint8Array) => { try { return (await extractText(await getDocumentProxy(b.slice()), { mergePages: true })).text as string; } catch (e) { console.error('pdf', (e as Error).message); return ''; } };

async function conferirConta(usuario: any, quem: string, titulo: number) {
  // lê com o login de quem clicou: só confere quem enxerga a conta
  const { data: t } = await usuario.from('titulos_pagar').select('id, valor, data_vencimento, codigo_barras, origem_ref').eq('id', titulo).maybeSingle();
  const f = t?.origem_ref?.fonte; if (!f) throw new Error('Esta conta não tem documento de origem');
  let balde = 'contabil', caminho = '', nome = String(f.documento || '');
  if (f.documento_id) { const { data: d } = await db.from('documentos_contabeis').select('caminho').eq('id', f.documento_id).maybeSingle(); caminho = d?.caminho || ''; }
  else { const { data: a } = await db.from('titulos_anexos').select('caminho, nome').eq('tipo', 'pagar').eq('titulo_id', t.id).is('criado_por', null).order('id', { ascending: false }).limit(1); balde = 'financeiro'; caminho = a?.[0]?.caminho || ''; nome = a?.[0]?.nome || ''; }
  const { data: arq } = caminho ? await db.storage.from(balde).download(caminho) : { data: null };
  if (!arq) throw new Error('Não achei o PDF do documento');
  const r = conferirDocumento({ valor: Number(t.valor), vencimento: t.data_vencimento, barras: t.codigo_barras }, await textoPdf(new Uint8Array(await arq.arrayBuffer())), nome);
  const { data, error } = await db.rpc('titulo_conferencia_gravar', { p_titulo: t.id, p_por: quem, p_ok: r.ok, p_texto: r.texto, p_valor: r.valorCerto });
  if (error) throw new Error(error.message);
  return data;
}

async function receber(chave: string, req: Request) {
  const m = chave.match(/^(\d{1,9})\.[0-9a-f]{48}$/); if (!m) return resp({ erro: 'Chave inválida' }, 401);
  const conta = Number(m[1]);
  const { data: hash } = await db.rpc('leitor_faturas_chave_ler', { p_conta: conta });
  if (!hash || !igual(String(hash), await sha256(chave))) return resp({ erro: 'Chave inválida' }, 401);
  const { data: cfg } = await db.from('leitor_faturas').select('*').eq('conta_variavel_id', conta).maybeSingle();
  if (!cfg || cfg.situacao === 'desligado') return resp({ erro: 'Leitor desligado no sistema' }, 403);
  const situacao = async (s: string) => { await db.from('leitor_faturas').update({ situacao: 'ativo', ultima_conexao: agora(), ultimo_status: s, atualizado_em: agora() }).eq('conta_variavel_id', conta); };
  const falha = async (t: string, s = 422) => { await situacao('Erro: ' + t); return resp({ erro: t }, s); };

  const texto = await req.text(); if (texto.length > 14_000_000) return falha('fatura grande demais', 413);
  let body: any; try { body = JSON.parse(texto); } catch { return resp({ erro: 'Envio inválido' }, 400); }
  if (body?.vazio) { await situacao('OK · e-mail lido, nenhuma fatura nos últimos 35 dias'); return resp({ ok: true }); }
  const e = body?.fatura; if (!e?.id || !/^[\w-]{6,64}$/.test(e.id) || !Number.isFinite(e.recebido)) return resp({ erro: 'Envio inválido' }, 400);
  const f = lerFatura(String(e.corpo ?? '')); if (!f) return falha('a EDP mudou o formato do e-mail e não consegui ler a fatura');

  let problema = conferir(f, cfg);
  if (/\b(dkim|dmarc)=fail\b/i.test(String(e.assinatura ?? '')) && !/\b(dkim|dmarc)=pass\b/i.test(e.assinatura)) problema = 'ATENÇÃO, o e-mail não passou na checagem de remetente (pode ser golpe)';
  let pdf: Uint8Array | null = null, barras: string | null = null;
  if (e.pdf?.dados) try {
    pdf = Uint8Array.from(atob(e.pdf.dados), c => c.charCodeAt(0));
    if (new TextDecoder('latin1').decode(pdf.slice(0, 5)) !== '%PDF-') pdf = null;
    else barras = lerBoleto(await textoPdf(pdf), f.valor);
  } catch (x) { console.error('pdf', (x as Error).message); }

  const { data: r, error } = await db.rpc('fatura_email_receber', { p_conta: conta, p_mensagem: e.id, p_recebido: new Date(e.recebido).toISOString(), p_mes: f.mes, p_vencimento: f.vencimento,
    p_valor: f.valor, p_pix: f.pix, p_barras: barras, p_problema: problema });
  if (error) { console.error(error.message); return falha('não lançou a fatura ' + f.mes, 500); }
  let semPdf = '';
  if (r.titulo_id && r.resultado !== 'conferir') try {
    if (!pdf) throw new Error('PDF não veio');
    const { data: t } = await db.from('titulos_pagar').select('empresa_id').eq('id', r.titulo_id).single();
    await anexar(r.titulo_id, t!.empresa_id, String(e.pdf.nome || 'fatura.pdf'), pdf);
  } catch (x) { semPdf = ' · sem o PDF: ' + curto((x as Error).message, 120); }
  const nomes: Record<string, string> = { lancada: 'lançada', corrigida: 'corrigida pela fatura', conferida: 'já estava lançada, conferida', paga: 'já estava paga', conferir: 'NÃO lançada, ver recado' };
  await situacao(`OK · fatura ${f.mes} ${nomes[r.resultado]}${semPdf}`);
  return resp({ ok: true, resultado: r.resultado });
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...cors, 'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') ?? cors['Access-Control-Allow-Headers'] } });
  if (req.method !== 'POST') return resp({ erro: 'Método não permitido' }, 405);
  try {
    if (Number(req.headers.get('content-length') || 0) > 14_000_000) return resp({ erro: 'Envio grande demais' }, 413);
    const chave = req.headers.get('x-leitor-chave'); if (chave) return await receber(chave.trim(), req);
    const usuario = createClient(Deno.env.get('SUPABASE_URL')!, chavePublica(), { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
    const { data: quem } = await usuario.auth.getUser(); if (!quem?.user?.id) return resp({ erro: 'Entre no sistema' }, 401);
    const body = await req.json().catch(() => ({}));
    if (body.acao === 'conferir') { try { return resp({ ...(await conferirConta(usuario, quem.user.id, Number(body.titulo))) }); } catch (e) { return resp({ erro: curto((e as Error).message) }, 400); } }
    const { data: admin } = await usuario.rpc('eh_admin'); if (admin !== true) return resp({ erro: 'Só o administrador gera o script' }, 403);
    if (body.acao !== 'script') return resp({ erro: 'Ação desconhecida' }, 400);
    try { return resp({ ok: true, ...(await gerarScript(Number(body.conta), quem.user.id)) }); } catch (e) { return resp({ erro: curto((e as Error).message) }, 400); }
  } catch (e) { console.error('faturas-email', (e as Error).message); return resp({ erro: 'Erro interno' }, 500); }
});
