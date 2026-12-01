// ERP NOX · funções comuns do atendimento pela Meta (WhatsApp Cloud API e Instagram com login do Instagram)
// Tokens e o segredo do app ficam no cofre do banco (vault), gravados pelo administrador na tela Integrações;
// só o servidor lê, pela função meta_segredo (service_role).
import { createClient, SupabaseClient } from 'npm:@supabase/supabase-js@2';

export const VERSAO = 'v25.0';
export const GRAPH_WA = `https://graph.facebook.com/${VERSAO}`;
// Instagram pelo login unificado (Login do Facebook para Empresas): mesma Graph API, com o token da Página
export const GRAPH_IG = `https://graph.facebook.com/${VERSAO}`;

export function adminDb(): SupabaseClient {
  return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
}

export async function segredo(db: SupabaseClient, nome: string): Promise<string | null> {
  const { data } = await db.rpc('meta_segredo', { p_nome: nome });
  return (data as string | null) || null;
}

export type Conta = { id: number; canal: 'whatsapp' | 'instagram'; id_externo: string; nome: string; numero: string | null };
export type Conversa = { id: number; conta_id: number; canal: string; contato_externo: string; lead_id: number | null; ultima_msg_em: string | null };

export const token = (db: SupabaseClient, c: Conta) => segredo(db, `meta_token_${c.canal === 'whatsapp' ? 'wa' : 'ig'}_${c.id}`);

// Instagram: o token gravado é do usuário do sistema; as mensagens usam o token da Página ligada ao perfil
// (a Página fica em atendimento_contas.waba_id). Guardado na memória da função enquanto ela estiver de pé.
const PAGINAS = new Map<number, string>();
export async function tokenIg(db: SupabaseClient, c: Conta & { waba_id?: string | null }): Promise<{ tk: string; pagina: string }> {
  const pagina = c.waba_id;
  if (!pagina) throw new Error('falta a Página do Facebook ligada a este Instagram (atendimento_contas.waba_id)');
  if (PAGINAS.has(c.id)) return { tk: PAGINAS.get(c.id)!, pagina };
  const sistema = await token(db, c);
  if (!sistema) throw new Error('falta o token do Instagram (tela Integrações)');
  const r = await fetch(`${GRAPH_IG}/${pagina}?fields=access_token`, { headers: { Authorization: `Bearer ${sistema}` } });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new Error('token da Página: ' + (j.error?.message || r.status));
  PAGINAS.set(c.id, j.access_token);
  return { tk: j.access_token, pagina };
}

// "5511988887777" → "(11) 98888-7777"
export function telefoneBR(waId: string): string {
  let d = String(waId || '').replace(/\D/g, '');
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2); else return '+' + d;
  const ddd = d.slice(0, 2), n = d.slice(2);
  return `(${ddd}) ${n.length === 9 ? n.slice(0, 5) + '-' + n.slice(5) : n.slice(0, 4) + '-' + n.slice(4)}`;
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/3gpp': '3gp',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr', 'application/pdf': 'pdf' };
export const extensao = (mime: string, nome?: string | null) => (nome && /\.[a-z0-9]{2,5}$/i.test(nome) ? nome.split('.').pop()! : EXT[(mime || '').split(';')[0]] || 'bin').toLowerCase();

// guarda os bytes da mídia na área "atendimento" e devolve o caminho
export async function guardarMidia(db: SupabaseClient, pasta: string, nome: string, bytes: Uint8Array, mime: string): Promise<string> {
  const caminho = `recebidos/${pasta}/${nome}`.replace(/[^\w./-]+/g, '_');
  const { error } = await db.storage.from('atendimento').upload(caminho, bytes, { contentType: (mime || 'application/octet-stream').split(';')[0], upsert: true });
  if (error) throw new Error('guardar mídia: ' + error.message);
  return caminho;
}

// WhatsApp: id da mídia → URL temporária (5 min) → bytes
export async function baixarMidiaWa(tk: string, mediaId: string): Promise<{ bytes: Uint8Array; mime: string }> {
  const r = await fetch(`${GRAPH_WA}/${mediaId}`, { headers: { Authorization: `Bearer ${tk}` } });
  const j = await r.json();
  if (!r.ok || !j.url) throw new Error('mídia WhatsApp: ' + (j.error?.message || r.status));
  const b = await fetch(j.url, { headers: { Authorization: `Bearer ${tk}` } });
  if (!b.ok) throw new Error('baixar mídia WhatsApp: ' + b.status);
  return { bytes: new Uint8Array(await b.arrayBuffer()), mime: j.mime_type || b.headers.get('content-type') || '' };
}

// Instagram: a mídia vem como URL temporária
export async function baixarUrl(url: string): Promise<{ bytes: Uint8Array; mime: string }> {
  const b = await fetch(url);
  if (!b.ok) throw new Error('baixar mídia: ' + b.status);
  return { bytes: new Uint8Array(await b.arrayBuffer()), mime: b.headers.get('content-type') || '' };
}

// confere a assinatura X-Hub-Signature-256 (HMAC-SHA256 do corpo com o segredo do app)
export async function assinaturaOk(corpo: string, cab: string | null, segredos: (string | null)[]): Promise<boolean> {
  if (!cab?.startsWith('sha256=')) return false;
  const recebida = cab.slice(7).toLowerCase();
  for (const s of segredos.filter(Boolean) as string[]) {
    const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(s), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(corpo)));
    const hex = [...sig].map(b => b.toString(16).padStart(2, '0')).join('');
    if (hex.length === recebida.length && hex === recebida) return true;
  }
  return false;
}

// resumo curto para a lista de conversas
export function resumo(tipo: string, texto: string | null, nome?: string | null): string {
  if (texto) return texto.slice(0, 200);
  return ({ image: '📷 Foto', video: '🎥 Vídeo', audio: '🎤 Áudio', document: '📎 ' + (nome || 'Documento'), sticker: '🙂 Figurinha',
    location: '📍 Localização', contacts: '👤 Contato', reaction: '👍 Reação' } as Record<string, string>)[tipo] || '(' + tipo + ')';
}
