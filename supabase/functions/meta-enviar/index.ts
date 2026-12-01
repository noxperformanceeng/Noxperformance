// ERP NOX · meta-enviar — manda ao cliente a resposta escrita na tela WhatsApp e Instagram
// Só chamada interna (função atendimento_responder → integracao_disparar, chave x-nox-chave).
// Texto e/ou arquivo (foto, vídeo, áudio, documento): o arquivo vai por um link temporário da área "atendimento".
// Guarda o código da Meta na mensagem: os avisos de entregue/lida (e o "eco" do Instagram) acham a mesma mensagem.
import { adminDb, Conta, GRAPH_IG, GRAPH_WA, token, tokenIg } from '../_shared/meta.ts';

const resp = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async req => {
  const db = adminDb();
  const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
  if (!cfg?.valor || req.headers.get('x-nox-chave') !== cfg.valor) return resp({ erro: 'Sem permissão' }, 403);
  const { mensagem, comentario } = await req.json().catch(() => ({}));
  if (comentario) return resp(await responderComentario(db, comentario));
  const { data: m } = await db.from('atendimento_mensagens').select('*').eq('id', mensagem).maybeSingle();
  if (!m || m.status !== 'enviando' || m.direcao !== 'saida') return resp({ ok: false, motivo: 'nada a enviar' });
  try {
    const { data: c } = await db.from('atendimento_conversas').select('*').eq('id', m.conversa_id).single();
    const { data: conta } = await db.from('atendimento_contas').select('*').eq('id', c.conta_id).single();
    const tk = conta.canal === 'whatsapp' ? await token(db, conta as Conta) : null;
    if (conta.canal === 'whatsapp' && !tk) throw new Error('falta o token da Meta desta conta (tela Integrações)');
    let link: string | null = null;
    if (m.midia_caminho) {
      const { data: s, error } = await db.storage.from('atendimento').createSignedUrl(m.midia_caminho, 60 * 30);
      if (error) throw new Error('arquivo: ' + error.message);
      link = s.signedUrl;
    }
    const id = conta.canal === 'whatsapp' ? await enviarWa(tk!, conta.id_externo, c.contato_externo, m, link) : await enviarIg(await tokenIg(db, conta), c.contato_externo, m, link);
    // se o "eco" do Instagram chegou antes e já gravou este código, adota-o
    const { data: eco } = await db.from('atendimento_mensagens').select('id').eq('externo_id', id).neq('id', m.id).maybeSingle();
    if (eco) await db.from('atendimento_mensagens').delete().eq('id', eco.id);
    await db.from('atendimento_mensagens').update({ externo_id: id, status: 'enviada', erro: null }).eq('id', m.id);
    return resp({ ok: true, id });
  } catch (e) {
    const erro = String((e as Error).message ?? e).slice(0, 500);
    await db.from('atendimento_mensagens').update({ status: 'erro', erro }).eq('id', m.id);
    return resp({ ok: false, erro });
  }
});

async function chamar(url: string, tk: string, corpo: unknown): Promise<any> {
  const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = j.error ?? {};
    const dica = e.code === 131047 || e.error_subcode === 2534022 ? ' (passou a janela de 24 h desde a última mensagem do cliente)'
      : e.code === 131030 ? ' (número de teste: o cliente precisa estar na lista de destinatários do app da Meta)'
      : e.code === 190 ? ' (token da Meta vencido ou inválido: gravar um novo na tela Integrações)' : '';
    throw new Error(`Meta ${r.status}: ${e.error_user_msg || e.message || 'erro'}${dica}`);
  }
  return j;
}

async function enviarWa(tk: string, phoneId: string, para: string, m: any, link: string | null): Promise<string> {
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to: para };
  let corpo: Record<string, unknown>;
  if (!link) corpo = { ...base, type: 'text', text: { body: m.texto, preview_url: /https?:\/\//.test(m.texto || '') } };
  else {
    const t = m.tipo as string, obj: Record<string, unknown> = { link };
    if (m.texto && t !== 'audio') obj.caption = m.texto;
    if (t === 'document') obj.filename = m.midia_nome || 'arquivo';
    corpo = { ...base, type: t, [t]: obj };
  }
  const j = await chamar(`${GRAPH_WA}/${phoneId}/messages`, tk, corpo);
  const id = j.messages?.[0]?.id;
  if (link && m.texto && m.tipo === 'audio') await chamar(`${GRAPH_WA}/${phoneId}/messages`, tk, { ...base, type: 'text', text: { body: m.texto } });
  return id;
}

async function enviarIg(ig: { tk: string; pagina: string }, para: string, m: any, link: string | null): Promise<string> {
  const message = link
    ? { attachment: { type: ({ image: 'image', video: 'video', audio: 'audio' } as Record<string, string>)[m.tipo] || 'file', payload: { url: link } } }
    : { text: m.texto };
  const j = await chamar(`${GRAPH_IG}/${ig.pagina}/messages`, ig.tk, { recipient: { id: para }, message });
  return j.message_id;
}

// Comentário do Instagram: resposta pública embaixo do comentário de cima
async function responderComentario(db: any, id: number) {
  const { data: m } = await db.from('atendimento_comentarios').select('*').eq('id', id).maybeSingle();
  if (!m || m.status !== 'enviando' || m.direcao !== 'saida' || !m.pai_id) return { ok: false, motivo: 'nada a enviar' };
  try {
    const { data: pai } = await db.from('atendimento_comentarios').select('externo_id').eq('id', m.pai_id).single();
    const { data: conta } = await db.from('atendimento_contas').select('*').eq('id', m.conta_id).single();
    const ig = await tokenIg(db, conta);
    const j = await chamar(`${GRAPH_IG}/${pai.externo_id}/replies`, ig.tk, { message: m.texto });
    const { data: eco } = await db.from('atendimento_comentarios').select('id').eq('externo_id', j.id).neq('id', m.id).maybeSingle();
    if (eco) await db.from('atendimento_comentarios').delete().eq('id', eco.id); // a busca gravou antes como "pelo celular"
    await db.from('atendimento_comentarios').update({ externo_id: j.id, status: 'enviada', erro: null }).eq('id', m.id);
    return { ok: true, id: j.id };
  } catch (e) {
    const erro = String((e as Error).message ?? e).slice(0, 500);
    await db.from('atendimento_comentarios').update({ status: 'erro', erro }).eq('id', m.id);
    return { ok: false, erro };
  }
}
