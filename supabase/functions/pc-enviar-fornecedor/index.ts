// ERP NOX · pc-enviar-fornecedor — manda a ordem de compra ao fornecedor por e-mail, direto do sistema (um clique do comprador).
//   { pedido_id, para, mensagem, pdf_path } → e-mail com o PDF da OC anexado (nome: FORNECEDOR - PC-00000.pdf)
//   { cotacao_id, fornecedor_id, para, mensagem, pdf_path } → pedido de cotação (lista sem preço + desenhos) para um fornecedor da cotação
// Quem chama: pessoa logada com permissão de criar pedidos de compra; a OC precisa estar aprovada.
// O PDF é o que a tela gerou e guardou no bucket "compras" (pasta <empresa>/<nº da OC>/); outro caminho é recusado.
// Respostas do fornecedor vão para o e-mail de quem enviou (reply_to). Se o fornecedor não tinha e-mail no cadastro,
// o e-mail usado fica salvo nele.
// Remetente: sistema@noxpecas.com.br, pelo Resend (segredo RESEND_API_KEY).
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const resp = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const REMETENTE = 'NOX Performance Engineering · Compras <sistema@noxpecas.com.br>';
const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function encodeBase64(b: Uint8Array) { let t = ''; for (let i = 0; i < b.length; i += 0x8000) t += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(t); }

// Pedido de cotação: mesmo envio da OC (Resend, resposta para quem mandou), com o PDF da cotação (lista sem preço + desenhos)
// deno-lint-ignore no-explicit-any
async function enviarCotacao(db: any, user: { id: string; email?: string }, cotId: number, fornId: number, destinos: string[], texto: string, caminho: string) {
  const { data: c } = await db.from('cotacoes_compra').select('id, numero, situacao, empresa_id').eq('id', cotId).maybeSingle();
  if (!c) return resp({ erro: 'Cotação não encontrada' }, 404);
  if (c.situacao !== 'aberta') return resp({ erro: `A cotação ${c.numero} não está aberta` }, 400);
  const { data: cf } = await db.from('cotacoes_compra_fornecedores').select('id').eq('cotacao_id', c.id).eq('fornecedor_id', fornId).maybeSingle();
  if (!cf) return resp({ erro: 'Este fornecedor não está na cotação' }, 400);
  if (!caminho.startsWith(`${c.empresa_id}/${c.numero}/`) || !caminho.endsWith('.pdf') || caminho.includes('..')) return resp({ erro: 'PDF da cotação inválido' }, 400);
  const [{ data: f }, { data: emp }, { data: u }] = await Promise.all([
    db.from('fornecedores').select('id, nome, nome_fantasia, email').eq('id', fornId).maybeSingle(),
    db.from('empresas').select('nome').eq('id', c.empresa_id).maybeSingle(),
    db.from('usuarios').select('nome').eq('id', user.id).maybeSingle(),
  ]);
  const { data: arq, error } = await db.storage.from('compras').download(caminho);
  if (error || !arq) return resp({ erro: 'Não achei o PDF da cotação' }, 400);
  const nomeForn = String(f?.nome_fantasia || f?.nome || 'FORNECEDOR').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  const nomeArq = `${nomeForn} - ${c.numero} cotação.pdf`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;line-height:1.5">${
    esc(texto).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>')}
    <p style="color:#777;font-size:12px;margin-top:24px">${esc(emp?.nome || 'NOX Performance Engineering')} · pedido de cotação ${esc(c.numero)} em anexo (PDF com a lista e os desenhos).<br>
    Para responder, use "Responder": a mensagem vai para ${esc(String(u?.nome || 'o comprador'))}.</p></div>`;
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: REMETENTE, to: destinos, reply_to: user.email ? [user.email] : undefined,
      subject: `Pedido de cotação ${c.numero} · ${emp?.nome || 'NOX Performance Engineering'}`,
      html, text: texto,
      attachments: [{ filename: nomeArq, content: encodeBase64(new Uint8Array(await arq.arrayBuffer())) }],
    }),
  });
  if (!r.ok) { const det = await r.text(); console.error('Resend', r.status, det); return resp({ erro: `O e-mail não saiu (${r.status}). Tente de novo ou envie pelo WhatsApp.` }, 502); }
  let salvo = false;
  if (f && !String(f.email || '').trim()) { const { error: e2 } = await db.from('fornecedores').update({ email: destinos[0] }).eq('id', f.id); salvo = !e2; }
  return resp({ ok: true, para: destinos, arquivo: nomeArq, email_salvo_no_cadastro: salvo });
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...cors, 'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') ?? cors['Access-Control-Allow-Headers'] } });
  try {
    const usuario = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
    const { data: { user } } = await usuario.auth.getUser();
    if (!user) return resp({ erro: 'Faça login de novo' }, 401);
    const { data: pode } = await usuario.rpc('pode', { p_modulo: 'compras', p_nivel: 'criar' });
    if (!pode) return resp({ erro: 'Sem permissão para enviar pedidos de compra' }, 403);

    const { pedido_id, cotacao_id, fornecedor_id, para, mensagem, pdf_path } = await req.json().catch(() => ({}));
    const destinos = String(para || '').split(/[;,\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
    if (!destinos.length || destinos.length > 3 || !destinos.every(d => EMAIL.test(d))) return resp({ erro: 'E-mail do fornecedor inválido (até 3, separados por vírgula)' }, 400);
    const texto = String(mensagem || '').slice(0, 5000);

    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    if (cotacao_id) return await enviarCotacao(db, user, Number(cotacao_id) || 0, Number(fornecedor_id) || 0, destinos, texto, String(pdf_path || ''));
    const { data: p } = await db.from('pedidos_compra').select('id, numero, situacao, empresa_id, fornecedor_id').eq('id', Number(pedido_id) || 0).maybeSingle();
    if (!p) return resp({ erro: 'Pedido não encontrado' }, 404);
    if (!['aprovado', 'enviado', 'recebido_parcial', 'recebido'].includes(p.situacao)) return resp({ erro: `O pedido ${p.numero} ainda não está aprovado` }, 400);
    const caminho = String(pdf_path || '');
    if (!caminho.startsWith(`${p.empresa_id}/${p.numero}/`) || !caminho.endsWith('.pdf') || caminho.includes('..')) return resp({ erro: 'PDF do pedido inválido' }, 400);

    const [{ data: f }, { data: emp }, { data: u }] = await Promise.all([
      db.from('fornecedores').select('id, nome, nome_fantasia, email').eq('id', p.fornecedor_id).maybeSingle(),
      db.from('empresas').select('nome').eq('id', p.empresa_id).maybeSingle(),
      db.from('usuarios').select('nome').eq('id', user.id).maybeSingle(),
    ]);
    const { data: arq, error } = await db.storage.from('compras').download(caminho);
    if (error || !arq) return resp({ erro: 'Não achei o PDF do pedido' }, 400);
    const nomeForn = String(f?.nome_fantasia || f?.nome || 'FORNECEDOR').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    const nomeArq = `${nomeForn} - ${p.numero}.pdf`;

    const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;line-height:1.5">${
      esc(texto).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>')}
      <p style="color:#777;font-size:12px;margin-top:24px">${esc(emp?.nome || 'NOX Performance Engineering')} · pedido de compra ${esc(p.numero)} em anexo (PDF).<br>
      Para responder, use "Responder": a mensagem vai para ${esc(String(u?.nome || 'o comprador'))}.</p></div>`;
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: REMETENTE, to: destinos, reply_to: user.email ? [user.email] : undefined,
        subject: `Pedido de compra ${p.numero} · ${emp?.nome || 'NOX Performance Engineering'}`,
        html, text: texto,
        attachments: [{ filename: nomeArq, content: encodeBase64(new Uint8Array(await arq.arrayBuffer())) }],
      }),
    });
    if (!r.ok) { const det = await r.text(); console.error('Resend', r.status, det); return resp({ erro: `O e-mail não saiu (${r.status}). Tente de novo ou envie pelo WhatsApp.` }, 502); }

    // fornecedor sem e-mail no cadastro: guarda o que foi usado
    let salvo = false;
    if (f && !String(f.email || '').trim()) { const { error: e2 } = await db.from('fornecedores').update({ email: destinos[0] }).eq('id', f.id); salvo = !e2; }
    return resp({ ok: true, para: destinos, arquivo: nomeArq, email_salvo_no_cadastro: salvo });
  } catch (e) {
    console.error(e);
    return resp({ erro: 'Erro no servidor: ' + (e instanceof Error ? e.message : String(e)) }, 500);
  }
});
