// ERP NOX · inter-extrato — API de extrato do Banco Inter (SQL 255).
//  · acao "ativar": o administrador escolhe a empresa na tela Integrações, digita Client ID e Client Secret e envia
//    o .zip que o Inter baixou (ou o .crt e o .key). O sistema confere certificado × chave, testa o acesso no Inter
//    e guarda tudo no cofre. Nada volta para a tela.
//  · acao "buscar": pega o token (com o certificado) e grava o extrato das contas Inter na conciliação.
//    Chamada pelo agendamento (cabeçalho x-nox-chave) ou pelo botão "Buscar agora".
//  · "buscar" com conferir: { de, ate } compara Inter × sistema por dia, sem gravar nada.
import { createClient } from 'npm:@supabase/supabase-js@2';
import forge from 'npm:node-forge@1.3.1';
import { unzipSync, strFromU8 } from 'npm:fflate@0.8.2';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-nox-chave', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const resp = (c: unknown, s = 200) => new Response(JSON.stringify(c), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const API = 'https://cdpj.partners.bancointer.com.br';
const digitos = (t: unknown) => String(t ?? '').replace(/\D/g, '');
const hojeBR = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const somaDias = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const curto = (t: unknown, n = 300) => String(t ?? '').replace(/\s+/g, ' ').slice(0, n);
const br = (d: string) => d.split('-').reverse().join('/');

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

/* ---------- certificado ---------- */
const deB64 = (b64: string) => Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
const ehPem = (t: string, tipo: RegExp) => tipo.test(t);

// .zip do Inter (Inter_API_Certificado.crt + Inter_API_Chave.key) ou os dois arquivos soltos
export function lerArquivos(body: any) {
  let cert = '', key = '';
  const olhar = (texto: string) => {
    if (!cert && ehPem(texto, /-----BEGIN CERTIFICATE-----/)) cert = (texto.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/) || [''])[0];
    if (!key && ehPem(texto, /-----BEGIN (RSA |EC )?PRIVATE KEY-----/)) key = (texto.match(/-----BEGIN (RSA |EC )?PRIVATE KEY-----[\s\S]+?-----END (RSA |EC )?PRIVATE KEY-----/) || [''])[0];
  };
  if (body.zip_b64) {
    let arqs: Record<string, Uint8Array>;
    try { arqs = unzipSync(deB64(String(body.zip_b64))); } catch { throw new Error('Não consegui abrir o .zip. Envie o arquivo que o Inter baixou em "Baixar chave e certificado".'); }
    for (const [nome, conteudo] of Object.entries(arqs)) if (/\.(crt|key|pem|cer|txt)$/i.test(nome)) olhar(strFromU8(conteudo));
  }
  for (const k of ['crt_b64', 'key_b64']) if (body[k]) olhar(strFromU8(deB64(String(body[k]))));
  if (!cert) throw new Error('Não achei o certificado (.crt) nos arquivos enviados');
  if (!key) throw new Error('Não achei a chave (.key) nos arquivos enviados');
  return { cert: cert.replace(/\r\n/g, '\n'), key: key.replace(/\r\n/g, '\n') };
}

export function conferirCert(certPem: string, keyPem: string) {
  const c = forge.pki.certificateFromPem(certPem);
  try {
    const k = forge.pki.privateKeyFromPem(keyPem);
    if ((c.publicKey as any).n.compareTo((k as any).n) !== 0) throw new Error('o certificado não corresponde à chave — envie os dois arquivos da MESMA integração');
  } catch (e) { if (/não corresponde/.test((e as Error).message)) throw e; /* formato de chave que o forge não lê: o teste no Inter confere */ }
  return { ate: (c.validity.notAfter as Date).toISOString() };
}

const guardar = async (emp: number, nome: string, valor: string) => {
  const { error } = await db.rpc('inter_cred_guardar', { p_empresa: emp, p_nome: nome, p_valor: valor });
  if (error) throw new Error('Não guardou no cofre (' + nome + '): ' + error.message);
};

async function contaInter(emp: number) {
  const { data } = await db.from('contas_bancarias').select('id').eq('empresa_id', emp).ilike('banco', '%inter%').eq('tipo', 'corrente').eq('situacao', 'ativo');
  return (data || [])[0]?.id as number | undefined;
}

/* ---------- chamadas com certificado (mTLS, pelo banco de dados) ---------- */
async function chamar(emp: number, metodo: string, url: string, cab: Record<string, string>, tipo: string | null, corpo: string | null, cert?: string, key?: string) {
  const { data, error } = await db.rpc('inter_http', { p_empresa: emp, p_metodo: metodo, p_url: url, p_cabecalhos: cab, p_tipo: tipo, p_corpo: corpo, p_cert: cert ?? null, p_key: key ?? null });
  if (error) throw new Error('conexão com o Inter: ' + error.message);
  const r = Array.isArray(data) ? data[0] : data;
  return { status: Number(r?.status), texto: String(r?.conteudo ?? '') };
}

async function token(emp: number, clientId: string, secret: string, cert?: string, key?: string) {
  const corpo = new URLSearchParams({ client_id: clientId, client_secret: secret, grant_type: 'client_credentials', scope: 'extrato.read' }).toString();
  const r = await chamar(emp, 'POST', API + '/oauth/v2/token', {}, 'application/x-www-form-urlencoded', corpo, cert, key);
  let tok = ''; try { tok = JSON.parse(r.texto).access_token; } catch { /* segue */ }
  if (!tok) {
    const dica = r.status === 400 || r.status === 401 ? ' Confira o Client ID e o Client Secret e se a integração tem a permissão "Consultar extrato e saldo".' : '';
    throw new Error(`o Inter não entregou o acesso (HTTP ${r.status}): ${curto(r.texto, 160)}.${dica}`);
  }
  return tok;
}

async function ativar(body: any, por: string) {
  const emp = Number(body.empresa_id);
  let clientId = String(body.client_id || '').trim(), secret = String(body.client_secret || '').trim();
  // renovação de certificado: o Inter mantém Client ID e Client Secret — usa os que já estão no cofre
  if (emp && (!clientId || !secret)) {
    const { data: c } = await db.rpc('inter_cred_ler', { p_empresa: emp }); const k = Array.isArray(c) ? c[0] : c;
    clientId ||= k?.client_id || ''; secret ||= k?.secret || '';
  }
  if (!emp) throw new Error('Escolha a empresa');
  if (!clientId || !secret) throw new Error('Na primeira ativação desta empresa, preencha o Client ID e o Client Secret');
  const { cert, key } = lerArquivos(body);
  const val = conferirCert(cert, key);
  if (Date.parse(val.ate) < Date.now()) throw new Error('este certificado já venceu em ' + new Date(val.ate).toLocaleDateString('pt-BR') + ' — gere um novo no Inter');
  await token(emp, clientId, secret, cert, key);              // testa tudo antes de guardar
  await guardar(emp, 'cert', cert); await guardar(emp, 'key', key); await guardar(emp, 'client_id', clientId); await guardar(emp, 'secret', secret);
  const conta = await contaInter(emp);
  let inicio = somaDias(hojeBR(), -30);
  if (conta) {   // começa no dia seguinte ao último extrato importado por arquivo (o que veio antes já está no sistema)
    const { data: u } = await db.from('extrato_lancamentos').select('data').eq('conta_bancaria_id', conta).not('hash', 'like', 'inter:%').order('data', { ascending: false }).limit(1);
    if (u?.[0]?.data) inicio = somaDias(u[0].data, 1);
  }
  const { data: ja } = await db.from('inter_api').select('inicio_api').eq('empresa_id', emp).maybeSingle();
  await db.from('inter_api').upsert({ empresa_id: emp, conta_bancaria_id: conta ?? null, situacao: 'ativo', certificado_ate: val.ate,
    ativado_em: new Date().toISOString(), ativado_por: por, inicio_api: ja?.inicio_api ?? inicio,
    ultimo_status: 'Ativado. A primeira busca do extrato roda em seguida.', atualizado_em: new Date().toISOString() });
  return { certificado_ate: val.ate, conta: !!conta, inicio_api: ja?.inicio_api ?? inicio };
}

/* ---------- leitura do extrato ---------- */
const mascara = (d: string) => d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
  : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : d;

// Transação do /extrato/completo: idTransacao, dataInclusao, dataTransacao, tipoTransacao, tipoOperacao (C/D), valor (texto),
// titulo, descricao, detalhes (quem pagou/recebeu, conforme o tipo)
export function mapearInter(t: any, seq: Record<string, number>) {
  const data = String(t?.dataInclusao || t?.dataTransacao || t?.dataEntrada || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return null;
  let valor = Number(String(t?.valor ?? '').replace(',', '.')); if (!Number.isFinite(valor)) return null;
  valor = t?.tipoOperacao === 'D' ? -Math.abs(valor) : Math.abs(valor);
  const d = t?.detalhes || {};
  const ent = valor > 0;
  const nome = String((ent ? d.nomeEmpresaPagador || d.nomePagador : d.nomeEmpresaRecebedor || d.nomeRecebedor)
    || d.nomeDestinatario || d.empresaEmissora || d.nome || d.estabelecimento || '').trim();
  const doc = digitos((ent ? d.cpfCnpjPagador : d.cpfCnpjRecebedor) || d.cpfCnpj || '');
  const tit = String(t?.titulo || '').trim(), des = String(t?.descricao || '').trim();
  const partes = [tit, des && des.toUpperCase() !== tit.toUpperCase() ? des : '', nome && !(tit + ' ' + des).toUpperCase().includes(nome.toUpperCase()) ? nome : '', doc ? mascara(doc) : ''];
  const descricao = partes.filter(Boolean).join(' · ');
  const id = t?.idTransacao ? String(t.idTransacao) : null;
  const k = data + ':' + Math.round(valor * 100); seq[k] = (seq[k] || 0) + 1;
  return { data, data_hora: null, valor: Math.round(valor * 100) / 100, tipo: t?.tipoTransacao || null, descricao: descricao || null,
    id_operacao: id, saldo_apos: null, hash: 'inter:' + (id ?? `${k}:${t?.tipoTransacao || ''}:${seq[k]}`), linha_original: t };
}

// Uma janela (até 90 dias), todas as páginas
async function lerJanela(emp: number, tok: string, de: string, ate: string, guardarBruto: boolean) {
  const todas: any[] = []; let esperas = 0;
  for (let pag = 0; pag < 40; pag++) {
    const url = `${API}/banking/v2/extrato/completo?dataInicio=${de}&dataFim=${ate}&pagina=${pag}&tamanhoPagina=1000`;
    const r = await chamar(emp, 'GET', url, { Authorization: 'Bearer ' + tok }, null, null);
    let j: any = null; try { j = JSON.parse(r.texto); } catch { j = { texto: curto(r.texto, 2000) }; }
    if (r.status === 429 && esperas++ < 3) { await new Promise(ok => setTimeout(ok, 7000)); pag--; continue; }   // limite de chamadas por minuto
    if (guardarBruto || r.status < 200 || r.status >= 300)
      await db.from('inter_extrato_bruto').insert({ empresa_id: emp, de, ate, pagina: pag, status_http: r.status, resposta: j, linhas: (j?.transacoes || []).length });
    if (r.status === 401 || r.status === 403) throw new Error(`o Inter recusou o acesso ao extrato (HTTP ${r.status}). Confira se a integração tem "Consultar extrato e saldo".`);
    if (r.status < 200 || r.status >= 300) throw new Error(`extrato recusado (HTTP ${r.status}): ${curto(j?.detail ?? j?.title ?? j?.message ?? r.texto, 200)}`);
    todas.push(...(j?.transacoes || []));
    if (j?.ultimaPagina !== false || !(j?.transacoes || []).length) break;
  }
  return todas;
}

async function buscarEmpresa(emp: number, conferir?: { de: string; ate: string }) {
  const { data: st } = await db.from('inter_api').select('*').eq('empresa_id', emp).maybeSingle();
  if (!st || st.situacao !== 'ativo') return { empresa: emp, pulou: 'Inter não ativado' };
  if (!st.conta_bancaria_id) throw new Error('conta Inter desta empresa não encontrada em Contas bancárias');
  const { data: c } = await db.rpc('inter_cred_ler', { p_empresa: emp }); const k = Array.isArray(c) ? c[0] : c;
  if (!k?.client_id || !k?.secret) throw new Error('credenciais do Inter não encontradas — ative pela tela Integrações');
  const tok = await token(emp, k.client_id, k.secret);
  let ate = hojeBR();
  let de = st.ultima_data ? somaDias(st.ultima_data, -3) : st.inicio_api || somaDias(ate, -30);
  if (st.inicio_api && de < st.inicio_api) de = st.inicio_api;
  if (conferir) { de = conferir.de; ate = conferir.ate; }
  if (de > ate) de = ate;
  const seq: Record<string, number> = {};
  const regs: any[] = [];
  for (let ini = de; ini <= ate; ini = somaDias(ini, 89)) {
    const fim = somaDias(ini, 88) < ate ? somaDias(ini, 88) : ate;
    const ts = await lerJanela(emp, tok, ini, fim, !conferir);
    regs.push(...ts.map(t => mapearInter(t, seq)).filter(Boolean));
  }
  if (conferir) {   // Inter × sistema por dia (pela data de inclusão e pela data da transação), sem gravar nada
    const { data: sis } = await db.from('extrato_lancamentos').select('data, valor').eq('conta_bancaria_id', st.conta_bancaria_id).gte('data', de).lte('data', ate);
    const dias: Record<string, any> = {};
    const dia = (x: string) => dias[x] ??= { inter_n: 0, inter_soma: 0, inter_n_transacao: 0, inter_soma_transacao: 0, sis_n: 0, sis_soma: 0 };
    for (const x of regs) {
      const a = dia(x.data); a.inter_n++; a.inter_soma += x.valor;
      const dt = String(x.linha_original?.dataTransacao || x.data).slice(0, 10); const b = dia(dt); b.inter_n_transacao++; b.inter_soma_transacao += x.valor;
    }
    for (const x of sis || []) { const a = dia(x.data); a.sis_n++; a.sis_soma += Number(x.valor); }
    for (const v of Object.values(dias)) for (const f of ['inter_soma', 'inter_soma_transacao', 'sis_soma']) v[f] = Math.round(v[f] * 100) / 100;
    return { empresa: emp, de, ate, dias };
  }
  let novos = 0, ultima = st.ultima_data as string | null;
  for (let i = 0; i < regs.length; i += 500) {
    const lote = regs.slice(i, i + 500).map(x => ({ ...x, conta_bancaria_id: st.conta_bancaria_id, arquivo: 'API Inter' }));
    const { data, error } = await db.from('extrato_lancamentos').upsert(lote, { onConflict: 'conta_bancaria_id,hash', ignoreDuplicates: true }).select('id');
    if (error) throw new Error('não gravou o extrato: ' + error.message);
    novos += data?.length || 0;
  }
  regs.forEach(x => { if (!ultima || x.data > ultima) ultima = x.data; });
  const status = `OK · ${br(de)} a ${br(ate)}: ${regs.length} lançamento(s), ${novos} novo(s)`;
  await db.from('inter_api').update({ ultima_busca: new Date().toISOString(), ultima_data: ultima, ultimo_status: status, atualizado_em: new Date().toISOString() }).eq('empresa_id', emp);
  return { empresa: emp, de, ate, lidos: regs.length, novos };
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...cors, 'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') ?? cors['Access-Control-Allow-Headers'], 'Access-Control-Max-Age': '600' } });
  try {
    const body = await req.json().catch(() => ({}));
    const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
    const interno = !!cfg?.valor && req.headers.get('x-nox-chave') === cfg.valor;
    let por: string | null = null;
    if (!interno) {
      const usuario = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
      const { data: quem } = await usuario.auth.getUser(); por = quem?.user?.id ?? null;
      if (!por) return resp({ erro: 'Entre no sistema' }, 401);
      if (body.acao === 'ativar') {
        const { data: admin } = await usuario.rpc('eh_admin');
        if (admin !== true) return resp({ erro: 'Só o administrador ativa a ligação com o Inter' }, 403);
      } else {
        const { data: pode } = await usuario.rpc('pode', { p_modulo: 'conciliacao', p_nivel: 'editar' });
        if (pode !== true) return resp({ erro: 'Sem permissão para buscar o extrato' }, 403);
      }
    }
    if (body.acao === 'ativar') {
      if (!por) return resp({ erro: 'Ativação só pela tela, com o administrador' }, 403);
      if (String(body.zip_b64 || '').length + String(body.crt_b64 || '').length + String(body.key_b64 || '').length > 200_000) return resp({ erro: 'Arquivo grande demais para o certificado do Inter' }, 400);
      const emp = Number(body.empresa_id);
      try {
        const r = await ativar(body, por);
        let busca: any = null;
        try { busca = await buscarEmpresa(emp); } catch (e) { busca = { erro: curto((e as Error).message, 300) };
          await db.from('inter_api').update({ ultima_busca: new Date().toISOString(), ultimo_status: 'Erro: ' + busca.erro, atualizado_em: new Date().toISOString() }).eq('empresa_id', emp); }
        return resp({ ok: true, ...r, busca });
      } catch (e) { return resp({ erro: curto((e as Error).message ?? e, 400) }, 400); }
    }
    if (body.acao === 'buscar') {
      const { data: lista } = await db.from('inter_api').select('empresa_id').eq('situacao', 'ativo');
      const emps = body.empresa ? [Number(body.empresa)] : (lista || []).map(x => x.empresa_id);
      const out = [];
      if (body.conferir) {
        const ok = (d: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(d));
        if (!ok(body.de) || !ok(body.ate) || body.de > body.ate || Date.parse(body.ate) - Date.parse(body.de) > 366 * 864e5)
          return resp({ erro: 'Conferência: informe de/ate (AAAA-MM-DD), até 1 ano' }, 400);
      }
      for (const e of emps) {
        if (body.conferir) { try { out.push(await buscarEmpresa(e, { de: String(body.de), ate: String(body.ate) })); } catch (err) { out.push({ empresa: e, erro: curto((err as Error).message, 300) }); } continue; }
        try { out.push(await buscarEmpresa(e)); }
        catch (err) {
          const msg = curto((err as Error).message ?? err, 400); console.error('inter-extrato', e, msg);
          await db.from('inter_api').update({ ultima_busca: new Date().toISOString(), ultimo_status: 'Erro: ' + msg, atualizado_em: new Date().toISOString() }).eq('empresa_id', e);
          out.push({ empresa: e, erro: msg });
        }
      }
      return resp({ ok: true, empresas: out });
    }
    return resp({ erro: 'Ação desconhecida' }, 400);
  } catch (e) {
    return resp({ erro: curto((e as Error).message ?? e, 300) }, 500);
  }
});
