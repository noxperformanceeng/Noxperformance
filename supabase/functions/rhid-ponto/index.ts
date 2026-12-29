// ERP NOX · rhid-ponto — marcações do relógio (Control iD) direto do RHiD, de hora em hora (SQL 250).
//  · API aberta do RHiD (https://www.rhid.com.br/v2/swagger.svc): login com o operador da integração
//    (token vale 4 h, um novo a cada busca) e download do AFD por período (até 90 dias por pedido).
//  · acao "ativar": o administrador manda e-mail e senha do operador pela tela Integrações. O sistema testa o
//    login, descobre de qual equipamento/empresa vem o AFD, guarda a senha no cofre e liga a busca.
//  · acao "buscar": agendamento de hora em hora (cabeçalho x-nox-chave) ou o botão "Buscar agora". Baixa desde
//    2 dias antes da última marcação do relógio e grava no Ponto; repetidas são ignoradas (funcionário+data+hora).
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-nox-chave', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const resp = (c: unknown, s = 200) => new Response(JSON.stringify(c), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const API = 'https://www.rhid.com.br/v2/api.svc';
const hojeBR = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const somaDias = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const curto = (t: unknown, n = 300) => String(t ?? '').replace(/\s+/g, ' ').slice(0, n);
const digitos = (t: unknown) => String(t ?? '').replace(/\D/g, '');

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

/* ---------- RHiD ---------- */
class ErroLogin extends Error {}                    // senha recusada/vencida: não tentar de novo a cada hora
async function login(email: string, senha: string, dominio?: string | null) {
  const corpo: Record<string, string> = { email, password: senha };
  if (dominio) corpo.domain = dominio;
  const r = await fetch(API + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  const t = await r.text();
  let j: any = {}; try { j = JSON.parse(t); } catch { /* texto */ }
  // 4xx = e-mail/senha recusados (não insistir); 5xx = o RHiD está com problema (tenta de novo na próxima hora)
  if (!r.ok || !j.accessToken) {
    const msg = `o RHiD ${r.status >= 500 ? 'está com erro no servidor' : 'recusou o login'} (HTTP ${r.status}): ${curto(j.message || j.Message || j.error || t, 200)}`;
    throw r.status >= 400 && r.status < 500 ? new ErroLogin(msg) : new Error(msg);
  }
  if (j.expiredPassword) throw new ErroLogin('a senha do operador venceu no RHiD: defina uma nova lá e cadastre de novo aqui');
  return j.accessToken as string;
}
// O RHiD é um serviço WCF: pede JSON explícito; erro vem como página HTML (tira as marcações para ler o motivo)
const CAB = (tok: string) => ({ Authorization: 'Bearer ' + tok, Accept: 'application/json', 'Content-Type': 'application/json' });
const textoErro = (t: string) => curto(t.replace(/<!DOCTYPE[^>]*>|<\?xml[^>]*>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' '), 220);
async function getJson(tok: string, caminho: string) {
  const r = await fetch(API + caminho, { headers: CAB(tok) });
  if (!r.ok) throw new Error(`RHiD ${caminho}: HTTP ${r.status} ${textoErro(await r.text())}`);
  return r.json();
}
async function baixarAfd(tok: string, caminho: string, idEq: number, de: string, ate: string) {
  const u = `${API}${caminho}?idEquipamento=${idEq}&dataIni=${de}&dataFinal=${ate}&nsrInicial=0&limit=50000`;
  const r = await fetch(u, { headers: CAB(tok) });
  const t = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status} ${textoErro(t)}`);
  return t;
}

// AFD: Portaria 1510 (tipo 3: NSR, 3, ddmmaaaa, hhmm, PIS) e Portaria 671 (tipo 3 e tipo 7 do REP-P:
// NSR, tipo, aaaa-mm-ddThh:mm:00-0300, CPF). Mesma leitura da importação manual da tela Ponto.
function lerAfd(txt: string) {
  const out: { id: string; data: string; hora: string; nsr: string }[] = [];
  for (const l of txt.split(/\r?\n/)) {
    if (l.length < 34 || !/^\d{9}$/.test(l.slice(0, 9)) || (l[9] !== '3' && l[9] !== '7')) continue;
    if (l[14] === '-') { const dh = l.slice(10, 34); out.push({ id: digitos(l.slice(34, 46)), data: dh.slice(0, 10), hora: dh.slice(11, 16), nsr: l.slice(0, 9) }); }
    else if (l[9] === '3') { const d = l.slice(10, 18); out.push({ id: digitos(l.slice(22, 34)), data: `${d.slice(4, 8)}-${d.slice(2, 4)}-${d.slice(0, 2)}`, hora: `${l.slice(18, 20)}:${l.slice(20, 22)}`, nsr: l.slice(0, 9) }); }
  }
  return out.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x.data) && /^\d{2}:\d{2}$/.test(x.hora));
}

// Lista do RHiD com o motivo, se falhar (vai no diagnóstico quando nada é achado)
async function listar(tok: string, caminho: string) {
  let nota = '';
  for (const q of ['?start=0&length=1000', '']) {               // com e sem paginação
    try { const j = await getJson(tok, caminho + q); return { records: (j?.records || []) as any[], nota: `${caminho}${q}: ${(j?.records || []).length} de ${j?.totalRecords ?? '?'}` }; }
    catch (e) { nota += (nota ? ' / ' : '') + curto((e as Error).message, 200); }
  }
  return { records: [] as any[], nota };
}
// Candidatos a fonte do AFD: cada equipamento (AFD do relógio) e cada empresa como REP-P / coletor (id + 99000000)
async function descobrirFontes(tok: string) {
  const [dev, emp] = await Promise.all([listar(tok, '/device'), listar(tok, '/company')]);
  const cand: { caminho: string; id_equipamento: number; nome: string }[] = [];
  for (const d of dev.records || []) for (const c of ['/report/afd/download671', '/report/afd/download'])
    cand.push({ caminho: c, id_equipamento: Number(d.id), nome: `Equipamento ${d.name || d.serial || d.id}` });
  for (const e of emp.records || []) for (const c of ['/report/afd/download671', '/report/afd_coletor_marcacao/download671', '/report/afd_coletor_marcacao/download'])
    cand.push({ caminho: c, id_equipamento: Number(e.id) + 99000000, nome: `Coletor ${e.tradingName || e.name || e.id}` });
  const ate = hojeBR(), de = somaDias(ate, -30), achadas: typeof cand = [], vistos = new Set<number>(), notas = [dev.nota, emp.nota];
  for (const c of cand) {
    if (vistos.has(c.id_equipamento)) continue;                 // já achou layout para este equipamento
    try { const t = await baixarAfd(tok, c.caminho, c.id_equipamento, de, ate), n = lerAfd(t).length;
      if (n) { achadas.push(c); vistos.add(c.id_equipamento); } else notas.push(`${c.caminho}?id=${c.id_equipamento}: 0 marcações (${t.split(/\r?\n/).filter(Boolean).length} linhas)`); }
    catch (e) { notas.push(`${c.caminho}?id=${c.id_equipamento}: ${curto((e as Error).message, 100)}`); }
  }
  return { achadas, testados: cand.length, notas };
}

async function ativar(email: string, senha: string, dominio: string | null, por: string) {
  const tok = await login(email, senha, dominio);
  // login aceito: guarda já (o sistema tenta achar o arquivo do ponto de novo a cada hora, se agora não achar)
  const { error } = await db.rpc('rhid_cred_guardar', { p_valor: senha });
  if (error) throw new Error('não guardou a senha no cofre: ' + error.message);
  const agora = new Date().toISOString();
  await db.from('rhid_api').upsert({ id: 1, situacao: 'erro', email, dominio, fontes: null, ativado_em: agora, ativado_por: por,
    ultimo_status: 'Login aceito; procurando o arquivo do ponto…', atualizado_em: agora });
  const { achadas, testados, notas } = await descobrirFontes(tok);
  if (!achadas.length) {
    const msg = `o login funcionou, mas nenhum dos ${testados} caminhos de AFD trouxe marcações dos últimos 30 dias. Detalhes: ${curto(notas.join(' | '), 600)}`;
    await db.from('rhid_api').update({ ultimo_status: 'Erro: ' + msg, ultima_busca: agora, atualizado_em: agora }).eq('id', 1);
    throw new Error(msg);
  }
  const { error: e2 } = await db.from('rhid_api').upsert({ id: 1, situacao: 'ativo', email, dominio, fontes: achadas, ativado_em: agora, ativado_por: por,
    ultimo_status: 'Ligado: ' + achadas.map(a => a.nome).join(', '), atualizado_em: agora });
  if (e2) throw new Error('não gravou a ligação: ' + e2.message);
  return { ligado: true, fontes: achadas.map(a => a.nome), busca: await buscar() };
}

async function buscar() {
  const { data: cfg } = await db.from('rhid_api').select('*').eq('id', 1).maybeSingle();
  if (!cfg || cfg.situacao === 'desligado') return { pulou: 'Ligação com o RHiD não ativada' };
  const agora = new Date().toISOString();
  try {
    const { data: senha } = await db.rpc('rhid_cred_ler');
    if (!senha) throw new Error('senha do operador não está no cofre: cadastre de novo na tela Integrações');
    const tok = await login(cfg.email, senha as string, cfg.dominio);
    // ainda sem saber de onde vem o arquivo do ponto: tenta descobrir de novo
    if (!(cfg.fontes || []).length) {
      const { achadas, testados, notas } = await descobrirFontes(tok);
      if (!achadas.length) throw new Error(`nenhum dos ${testados} caminhos de AFD trouxe marcações. ${curto(notas.join(' | '), 500)}`);
      cfg.fontes = achadas;
      await db.from('rhid_api').update({ fontes: achadas }).eq('id', 1);
    }
    // desde 2 dias antes da última marcação do relógio (no máximo 89 dias para trás)
    const { data: ult } = await db.from('rh_marcacoes').select('data').eq('origem', 'relogio').order('data', { ascending: false }).limit(1);
    const ate = hojeBR(), lim = somaDias(ate, -89);
    let de = ult?.[0]?.data ? somaDias(ult[0].data, -2) : somaDias(ate, -30); if (de < lim) de = lim;
    const regs: ReturnType<typeof lerAfd> = [];
    for (const f of (cfg.fontes || []) as { caminho: string; id_equipamento: number }[]) regs.push(...lerAfd(await baixarAfd(tok, f.caminho, f.id_equipamento, de, ate)));
    // funcionário pelo PIS, CPF, código no relógio ou matrícula (zeros à esquerda não contam)
    const { data: funcs } = await db.from('funcionarios').select('id, pis, cpf, codigo_ponto, matricula, situacao');
    const z = (s: unknown) => digitos(s).replace(/^0+/, '');
    const mapa = new Map<string, number>();
    // cadastros ativos primeiro: readmitido recebe a marcação no cadastro novo, não no antigo
    const ordem = [...(funcs || [])].sort((a, b) => Number(a.situacao === 'desligado') - Number(b.situacao === 'desligado') || b.id - a.id);
    for (const f of ordem) for (const v of [f.pis, f.cpf, f.codigo_ponto, f.matricula]) { const k = z(v); if (k && !mapa.has(k)) mapa.set(k, f.id); }
    const linhas: Record<string, unknown>[] = [], vistos = new Set<string>(), sem = new Map<string, number>();
    for (const r of regs) {
      const fid = mapa.get(z(r.id));
      if (!fid) { sem.set(r.id, (sem.get(r.id) || 0) + 1); continue; }
      const k = `${fid}|${r.data}|${r.hora}`; if (vistos.has(k)) continue; vistos.add(k);
      linhas.push({ funcionario_id: fid, data: r.data, hora: r.hora, origem: 'relogio', nsr: r.nsr, arquivo: 'RHiD (automático)' });
    }
    let novas = 0;
    for (let i = 0; i < linhas.length; i += 500) {
      const { data, error } = await db.from('rh_marcacoes').upsert(linhas.slice(i, i + 500), { onConflict: 'funcionario_id,data,hora', ignoreDuplicates: true }).select('id');
      if (error) throw new Error('não gravou as marcações: ' + error.message);
      novas += data?.length || 0;
    }
    const status = `${regs.length} marcação(ões) de ${de.split('-').reverse().join('/')} a hoje · ${novas} nova(s)` + (sem.size ? ` · ${sem.size} código(s) sem funcionário` : '');
    await db.from('rhid_api').update({ situacao: 'ativo', ultima_busca: agora, ultimo_status: status,
      nao_reconhecidos: [...sem].map(([id, n]) => ({ id, marcacoes: n })), atualizado_em: agora }).eq('id', 1);
    return { ok: true, lidas: regs.length, novas, sem_funcionario: sem.size };
  } catch (e) {
    const msg = curto((e as Error).message ?? e, 400); console.error('rhid-ponto', msg);
    // senha recusada: desliga (o cron para de tentar e não bloqueia o operador); outros erros: tenta na próxima hora
    const senhaRecusada = e instanceof ErroLogin;
    await db.from('rhid_api').update({ situacao: senhaRecusada ? 'desligado' : 'erro', ultima_busca: agora,
      ultimo_status: 'Erro: ' + msg + (senhaRecusada ? ' — ligação desligada; cadastre o operador de novo' : ''), atualizado_em: agora }).eq('id', 1);
    return { erro: msg };
  }
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...cors, 'Access-Control-Allow-Headers': req.headers.get('access-control-request-headers') ?? cors['Access-Control-Allow-Headers'], 'Access-Control-Max-Age': '600' } });
  try {
    const body = await req.json().catch(() => ({}));
    const { data: chave } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
    const interno = !!chave?.valor && req.headers.get('x-nox-chave') === chave.valor;
    let por: string | null = null;
    if (!interno) {
      const usuario = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
      const { data: quem } = await usuario.auth.getUser(); por = quem?.user?.id ?? null;
      if (!por) return resp({ erro: 'Entre no sistema' }, 401);
      if (body.acao === 'ativar') {
        const { data: admin } = await usuario.rpc('eh_admin');
        if (admin !== true) return resp({ erro: 'Só o administrador liga o relógio ao sistema' }, 403);
      } else {
        const { data: pode } = await usuario.rpc('pode', { p_modulo: 'ponto', p_nivel: 'editar' });
        if (pode !== true) return resp({ erro: 'Sem permissão para buscar o ponto' }, 403);
      }
    } else if (body.acao !== 'buscar') return resp({ erro: 'Ação não permitida' }, 403);
    if (body.acao === 'ativar') {
      const email = String(body.email || '').trim(), senha = String(body.senha || ''), dominio = String(body.dominio || '').trim() || null;
      if (!/^\S+@\S+\.\S+$/.test(email) || !senha) return resp({ erro: 'Informe o e-mail e a senha do operador do RHiD' }, 400);
      return resp(await ativar(email, senha, dominio, por!));
    }
    if (body.acao === 'buscar') return resp(await buscar());
    return resp({ erro: 'Ação desconhecida' }, 400);
  } catch (e) {
    return resp({ erro: curto((e as Error).message ?? e, 900) }, 500);
  }
});
