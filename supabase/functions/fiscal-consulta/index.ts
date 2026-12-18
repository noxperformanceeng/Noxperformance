// ERP NOX · fiscal-consulta — SOMENTE LEITURA das notas fiscais nas contas do Mercado Livre e da Shopee.
// Usada para conferir as notas de saída com a apuração da contabilidade. Não grava nada no banco além de
// renovar o token de acesso (igual às outras integrações). Só aceita GET nas APIs e só com a chave interna.
//   POST { acao: 'ml', canal_id, caminho }                  → GET na API do ML (ex.: /orders/123)
//   POST { acao: 'shopee', caminho, params }                → GET assinado na Shopee (ex.: /api/v2/order/get_order_detail)
// Resposta: { status, tipo, corpo } (corpo em texto; JSON ou XML como veio)
import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { chaveServidor } from '../_shared/chaves.ts';

const ML_API = 'https://api.mercadolibre.com';
const SHOPEE_API = 'https://partner.shopeemobile.com';
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const db: SupabaseClient = createClient(Deno.env.get('SUPABASE_URL')!, chaveServidor(), { auth: { persistSession: false } });

/* ---------- Mercado Livre ---------- */
type ContaML = { id: number; canal_id: number; ml_user_id: number; access_token: string; refresh_token: string; expira_em: string };
async function tokenML(conta: ContaML): Promise<string> {
  if (conta.expira_em && Date.parse(conta.expira_em) - Date.now() > 10 * 60 * 1000) return conta.access_token;
  try {
    const r = await fetch(`${ML_API}/oauth/token`, { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ client_id: Deno.env.get('ML_CLIENT_ID') ?? '', client_secret: Deno.env.get('ML_CLIENT_SECRET') ?? '',
        grant_type: 'refresh_token', refresh_token: conta.refresh_token }) });
    const t = await r.json();
    if (!r.ok) throw new Error(`ML oauth ${r.status}`);
    const expira = new Date(Date.now() + t.expires_in * 1000).toISOString();
    await db.from('ml_contas').update({ access_token: t.access_token, refresh_token: t.refresh_token, expira_em: expira, situacao: 'ativo', ultimo_erro: null, atualizado_em: new Date().toISOString() }).eq('id', conta.id);
    return t.access_token;
  } catch (e) {
    // outra execução pode ter renovado antes (o refresh token é de uso único): relê
    const { data } = await db.from('ml_contas').select('*').eq('id', conta.id).single();
    if (data && data.refresh_token !== conta.refresh_token && Date.parse(data.expira_em) > Date.now()) return data.access_token;
    throw e;
  }
}

/* ---------- Shopee ---------- */
type ContaShopee = { id: number; shop_id: number; access_token: string; refresh_token: string; expira_em: string };
const PARTNER_ID = () => Number((Deno.env.get('SHOPEE_PARTNER_ID') ?? '2054327').trim());
const PARTNER_KEY = () => (Deno.env.get('SHOPEE_PARTNER_KEY') ?? '').trim();
const agora = () => Math.floor(Date.now() / 1000);
async function assinar(base: string) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(PARTNER_KEY()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(base)))].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function tokenShopee(conta: ContaShopee): Promise<string> {
  if (conta.expira_em && Date.parse(conta.expira_em) - Date.now() > 15 * 60 * 1000) return conta.access_token;
  const path = '/api/v2/auth/access_token/get', ts = agora(), sign = await assinar(`${PARTNER_ID()}${path}${ts}`);
  try {
    const r = await fetch(`${SHOPEE_API}${path}?partner_id=${PARTNER_ID()}&timestamp=${ts}&sign=${sign}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: conta.refresh_token, shop_id: conta.shop_id, partner_id: PARTNER_ID() }) });
    const t = await r.json();
    if (!r.ok || t.error) throw new Error(`Shopee token ${t.error ?? r.status}`);
    const expira = new Date(Date.now() + t.expire_in * 1000).toISOString();
    await db.from('shopee_contas').update({ access_token: t.access_token, refresh_token: t.refresh_token, expira_em: expira,
      refresh_expira_em: new Date(Date.now() + 30 * 864e5).toISOString(), situacao: 'ativo', ultimo_erro: null, atualizado_em: new Date().toISOString() }).eq('id', conta.id);
    return t.access_token;
  } catch (e) {
    const { data } = await db.from('shopee_contas').select('*').eq('id', conta.id).single();
    if (data && data.refresh_token !== conta.refresh_token && Date.parse(data.expira_em) > Date.now()) return data.access_token;
    throw e;
  }
}

Deno.serve(async req => {
  const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
  const c = req.headers.get('x-nox-chave') ?? '';
  if (!cfg?.valor || c.length !== cfg.valor.length || c !== cfg.valor) return json({ erro: 'não autorizado' }, 401);
  const corpo = await req.json().catch(() => ({}));
  const caminho = String(corpo.caminho ?? '');
  if (!caminho.startsWith('/') || /oauth|auth\//i.test(caminho)) return json({ erro: 'caminho inválido' }, 400);
  try {
    let r: Response;
    if (corpo.acao === 'ml') {
      const { data: conta } = await db.from('ml_contas').select('*').eq('canal_id', Number(corpo.canal_id)).maybeSingle();
      if (!conta) return json({ erro: 'conta do ML não achada' }, 404);
      r = await fetch(ML_API + caminho, { headers: { Authorization: `Bearer ${await tokenML(conta)}`, Accept: corpo.accept ?? 'application/json', 'x-format-new': 'true' } });
    } else if (corpo.acao === 'shopee') {
      const { data: conta } = await db.from('shopee_contas').select('*').limit(1).maybeSingle();
      if (!conta) return json({ erro: 'conta da Shopee não achada' }, 404);
      const token = await tokenShopee(conta), ts = agora();
      const sign = await assinar(`${PARTNER_ID()}${caminho}${ts}${token}${conta.shop_id}`);
      const q = new URLSearchParams({ partner_id: String(PARTNER_ID()), timestamp: String(ts), sign, access_token: token, shop_id: String(conta.shop_id),
        ...Object.fromEntries(Object.entries(corpo.params ?? {}).map(([k, v]) => [k, String(v)])) });
      r = await fetch(`${SHOPEE_API}${caminho}?${q}`);
    } else return json({ erro: 'ação desconhecida' }, 400);
    const texto = await r.text();
    return json({ status: r.status, tipo: r.headers.get('content-type'), corpo: texto.slice(0, 400_000) });
  } catch (e) {
    return json({ erro: String((e as Error).message ?? e) }, 500);
  }
});
