// onvio-receber — recebe os documentos da contabilidade (portal Onvio) e guarda na pasta privada "contabil".
// Ações (sempre com o cabeçalho x-chave = integracao_config.onvio_chave):
//   POST ?acao=enviar&origem_id=..&nome=..&pasta=..  (corpo = o arquivo)  → grava e registra em documentos_contabeis
//   GET  ?acao=existentes                                                  → ids já recebidos (para não repetir)
//   GET  ?acao=baixar&id=..                                                → devolve o arquivo
//   POST ?acao=anexar&doc=..&titulo=..&categoria=boleto|nota               → anexa o documento ao título do contas a pagar
import { createClient } from 'npm:@supabase/supabase-js@2';
import { chaveServidor } from '../_shared/chaves.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'x-chave, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const db = createClient(Deno.env.get('SUPABASE_URL')!, chaveServidor(), { auth: { persistSession: false } });

async function chaveOk(req: Request) {
  const { data } = await db.from('integracao_config').select('valor').eq('chave', 'onvio_chave').maybeSingle();
  const c = req.headers.get('x-chave') || '';
  return !!data?.valor && c.length === data.valor.length && c === data.valor;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (!(await chaveOk(req))) return json({ erro: 'não autorizado' }, 401);
  const u = new URL(req.url), acao = u.searchParams.get('acao');

  if (acao === 'existentes') {
    const { data, error } = await db.from('documentos_contabeis').select('origem_id').eq('origem', 'onvio');
    return error ? json({ erro: error.message }, 500) : json((data || []).map((r) => r.origem_id));
  }

  if (acao === 'enviar' && req.method === 'POST') {
    const origem_id = (u.searchParams.get('origem_id') || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const nome = u.searchParams.get('nome') || 'documento';
    if (!origem_id) return json({ erro: 'origem_id' }, 400);
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length < 100 || bytes.length > 30_000_000) return json({ erro: 'tamanho' }, 400);
    const ext = (nome.match(/\.([a-zA-Z0-9]{1,5})$/)?.[1] || 'bin').toLowerCase();
    const caminho = `onvio/${origem_id}.${ext}`;
    const tipo = ext === 'pdf' ? 'application/pdf' : ext === 'zip' ? 'application/zip' : 'application/octet-stream';
    const up = await db.storage.from('contabil').upload(caminho, bytes, { contentType: tipo, upsert: true });
    if (up.error) return json({ erro: up.error.message }, 500);
    const { data, error } = await db.from('documentos_contabeis').upsert({
      origem: 'onvio', origem_id, nome_original: nome, pasta_origem: u.searchParams.get('pasta'), caminho, tamanho: bytes.length,
    }, { onConflict: 'origem,origem_id' }).select('id').single();
    return error ? json({ erro: error.message }, 500) : json({ ok: true, id: data.id, caminho });
  }

  if (acao === 'baixar') {
    const { data: r } = await db.from('documentos_contabeis').select('caminho').eq('id', Number(u.searchParams.get('id'))).maybeSingle();
    if (!r) return json({ erro: 'não achado' }, 404);
    const { data, error } = await db.storage.from('contabil').download(r.caminho);
    if (error || !data) return json({ erro: error?.message || 'falhou' }, 500);
    return new Response(data, { headers: { ...cors, 'Content-Type': data.type || 'application/octet-stream' } });
  }

  // anexa um documento já recebido (guia, extrato) a um título do contas a pagar, sem repetir
  if (acao === 'anexar') {
    const docId = Number(u.searchParams.get('doc')), tituloId = Number(u.searchParams.get('titulo'));
    const categoria = u.searchParams.get('categoria') === 'nota' ? 'nota' : 'boleto';
    const { data: d } = await db.from('documentos_contabeis').select('caminho, nome_padrao, nome_original, tamanho').eq('id', docId).maybeSingle();
    const { data: t } = await db.from('titulos_pagar').select('id, empresa_id').eq('id', tituloId).maybeSingle();
    if (!d || !t) return json({ erro: 'documento ou título não achado' }, 404);
    const nome = d.nome_padrao || d.nome_original;
    const { data: ja } = await db.from('titulos_anexos').select('id').eq('tipo', 'pagar').eq('titulo_id', t.id).eq('nome', nome).limit(1);
    if (ja?.length) return json({ ok: true, id: ja[0].id, ja_existia: true });
    const { data: arq, error: e1 } = await db.storage.from('contabil').download(d.caminho);
    if (e1 || !arq) return json({ erro: e1?.message || 'falhou' }, 500);
    const caminho = `pagar/${t.empresa_id}/${t.id}/${Date.now()}_${nome.replace(/[^\w.-]+/g, '_')}`;
    const mime = arq.type || 'application/pdf';
    const up = await db.storage.from('financeiro').upload(caminho, arq, { contentType: mime });
    if (up.error) return json({ erro: up.error.message }, 500);
    const { data, error } = await db.from('titulos_anexos').insert({
      tipo: 'pagar', titulo_id: t.id, categoria, nome, caminho, mime, tamanho: d.tamanho ?? arq.size,
    }).select('id').single();
    if (error) { await db.storage.from('financeiro').remove([caminho]); return json({ erro: error.message }, 500); }
    return json({ ok: true, id: data.id, caminho });
  }

  return json({ erro: 'ação desconhecida' }, 400);
});
