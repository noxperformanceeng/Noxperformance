// ERP NOX · desenhos-drive — desenhos técnicos atualizados sozinhos a partir do Google Drive (SQL 264).
//  · Tela Desenho técnico (quem edita produtos): acao "script" gera uma chave nova, guarda só o hash no cofre e devolve
//    o Apps Script pronto para colar em script.google.com; acao "pastas" troca as pastas do Drive que o script olha.
//  · Chamadas do script (cabeçalho x-desenhos-chave, a cada 15 min):
//      { config: true }          → pastas a olhar
//      { lista: [{ id, nome, pasta, modificado, tamanho }] } → ids que o sistema precisa (novos ou alterados);
//                                  arquivo sem código de peça fica registrado como "sem_codigo"
//      { arquivo: { id, nome, pasta, modificado, tamanho, base64 } } → anexa o desenho na peça (o anterior da
//                                  mesma finalidade vira obsoleto) e registra
//    Sem login do Supabase (verify_jwt desligado): a própria chave é a autenticação e só serve para isto.
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const resp = (c: unknown, s = 200) => new Response(JSON.stringify(c), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const URL_FUNCAO = `${Deno.env.get('SUPABASE_URL')}/functions/v1/desenhos-drive`;
const curto = (t: unknown, n = 300) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const agora = () => new Date().toISOString();
const MAX = 15 * 1024 * 1024;
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

async function sha256(t: string) {
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}
function igual(a: string, b: string) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
const normal = (t: string) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
export function codigoDoArquivo(nome: string) {
  const n = normal(nome);
  // depois do código vem espaço, hífen, sublinhado ou ponto ("200.0016_CAIXA…", "200.0166 - CAIXA…")
  let m = n.match(/^(\d)(\d{2})\.(\d{4})(?!\d)/); if (m) return m[1] + m[2] + m[3];
  m = n.match(/^(\d{7})(?!\d)/); if (m) return m[1];
  m = n.match(/^(DF-\d{3}(?:\.\d+)?)(?!\d)/); if (m) return m[1];
  m = n.match(/^(NX\d{1,3})(?:_(\d{1,3}))?(?!\d)/); if (m) return m[2] ? `${m[1]}/${m[2]}` : m[1];   // usinagem: "NX39=…", "NX7_8=…" → NX7/8
  return null;
}
export const finalidadeArq = (nome: string) => /\.(dxf|igs|iges|stp|step)$/i.test(nome) ? (/dobra/i.test(nome) ? 'dobra_dxf' : 'corte_dxf')
  : /dobra/i.test(nome) ? 'dobra_pdf' : (/^DF-?\d/i.test(nome) || /(montagem|conjunto|conferencia)/i.test(nome)) ? 'montagem' : 'corte_pdf';
// pastas de histórico/referência e moldes de conferência não valem para produção nem vão ao fornecedor
export const ignorar = (nome: string, pasta: string) => /HISTORIC|NAO USAR|ANTERIOR|OBSOLET|ANTIG|BACKUP|LIXO/.test(normal(pasta))
  ? 'Pasta de histórico/referência: não vale para produção' : /MOLDE/.test(normal(nome + ' ' + pasta)) ? 'Molde/conferência: não vai como desenho de corte' : null;
const idDrive = (t: unknown) => /^[\w-]{10,100}$/.test(String(t || '')) ? String(t) : null;

/* ---------- script para colar em script.google.com ---------- */
function montarScript(chave: string) {
  return `// ERP NOX · manda os desenhos técnicos (PDF e DXF) do Google Drive para o sistema, a cada 15 minutos.
// Instalação: em script.google.com › Novo projeto, apague o que tiver, cole tudo, salve,
// escolha a função "instalar" e clique em Executar (autorize com a conta da NOX).
// O script só LÊ o Drive. Esta chave só serve para mandar desenhos. Não compartilhe este script.
const NOX_URL = '${URL_FUNCAO}';
const NOX_CHAVE = '${chave}';

function instalar() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sincronizar').timeBased().everyMinutes(15).create();
  sincronizar();
}

function nox_(corpo) {
  const r = UrlFetchApp.fetch(NOX_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-desenhos-chave': NOX_CHAVE }, payload: JSON.stringify(corpo) });
  if (r.getResponseCode() !== 200) throw new Error('Sistema recusou (' + r.getResponseCode() + '): ' + r.getContentText().slice(0, 300));
  return JSON.parse(r.getContentText());
}

function varrer_(pasta, caminho, lista) {
  const arqs = pasta.getFiles();
  while (arqs.hasNext()) {
    const f = arqs.next(), nome = f.getName();
    if (/\\.(pdf|dxf)$/i.test(nome)) lista.push({ id: f.getId(), nome: nome, pasta: caminho, modificado: f.getLastUpdated().toISOString(), tamanho: f.getSize() });
  }
  const subs = pasta.getFolders();
  while (subs.hasNext()) { const s = subs.next(); varrer_(s, caminho + ' / ' + s.getName(), lista); }
}

function sincronizar() {
  const inicio = Date.now(), cfg = nox_({ config: true }), lista = [];
  (cfg.pastas || []).forEach(p => { const pasta = DriveApp.getFolderById(p.id); varrer_(pasta, pasta.getName(), lista); });
  const precisa = nox_({ lista: lista }).precisa || [];
  for (const id of precisa) {
    if (Date.now() - inicio > 4.5 * 60 * 1000) break;   // o Google para o script em 6 min: o resto vai na próxima rodada
    const a = lista.find(x => x.id === id); if (!a) continue;
    const f = DriveApp.getFileById(id);
    nox_({ arquivo: Object.assign({}, a, { base64: Utilities.base64Encode(f.getBlob().getBytes()) }) });
  }
}
`;
}

/* ---------- chamadas do script ---------- */
async function situacao() { return (await db.from('desenhos_drive').select('*').eq('id', 1).maybeSingle()).data; }
async function marcar(campos: Record<string, unknown>) { await db.from('desenhos_drive').update({ ...campos, atualizado_em: agora() }).eq('id', 1); }

async function produtoPorCodigo(cod: string) {
  const { data } = await db.from('produtos').select('id, codigo').ilike('codigo', cod).limit(1);
  return data?.[0] as { id: number; codigo: string } | undefined;
}

async function lista(itens: any[]) {
  const arqs = (Array.isArray(itens) ? itens : []).slice(0, 5000).map(x => ({ id: idDrive(x?.id), nome: curto(x?.nome, 250), pasta: curto(x?.pasta, 400),
    modificado: Date.parse(x?.modificado) ? new Date(x.modificado).toISOString() : null, tamanho: Number(x?.tamanho) || 0 })).filter(x => x.id && x.nome);
  // lotes de 100: com 500 ids o endereço da consulta passava do limite, a consulta falhava calada e tudo parecia novo a cada rodada
  const ja = new Map<string, any>();
  for (let i = 0; i < arqs.length; i += 100) {
    const { data, error } = await db.from('desenhos_drive_arquivos').select('drive_id, modificado, tamanho, situacao, codigo, recebido_em').in('drive_id', arqs.slice(i, i + 100).map(a => a.id));
    if (error) throw new Error('lista: ' + error.message);
    (data || []).forEach(d => ja.set(d.drive_id, d));
  }
  const candidatos: any[] = [], registrar: any[] = [];
  for (const a of arqs) {
    const v = ja.get(a.id!), cod = codigoDoArquivo(a.nome), ign = ignorar(a.nome, a.pasta);
    const mudou = !v || v.situacao === 'erro' || Date.parse(v.modificado) !== Date.parse(a.modificado!) || Number(v.tamanho) !== a.tamanho
      || (v.situacao === 'sem_codigo' && !ign && cod && (!v.codigo || Date.parse(v.recebido_em) < Date.now() - 864e5))   // código passou a ser reconhecido, ou peça cadastrada depois
      || (v.situacao === 'ignorado' && !ign);
    if (!mudou) continue;
    const base = { drive_id: a.id, nome: a.nome, pasta: a.pasta, modificado: a.modificado, tamanho: a.tamanho, codigo: cod, recebido_em: agora() };
    if (ign) registrar.push({ ...base, situacao: 'ignorado', mensagem: ign });
    else if (!cod) registrar.push({ ...base, situacao: 'sem_codigo', mensagem: 'O nome não começa com o código da peça (ex.: 200.0230 ou DF-053)' });
    else candidatos.push({ ...a, cod, base });
  }
  // já igual ao que vale no sistema (mesmo nome e tamanho): registra sem precisar baixar do Drive
  const cods = [...new Set(candidatos.map(c => c.cod))], prod = new Map<string, number>(), atuais = new Map<number, any[]>();
  for (let i = 0; i < cods.length; i += 100) {
    const { data, error } = await db.from('produtos').select('id, codigo').in('codigo', cods.slice(i, i + 100));
    if (error) throw new Error('produtos: ' + error.message);
    (data || []).forEach(p => prod.set(normal(p.codigo), p.id));
  }
  const pids = [...new Set(prod.values())];
  for (let i = 0; i < pids.length; i += 50) {
    const { data, error } = await db.from('produto_arquivos').select('id, produto_id, nome, tamanho').in('produto_id', pids.slice(i, i + 50)).eq('tipo', 'desenho').eq('obsoleto', false).limit(1000);
    if (error) throw new Error('desenhos: ' + error.message);
    (data || []).forEach(a => (atuais.get(a.produto_id) || atuais.set(a.produto_id, []).get(a.produto_id)!).push(a));
  }
  const precisa: string[] = [];
  for (const c of candidatos) {
    const pid = prod.get(c.cod);
    if (!pid) { registrar.push({ ...c.base, situacao: 'sem_codigo', mensagem: `Não há produto com o código ${c.cod} no cadastro` }); continue; }
    const mesmo = (atuais.get(pid) || []).find(a => a.nome === c.nome && Number(a.tamanho) === c.tamanho);
    if (mesmo) registrar.push({ ...c.base, produto_id: pid, produto_arquivo_id: mesmo.id, situacao: 'igual', mensagem: 'Igual ao desenho que já vale no sistema' });
    else precisa.push(c.id);
  }
  for (let i = 0; i < registrar.length; i += 200) {
    const { error } = await db.from('desenhos_drive_arquivos').upsert(registrar.slice(i, i + 200));
    if (error) throw new Error('registro: ' + error.message);
  }
  await marcar({ situacao: 'ativo', ultima_conexao: agora(), ultimo_status: precisa.length ? `Atualizando · ${arqs.length} desenho(s) no Drive · ${precisa.length} para baixar` : `OK · ${arqs.length} desenho(s) no Drive, todos em dia` });
  return resp({ ok: true, precisa });
}

async function arquivo(x: any) {
  const id = idDrive(x?.id), nome = curto(x?.nome, 250), pasta = curto(x?.pasta, 400);
  const modificado = Date.parse(x?.modificado) ? new Date(x.modificado).toISOString() : agora(), tamanho = Number(x?.tamanho) || 0;
  if (!id || !nome || typeof x?.base64 !== 'string') return resp({ erro: 'Arquivo inválido' }, 400);
  const log = (campos: Record<string, unknown>) => db.from('desenhos_drive_arquivos').upsert({ drive_id: id, nome, pasta, modificado, tamanho, recebido_em: agora(), ...campos });
  const cod = codigoDoArquivo(nome), ign = ignorar(nome, pasta);
  if (ign) { await log({ codigo: cod, situacao: 'ignorado', mensagem: ign }); return resp({ ok: true, situacao: 'ignorado' }); }
  if (!cod) { await log({ situacao: 'sem_codigo', mensagem: 'O nome não começa com o código da peça' }); return resp({ ok: true, situacao: 'sem_codigo' }); }
  const p = await produtoPorCodigo(cod);
  if (!p) { await log({ codigo: cod, situacao: 'sem_codigo', mensagem: `Não há produto com o código ${cod} no cadastro` }); return resp({ ok: true, situacao: 'sem_codigo' }); }
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(x.base64), c => c.charCodeAt(0)); } catch { await log({ codigo: cod, produto_id: p.id, situacao: 'erro', mensagem: 'Conteúdo inválido' }); return resp({ erro: 'Conteúdo inválido' }, 400); }
  if (bytes.length > MAX) { await log({ codigo: cod, produto_id: p.id, situacao: 'erro', mensagem: 'Arquivo maior que 15 MB' }); return resp({ ok: true, situacao: 'erro' }); }
  const fin = finalidadeArq(nome), pdf = /\.pdf$/i.test(nome);
  const { data: atuais } = await db.from('produto_arquivos').select('id, nome, tamanho, finalidade').eq('produto_id', p.id).eq('tipo', 'desenho').eq('obsoleto', false);
  const mesmo = (atuais || []).find(a => a.nome === nome && Number(a.tamanho) === bytes.length);
  if (mesmo) { await log({ codigo: cod, produto_id: p.id, produto_arquivo_id: mesmo.id, situacao: 'igual', mensagem: 'Igual ao desenho que já vale no sistema' }); return resp({ ok: true, situacao: 'igual' }); }
  // a mesma peça pode estar em mais de uma pasta (ex.: base do Onix também na pasta do Tracker): vale o arquivo mais novo do Drive
  const mesmaFin = (atuais || []).filter(a => a.finalidade === fin && (fin !== 'montagem' || a.nome === nome)).map(a => a.id);
  let maisNovo = false;
  if (mesmaFin.length) {
    const { data: dr } = await db.from('desenhos_drive_arquivos').select('modificado').in('produto_arquivo_id', mesmaFin).neq('drive_id', id);
    maisNovo = (dr || []).some(d => Date.parse(d.modificado) > Date.parse(modificado));
  }
  const limpo = nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9._-]+/gi, '_');
  const caminho = `${p.id}/${Date.now()}_${limpo}`;
  const up = await db.storage.from('produtos').upload(caminho, bytes, { contentType: pdf ? 'application/pdf' : 'application/dxf' });
  if (up.error) { await log({ codigo: cod, produto_id: p.id, situacao: 'erro', mensagem: 'Não guardou o arquivo: ' + curto(up.error.message, 200) }); return resp({ erro: 'não guardou o arquivo' }, 500); }
  const { data: novo, error } = await db.from('produto_arquivos').insert({ produto_id: p.id, tipo: 'desenho', nome, caminho, mime: pdf ? 'application/pdf' : 'application/dxf',
    tamanho: bytes.length, revisao_data: modificado.slice(0, 10), obsoleto: maisNovo }).select('id, finalidade').single();
  if (error || !novo) { await db.storage.from('produtos').remove([caminho]); await log({ codigo: cod, produto_id: p.id, situacao: 'erro', mensagem: 'Não anexou: ' + curto(error?.message, 200) }); return resp({ erro: 'não anexou' }, 500); }
  const velhos = maisNovo ? [] : (atuais || []).filter(a => a.finalidade === (novo.finalidade || fin) && ((novo.finalidade || fin) !== 'montagem' || a.nome === nome)).map(a => a.id);
  if (velhos.length) await db.from('produto_arquivos').update({ obsoleto: true }).in('id', velhos);
  await log({ codigo: cod, produto_id: p.id, produto_arquivo_id: novo.id, situacao: 'importado', mensagem: maisNovo ? 'Guardado como histórico: há um arquivo mais novo da mesma peça em outra pasta' : velhos.length ? `Substituiu ${velhos.length} desenho(s) anterior(es)` : 'Desenho novo na peça' });
  const st = await situacao();
  await marcar({ situacao: 'ativo', ultima_conexao: agora(), arquivos_importados: (st?.arquivos_importados || 0) + 1, ultimo_status: `OK · último desenho recebido: ${nome}` });
  return resp({ ok: true, situacao: 'importado' });
}

async function receber(chave: string, req: Request) {
  if (!/^[0-9a-f]{48}$/.test(chave)) return resp({ erro: 'Chave inválida' }, 401);
  const { data: hash } = await db.rpc('desenhos_drive_chave_ler');
  if (!hash || !igual(String(hash), await sha256(chave))) return resp({ erro: 'Chave inválida' }, 401);
  const st = await situacao();
  if (!st || st.situacao === 'desligado') return resp({ erro: 'Ligação com o Drive desligada no sistema' }, 403);
  const texto = await req.text();
  if (texto.length > 22_000_000) return resp({ erro: 'Envio grande demais' }, 413);
  let body: any = {}; try { body = JSON.parse(texto); } catch { return resp({ erro: 'Envio inválido' }, 400); }
  if (body.config) return resp({ ok: true, pastas: st.pastas || [] });
  if (body.lista) return await lista(body.lista);
  if (body.arquivo) return await arquivo(body.arquivo);
  return resp({ erro: 'Pedido desconhecido' }, 400);
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...cors, 'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') ?? cors['Access-Control-Allow-Headers'], 'Access-Control-Max-Age': '600' } });
  if (req.method !== 'POST') return resp({ erro: 'Método não permitido' }, 405);
  try {
    const chave = req.headers.get('x-desenhos-chave');
    if (chave) return await receber(chave.trim(), req);
    // tela Desenho técnico: quem edita produtos gera o script e escolhe as pastas
    const usuario = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
    const { data: quem } = await usuario.auth.getUser(); const por = quem?.user?.id;
    if (!por) return resp({ erro: 'Entre no sistema' }, 401);
    const { data: pode } = await usuario.rpc('pode', { p_modulo: 'produtos', p_nivel: 'editar' });
    if (pode !== true) return resp({ erro: 'Só quem edita produtos liga o Drive' }, 403);
    const body = await req.json().catch(() => ({}));
    if (body.acao === 'script') {
      const chaveNova = [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join('');
      const { error } = await db.rpc('desenhos_drive_chave_guardar', { p_hash: await sha256(chaveNova) });
      if (error) return resp({ erro: 'Não guardou a chave no cofre: ' + curto(error.message, 200) }, 500);
      const st = await situacao();
      await marcar({ situacao: st?.situacao === 'ativo' ? 'ativo' : 'aguardando', chave_gerada_em: agora(), chave_gerada_por: por,
        ultimo_status: 'Script novo gerado. Cole em script.google.com e rode "instalar".' });
      return resp({ ok: true, script: montarScript(chaveNova) });
    }
    if (body.acao === 'pastas') {
      const pastas = (Array.isArray(body.pastas) ? body.pastas : []).slice(0, 20).map((p: any) => ({ id: idDrive(p?.id), nome: curto(p?.nome, 120) })).filter((p: any) => p.id);
      if (!pastas.length) return resp({ erro: 'Informe ao menos uma pasta' }, 400);
      await marcar({ pastas });
      return resp({ ok: true, pastas });
    }
    if (body.acao === 'desligar') { await marcar({ situacao: 'desligado', ultimo_status: 'Desligado no sistema' }); return resp({ ok: true }); }
    return resp({ erro: 'Ação desconhecida' }, 400);
  } catch (e) {
    console.error('desenhos-drive', (e as Error).message);
    return resp({ erro: 'Erro interno' }, 500);
  }
});
