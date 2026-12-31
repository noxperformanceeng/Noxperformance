// ERP NOX · comprovantes — comprovante de pagamento anexado sozinho na conta (SQL 285).
//  · acao "rodar" (agendamento, cabeçalho x-nox-chave): faz o demonstrativo em PDF das contas baixadas pelo extrato (Itaú, Inter e BTG) que não têm
//    comprovante e tenta de novo os comprovantes oficiais que esperavam o extrato.
//  · chamada do script do e-mail (cabeçalho x-leitor-chave, a mesma chave dos boletos, de hora em hora): recebe os PDFs de comprovante,
//    guarda e anexa na conta certa. Só aceita remetente da casa ou do Itaú. Sem login (verify_jwt desligado): a chave é a autenticação.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { extractText, getDocumentProxy } from 'npm:unpdf@0.12.1';
import { chaveServidor } from '../_shared/chaves.ts';
import { lerComprovante } from './leitura.ts';
import { demonstrativo } from './pdf.ts';

const resp = (c: unknown, s = 200) => new Response(JSON.stringify(c), { status: s, headers: { 'Content-Type': 'application/json' } });
const curto = (t: unknown, n = 200) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const ID = /^[\w-]{6,64}$/, LIMITE = 14_000_000;
const db = createClient(Deno.env.get('SUPABASE_URL')!, chaveServidor(), { auth: { persistSession: false } });
const ok = <T>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data; };
const sha256 = async (t: string | Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', typeof t === 'string' ? new TextEncoder().encode(t) : t))].map(x => x.toString(16).padStart(2, '0')).join('');
function igual(a: string, b: string) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

async function anexar(tit: { titulo_id: number; pagamento_id: number }, caminho: string, nome: string, tamanho: number, conferencia: Record<string, unknown>) {
  const { error } = await db.from('titulos_anexos').insert({ tipo: 'pagar', titulo_id: tit.titulo_id, pagamento_id: tit.pagamento_id, categoria: 'comprovante', nome, caminho, mime: 'application/pdf', tamanho, conferencia: { ok: true, itens: [], lido_em: new Date().toISOString(), justificativa: null, ...conferencia } });
  if (error && error.code !== '23505') throw new Error(error.message);
}

async function demonstrativos() {
  let n = 0, falhas = 0;
  for (const x of ok(await db.rpc('demonstrativos_fila', { p_limite: 25 })) as any[]) {
    try {
      const b = await demonstrativo(x), caminho = `pagar/${x.empresa_id}/${x.titulo_id}/demonstrativo_${x.pagamento_id}.pdf`;
      ok(await db.storage.from('financeiro').upload(caminho, b, { contentType: 'application/pdf', upsert: true }) as any);
      await anexar(x, caminho, `Demonstrativo NOX ${x.data.split('-').reverse().join('-')} ${Number(x.valor_banco).toFixed(2).replace('.', ',')}.pdf`, b.length, { demonstrativo: true, linha_id: x.linha_id }); n++;
    } catch (e) { falhas++; console.error('demonstrativo', x.pagamento_id, (e as Error).message); }
  }
  return { n, falhas };
}

// Comprovante oficial: copia para cada conta paga por ele, se ainda não tiver um oficial do mesmo pagamento
async function casar(id: number) {
  const c = ok(await db.rpc('comprovante_casar', { p_id: id })) as any; if (!c) return false;
  const arq = ok(await db.storage.from('financeiro').download(c.caminho) as any) as Blob; let novos = 0;
  for (const p of c.pagamentos) {
    const tem = ok(await db.from('titulos_anexos').select('id, pagamento_id, conferencia').eq('tipo', 'pagar').eq('titulo_id', p.titulo_id).eq('categoria', 'comprovante')) as any[];
    if (tem.some(a => a.conferencia?.demonstrativo !== true && (a.pagamento_id === p.pagamento_id || a.pagamento_id === null))) continue;
    const caminho = `pagar/${p.empresa_id}/${p.titulo_id}/comprovante_${p.pagamento_id}_${id}.pdf`;
    ok(await db.storage.from('financeiro').upload(caminho, arq, { contentType: 'application/pdf', upsert: true }) as any);
    await anexar(p, caminho, `Comprovante Itaú ${c.pago_em.split('-').reverse().join('-')} ${Number(c.valor).toFixed(2).replace('.', ',')}.pdf`, arq.size, { email: true }); novos++;
  }
  ok(await db.from('comprovantes_email').update({ situacao: novos ? 'anexado' : 'ja_tinha', titulos: c.pagamentos.map((p: any) => p.titulo_id), atualizado_em: new Date().toISOString() }).eq('id', id));
  return true;
}

async function rodar() {
  let casados = 0; const esp = ok(await db.from('comprovantes_email').select('id').eq('situacao', 'esperando').order('id').limit(100)) as any[];
  for (const x of esp) try { if (await casar(x.id)) casados++; } catch (e) { console.error('casar', x.id, (e as Error).message); }   // o oficial antes, para não gerar demonstrativo à toa
  return { casados, demonstrativos: await demonstrativos() };
}

async function lerMensagem(e: any) {
  const de = String(e.de ?? '').replace(/["'<>\s]/g, '').toLowerCase(), casa = (ok(await db.rpc('comprovantes_remetentes')) as string[]).includes(de), ass = String(e.assinatura ?? '');
  let lidos = 0, anexados = 0;
  if (casa && !/\bdmarc=fail\b/i.test(ass)) for (const p of (Array.isArray(e.pdfs) ? e.pdfs : []).slice(0, 30)) {
    let b: Uint8Array; try { b = Uint8Array.from(atob(String(p.dados)), c => c.charCodeAt(0)); } catch { continue; }
    if (new TextDecoder('latin1').decode(b.slice(0, 5)) !== '%PDF-') continue;
    let t = ''; try { t = (await extractText(await getDocumentProxy(b.slice()), { mergePages: true })).text as unknown as string; } catch { continue; }
    const c = lerComprovante(t); if (!c) continue;
    lidos++; const marca = (await sha256(b)).slice(0, 24), caminho = `pagar/comprovantes-email/${marca}.pdf`;
    ok(await db.storage.from('financeiro').upload(caminho, b, { contentType: 'application/pdf', upsert: true }) as any);
    const r = await db.from('comprovantes_email').upsert({ mensagem_id: e.id, arquivo: marca, caminho, remetente: curto(de), recebido_em: new Date(e.recebido).toISOString(), ...c }, { onConflict: 'mensagem_id,arquivo', ignoreDuplicates: true }).select('id');
    for (const x of ok(r as any) as any[]) if (await casar(x.id)) anexados++;
  }
  ok(await db.from('comprovantes_mensagens').upsert({ mensagem_id: e.id, lidos }, { onConflict: 'mensagem_id', ignoreDuplicates: true }));
  return { lidos, anexados };
}

async function doEmail(chave: string, req: Request) {
  const hash = /^B\.[0-9a-f]{48}$/.test(chave) ? (await db.rpc('leitor_faturas_chave_ler', { p_conta: 0 })).data : null;
  if (!hash || !igual(String(hash), await sha256(chave))) return resp({ erro: 'Chave inválida' }, 401);
  const txt = await req.text(); if (txt.length > LIMITE) return resp({ erro: 'Envio grande demais' }, 413);
  let b: any; try { b = JSON.parse(txt); } catch { return resp({ erro: 'Envio inválido' }, 400); }
  if (b.busca) return resp({ ok: true, busca: `has:attachment filename:pdf comprovante newer_than:10d -in:drafts from:(${(ok(await db.rpc('comprovantes_remetentes')) as string[]).join(' OR ')})` });
  if (Array.isArray(b.ids)) {
    const ids = b.ids.filter((x: unknown) => typeof x === 'string' && ID.test(x)).slice(0, 100), ja = ok(await db.from('comprovantes_mensagens').select('mensagem_id').in('mensagem_id', ids)) as any[];
    return resp({ ok: true, novas: ids.filter((x: string) => !ja.some(y => y.mensagem_id === x)) });
  }
  if (b.mensagem && ID.test(String(b.mensagem.id ?? '')) && Number.isFinite(b.mensagem.recebido)) return resp({ ok: true, ...(await lerMensagem(b.mensagem)) });
  return resp({ erro: 'Envio inválido' }, 400);
}

Deno.serve(async req => {
  if (req.method !== 'POST') return resp({ erro: 'Método não permitido' }, 405);
  try {
    if (Number(req.headers.get('content-length') || 0) > LIMITE) return resp({ erro: 'Envio grande demais' }, 413);
    const leitor = req.headers.get('x-leitor-chave'); if (leitor) return await doEmail(leitor.trim(), req);
    const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle(), chave = req.headers.get('x-nox-chave') ?? '';
    if (!cfg?.valor || !igual(chave, String(cfg.valor))) return resp({ erro: 'Chave inválida' }, 401);
    const b = await req.json().catch(() => ({})); if (b.acao !== 'rodar') return resp({ erro: 'Ação desconhecida' }, 400);
    return resp({ ok: true, ...(await rodar()) });
  } catch (e) { console.error('comprovantes', (e as Error).message); return resp({ erro: 'Não processou' }, 500); }
});
