// ERP NOX · nfse-dfe — busca no portal nacional (ADN) as notas de serviço (NFS-e) emitidas contra os CNPJs da NOX, com o
// certificado A1 do cofre. Só consulta. A conexão sai do banco (nfse_get, SQL 260); o portal derruba muitas conexões,
// por isso cada lote é tentado várias vezes. O NSU só avança depois que o lote inteiro foi gravado.
// Chamada: agendamento nox-nfse-dfe (cabeçalho x-nox-chave) ou usuário com acesso a Notas fiscais.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { chaveServidor, chavePublica } from '../_shared/chaves.ts';
import { lerNfse } from './nota.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-nox-chave', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const resp = (c: unknown, s = 200) => new Response(JSON.stringify(c), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const TENTATIVAS = 15, MAX_LOTES = 6, LIMITE_MS = 110e3;
const db = createClient(Deno.env.get('SUPABASE_URL')!, chaveServidor(), { auth: { persistSession: false } });
const pausa = (ms: number) => new Promise(r => setTimeout(r, ms));

async function gunzip(b64: string) {
  const bytes = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
  return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

async function consultar(empresa: number, nsu: number, fim: number) {
  let erro = '';
  for (let i = 0; i < TENTATIVAS && Date.now() < fim; i++) {
    const { data, error } = await db.rpc('nfse_get', { p_empresa: empresa, p_nsu: nsu });
    if (!error) { const r = Array.isArray(data) ? data[0] : data; return { status: Number(r?.status), corpo: String(r?.conteudo ?? '') }; }
    erro = error.message;
    if (/Certificado/.test(erro)) break;
    await pausa(1500);
  }
  throw new Error('O portal da NFS-e não respondeu: ' + erro);
}

async function buscarEmpresa(empresa: number, inicio: number, salvar: (nsu: number) => Promise<void>, fim: number) {
  let nsu = inicio, notas = 0; const ilegiveis: number[] = [];
  for (let l = 0; l < MAX_LOTES && Date.now() < fim; l++) {
    const r = await consultar(empresa, nsu, fim);
    if (r.status === 404 && /E2220|NENHUM_DOCUMENTO/.test(r.corpo)) return { nsu, notas, ilegiveis, completo: true };
    if (r.status !== 200) throw new Error(`O portal da NFS-e respondeu ${r.status}: ${r.corpo.slice(0, 200)}`);
    const docs = (JSON.parse(r.corpo).LoteDFe || []) as { NSU: number, ChaveAcesso: string, TipoDocumento: string, ArquivoXml: string }[];
    if (!docs.length) return { nsu, notas, ilegiveis, completo: true };
    for (const d of docs.sort((a, b) => a.NSU - b.NSU)) {
      let nota = null;
      try { nota = lerNfse(await gunzip(d.ArquivoXml), d.ChaveAcesso); } catch (e) { console.error('nfse', empresa, d.NSU, String(e)); ilegiveis.push(d.NSU); }   // nota ilegível não trava a fila
      if (!nota) continue;
      const { error } = await db.rpc('nfse_registrar', { p_empresa: empresa, p_nsu: d.NSU, p_nota: nota });
      if (error) throw new Error('Não gravou a NFS-e: ' + error.message);
      if (nota.tipo === 'nota') notas++;
    }
    const ult = Math.max(...docs.map(d => Number(d.NSU)));
    if (ult <= nsu) return { nsu, notas, ilegiveis, completo: true };
    nsu = ult; await salvar(nsu);
  }
  return { nsu, notas, ilegiveis, completo: false };
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
    if (!cfg?.valor || req.headers.get('x-nox-chave') !== cfg.valor) {
      const usuario = createClient(Deno.env.get('SUPABASE_URL')!, chavePublica(), { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
      const { data: pode } = await usuario.rpc('pode', { p_modulo: 'notas', p_nivel: 'criar' });
      if (pode !== true) return resp({ erro: 'Sem permissão para buscar notas de serviço' }, 403);
    }
    const { data: certs, error: eCert } = await db.from('sefaz_certificados').select('empresa_id').order('empresa_id');
    if (eCert) throw new Error('Não leu os certificados: ' + eCert.message);
    const fimGeral = Date.now() + LIMITE_MS, out = [];
    for (const [i, c] of (certs || []).entries()) {
      const fim = Date.now() + (fimGeral - Date.now()) / ((certs || []).length - i);   // divide o tempo entre as empresas
      const { data: ctl } = await db.from('nfse_controle').select('ultimo_nsu').eq('empresa_id', c.empresa_id).maybeSingle();
      const gravar = async (campos: Record<string, unknown>) => {
        const { error } = await db.from('nfse_controle').upsert({ empresa_id: c.empresa_id, consultado_em: new Date().toISOString(), ...campos });
        if (error) throw new Error('Não gravou o controle: ' + error.message);
      };
      try {
        const r = await buscarEmpresa(c.empresa_id, Number(ctl?.ultimo_nsu || 0), n => gravar({ ultimo_nsu: n }), fim);
        await gravar({ ultimo_status: (r.completo ? 'OK' : 'OK (continua na próxima busca)') + (r.ilegiveis.length ? ` · notas que não deu para ler (NSU): ${r.ilegiveis.join(', ')}`.slice(0, 300) : ''), ...(r.completo ? { ultimo_ok_em: new Date().toISOString() } : {}) });
        out.push({ empresa: c.empresa_id, ...r });
      } catch (e) {
        const msg = String((e as Error).message ?? e).slice(0, 300); console.error('nfse-dfe', c.empresa_id, msg);
        await gravar({ ultimo_status: 'Erro: ' + msg }).catch(() => {});
        out.push({ empresa: c.empresa_id, erro: msg });
      }
    }
    return resp({ ok: true, empresas: out });
  } catch (e) { return resp({ erro: String((e as Error).message ?? e).slice(0, 300) }, 500); }
});
