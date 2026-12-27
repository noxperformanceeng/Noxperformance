// ERP NOX · funções comuns da integração com o Mercado Livre (somente leitura)
// Os acessos (tokens) ficam na tabela ml_contas, que só o servidor lê. Nada disso vai para o navegador.
import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { chaveServidor } from './chaves.ts';

export const ML_API = 'https://api.mercadolibre.com';
export const MP_API = 'https://api.mercadopago.com';
export const REDIRECT_URI = 'https://qijeqdfhwwruhoruvvgb.supabase.co/functions/v1/ml-auth';

export const CLIENT_ID = () => Deno.env.get('ML_CLIENT_ID') ?? '';
export const CLIENT_SECRET = () => Deno.env.get('ML_CLIENT_SECRET') ?? '';

export function adminDb(): SupabaseClient {
  return createClient(Deno.env.get('SUPABASE_URL')!, chaveServidor(), { auth: { persistSession: false } });
}

export type Conta = { id: number; canal_id: number; ml_user_id: number; access_token: string; refresh_token: string; expira_em: string };

async function trocarToken(params: Record<string, string>) {
  const r = await fetch(`${ML_API}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: CLIENT_ID(), client_secret: CLIENT_SECRET(), ...params }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`ML oauth ${r.status}: ${j.error ?? ''} ${j.message ?? ''}`.trim());
  return j as { access_token: string; refresh_token: string; expires_in: number; user_id: number; scope: string };
}

export function trocarCodigo(code: string) {
  return trocarToken({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI });
}

// Devolve um token válido; renova quando faltam menos de 10 min. O refresh token é de uso único:
// se outra execução já renovou, relê a conta e usa o token novo.
export async function tokenValido(db: SupabaseClient, conta: Conta): Promise<string> {
  if (conta.expira_em && Date.parse(conta.expira_em) - Date.now() > 10 * 60 * 1000) return conta.access_token;
  try {
    const t = await trocarToken({ grant_type: 'refresh_token', refresh_token: conta.refresh_token });
    const expira = new Date(Date.now() + t.expires_in * 1000).toISOString();
    await db.from('ml_contas').update({ access_token: t.access_token, refresh_token: t.refresh_token, expira_em: expira, situacao: 'ativo', ultimo_erro: null, atualizado_em: new Date().toISOString() }).eq('id', conta.id);
    conta.access_token = t.access_token; conta.refresh_token = t.refresh_token; conta.expira_em = expira;
    return t.access_token;
  } catch (e) {
    const { data } = await db.from('ml_contas').select('*').eq('id', conta.id).single();
    if (data && data.refresh_token !== conta.refresh_token && Date.parse(data.expira_em) > Date.now()) { Object.assign(conta, data); return data.access_token; }
    await db.from('ml_contas').update({ situacao: 'erro', ultimo_erro: String(e).slice(0, 500) }).eq('id', conta.id);
    throw e;
  }
}

export async function mlGet(token: string, caminho: string, base = ML_API, extra: Record<string, string> = {}) {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const r = await fetch(base + caminho, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...extra } });
    if (r.status === 429 || r.status >= 500) { await new Promise(ok => setTimeout(ok, 800 * (tentativa + 1))); continue; }
    if (r.status === 404) return null;
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`GET ${caminho} ${r.status}: ${j?.message ?? ''}`);
    return j;
  }
  throw new Error(`GET ${caminho}: muitas tentativas`);
}

// Lê vários anúncios, um por vez (n ao mesmo tempo). O ML desligou a consulta em lote (/items?ids=…: 410 Gone, dez/2026).
// falhas = leituras que deram erro (anúncio que não existe mais, 404, não conta).
// deno-lint-ignore no-explicit-any
export async function lerItens(token: string, ids: string[], campos: string, n = 8): Promise<{ itens: any[]; falhas: number }> {
  // deno-lint-ignore no-explicit-any
  const itens: any[] = []; let i = 0, falhas = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < ids.length) {
      const id = ids[i++];
      try { const b = await mlGet(token, `/items/${id}?attributes=${campos}`); if (b?.id) itens.push(b); } catch { falhas++; }
    }
  }));
  return { itens, falhas };
}

// Busca a venda completa (pedido + custos do envio + pagamentos no Mercado Pago), guarda o bruto e processa
export async function buscarEGravarVenda(db: SupabaseClient, conta: Conta, orderId: string | number) {
  const token = await tokenValido(db, conta);
  const ordem = await mlGet(token, `/orders/${orderId}`, ML_API, { 'x-format-new': 'true' });
  if (!ordem) return null;
  let envioCustos = null, envio = null;
  if (ordem.shipping?.id) {
    envioCustos = await mlGet(token, `/shipments/${ordem.shipping.id}/costs`).catch(() => null);
    envio = await mlGet(token, `/shipments/${ordem.shipping.id}`, ML_API, { 'x-format-new': 'true' }).catch(() => null);
    if (envio && envioCustos) envioCustos.logistic_type = envio.logistic?.type ?? envio.logistic_type ?? null;
    if (envio && envioCustos) envioCustos.tracking_number = envio.tracking_number ?? null;
  }
  const pagamentos = [];
  for (const p of ordem.payments ?? []) {
    const det = await mlGet(token, `/v1/payments/${p.id}`, MP_API).catch(() => null);
    pagamentos.push(det ?? p);
  }
  const { error } = await db.from('ml_pedidos_brutos').upsert({ ml_order_id: ordem.id, canal_id: conta.canal_id, ordem, envio_custos: envioCustos, envio, pagamentos, buscado_em: new Date().toISOString(), processado_em: null });
  if (error) throw error;
  const { error: e2 } = await db.rpc('processar_pedido_ml', { p_ml_order_id: ordem.id });
  if (e2) { await db.from('ml_pedidos_brutos').update({ erro: e2.message }).eq('ml_order_id', ordem.id); throw e2; }
  await db.rpc('ml_atualizar_etapa', { p_ml_order_id: ordem.id });   // etapa do envio (pago, enviado, entregue…)
  if (envioCustos?.tracking_number) await db.from('pedidos_venda').update({ codigo_rastreio: envioCustos.tracking_number }).eq('canal_id', conta.canal_id).eq('numero_externo', String(ordem.id));
  return ordem.id;
}

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

/* ---------- Perguntas dos anúncios ---------- */
type Pergunta = { id: number; item_id: string; text: string; status: string; date_created: string; from?: { id?: number };
  answer?: { text: string; status?: string; date_created: string } | null; deleted_from_listing?: boolean };
// pergunta tirada do anúncio (apagada/moderada) continua "UNANSWERED" na API, mas não aparece mais no ML: trata como apagada
const situacaoDe = (q: Pergunta) => q.deleted_from_listing ? 'DELETED' : q.status;

// Guarda (ou atualiza) a pergunta. Resposta que veio do ML sem ter saído do sistema = respondida "no ML".
export async function gravarPerguntas(db: SupabaseClient, conta: Conta, qs: Pergunta[]) {
  if (!qs.length) return 0;
  const ids = qs.map(q => q.id);
  const { data: ja } = await db.from('ml_perguntas').select('id, texto, situacao, resposta, resposta_origem').in('id', ids);
  const ant = new Map((ja ?? []).map(r => [Number(r.id), r]));
  // só grava o que é novo ou mudou (regravar igual enche o banco à toa)
  const mudou = (q: Pergunta) => { const a = ant.get(Number(q.id));
    return !a || a.situacao !== situacaoDe(q) || (a.resposta ?? null) !== (q.answer?.text ?? null) || a.texto !== q.text; };
  const linhas = qs.filter(mudou).map(q => {
    const a = ant.get(Number(q.id)), resp = q.answer?.text ?? null;
    return {
      id: q.id, canal_id: conta.canal_id, item_id: q.item_id, texto: q.text, comprador_id: q.from?.id ?? null,
      criada_em: q.date_created, situacao: situacaoDe(q), resposta: resp, respondida_em: q.answer?.date_created ?? null,
      resposta_origem: resp ? (a?.resposta_origem ?? 'ml') : null, atualizado_em: new Date().toISOString()
    };
  });
  if (!linhas.length) return 0;
  const { error } = await db.from('ml_perguntas').upsert(linhas);
  if (error) throw error;
  return linhas.length;
}

// Atualiza título, link, foto e preço dos anúncios (um a um: o ML desligou a consulta em lote)
export async function atualizarItens(db: SupabaseClient, conta: Conta, itemIds: string[]) {
  const token = await tokenValido(db, conta);
  const unicos = [...new Set(itemIds.filter(Boolean))];
  for (let i = 0; i < unicos.length; i += 100) {
    const { itens } = await lerItens(token, unicos.slice(i, i + 100), 'id,title,permalink,thumbnail,price,status');
    const linhas = itens.map(b => ({
      item_id: b.id, canal_id: conta.canal_id, titulo: b.title, link: b.permalink,
      foto: String(b.thumbnail ?? '').replace(/^http:/, 'https:'), preco: b.price, situacao: b.status,
      atualizado_em: new Date().toISOString()
    }));
    if (linhas.length) await db.from('ml_itens').upsert(linhas);
  }
}

// Pergunta avulsa (aviso do ML): busca, guarda e garante o anúncio na lista
export async function buscarEGravarPergunta(db: SupabaseClient, conta: Conta, perguntaId: string | number) {
  const token = await tokenValido(db, conta);
  const q = await mlGet(token, `/questions/${perguntaId}?api_version=4`);
  if (!q) return null;
  await gravarPerguntas(db, conta, [q]);
  if (q.deleted_from_listing) return q.id;
  const { data: it } = await db.from('ml_itens').select('item_id').eq('item_id', q.item_id).maybeSingle();
  if (!it) await atualizarItens(db, conta, [q.item_id]);
  if (q.status === 'UNANSWERED' && !q.deleted_from_listing) {
    // pergunta nova: pede a sugestão de resposta da IA (função ml-perguntas)
    const { data: p } = await db.from('ml_perguntas').select('sugestao, sugestao_em').eq('id', q.id).maybeSingle();
    if (!p?.sugestao && !p?.sugestao_em) {
      const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
      await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/ml-perguntas`, { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-nox-chave': cfg?.valor ?? '' }, body: JSON.stringify({ acao: 'sugerir', id: q.id }) }).catch(() => null);
    }
  }
  return q.id;
}
