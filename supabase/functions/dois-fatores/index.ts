// ERP NOX · dois-fatores — manda o código de acesso do dia por e-mail (verificação em duas etapas, SQL 195).
//   { acao: 'enviar' }  (pessoa logada) → gera o código para ESTE login e manda para o e-mail do usuário
// O código é gerado e guardado (embaralhado) pelo banco, em dois_fatores_novo_codigo; a conferência do que a pessoa
// digita é feita pelo banco, em dois_fatores_verificar (chamada direto da tela verificacao.html).
// Remetente: sistema@noxpecas.com.br, pelo Resend (segredo RESEND_API_KEY, só com permissão de envio).
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const resp = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const REMETENTE = 'NOX · Sistema de gestão <sistema@noxpecas.com.br>';

// session_id do token (o token já foi conferido pelo getUser antes de chegar aqui)
function sessaoDoToken(token: string): string | null {
  try {
    let p = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    while (p.length % 4) p += '=';
    return JSON.parse(atob(p)).session_id ?? null;
  } catch { return null; }
}

const html = (nome: string, cod: string) => `<!doctype html><html><body style="margin:0;background:#f4f5f6;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:460px;margin:24px auto;background:#fff;border:1px solid #e3e5e8;padding:28px">
  <div style="font-size:12px;letter-spacing:3px;color:#8a9099;text-transform:uppercase">NOX · Sistema de gestão</div>
  <p style="font-size:15px;color:#1d2025">Olá${nome ? ', ' + nome : ''}! Seu código de acesso de hoje é:</p>
  <div style="font-size:34px;font-weight:bold;letter-spacing:8px;color:#1d2025;margin:8px 0 16px">${cod}</div>
  <p style="font-size:13px;color:#5b616b">Ele vale por 10 minutos. Digite na tela do sistema para entrar.</p>
  <p style="font-size:12px;color:#8a9099">Não foi você que tentou entrar? Não passe este código para ninguém e avise o administrador.</p>
</div></body></html>`;

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...cors, 'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') ?? cors['Access-Control-Allow-Headers'], 'Access-Control-Max-Age': '600' } });
  try {
    const corpo = await req.json().catch(() => ({}));
    if (corpo.acao !== 'enviar') return resp({ erro: 'Ação inválida' }, 400);

    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    const { data: { user } } = await db.auth.getUser(token);
    const sessao = user ? sessaoDoToken(token) : null;
    if (!user?.email || !sessao) return resp({ erro: 'Login vencido. Entre de novo.' }, 401);

    const { data: cod, error } = await db.rpc('dois_fatores_novo_codigo', { p_usuario: user.id, p_sessao: sessao });
    if (error || !cod) return resp({ erro: error?.message || 'Não foi possível gerar o código.' }, 429);

    const { data: u } = await db.from('usuarios').select('nome').eq('id', user.id).maybeSingle();
    const nome = String(u?.nome || '').split(/[\s-]+/)[0];
    const nomeBonito = nome ? nome.charAt(0).toUpperCase() + nome.slice(1).toLowerCase() : '';

    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: REMETENTE, to: [user.email],
        subject: `${cod} é o seu código de acesso ao sistema NOX`,
        html: html(nomeBonito, cod as string),
        text: `Seu código de acesso de hoje ao sistema NOX: ${cod}\nVale por 10 minutos. Não passe para ninguém.`,
      }),
    });
    if (!r.ok) {
      console.error('Resend', r.status, await r.text());
      return resp({ erro: 'O e-mail com o código não saiu. Tente de novo em 1 minuto ou fale com o administrador.' }, 502);
    }
    return resp({ ok: true, email: user.email.replace(/^(.{2})[^@]*(@.*)$/, '$1•••$2') });
  } catch (e) {
    console.error(e);
    return resp({ erro: 'Erro no servidor: ' + (e instanceof Error ? e.message : String(e)) }, 500);
  }
});
