// ERP NOX · fiscal-consulta — notas fiscais de saída das contas do Mercado Livre e da Shopee (só leitura nas APIs).
// Usada para conferir as notas de saída com a apuração da contabilidade. Só aceita GET nas APIs e só com a chave interna.
//   POST { acao: 'sincronizar', de?, ate? }                → guarda as notas em notas_fiscais_saida (padrão: últimos 45 dias;
//                                                             agendada todo dia 6h20, SQL 258). Continua sozinha se passar do tempo.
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

/* ---------- Sincronizar: guarda as notas em notas_fiscais_saida (+ destinatário, uso fiscal) ---------- */
// Cada etapa: { tipo: 'ml'|'shopee', canal_id, de, ate, offset? }. Para perto do limite de tempo e chama a si mesma com o resto.
type Etapa = { tipo: 'ml' | 'shopee'; canal_id: number; de: string; ate: string; offset?: number; cursor?: string };
const COMPARAR = ['pedido_situacao', 'situacao', 'emitida_em', 'cancelada_em', 'numero', 'valor', 'icms', 'difal_destino', 'fcp_destino', 'pis', 'cofins', 'pedido_externo'];
const n2 = (v: unknown) => v == null || v === '' ? null : Math.round(Number(v) * 100) / 100;
const dia = (d: Date) => d.toISOString().slice(0, 10);

async function gravar(todas: Record<string, unknown>[], dests: Record<string, unknown>[]) {
  // vendas do mesmo carrinho (pack) dividem uma nota só: fica uma linha por chave
  const linhas = [...new Map(todas.map(l => [l.chave, l])).values()];
  dests = [...new Map(dests.map(d => [d.chave, d])).values()];
  if (!linhas.length) return 0;
  const { data: ja } = await db.from('notas_fiscais_saida').select(['chave', ...COMPARAR].join(',')).in('chave', linhas.map(l => l.chave as string));
  const mapa = new Map((ja ?? []).map((x: Record<string, unknown>) => [x.chave, x]));
  const iguais = (a: Record<string, unknown>, b: Record<string, unknown>) => COMPARAR.every(k =>
    k.endsWith('_em') ? (a[k] ? Date.parse(String(a[k])) : null) === (b[k] ? Date.parse(String(b[k])) : null)
      : ['valor', 'icms', 'difal_destino', 'fcp_destino', 'pis', 'cofins'].includes(k) ? n2(a[k]) === n2(b[k]) : String(a[k] ?? '') === String(b[k] ?? ''));
  const mudou = linhas.filter(l => !mapa.has(l.chave) || !iguais(mapa.get(l.chave) as Record<string, unknown>, l));   // só grava o que mudou
  if (mudou.length) {
    const { error } = await db.from('notas_fiscais_saida').upsert(mudou.map(l => ({ ...l, buscado_em: new Date().toISOString() })), { onConflict: 'chave' });
    if (error) throw new Error(error.message);
  }
  const novosDest = dests.filter(d => !mapa.has(d.chave));
  if (novosDest.length) await db.from('notas_fiscais_destinatarios').upsert(novosDest, { onConflict: 'chave', ignoreDuplicates: true });
  return mudou.length;
}

function linhaML(inv: Record<string, any>, canal: number, empresa: number, pedido: Record<string, any>) {
  const a = inv.attributes ?? {}, fd = inv.fiscal_data ?? {}, rc = inv.recipient ?? {}, tot: Record<string, number> = {};
  for (const f of fd.fiscal_amounts ?? []) for (const [k, v] of Object.entries(f.attributes ?? {})) if (typeof v === 'number') tot[k] = (tot[k] ?? 0) + v;
  const cfops = [...new Set((inv.items ?? []).map((i: any) => i.fiscal_data?.attributes?.cfop).filter(Boolean))] as string[];
  const st = String(inv.status ?? '').toLowerCase();
  const situacao = a.cancellation_date || st.includes('cancel') ? 'cancelada' : st === 'authorized' ? 'autorizada' : st.includes('reject') || st.includes('error') ? 'rejeitada' : 'pendente';
  const linha = { chave: a.invoice_key, empresa_id: empresa, canal_id: canal, origem: 'ml', pedido_externo: String(pedido.id), pedido_situacao: pedido.status ?? null,
    emissor_id: inv.id != null ? String(inv.id) : null, numero: inv.invoice_number ?? null, serie: inv.invoice_series ?? null, situacao,
    emitida_em: inv.issued_date ?? null, autorizada_em: a.authorization_date ?? null, cancelada_em: a.cancellation_date ?? null,
    transacao: fd.transaction_type ?? null, cliente_tipo: fd.customer_type ?? null, uf_destino: rc.address?.state ?? null,
    ie_destino: rc.identifications?.ie_type ?? null, logistica: inv.shipment?.logistic_type ?? null, cfops,
    valor: n2(inv.amount), valor_itens: n2(inv.items_amount), base_icms: n2(tot.vbc), icms: n2(tot.vicms), difal_destino: n2(tot.vicmsufdest),
    fcp_destino: n2(tot.vfcpufdest), difal_origem: n2(tot.vicmsufremet), icms_st: n2(tot.vst), pis: n2(tot.vpis), cofins: n2(tot.vcofins), ipi: n2(tot.vipi),
    referencias: (a.reference_invoices?.length ? a.reference_invoices : a.reference_invoice ? [a.reference_invoice] : null) };
  const id = rc.identifications ?? {};
  const dest = { chave: a.invoice_key, nome: rc.name ?? null, documento: id.cpf ?? id.cnpj ?? null, ie: id.ie ?? null, endereco: rc.address ?? null };
  return { linha, dest };
}

async function etapaML(e: Etapa, inicio: number): Promise<Etapa | null> {
  const { data: conta } = await db.from('ml_contas').select('*').eq('canal_id', e.canal_id).maybeSingle();
  const { data: canal } = await db.from('canais_venda').select('empresa_id').eq('id', e.canal_id).maybeSingle();
  if (!conta || !canal) return null;
  const token = await tokenML(conta);
  const get = async (p: string) => {        // repete quando o ML pede calma (429) ou falha (5xx)
    for (let t = 0; ; t++) {
      const r = await fetch(ML_API + p, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'x-format-new': 'true' } });
      if ((r.status !== 429 && r.status < 500) || t >= 4) return r;
      await r.body?.cancel(); await new Promise(ok => setTimeout(ok, 1000 * 2 ** t));
    }
  };
  let offset = e.offset ?? 0;
  for (;;) {
    if (Date.now() - inicio > 110_000) return { ...e, offset };
    const r = await get(`/orders/search?seller=${conta.ml_user_id}&order.date_created.from=${e.de}T00:00:00.000-03:00&order.date_created.to=${e.ate}T23:59:59.999-03:00&sort=date_asc&limit=50&offset=${offset}`);
    if (!r.ok) throw new Error(`ML orders ${r.status}`);
    const pag = await r.json(), lista: any[] = pag.results ?? [];
    if (!lista.length) return null;
    // pula as vendas cuja nota já está guardada com a mesma situação da venda
    const { data: ja } = await db.from('notas_fiscais_saida').select('pedido_externo, pedido_situacao').eq('canal_id', e.canal_id).in('pedido_externo', lista.map(o => String(o.id)));
    const igual = new Set((ja ?? []).map((x: any) => `${x.pedido_externo}|${x.pedido_situacao}`));
    const buscar = lista.filter(o => !igual.has(`${o.id}|${o.status}`));
    const linhas: Record<string, unknown>[] = [], dests: Record<string, unknown>[] = [];
    for (let i = 0; i < buscar.length; i += 4) {
      await Promise.all(buscar.slice(i, i + 4).map(async o => {
        const ri = await get(`/users/${conta.ml_user_id}/invoices/orders/${o.id}`);
        if (!ri.ok) { await ri.body?.cancel(); if (ri.status !== 404) console.error('fiscal nota ML', o.id, ri.status); return; }   // 404 = venda sem nota
        const inv = await ri.json();
        if (!inv?.attributes?.invoice_key) return;
        const { linha, dest } = linhaML(inv, e.canal_id, canal.empresa_id, o);
        linhas.push(linha); dests.push(dest);
      }));
    }
    await gravar(linhas, dests);
    offset += lista.length;
    if (offset >= (pag.paging?.total ?? 0)) return null;
  }
}

async function etapaShopee(e: Etapa, inicio: number): Promise<Etapa | null> {
  const { data: conta } = await db.from('shopee_contas').select('*').limit(1).maybeSingle();
  const { data: canal } = await db.from('canais_venda').select('empresa_id').eq('id', e.canal_id).maybeSingle();
  if (!conta || !canal) return null;
  const token = await tokenShopee(conta);
  const get = async (caminho: string, params: Record<string, unknown>) => {
    const ts = agora(), sign = await assinar(`${PARTNER_ID()}${caminho}${ts}${token}${conta.shop_id}`);
    const q = new URLSearchParams({ partner_id: String(PARTNER_ID()), timestamp: String(ts), sign, access_token: token, shop_id: String(conta.shop_id),
      ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
    const j = await (await fetch(`${SHOPEE_API}${caminho}?${q}`)).json();
    if (j.error) throw new Error(`Shopee ${j.error}: ${j.message ?? ''}`);
    return j.response ?? {};
  };
  // a Shopee aceita no máximo 15 dias por consulta: anda em janelas
  let de = new Date(e.de + 'T00:00:00-03:00'); const fim = new Date(e.ate + 'T23:59:59-03:00'); let cursor = e.cursor ?? '';
  while (de <= fim) {
    const ate = new Date(Math.min(de.getTime() + 15 * 864e5 - 1000, fim.getTime()));
    for (;;) {
      if (Date.now() - inicio > 110_000) return { ...e, de: dia(new Date(de.getTime() - 3 * 36e5)), cursor };
      const r = await get('/api/v2/order/get_order_list', { time_range_field: 'create_time', time_from: Math.floor(de.getTime() / 1000), time_to: Math.floor(ate.getTime() / 1000), page_size: 50, cursor });
      const sns = (r.order_list ?? []).map((o: any) => o.order_sn);
      if (sns.length) {
        const d = await get('/api/v2/order/get_order_detail', { order_sn_list: sns.join(','), response_optional_fields: 'invoice_data,order_status,total_amount,create_time' });
        const linhas = (d.order_list ?? []).filter((o: any) => o.invoice_data?.access_key).map((o: any) => {
          const iv = o.invoice_data, ch = String(iv.access_key), st = String(iv.status ?? '').toLowerCase();
          return { chave: ch, empresa_id: canal.empresa_id, canal_id: e.canal_id, origem: 'shopee', pedido_externo: o.order_sn, pedido_situacao: o.order_status ?? null,
            // a Shopee devolve número, série, data e valor vazios (0 / ''): tira da chave e do pedido
            numero: Number(iv.number || ch.slice(25, 34)) || null, serie: String(iv.series_number || Number(ch.slice(22, 25))),
            situacao: st.includes('cancel') ? 'cancelada' : st.includes('fail') || st.includes('reject') ? 'rejeitada' : 'autorizada',
            emitida_em: new Date(Number(iv.issue_date || o.create_time) * 1000).toISOString(), transacao: 'sale',
            valor: n2(iv.total_value || o.total_amount), valor_itens: n2(iv.products_total_value || null) };
        });
        await gravar(linhas, []);
      }
      if (!r.more) { cursor = ''; break; }
      cursor = r.next_cursor;
    }
    de = new Date(ate.getTime() + 1000);
  }
  return null;
}

async function sincronizar(corpo: Record<string, any>, chave: string) {
  const inicio = Date.now(), hoje = new Date(Date.now() - 3 * 36e5);
  const de = /^\d{4}-\d{2}-\d{2}$/.test(corpo.de ?? '') ? corpo.de : dia(new Date(hoje.getTime() - 45 * 864e5));
  const ate = /^\d{4}-\d{2}-\d{2}$/.test(corpo.ate ?? '') ? corpo.ate : dia(hoje);
  const fila: Etapa[] = corpo.etapas ?? [
    { tipo: 'ml', canal_id: 1, de, ate }, { tipo: 'ml', canal_id: 2, de, ate }, { tipo: 'shopee', canal_id: 3, de, ate }];
  while (fila.length) {
    let resto: Etapa | null = null;
    try { resto = fila[0].tipo === 'ml' ? await etapaML(fila[0], inicio) : await etapaShopee(fila[0], inicio); }
    catch (e) { console.error('fiscal sincronizar', fila[0], String(e)); }
    if (resto) { fila[0] = resto; break; }
    fila.shift();
  }
  if (fila.length)   // continua numa nova chamada (limite de tempo da função)
    await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/fiscal-consulta`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-nox-chave': chave },
      body: JSON.stringify({ acao: 'sincronizar', etapas: fila }) });
  else await db.rpc('notas_saida_ligar_pedidos');
}

Deno.serve(async req => {
  const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
  const c = req.headers.get('x-nox-chave') ?? '';
  if (!cfg?.valor || c.length !== cfg.valor.length || c !== cfg.valor) return json({ erro: 'não autorizado' }, 401);
  const corpo = await req.json().catch(() => ({}));
  if (corpo.acao === 'sincronizar') {
    // @ts-ignore EdgeRuntime existe no Supabase
    EdgeRuntime.waitUntil(sincronizar(corpo, cfg.valor));
    return json({ ok: true });
  }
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
