// ERP NOX · meta-webhook — recebe da Meta as mensagens do WhatsApp e do Instagram
// GET: verificação do webhook (código gerado na tela Integrações e colado no painel da Meta).
// POST: confere a assinatura do app, responde 200 na hora e grava em seguida:
//   WhatsApp · messages (cliente → NOX e situação das enviadas), smb_message_echoes (enviadas pelo celular,
//              quando o número estiver em coexistência) e history (conversas antigas do app);
//   Instagram · messaging (cliente → NOX; is_echo = enviada pela NOX, pelo sistema ou pelo app).
// Cada mensagem tem o código da Meta (wamid / mid): a mesma mensagem nunca entra duas vezes.
import {
  adminDb, assinaturaOk, baixarMidiaWa, baixarUrl, Conta, extensao, GRAPH_IG, guardarMidia, resumo, segredo, telefoneBR, token, tokenIg,
} from '../_shared/meta.ts';
import { SupabaseClient } from 'npm:@supabase/supabase-js@2';

type Msg = {
  externo_id: string; direcao: 'entrada' | 'saida'; origem: 'cliente' | 'celular' | 'historico' | 'sistema';
  tipo: string; texto: string | null; quando: Date; midia?: { id?: string; url?: string; mime?: string; nome?: string | null };
};

Deno.serve(async req => {
  const db = adminDb();
  const url = new URL(req.url);
  if (req.method === 'GET') {
    const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === await segredo(db, 'meta_verify_token');
    return new Response(ok ? url.searchParams.get('hub.challenge') ?? '' : 'código de verificação errado', { status: ok ? 200 : 403 });
  }
  if (req.method !== 'POST') return new Response('ok');
  // chamada interna (agendada a cada minuto): busca as mensagens novas do Instagram Direct
  if (req.headers.get('x-nox-chave')) {
    const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
    if (!cfg?.valor || req.headers.get('x-nox-chave') !== cfg.valor) return new Response('sem permissão', { status: 403 });
    try { return Response.json({ ok: true, ...(await buscarIg(db)) }); }
    catch (e) { return Response.json({ ok: false, erro: String((e as Error).message ?? e) }); }
  }
  const corpo = await req.text();
  const segs = await Promise.all([segredo(db, 'meta_app_secret'), segredo(db, 'meta_ig_app_secret')]);
  if (!await assinaturaOk(corpo, req.headers.get('x-hub-signature-256'), segs)) return new Response('assinatura inválida', { status: 401 });
  const n = JSON.parse(corpo);
  const { data: ev } = await db.from('meta_eventos').insert({ objeto: n.object, payload: n }).select('id').single();
  const tarefa = processar(db, n).catch(async e => {
    console.error('meta-webhook', e);
    if (ev) await db.from('meta_eventos').update({ erro: String((e as Error).message ?? e).slice(0, 500) }).eq('id', ev.id);
  });
  // @ts-ignore EdgeRuntime existe no Supabase
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(tarefa); else await tarefa;
  return new Response('ok');
});

async function processar(db: SupabaseClient, n: any) {
  if (n.object === 'whatsapp_business_account') {
    for (const e of n.entry ?? []) for (const ch of e.changes ?? []) await whatsapp(db, e.id, ch.field, ch.value ?? {});
  } else if (n.object === 'instagram') {
    for (const e of n.entry ?? []) for (const m of e.messaging ?? []) await instagram(db, String(e.id), m);
  }
}

async function contaPor(db: SupabaseClient, canal: string, idExterno: string, extra: Record<string, unknown> = {}): Promise<Conta> {
  const { data } = await db.from('atendimento_contas').select('*').eq('canal', canal).eq('id_externo', idExterno).maybeSingle();
  if (data) return data as Conta;
  if (canal === 'instagram') {
    // no Instagram o id do aviso pode ser diferente do id do token: com uma conta só, é ela
    const { data: ig } = await db.from('atendimento_contas').select('*').eq('canal', 'instagram').eq('ativo', true);
    if (ig?.length === 1) return ig[0] as Conta;
  }
  const { data: nova, error } = await db.from('atendimento_contas')
    .insert({ canal, id_externo: idExterno, nome: (extra.nome as string) || (canal === 'whatsapp' ? 'WhatsApp ' : 'Instagram ') + idExterno, ...extra })
    .select('*').single();
  if (error) throw new Error('conta: ' + error.message);
  return nova as Conta;
}

async function conversa(db: SupabaseClient, conta: Conta, contato: string, dados: Record<string, unknown>) {
  const limpos = Object.fromEntries(Object.entries(dados).filter(([, v]) => v != null && v !== ''));
  const { data, error } = await db.from('atendimento_conversas')
    .upsert({ conta_id: conta.id, canal: conta.canal, contato_externo: contato, ...limpos }, { onConflict: 'conta_id,contato_externo' })
    .select('*').single();
  if (error) throw new Error('conversa: ' + error.message);
  if (!data.lead_id) await db.rpc('atendimento_ligar_crm', { p_conversa: data.id });
  return data;
}

async function gravar(db: SupabaseClient, conta: Conta, conv: any, m: Msg) {
  // Instagram: o "eco" da mensagem que o próprio sistema mandou pode chegar antes da resposta da Meta → adota a do sistema
  if (m.direcao === 'saida' && m.origem === 'celular' && conta.canal === 'instagram') {
    const { data: ja } = await db.from('atendimento_mensagens').select('id, externo_id').eq('conversa_id', conv.id).eq('origem', 'sistema')
      .is('externo_id', null).gte('criado_em', new Date(Date.now() - 5 * 60e3).toISOString()).order('id').limit(5);
    const igual = (ja ?? [])[0];
    if (igual) { await db.from('atendimento_mensagens').update({ externo_id: m.externo_id }).eq('id', igual.id); return; }
  }
  const { data: existe } = await db.from('atendimento_mensagens').select('id').eq('externo_id', m.externo_id).maybeSingle();
  if (existe) return;
  let midia_caminho: string | null = null, midia_tipo = m.midia?.mime ?? null, erro: string | null = null;
  if (m.midia?.id || m.midia?.url) {
    try {
      const tk = await token(db, conta);
      const b = m.midia.id ? await baixarMidiaWa(tk!, m.midia.id) : await baixarUrl(m.midia.url!);
      midia_tipo = b.mime || midia_tipo;
      midia_caminho = await guardarMidia(db, `${conta.canal}/${conv.id}`, `${m.externo_id.slice(-24)}.${extensao(midia_tipo || '', m.midia.nome)}`, b.bytes, midia_tipo || '');
    } catch (e) { erro = 'arquivo não baixado: ' + String((e as Error).message ?? e).slice(0, 200); }
  }
  const { error } = await db.from('atendimento_mensagens').insert({
    conversa_id: conv.id, externo_id: m.externo_id, direcao: m.direcao, origem: m.origem, tipo: m.tipo, texto: m.texto,
    midia_caminho, midia_tipo, midia_nome: m.midia?.nome ?? null, midia_externa: m.midia?.id ?? m.midia?.url ?? null,
    status: m.direcao === 'entrada' ? 'recebida' : 'enviada', erro, enviada_em: m.quando.toISOString(),
  });
  if (error && !/duplicate/.test(error.message)) throw new Error('mensagem: ' + error.message);
  if (error) return;
  // a conversa: última mensagem, janela de 24 h e "aguardando resposta"
  const mais = !conv.ultima_msg_em || new Date(conv.ultima_msg_em) <= m.quando;
  const upd: Record<string, unknown> = { atualizado_em: new Date().toISOString() };
  if (mais) {
    upd.ultima_msg_em = m.quando.toISOString(); upd.ultima_msg_texto = resumo(m.tipo, m.texto, m.midia?.nome);
    if (m.origem !== 'historico') upd.aguardando = m.direcao === 'entrada';
  }
  if (m.direcao === 'entrada' && m.origem !== 'historico' && (!conv.ultima_do_cliente || new Date(conv.ultima_do_cliente) < m.quando)) upd.ultima_do_cliente = m.quando.toISOString();
  await db.from('atendimento_conversas').update(upd).eq('id', conv.id);
  Object.assign(conv, upd);
}

/* ---------------- WhatsApp ---------------- */
function lerWa(x: any): Pick<Msg, 'tipo' | 'texto' | 'midia'> {
  const t = x.type, o = x[t] ?? {};
  if (t === 'text') return { tipo: 'text', texto: o.body ?? '' };
  if (['image', 'video', 'audio', 'document', 'sticker'].includes(t))
    return { tipo: t, texto: o.caption ?? null, midia: { id: o.id, mime: o.mime_type, nome: o.filename ?? null } };
  if (t === 'location') return { tipo: t, texto: `📍 ${o.name ?? ''} ${o.address ?? ''} https://maps.google.com/?q=${o.latitude},${o.longitude}`.trim() };
  if (t === 'reaction') return { tipo: t, texto: o.emoji ? `Reagiu ${o.emoji}` : 'Tirou a reação' };
  if (t === 'button') return { tipo: 'text', texto: o.text ?? '' };
  if (t === 'interactive') return { tipo: 'text', texto: o.button_reply?.title ?? o.list_reply?.title ?? '' };
  if (t === 'contacts') return { tipo: t, texto: (o ?? []).map((c: any) => `${c.name?.formatted_name ?? ''} ${(c.phones ?? []).map((p: any) => p.phone).join(' ')}`).join('\n') };
  return { tipo: t || 'outro', texto: x.errors?.[0]?.title ? `(mensagem não suportada: ${x.errors[0].title})` : null };
}

const ORDEM: Record<string, number> = { enviando: 0, enviada: 1, entregue: 2, lida: 3, erro: 4 };
const STATUS: Record<string, string> = { sent: 'enviada', delivered: 'entregue', read: 'lida', failed: 'erro' };

async function whatsapp(db: SupabaseClient, wabaId: string, campo: string, v: any) {
  const pid = v.metadata?.phone_number_id;
  if (!pid) return;
  const conta = await contaPor(db, 'whatsapp', String(pid), { waba_id: wabaId, numero: v.metadata?.display_phone_number, nome: 'WhatsApp ' + (v.metadata?.display_phone_number ?? pid) });
  const meu = String(v.metadata?.display_phone_number ?? '').replace(/\D/g, '');
  if (campo === 'messages') {
    const nomes = new Map((v.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]));
    for (const x of v.messages ?? []) {
      const conv = await conversa(db, conta, x.from, { nome: nomes.get(x.from), telefone: telefoneBR(x.from) });
      await gravar(db, conta, conv, { externo_id: x.id, direcao: 'entrada', origem: 'cliente', quando: new Date(Number(x.timestamp) * 1000), ...lerWa(x) });
    }
    for (const s of v.statuses ?? []) {
      const novo = STATUS[s.status]; if (!novo) continue;
      const { data: m } = await db.from('atendimento_mensagens').select('id, status').eq('externo_id', s.id).maybeSingle();
      if (!m || (ORDEM[novo] <= ORDEM[m.status] && novo !== 'erro')) continue;
      await db.from('atendimento_mensagens').update({ status: novo, erro: novo === 'erro' ? (s.errors?.[0]?.error_data?.details || s.errors?.[0]?.title || 'falhou') : null }).eq('id', m.id);
    }
  } else if (campo === 'smb_message_echoes') {
    // enviadas pelo app WhatsApp Business no celular (coexistência)
    for (const x of v.message_echoes ?? []) {
      const conv = await conversa(db, conta, x.to, { telefone: telefoneBR(x.to) });
      await gravar(db, conta, conv, { externo_id: x.id, direcao: 'saida', origem: 'celular', quando: new Date(Number(x.timestamp) * 1000), ...lerWa(x) });
    }
  } else if (campo === 'history') {
    // conversas antigas do app (até 6 meses), quando a NOX aceitar compartilhar o histórico
    for (const h of v.history ?? []) for (const th of h.threads ?? []) {
      const cliente = String(th.id);
      const conv = await conversa(db, conta, cliente, { telefone: telefoneBR(cliente) });
      for (const x of th.messages ?? []) {
        const de = String(x.from ?? '').replace(/\D/g, '');
        const saiu = (meu && de === meu) || (de !== '' && de !== cliente.replace(/\D/g, ''));
        await gravar(db, conta, conv, { externo_id: x.id, direcao: saiu ? 'saida' : 'entrada', origem: 'historico', quando: new Date(Number(x.timestamp) * 1000), ...lerWa(x) });
      }
    }
  }
}

/* ---------------- Instagram ---------------- */
async function instagram(db: SupabaseClient, igId: string, m: any, usuario?: string) {
  if (!m.message || m.message.is_deleted || m.message.is_unsupported) return;
  const eco = !!m.message.is_echo;
  const cliente = String(eco ? m.recipient?.id : m.sender?.id);
  const conta = await contaPor(db, 'instagram', igId);
  let perfil: { name?: string; username?: string } = usuario ? { username: usuario } : {};
  const { data: ja } = await db.from('atendimento_conversas').select('id, nome, usuario_ig').eq('conta_id', conta.id).eq('contato_externo', cliente).maybeSingle();
  if (!ja?.usuario_ig && !perfil.name) {
    try { const { tk } = await tokenIg(db, conta); const r = await fetch(`${GRAPH_IG}/${cliente}?fields=name,username`, { headers: { Authorization: `Bearer ${tk}` } }); if (r.ok) perfil = await r.json(); } catch { /* sem nome */ }
  }
  const conv = await conversa(db, conta, cliente, { nome: perfil.name || perfil.username, usuario_ig: perfil.username });
  const at = (m.message.attachments ?? [])[0];
  const tipo = at ? ({ image: 'image', video: 'video', audio: 'audio', file: 'document', ig_reel: 'video', reel: 'video', share: 'text', story_mention: 'image' } as Record<string, string>)[at.type] || at.type : 'text';
  const texto = m.message.text ?? (at?.type === 'share' || at?.type === 'ig_reel' ? (at.payload?.url ?? at.payload?.title ?? null) : null);
  await gravar(db, conta, conv, {
    externo_id: m.message.mid, direcao: eco ? 'saida' : 'entrada', origem: eco ? 'celular' : 'cliente', quando: new Date(Number(m.timestamp)),
    tipo, texto, midia: at?.payload?.url && !['share', 'ig_reel', 'reel'].includes(at.type) ? { url: at.payload.url } : undefined,
  });
}

/* ---------------- Instagram: busca ativa (não depende do aviso da Meta) ----------------
   Lê as conversas do Direct alteradas desde a última busca e grava as mensagens que faltam.
   A mesma mensagem (mid) nunca entra duas vezes, então aviso + busca convivem sem duplicar. */
async function buscarIg(db: SupabaseClient) {
  const { data: contas } = await db.from('atendimento_contas').select('*').eq('canal', 'instagram').eq('ativo', true);
  let novas = 0, comentarios = 0, erroComentarios = '';
  for (const conta of contas ?? []) {
    const chave = `meta_ig_ultima_busca_${conta.id}`;
    const { data: ult } = await db.from('integracao_config').select('valor').eq('chave', chave).maybeSingle();
    const desde = ult?.valor ? new Date(ult.valor) : new Date(Date.now() - 2 * 3600e3);
    const inicio = new Date();
    const { tk, pagina } = await tokenIg(db, conta);
    const h = { Authorization: `Bearer ${tk}` };
    const r = await fetch(`${GRAPH_IG}/${pagina}/conversations?platform=instagram&limit=15&fields=updated_time,participants`, { headers: h });
    const j = await r.json();
    if (!r.ok) throw new Error('Instagram: ' + (j.error?.message || r.status));
    for (const c of j.data ?? []) {
      if (new Date(c.updated_time) < new Date(desde.getTime() - 120e3)) continue;
      const outro = (c.participants?.data ?? []).find((p: any) => String(p.id) !== String(conta.id_externo));
      if (!outro) continue;
      const campos = 'messages.limit(15){id,created_time,from,message,attachments{image_data,video_data,file_url,mime_type},shares{link},story}';
      const rm = await fetch(`${GRAPH_IG}/${c.id}?fields=${encodeURIComponent(campos)}`, { headers: h });
      const jm = await rm.json();
      if (!rm.ok) throw new Error('Instagram (mensagens): ' + (jm.error?.message || rm.status));
      const msgs = [...(jm.messages?.data ?? [])].reverse();
      for (const x of msgs) {
        const eco = String(x.from?.id) === String(conta.id_externo);
        const a = x.attachments?.data?.[0];
        const link = x.shares?.data?.[0]?.link || x.story?.mention?.link || x.story?.reply_to?.link;
        if (!x.message && !a && link) x.message = link;
        if (!x.message && !a) continue; // reação, figurinha ou item que a Meta não entrega: nada a gravar
        const anexos = a ? [{
          type: a.image_data ? 'image' : a.video_data ? 'video' : (a.mime_type || '').startsWith('audio') ? 'audio' : 'file',
          payload: { url: a.image_data?.url || a.video_data?.url || a.file_url },
        }] : [];
        await instagram(db, String(conta.id_externo), {
          sender: { id: eco ? conta.id_externo : outro.id }, recipient: { id: eco ? outro.id : conta.id_externo },
          timestamp: new Date(x.created_time).getTime(),
          message: { mid: x.id, text: x.message || undefined, is_echo: eco, attachments: anexos },
        }, outro.username);
        novas++;
      }
    }
    await db.from('integracao_config').upsert({ chave, valor: inicio.toISOString() }, { onConflict: 'chave' });
    try { comentarios += await buscarComentarios(db, conta, tk); }
    catch (e) { erroComentarios = String((e as Error).message ?? e).slice(0, 300); }
  }
  return { lidas: novas, comentarios, ...(erroComentarios ? { erroComentarios } : {}) };
}

/* ---------------- Instagram: comentários dos posts ----------------
   Lê os últimos posts; só abre os comentários do post quando o total da Meta for maior que o gravado.
   Comentário novo de cliente (até 3 dias) deixa a conversa "aguardando"; resposta da NOX tira. */
async function buscarComentarios(db: SupabaseClient, conta: any, tk: string): Promise<number> {
  const h = { Authorization: `Bearer ${tk}` };
  const r = await fetch(`${GRAPH_IG}/${conta.id_externo}/media?fields=id,caption,permalink,comments_count,username&limit=12`, { headers: h });
  const j = await r.json();
  if (!r.ok) throw new Error('posts: ' + (j.error?.message || r.status));
  let novos = 0;
  for (const p of j.data ?? []) {
    if (!p.comments_count) continue;
    const { count } = await db.from('atendimento_comentarios').select('id', { count: 'exact', head: true }).eq('post_externo_id', p.id).not('externo_id', 'is', null);
    if ((count ?? 0) >= p.comments_count) continue;
    const campos = 'id,text,timestamp,username,from{id,username},replies.limit(50){id,text,timestamp,username,from{id,username}}';
    const rc = await fetch(`${GRAPH_IG}/${p.id}/comments?limit=50&fields=${encodeURIComponent(campos)}`, { headers: h });
    const jc = await rc.json();
    if (!rc.ok) throw new Error('comentários: ' + (jc.error?.message || rc.status));
    const post = { post_externo_id: p.id, post_link: p.permalink ?? null, post_legenda: (p.caption ?? '').slice(0, 300) || null };
    const meu = (x: any) => String(x.from?.id ?? '') === String(conta.id_externo) || (!!p.username && (x.username ?? x.from?.username) === p.username);
    for (const c of jc.data ?? []) {
      const topo = await gravarComentario(db, conta, post, null, c, meu(c));
      novos += topo.novo ? 1 : 0;
      for (const rr of [...(c.replies?.data ?? [])].sort((a: any, b: any) => a.timestamp.localeCompare(b.timestamp)))
        novos += (await gravarComentario(db, conta, post, topo.id, rr, meu(rr))).novo ? 1 : 0;
    }
  }
  return novos;
}

async function gravarComentario(db: SupabaseClient, conta: any, post: Record<string, unknown>, paiId: number | null, x: any, nox: boolean) {
  const { data: ja } = await db.from('atendimento_comentarios').select('id').eq('externo_id', x.id).maybeSingle();
  if (ja) return { id: ja.id as number, novo: false };
  const quando = new Date(x.timestamp);
  if (nox && paiId) {
    // resposta que o próprio sistema acabou de mandar e ainda não tem o código da Meta: adota
    const { data: s } = await db.from('atendimento_comentarios').select('id').eq('pai_id', paiId).eq('origem', 'sistema').is('externo_id', null)
      .eq('texto', x.text ?? '').order('id').limit(1);
    if (s?.[0]) { await db.from('atendimento_comentarios').update({ externo_id: x.id, status: 'enviada' }).eq('id', s[0].id); return { id: s[0].id as number, novo: false }; }
  }
  const { data: novo, error } = await db.from('atendimento_comentarios').insert({
    conta_id: conta.id, externo_id: x.id, pai_id: paiId, ...post, usuario_ig: x.username ?? x.from?.username ?? null, autor_externo_id: x.from?.id ?? null,
    texto: x.text ?? null, direcao: nox ? 'saida' : 'entrada', origem: nox ? 'celular' : 'cliente', status: nox ? 'enviada' : 'recebida',
    comentado_em: quando.toISOString(), ultima_em: paiId ? null : quando.toISOString(),
    aguardando: !paiId && !nox && quando.getTime() > Date.now() - 3 * 86400e3,
  }).select('id').single();
  if (error) { if (/duplicate/.test(error.message)) return { id: 0, novo: false }; throw new Error('comentário: ' + error.message); }
  if (paiId) {
    const { data: t } = await db.from('atendimento_comentarios').select('ultima_em').eq('id', paiId).single();
    if (!t?.ultima_em || new Date(t.ultima_em) <= quando) {
      const upd: Record<string, unknown> = { ultima_em: quando.toISOString() };
      if (nox) upd.aguardando = false; else if (quando.getTime() > Date.now() - 3 * 86400e3) upd.aguardando = true;
      await db.from('atendimento_comentarios').update(upd).eq('id', paiId);
    }
  }
  return { id: novo.id as number, novo: true };
}
