// ERP NOX · sefaz-manifestar — Manifestação do destinatário da NF-e (SQL 233).
// Envia à SEFAZ (Ambiente Nacional, NFeRecepcaoEvento4) os eventos pedidos na fila nfe_manifestacoes:
//   ciencia (210210) · confirmacao (210200) · desconhecimento (210220) · nao_realizada (210240, com justificativa).
// O XML do evento é assinado com o certificado A1 da empresa (cofre) e enviado pelo banco (sefaz_post).
// Chamada: pelo agendamento ou logo depois de um pedido (cabeçalho x-nox-chave), ou por quem pode lançar no contas a pagar.
import { createClient } from 'npm:@supabase/supabase-js@2';
import forge from 'npm:node-forge@1.3.1';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-nox-chave', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const resp = (c: unknown, s = 200) => new Response(JSON.stringify(c), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
// www1: mesmo servidor do Ambiente Nacional da busca de notas (o "www" usa certificado ICP-Brasil, que o banco não reconhece)
const URL_EVENTO = 'https://www1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx';
const ACTION = 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEvento';
const NS = 'http://www.portalfiscal.inf.br/nfe', DS = 'http://www.w3.org/2000/09/xmldsig#', C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const TIPOS: Record<string, { cod: string, desc: string }> = {
  ciencia: { cod: '210210', desc: 'Ciencia da Operacao' },
  confirmacao: { cod: '210200', desc: 'Confirmacao da Operacao' },
  desconhecimento: { cod: '210220', desc: 'Desconhecimento da Operacao' },
  nao_realizada: { cod: '210240', desc: 'Operacao nao Realizada' }
};

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const tag = (xml: string, t: string) => (xml.match(new RegExp(`<(?:\\w+:)?${t}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${t}>`)) || [])[1] ?? null;
const escXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Justificativa: só caracteres simples (sem acento), como pede o leiaute
const limpar = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim();

const certs: Record<number, { cert: any, chave: any, b64: string }> = {};
async function certificado(empresa: number) {
  if (certs[empresa]) return certs[empresa];
  const { data, error } = await db.rpc('sefaz_cert_ler', { p_empresa: empresa });
  const c = Array.isArray(data) ? data[0] : data;
  if (error || !c?.pfx_b64) throw new Error('Certificado não encontrado para esta empresa');
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64(c.pfx_b64)), c.senha);
  const lista = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || []).map((b: any) => b.cert).filter(Boolean);
  const chave = [...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []),
                 ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || [])][0]?.key;
  const cert = lista.find((x: any) => !(x.getExtension('basicConstraints')?.cA)) || lista[0];
  if (!cert || !chave) throw new Error('Certificado sem chave privada');
  const b64 = forge.util.encode64(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes());
  return (certs[empresa] = { cert, chave, b64 });
}

// Data/hora de Brasília (sem horário de verão)
function agoraBR() {
  const d = new Date(Date.now() - 3 * 3600e3 - 60e3);   // 1 min para trás: evita "data do evento posterior à da SEFAZ"
  return d.toISOString().slice(0, 19) + '-03:00';
}

// Monta o evento já na forma canônica (C14N) e assina o infEvento (RSA-SHA1, como o leiaute da NF-e exige)
async function eventoAssinado(empresa: number, cnpj: string, chave: string, tipo: string, just: string | null) {
  const t = TIPOS[tipo]; if (!t) throw new Error('Tipo de manifestação desconhecido: ' + tipo);
  const id = `ID${t.cod}${chave}01`;
  const det = `<detEvento versao="1.00"><descEvento>${t.desc}</descEvento>${tipo === 'nao_realizada' ? `<xJust>${escXml(limpar(just || ''))}</xJust>` : ''}</detEvento>`;
  const corpo = `<cOrgao>91</cOrgao><tpAmb>1</tpAmb><CNPJ>${cnpj}</CNPJ><chNFe>${chave}</chNFe><dhEvento>${agoraBR()}</dhEvento>`
    + `<tpEvento>${t.cod}</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento>${det}`;
  // forma canônica do infEvento: herda o namespace padrão do envEvento
  const infC14n = `<infEvento xmlns="${NS}" Id="${id}">${corpo}</infEvento>`;
  const digest = forge.util.encode64(forge.md.sha1.create().update(infC14n, 'utf8').digest().getBytes());
  const signedInfo = `<SignedInfo xmlns="${DS}"><CanonicalizationMethod Algorithm="${C14N}"></CanonicalizationMethod>`
    + `<SignatureMethod Algorithm="${DS}rsa-sha1"></SignatureMethod><Reference URI="#${id}"><Transforms>`
    + `<Transform Algorithm="${DS}enveloped-signature"></Transform><Transform Algorithm="${C14N}"></Transform></Transforms>`
    + `<DigestMethod Algorithm="${DS}sha1"></DigestMethod><DigestValue>${digest}</DigestValue></Reference></SignedInfo>`;
  const c = await certificado(empresa);
  const md = forge.md.sha1.create(); md.update(signedInfo, 'utf8');
  const assinatura = forge.util.encode64(c.chave.sign(md));
  const sig = `<Signature xmlns="${DS}">${signedInfo}<SignatureValue>${assinatura}</SignatureValue>`
    + `<KeyInfo><X509Data><X509Certificate>${c.b64}</X509Certificate></X509Data></KeyInfo></Signature>`;
  const env = `<envEvento xmlns="${NS}" versao="1.00"><idLote>${Date.now()}</idLote><evento versao="1.00">`
    + `<infEvento Id="${id}">${corpo}</infEvento>${sig}</evento></envEvento>`;
  return `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">`
    + `<soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">${env}</nfeDadosMsg></soap12:Body></soap12:Envelope>`;
}

// A conexão sai do banco (sefaz_post, com o certificado A1), como na sefaz-dfe: a SEFAZ pede o certificado no meio da
// conexão (renegociação TLS), o que o runtime das funções não suporta.
async function postSefaz(empresa: number, corpo: string) {
  const { data, error } = await db.rpc('sefaz_post', { p_empresa: empresa, p_url: URL_EVENTO, p_action: ACTION, p_corpo: corpo });
  if (error) throw new Error(error.message);
  const r = Array.isArray(data) ? data[0] : data;
  return String(r?.conteudo ?? '');
}

async function enviar(m: any, cnpjs: Record<number, string>) {
  const cnpj = cnpjs[m.empresa_id];
  if (!cnpj) throw new Error('CNPJ da empresa sem certificado');
  const xml = await postSefaz(m.empresa_id, await eventoAssinado(m.empresa_id, cnpj, m.chave, m.tipo, m.justificativa));
  if (!xml.includes('retEnvEvento')) throw new Error('SEFAZ respondeu: ' + xml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 300));
  const ret = tag(xml, 'retEvento') || '';
  const cStat = tag(ret, 'cStat') || tag(xml, 'cStat'), xMotivo = tag(ret, 'xMotivo') || tag(xml, 'xMotivo');
  return { cStat, xMotivo, nProt: tag(ret, 'nProt') };
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const { data: cfg } = await db.from('integracao_config').select('valor').eq('chave', 'chave_interna').maybeSingle();
    const interno = !!cfg?.valor && req.headers.get('x-nox-chave') === cfg.valor;
    if (!interno) {
      const usuario = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
      const { data: pode } = await usuario.rpc('pode', { p_modulo: 'pagar', p_nivel: 'criar' });
      if (pode !== true) return resp({ erro: 'Sem permissão' }, 403);
    }
    const cnpjs = Object.fromEntries((((await db.from('sefaz_certificados').select('empresa_id, cnpj')).data) || []).map((x: any) => [x.empresa_id, String(x.cnpj || '').replace(/\D/g, '')]));
    const { data: fila } = await db.from('nfe_manifestacoes').select('*').eq('situacao', 'pendente').lt('tentativas', 5).order('id').limit(25);
    const out = [];
    for (const m of fila || []) {
      try {
        const r = await enviar(m, cnpjs);
        // 135 registrado · 136 registrado sem vínculo · 573 já estava registrado (duplicidade) = ok
        const ok = ['135', '136', '573'].includes(String(r.cStat));
        await db.rpc('nfe_manifestacao_resultado', { p_id: m.id, p_ok: ok, p_cstat: r.cStat, p_motivo: r.xMotivo, p_protocolo: r.nProt });
        out.push({ id: m.id, tipo: m.tipo, cStat: r.cStat, motivo: r.xMotivo });
      } catch (e) {
        const msg = String((e as Error).message ?? e).slice(0, 500); console.error('sefaz-manifestar', m.id, msg);
        await db.rpc('nfe_manifestacao_resultado', { p_id: m.id, p_ok: false, p_cstat: null, p_motivo: msg, p_protocolo: null });
        out.push({ id: m.id, erro: msg });
      }
    }
    return resp({ ok: true, enviados: out });
  } catch (e) {
    return resp({ erro: String((e as Error).message ?? e).slice(0, 300) }, 500);
  }
});
