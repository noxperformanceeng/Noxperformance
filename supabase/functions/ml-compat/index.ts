// ERP NOX · ml-compat — compatibilidade dos anúncios do Mercado Livre (SQL 247)
// Só chamada interna (banco, chave x-nox-chave). Ações:
//  · ler: lê as compatibilidades de cada anúncio ativo das contas 30 e 37 (só leitura) → compat_ml_anuncios;
//    em blocos, continuando sozinha até o fim; com {depois:'previa'} monta a prévia no final
//  · previa: anúncio SEM compatibilidade cujo SKU está na base → cada linha da base (marca, modelo, anos, motor)
//    vira a lista de versões do catálogo de carros do ML → compat_ml_propostas (situação 'previa')
//  · enviar: só as propostas APROVADAS pelo administrador (compat_ml_aprovar) vão ao ML
import { adminDb, mlGet, tokenValido, Conta, ML_API } from '../_shared/ml.ts';

const resp = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
type Db = ReturnType<typeof adminDb>;
const DOMINIO = 'MLB-CARS_AND_VANS';
const norm = (t: unknown) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9.]/g, '');
const pausa = (ms: number) => new Promise(ok => setTimeout(ok, ms));

async function contas(db: Db) { const { data } = await db.from('ml_contas').select('*').eq('situacao', 'ativo'); return (data ?? []) as Conta[]; }
async function todas<T>(f: (de: number, ate: number) => PromiseLike<{ data: T[] | null }>) {
  const out: T[] = []; for (let de = 0; ; de += 1000) { const { data } = await f(de, de + 999); out.push(...(data ?? [])); if ((data ?? []).length < 1000) return out; }
}
async function continuar(corpo: unknown) {
  const db = adminDb();
  const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
  await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/ml-compat`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-nox-chave': cfg?.valor ?? '' }, body: JSON.stringify(corpo) });
}
async function mlPost(token: string, caminho: string, corpo: unknown) {
  for (let t = 0; t < 3; t++) {
    const r = await fetch(ML_API + caminho, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(corpo) });
    if (r.status === 429 || r.status >= 500) { await pausa(1000 * (t + 1)); continue; }
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`POST ${caminho} ${r.status}: ${j?.message ?? ''} ${JSON.stringify(j?.cause ?? j?.details ?? '').slice(0, 300)}`.trim());
    return j;
  }
  throw new Error(`POST ${caminho}: muitas tentativas`);
}

/* ---------- ler: situação de cada anúncio ativo ---------- */
async function ler(db: Db, corpo: { pos?: number; depois?: string }) {
  const inicio = Date.now(), lista = await contas(db);
  const itens = await todas<{ item_id: string; canal_id: number; titulo: string; link: string }>((de, ate) =>
    db.from('ml_itens').select('item_id, canal_id, titulo, link').eq('situacao', 'active').like('item_id', 'MLB%').order('item_id').range(de, ate));
  const skus = await todas<{ anuncio_id: string; sku: string }>((de, ate) => db.from('anuncios').select('anuncio_id, sku').not('sku', 'is', null).order('id').range(de, ate));
  const skuDe = new Map<string, string[]>(); skus.forEach(a => skuDe.set(a.anuncio_id, [...new Set([...(skuDe.get(a.anuncio_id) ?? []), a.sku])]));
  const tokens = new Map<number, string>(); for (const c of lista) tokens.set(c.canal_id, await tokenValido(db, c));
  let pos = corpo.pos ?? 0;
  while (pos < itens.length && Date.now() - inicio < 100_000) {
    const lote = itens.slice(pos, pos + 10); pos += lote.length;
    const linhas = await Promise.all(lote.filter(i => tokens.has(i.canal_id)).map(async i => {
      const r = await mlGet(tokens.get(i.canal_id)!, `/items/${i.item_id}/compatibilities`).catch(() => undefined);
      if (r === undefined) return null;                                   // falha na leitura: mantém o que já estava
      const ps = (r?.products ?? []) as { source?: string; note?: string }[];
      return { item_id: i.item_id, canal_id: i.canal_id, titulo: i.titulo, link: i.link, sku: (skuDe.get(i.item_id) ?? []).join(',') || null,
        qtd_compat: ps.length, qtd_nox: ps.filter(p => p.source === 'SELLER').length, nota: ps.find(p => p.note)?.note ?? null, lido_em: new Date().toISOString() };
    }));
    const ok = linhas.filter(Boolean);
    if (ok.length) { const { error } = await db.from('compat_ml_anuncios').upsert(ok); if (error) throw error; }
  }
  if (pos < itens.length) { await continuar({ acao: 'ler', pos, depois: corpo.depois }); return { lidos_ate: pos, de: itens.length }; }
  // fim: anúncios que não estão mais ativos saem da lista; vendas dos últimos 180 dias
  const ativos = new Set(itens.map(i => i.item_id));
  const { data: ja } = await db.from('compat_ml_anuncios').select('item_id');
  const sair = (ja ?? []).map(x => x.item_id).filter(x => !ativos.has(x));
  for (let i = 0; i < sair.length; i += 200) await db.from('compat_ml_anuncios').delete().in('item_id', sair.slice(i, i + 200));
  const vendas = new Map<string, number>();
  const vs = await todas<{ anuncio_id: string; quantidade: number }>((de, ate) => db.from('pedidos_venda_itens').select('anuncio_id, quantidade, pedidos_venda!inner(data_pedido, situacao)')
    .not('anuncio_id', 'is', null).gte('pedidos_venda.data_pedido', new Date(Date.now() - 180 * 864e5).toISOString()).neq('pedidos_venda.situacao', 'cancelado').order('id').range(de, ate));
  vs.forEach(v => vendas.set(v.anuncio_id, (vendas.get(v.anuncio_id) ?? 0) + Number(v.quantidade || 0)));
  const comVenda = itens.filter(i => vendas.has(i.item_id)).map(i => ({ item_id: i.item_id, canal_id: i.canal_id, vendas_180d: vendas.get(i.item_id) }));
  for (let i = 0; i < comVenda.length; i += 300) await db.from('compat_ml_anuncios').upsert(comVenda.slice(i, i + 300));
  await db.from('integracao_config').upsert({ chave: 'ml_compat_lido_em', valor: new Date().toISOString() }, { onConflict: 'chave' });
  if (corpo.depois === 'previa') await continuar({ acao: 'previa' });
  return { lidos: itens.length };
}

/* ---------- catálogo de carros do ML ---------- */
type Versao = { id: string; ano: number; versao: string; motor: string; potencia: string };
let MARCAS: Map<string, string> | null = null, MODELOS: Map<string, string[]> | null = null;
async function catalogo(token: string) {
  if (MARCAS && MODELOS) return;
  const d = await mlGet(token, `/catalog_domains/${DOMINIO}`);
  const vals = (id: string) => ((d?.attributes ?? []).find((a: { id: string }) => a.id === id)?.suggested_values ?? []) as { value_id: string; value_name: string }[];
  MARCAS = new Map(vals('BRAND').map(v => [norm(v.value_name), v.value_id]));
  MODELOS = new Map(); for (const v of vals('MODEL')) { const k = norm(v.value_name); MODELOS.set(k, [...(MODELOS.get(k) ?? []), v.value_id]); }
}
const APELIDO: Record<string, string> = { gm: 'chevrolet', vw: 'volkswagen', mercedes: 'mercedesbenz', citroen: 'citroen' };
const marcaId = (m: string) => { const k = APELIDO[norm(m)] ?? norm(m); return MARCAS!.get(k) ?? null; };
// nome do modelo na base → ids do ML: tenta o nome inteiro, depois tirando palavras do fim (ex.: "POLO 9N" → "POLO")
function modeloIds(nome: string, marca: string) {
  const p = nome.replace(new RegExp('^' + marca + '\\s+', 'i'), '').split(/\s+/).filter(Boolean);
  for (let n = p.length; n >= 1; n--) { const ids = MODELOS!.get(norm(p.slice(0, n).join(' '))); if (ids) return { ids, usado: p.slice(0, n).join(' ') }; }
  return null;
}
const cacheVersoes = new Map<string, Versao[]>();
async function versoes(token: string, marca: string, modelos: string[]) {
  const k = marca + '|' + modelos.join(','); if (cacheVersoes.has(k)) return cacheVersoes.get(k)!;
  const out: Versao[] = [];
  for (let off = 0; off < 3000; off += 50) {
    const r = await mlPost(token, `/catalog_compatibilities/products_search/chunks?offset=${off}&limit=50`,
      { domain_id: DOMINIO, site_id: 'MLB', known_attributes: [{ id: 'BRAND', value_ids: [marca] }, { id: 'MODEL', value_ids: modelos }] });
    for (const p of r?.results ?? []) {
      const a = (id: string) => (p.attributes ?? []).find((x: { id: string }) => x.id === id)?.value_name ?? '';
      out.push({ id: p.id, ano: Number(a('VEHICLE_YEAR')), versao: a('TRIM'), motor: a('ENGINE'), potencia: a('POWER') });
    }
    if (!(r?.results ?? []).length || off + 50 >= Number(r?.total ?? 0)) break;
  }
  cacheVersoes.set(k, out); return out;
}
// motor da base ("1.0 TSI", "1.4/1.8", "2.0 TURBO", "1.6 16V") × versão do ML ("1.0 Tsi Comfortline 200 Aut. 5p", motor "1.0")
const TURBO = /tsi|tfsi|turbo|t-?jet|ecoboost|thp|\btb\b|\bgti\b/i;
function motorServe(base: string, extra: string, v: Versao) {
  const txt = `${base} ${extra}`.toUpperCase(), tv = ` ${v.versao} `.toLowerCase();
  const cil = [...new Set((txt.match(/\d\.\d/g) ?? []))];
  if (cil.length && !cil.some(c => v.motor.startsWith(c) || tv.includes(c))) return false;
  if (/\b(TSI|TFSI|TURBO|T-JET|ECOBOOST)\b/.test(txt) && !TURBO.test(tv)) return false;
  if (/\bMPI\b/.test(txt) && TURBO.test(tv)) return false;
  const val = txt.match(/\b(8|12|16|20)V\b/), vv = tv.match(/\b(8|12|16|20)v\b/);
  if (val && vv && val[1] !== vv[1]) return false;
  return true;
}

/* ---------- previa ---------- */
async function previa(db: Db) {
  const lista = await contas(db); if (!lista.length) return { erro: 'sem conta' };
  const token = await tokenValido(db, lista[0]);
  await catalogo(token);
  const { data: base } = await db.from('compatibilidades').select('*').eq('situacao', 'ativo');
  const anuncios = await todas<{ item_id: string; canal_id: number; sku: string | null; qtd_compat: number }>((de, ate) =>
    db.from('compat_ml_anuncios').select('item_id, canal_id, sku, qtd_compat').eq('qtd_compat', 0).not('sku', 'is', null).order('item_id').range(de, ate));
  const { data: abertas } = await db.from('compat_ml_propostas').select('item_id, compatibilidade_id, situacao').in('situacao', ['previa', 'aprovada', 'enviada']);
  const ja = new Set((abertas ?? []).filter(x => x.situacao !== 'previa').map(x => `${x.item_id}|${x.compatibilidade_id}`));
  const tokSku = (s: string) => s.split('/').map(x => x.trim().toUpperCase()).filter(Boolean);
  // resultado por linha da base (vale para todos os anúncios desse SKU)
  const porLinha = new Map<number, { produtos: { id: string; nome: string }[]; descricao: string; nota: string | null; nao: string[] }>();
  async function resolver(c: Record<string, any>) {
    if (porLinha.has(c.id)) return porLinha.get(c.id)!;
    const marcas = String(c.marca).split('/').map(m => m.trim()).filter(Boolean);
    const produtos = new Map<string, string>(), nao: string[] = [];
    for (const seg of String(c.modelo).split(/[\/,|]/).map((s: string) => s.trim()).filter(Boolean)) {
      let achou = false;
      for (const m of marcas) {
        const mid = marcaId(m); if (!mid) continue;
        const mod = modeloIds(seg, m); if (!mod) continue;
        achou = true;
        const extra = seg.slice(mod.usado.length);                       // ex.: "MPI 3 CILINDROS", "8V", "TSI"
        for (const v of await versoes(token, mid, mod.ids)) {
          if (c.ano_inicial && v.ano < c.ano_inicial) continue;
          if (c.ano_final && v.ano > c.ano_final) continue;
          if (!motorServe(c.motorizacao ?? '', extra, v)) continue;
          produtos.set(v.id, `${m} ${mod.usado} ${v.ano} ${v.versao}`.replace(/\s+/g, ' ').trim());
        }
      }
      if (!achou) nao.push(seg);
    }
    const r = { produtos: [...produtos].map(([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome)),
      descricao: [c.marca, c.modelo, c.ano_inicial || c.ano_final ? `${c.ano_inicial ?? '?'}-${c.ano_final ?? '?'}` : '', c.motorizacao, c.potencia].filter(Boolean).join(' '),
      nota: c.observacoes ? String(c.observacoes).slice(0, 250) : null, nao };
    porLinha.set(c.id, r); return r;
  }
  const novas: Record<string, unknown>[] = [];
  for (const a of anuncios) {
    const s = String(a.sku).toUpperCase().split(',');
    const linhas = (base ?? []).filter(c => tokSku(c.sku).some(t => s.some(x => x.startsWith(t))));
    for (const c of linhas) {
      if (ja.has(`${a.item_id}|${c.id}`)) continue;
      const r = await resolver(c).catch(e => ({ produtos: [], descricao: '', nota: null, nao: [`erro: ${String((e as Error).message ?? e).slice(0, 200)}`] }));
      novas.push({ item_id: a.item_id, canal_id: a.canal_id, compatibilidade_id: c.id, descricao: r.descricao, produtos: r.produtos, qtd: r.produtos.length,
        nota: r.nota, nao_encontrado: r.nao.join(' · ') || null, situacao: 'previa', criado_em: new Date().toISOString() });
    }
  }
  // refaz as prévias (as aprovadas/enviadas ficam como estão)
  await db.from('compat_ml_propostas').delete().eq('situacao', 'previa');
  for (let i = 0; i < novas.length; i += 200) { const { error } = await db.from('compat_ml_propostas').insert(novas.slice(i, i + 200)); if (error) throw error; }
  await db.from('integracao_config').upsert({ chave: 'ml_compat_previa_em', valor: new Date().toISOString() }, { onConflict: 'chave' });
  return { anuncios: anuncios.length, propostas: novas.length, linhas_base: porLinha.size };
}

/* ---------- enviar (só aprovadas) ---------- */
async function enviar(db: Db) {
  const lista = await contas(db);
  const { data: ps } = await db.from('compat_ml_propostas').select('*').eq('situacao', 'aprovada').order('id').limit(100);
  let ok = 0, erros = 0;
  for (const p of ps ?? []) {
    const conta = lista.find(c => c.canal_id === p.canal_id);
    try {
      if (!conta) throw new Error('conta do Mercado Livre não autorizada');
      const token = await tokenValido(db, conta);
      // não manda de novo o que o anúncio já tem (mesmo carro em duas linhas da base)
      const atual = await mlGet(token, `/items/${p.item_id}/compatibilities`).catch(() => null);
      const tem = new Set(((atual?.products ?? []) as { catalog_product_id?: string }[]).map(x => x.catalog_product_id));
      const prods = ((p.produtos ?? []) as { id: string }[]).filter(x => !tem.has(x.id));
      let criados = 0;
      for (let i = 0; i < prods.length; i += 200) {
        const r = await mlPost(token, `/items/${p.item_id}/compatibilities`,
          { products: prods.slice(i, i + 200).map(x => ({ id: x.id, ...(p.nota ? { note: p.nota } : {}) })) });
        criados += Number(r?.created_compatibilities_count ?? 0);
      }
      await db.from('compat_ml_propostas').update({ situacao: 'enviada', enviados: criados, enviado_em: new Date().toISOString(), erro: null }).eq('id', p.id);
      const r = await mlGet(token, `/items/${p.item_id}/compatibilities`).catch(() => null);
      if (r) { const l = (r.products ?? []) as { source?: string }[];
        await db.from('compat_ml_anuncios').update({ qtd_compat: l.length, qtd_nox: l.filter(x => x.source === 'SELLER').length, lido_em: new Date().toISOString() }).eq('item_id', p.item_id); }
      ok++;
    } catch (e) {
      erros++;
      await db.from('compat_ml_propostas').update({ situacao: 'erro', erro: String((e as Error).message ?? e).slice(0, 500) }).eq('id', p.id);
    }
  }
  if ((ps ?? []).length === 100) await continuar({ acao: 'enviar' });
  return { enviadas: ok, erros };
}

Deno.serve(async req => {
  const db = adminDb();
  const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
  if (!cfg?.valor || req.headers.get('x-nox-chave') !== cfg.valor) return resp({ erro: 'Sem permissão' }, 403);
  const corpo = await req.json().catch(() => ({}));
  const f = corpo.acao === 'ler' ? () => ler(db, corpo) : corpo.acao === 'previa' ? () => previa(db) : corpo.acao === 'enviar' ? () => enviar(db) : null;
  if (!f) return resp({ erro: 'ação desconhecida' }, 400);
  const tarefa = f().then(r => console.log('ml-compat', corpo.acao, JSON.stringify(r))).catch(e => console.error('ml-compat', corpo.acao, e));
  // @ts-ignore EdgeRuntime existe no Supabase
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(tarefa); else await tarefa;
  return resp({ ok: true, iniciado: true });
});
