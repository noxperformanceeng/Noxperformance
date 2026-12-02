// ERP NOX · ml-full — estoque dos anúncios no Full do Mercado Livre (Reposição Full)
// Só chamada interna (banco/agendamento, chave x-nox-chave). Só LÊ do ML: nada é alterado nos anúncios.
//  · coletar: lê os anúncios ativos e pausados de cada conta; os que têm estoque no Full (inventory_id) têm o estoque
//    do centro de distribuição lido em /inventories/{id}/stock/fulfillment e gravado em ml_full_estoque, junto com o
//    estoque total do anúncio e a logística atual (fulfillment = Full; outra = vendendo pelo estoque próprio).
//    Depois recalcula vendas/média (ml_full_recalcular) e manda os avisos (ml_full_avisar).
import { adminDb, mlGet, tokenValido, Conta } from '../_shared/ml.ts';

const resp = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
type Db = ReturnType<typeof adminDb>;
type Attr = { id: string; value_name?: string | null };
const skuDe = (attrs: Attr[] | undefined, campo?: string | null) =>
  (attrs ?? []).find(a => a.id === 'SELLER_SKU')?.value_name?.trim() || campo?.trim() || null;

async function idsDaConta(token: string, uid: number, status: string) {
  const ids: string[] = []; let scroll = '';
  for (let p = 0; p < 60; p++) {
    const r = await mlGet(token, `/users/${uid}/items/search?status=${status}&search_type=scan&limit=100${scroll ? `&scroll_id=${encodeURIComponent(scroll)}` : ''}`);
    const lote: string[] = r?.results ?? []; if (!lote.length) break;
    ids.push(...lote); scroll = r.scroll_id; if (!scroll) break;
  }
  return ids;
}

async function coletarConta(db: Db, conta: Conta & { ml_user_id: number }) {
  const token = await tokenValido(db, conta), uid = conta.ml_user_id;
  const ids = [...new Set([...(await idsDaConta(token, uid, 'active')), ...(await idsDaConta(token, uid, 'paused'))])];
  const { data: liga } = await db.from('anuncios').select('anuncio_id, variacao_id, produto_id').eq('canal_id', conta.canal_id);
  const produto = new Map((liga ?? []).map(a => [`${a.anuncio_id}:${a.variacao_id ?? ''}`, a.produto_id]));
  const linhas: Record<string, unknown>[] = [];
  let falhasLeitura = 0;
  const campos = 'attributes=id,title,status,sub_status,price,permalink,thumbnail,inventory_id,available_quantity,shipping,variations,attributes,seller_custom_field';
  for (let i = 0; i < ids.length; i += 20) {
    const lote = ids.slice(i, i + 20);
    let r = await mlGet(token, `/items?ids=${lote.join(',')}&${campos}`).catch(() => null);
    // lote recusado: lê um a um (anúncio que falhar conta como falha: nada é desativado nesta leitura)
    if (!Array.isArray(r)) {
      r = [];
      for (const id of lote) {
        const b = await mlGet(token, `/items/${id}?${campos}`).catch(() => undefined);
        if (b === undefined) falhasLeitura++; else if (b) r.push({ code: 200, body: b });
      }
    }
    for (const x of r) {
      if (x.code !== 200) { if (x.code !== 404 && x.code !== 403) falhasLeitura++; continue; }
      const b = x.body;
      const vars = (b.variations ?? []) as Record<string, any>[];
      const doFull = !!b.inventory_id || vars.some(v => v.inventory_id) || b.shipping?.logistic_type === 'fulfillment';
      if (!doFull) continue;
      let lista = vars;
      // variação sem inventory_id ou SKU no lote: busca a lista completa
      if (vars.length && vars.some(v => !v.inventory_id || !skuDe(v.attributes, v.seller_custom_field))) {
        const comp = await mlGet(token, `/items/${b.id}/variations?attributes=id,inventory_id,available_quantity,attribute_combinations,attributes,seller_custom_field`).catch(() => null);
        if (Array.isArray(comp) && comp.length) lista = comp;
      }
      const base = { canal_id: conta.canal_id, item_id: b.id, link: b.permalink ?? null, foto: String(b.thumbnail ?? '').replace(/^http:/, 'https:') || null,
        preco: b.price ?? null, situacao: b.status, sub_status: (b.sub_status ?? []).join(',') || null, logistica: b.shipping?.logistic_type ?? null };
      const skuItem = skuDe(b.attributes, b.seller_custom_field);
      if (!lista.length) linhas.push({ ...base, variacao_id: '', inventory_id: b.inventory_id ?? null, titulo: b.title, sku: skuItem,
        estoque_anuncio: b.available_quantity ?? null, produto_id: produto.get(`${b.id}:`) ?? null });
      for (const v of lista) {
        const nome = (v.attribute_combinations ?? []).map((c: { value_name?: string }) => c.value_name).filter(Boolean).join(' / ');
        linhas.push({ ...base, variacao_id: String(v.id), inventory_id: v.inventory_id ?? null, titulo: nome ? `${b.title} · ${nome}` : b.title,
          sku: skuDe(v.attributes, v.seller_custom_field) || skuItem, estoque_anuncio: v.available_quantity ?? null, produto_id: produto.get(`${b.id}:${v.id}`) ?? null });
      }
    }
  }
  // estoque no centro de distribuição (um inventory por anúncio/variação)
  let i = 0, falhas = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < linhas.length) {
      const l = linhas[i++];
      if (!l.inventory_id) { l.disponivel = 0; l.indisponivel = 0; continue; }
      const s = await mlGet(token, `/inventories/${l.inventory_id}/stock/fulfillment`).catch(() => undefined);
      if (s === undefined) { falhas++; l._falhou = true; continue; }
      l.disponivel = Number(s?.available_quantity ?? 0);
      l.indisponivel = Number(s?.not_available_quantity ?? 0);
      l.indisponivel_detalhe = (s?.not_available_detail ?? []).length ? s.not_available_detail : null;
    }
  }));
  const ok = linhas.filter(l => !l._falhou);
  // zerado_desde: marca quando zera, limpa quando volta
  const { data: ant } = await db.from('ml_full_estoque').select('item_id, variacao_id, disponivel, zerado_desde').eq('canal_id', conta.canal_id);
  const antes = new Map((ant ?? []).map(a => [`${a.item_id}:${a.variacao_id}`, a]));
  const agora = new Date().toISOString();
  for (const l of ok) {
    const a = antes.get(`${l.item_id}:${l.variacao_id}`);
    l.zerado_desde = Number(l.disponivel) > 0 ? null : (a?.zerado_desde ?? agora);
    l.ativo = true; l.atualizado_em = agora;
  }
  for (let k = 0; k < ok.length; k += 200) {
    const { error } = await db.from('ml_full_estoque').upsert(ok.slice(k, k + 200), { onConflict: 'canal_id,item_id,variacao_id' });
    if (error) throw error;
  }
  // o que não veio mais (anúncio encerrado) fica inativo — só se a leitura veio completa
  if (!falhas && !falhasLeitura && ok.length) {
    const vistos = new Set(ok.map(l => `${l.item_id}:${l.variacao_id}`));
    const sair = (ant ?? []).filter(a => !vistos.has(`${a.item_id}:${a.variacao_id}`));
    for (const a of sair) await db.from('ml_full_estoque').update({ ativo: false, atualizado_em: agora }).eq('canal_id', conta.canal_id).eq('item_id', a.item_id).eq('variacao_id', a.variacao_id);
  }
  return { canal_id: conta.canal_id, anuncios_lidos: ids.length, do_full: ok.length, zerados: ok.filter(l => !Number(l.disponivel)).length, falhas_estoque: falhas, falhas_anuncio: falhasLeitura };
}

async function coletar(db: Db) {
  const { data: contas } = await db.from('ml_contas').select('*').eq('situacao', 'ativo');
  const res: unknown[] = [];
  for (const c of (contas ?? []) as (Conta & { ml_user_id: number })[]) res.push(await coletarConta(db, c).catch(e => ({ canal_id: c.canal_id, erro: String((e as Error).message ?? e) })));
  const { error: e1 } = await db.rpc('ml_full_recalcular');
  const { data: av, error: e2 } = await db.rpc('ml_full_avisar');
  const out = { em: new Date().toISOString(), contas: res, recalcular: e1?.message ?? 'ok', avisos: e2 ? `erro: ${e2.message}` : av };
  await db.from('integracao_config').upsert({ chave: 'ml_full_ultimo', valor: JSON.stringify(out) }, { onConflict: 'chave' });
  return out;
}

Deno.serve(async req => {
  const db = adminDb();
  const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
  if (!cfg?.valor || req.headers.get('x-nox-chave') !== cfg.valor) return resp({ erro: 'Sem permissão' }, 403);
  const corpo = await req.json().catch(() => ({}));
  if (corpo.acao !== 'coletar') return resp({ erro: 'ação desconhecida' }, 400);
  const tarefa = coletar(db).then(r => console.log('ml-full', JSON.stringify(r))).catch(e => console.error('ml-full', e));
  // @ts-ignore EdgeRuntime existe no Supabase
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(tarefa); else await tarefa;
  return resp({ ok: true, iniciado: true });
});
