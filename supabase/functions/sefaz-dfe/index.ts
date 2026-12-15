// ERP NOX · sefaz-dfe — busca na SEFAZ (Ambiente Nacional, Distribuição DF-e) as NF-e emitidas contra os CNPJs da NOX,
// usando o certificado A1 guardado no cofre (sefaz_cert_ler). Cada documento vira/atualiza uma linha em nfe_entrada
// (nfe_registrar). Respeita a regra da SEFAZ: quando não há documento novo (cStat 137) ou já chegou ao fim (ultNSU = maxNSU),
// só consulta de novo depois de 1 hora (senão a SEFAZ bloqueia por "consumo indevido").
// Chamada: pelo agendamento (cabeçalho x-nox-chave) ou pelo botão "Buscar agora" (usuário com acesso a Notas fiscais).
import { createClient } from 'npm:@supabase/supabase-js@2';
import forge from 'npm:node-forge@1.3.1';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-nox-chave', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const resp = (c: unknown, s = 200) => new Response(JSON.stringify(c), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const URL_DFE = 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx';
const UF_AUTOR = '35';            // SP
const MAX_LOTES = 8;              // até 8 × 50 documentos por empresa a cada execução

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

// A conexão com a SEFAZ sai do banco (sefaz_post, extensão http com OpenSSL): a SEFAZ pede o certificado no meio da
// conexão (renegociação TLS), o que o runtime das funções não suporta. Aqui só preparamos o PEM a partir do .pfx do cofre.
async function prepararPem(empresa: number) {
  const { data, error } = await db.rpc('sefaz_cert_ler', { p_empresa: empresa });
  const c = Array.isArray(data) ? data[0] : data;
  if (error || !c?.pfx_b64) throw new Error('Certificado não encontrado para esta empresa');
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64(c.pfx_b64)), c.senha);
  const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || []).map((b: any) => b.cert).filter(Boolean);
  const chave = [...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []),
                 ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || [])][0]?.key;
  const cert = certs.find((x: any) => !(x.getExtension('basicConstraints')?.cA)) || certs[0];
  if (!cert || !chave) throw new Error('Certificado sem chave privada');
  const cadeia = [cert, ...certs.filter((x: any) => x !== cert)].map((x: any) => forge.pki.certificateToPem(x)).join('\n');
  const { error: e2 } = await db.rpc('sefaz_cert_guardar_pem', { p_empresa: empresa, p_cert_pem: cadeia, p_key_pem: forge.pki.privateKeyToPem(chave) });
  if (e2) throw new Error('Não preparou o certificado: ' + e2.message);
}

async function postSefaz(empresa: number, url: string, action: string, corpo: string): Promise<{ status: number, conteudo: string }> {
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    const { data, error } = await db.rpc('sefaz_post', { p_empresa: empresa, p_url: url, p_action: action, p_corpo: corpo });
    if (!error) { const r = Array.isArray(data) ? data[0] : data; return { status: Number(r?.status), conteudo: String(r?.conteudo ?? '') }; }
    if (tentativa === 0 && /PEM\) não encontrado/.test(error.message)) { await prepararPem(empresa); continue; }
    throw new Error(error.message);
  }
  throw new Error('Falha ao falar com a SEFAZ');
}

const tag = (xml: string, t: string) => (xml.match(new RegExp(`<(?:\\w+:)?${t}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${t}>`)) || [])[1] ?? null;

async function gunzip(b64: string) {
  const bytes = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0));
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return await new Response(s).text();
}

async function consultar(empresa: number, cnpj: string, ultNSU: number) {
  const corpo = `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe"><nfeDadosMsg><distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><tpAmb>1</tpAmb><cUFAutor>${UF_AUTOR}</cUFAutor><CNPJ>${cnpj}</CNPJ><distNSU><ultNSU>${String(ultNSU).padStart(15, '0')}</ultNSU></distNSU></distDFeInt></nfeDadosMsg></nfeDistDFeInteresse></soap12:Body></soap12:Envelope>`;
  const r = await postSefaz(empresa, URL_DFE, 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe/nfeDistDFeInteresse', corpo);
  const xml = r.conteudo;
  if (!xml.includes('retDistDFeInt')) throw new Error(`SEFAZ respondeu ${r.status}: ${xml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300)}`);
  const docs = [...xml.matchAll(/<(?:\w+:)?docZip NSU="(\d+)" schema="([^"]+)">([^<]+)<\/(?:\w+:)?docZip>/g)].map(m => ({ nsu: Number(m[1]), schema: m[2], b64: m[3] }));
  return { cStat: tag(xml, 'cStat'), xMotivo: tag(xml, 'xMotivo'), ultNSU: Number(tag(xml, 'ultNSU') || ultNSU), maxNSU: Number(tag(xml, 'maxNSU') || 0), docs };
}

async function buscarEmpresa(empresa: number, forcar: boolean) {
  const { data: cert } = await db.from('sefaz_certificados').select('cnpj, valido_ate').eq('empresa_id', empresa).maybeSingle();
  if (!cert) return { empresa, pulou: 'sem certificado' };
  if (new Date(cert.valido_ate).getTime() < Date.now()) return { empresa, erro: 'certificado vencido' };
  const { data: ctl } = await db.from('sefaz_dfe_controle').select('*').eq('empresa_id', empresa).maybeSingle();
  if (!forcar && ctl?.proxima_apos && new Date(ctl.proxima_apos).getTime() > Date.now())
    return { empresa, pulou: 'aguardando a SEFAZ liberar nova consulta', proxima_apos: ctl.proxima_apos };

  let ult = Number(ctl?.ultimo_nsu || 0), max = Number(ctl?.max_nsu || 0), gravados = 0, falhas = 0, status = '', espera = false;
  {
    for (let i = 0; i < MAX_LOTES; i++) {
      const r = await consultar(empresa, cert.cnpj, ult);
      status = `${r.cStat} ${r.xMotivo || ''}`.trim();
      if (r.cStat === '656') { espera = true; break; }                       // consumo indevido: só daqui a 1 hora
      if (r.cStat !== '138' && r.cStat !== '137') throw new Error(status);
      for (const d of r.docs) {
        try {
          const xml = await gunzip(d.b64);
          const { error } = await db.rpc('nfe_registrar', { p_empresa: empresa, p_xml: xml, p_nsu: d.nsu, p_origem: 'sefaz' });
          if (error) { falhas++; console.error('nfe_registrar', d.nsu, d.schema, error.message); } else gravados++;
        } catch (e) { falhas++; console.error('doc', d.nsu, String(e)); }
      }
      ult = r.ultNSU; max = r.maxNSU;
      if (r.cStat === '137' || ult >= max) { espera = true; break; }
    }
  }

  // ultimo_ok_em: a SEFAZ respondeu de verdade (a trava do "fechar sem NF" depende disso · SQL 252)
  await db.from('sefaz_dfe_controle').upsert({ empresa_id: empresa, ultimo_nsu: ult, max_nsu: max, consultado_em: new Date().toISOString(), ultimo_ok_em: new Date().toISOString(),
    proxima_apos: espera ? new Date(Date.now() + 61 * 60e3).toISOString() : null, ultimo_status: status.slice(0, 200) });
  return { empresa, status, ultimo_nsu: ult, max_nsu: max, gravados, falhas };
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
    const interno = !!cfg?.valor && req.headers.get('x-nox-chave') === cfg.valor;
    if (!interno) {
      const usuario = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
      const { data: pode } = await usuario.rpc('pode', { p_modulo: 'notas', p_nivel: 'criar' });
      if (pode !== true) return resp({ erro: 'Sem permissão para buscar notas na SEFAZ' }, 403);
    }
    const body = await req.json().catch(() => ({}));
    const empresas: number[] = body.empresa ? [Number(body.empresa)]
      : ((await db.from('sefaz_certificados').select('empresa_id')).data || []).map((x: any) => x.empresa_id);
    const out = [];
    for (const e of empresas) {
      try { out.push(await buscarEmpresa(e, !!body.forcar && interno)); }
      catch (err) {
        const msg = String((err as Error).message ?? err).slice(0, 600); console.error('sefaz-dfe', e, msg);
        await db.from('sefaz_dfe_controle').upsert({ empresa_id: e, consultado_em: new Date().toISOString(), ultimo_status: 'Erro: ' + msg });
        out.push({ empresa: e, erro: msg });
      }
    }
    return resp({ ok: true, empresas: out });
  } catch (e) {
    return resp({ erro: String((e as Error).message ?? e).slice(0, 300) }, 500);
  }
});
