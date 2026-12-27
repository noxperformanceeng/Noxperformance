// Operação manual piloto: exclusivamente canal ML2, sem agentes, sem jobs e sem refresh de token.
import { createClient } from 'npm:@supabase/supabase-js@2.89.0';
import { chaveServidor, chavePublica } from '../_shared/chaves.ts';

const CANAL = 2;
const SELLER = '392799893';
const ORIGEM = 'https://erp.noxperfeng.com.br';
const CORS = { 'Access-Control-Allow-Origin': ORIGEM, 'Access-Control-Allow-Headers': 'authorization,apikey,x-client-info,content-type', 'Access-Control-Allow-Methods': 'POST,OPTIONS', 'Cache-Control': 'no-store' };
const resp = (data: unknown, status = 200) => new Response(JSON.stringify(data), {status, headers: {...CORS, 'Content-Type':'application/json'}});
const url = Deno.env.get('SUPABASE_URL')!;
const api = 'https://api.mercadolibre.com/items/';
function estado(i: any) {
  return { id: i.id, titulo: i.title, status: i.status, substatus: i.sub_status ?? [], quantidade: i.available_quantity ?? null, prazo: (i.sale_terms ?? []).find((t: any) => t.id === 'MANUFACTURING_TIME')?.value_name ?? null, ultima_alteracao: i.last_updated ?? null, logistica: i.shipping?.logistic_type ?? null, variacoes: (i.variations ?? []).length };
}
function elegivel(i: any, alvo: string) {
  if (!i.last_updated || !Array.isArray(i.sub_status) || !i.shipping?.logistic_type) return false;
  if (i.shipping.logistic_type === 'fulfillment' || i.catalog_listing === true || i.user_product_id || (i.variations ?? []).length || i.sub_status.length) return false;
  return alvo === 'paused' ? i.status === 'active' : alvo === 'active' && i.status === 'paused' && Number.isInteger(i.available_quantity) && i.available_quantity > 0;
}
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST' || req.headers.get('origin') !== ORIGEM) return resp({erro:'Solicitação não permitida'},403);
  try {
    const jwt = req.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
    if (!jwt) return resp({erro:'Sessão necessária'},401);
    const userDb = createClient(url, chavePublica(), { global:{headers:{Authorization:'Bearer '+jwt}}, auth:{persistSession:false,autoRefreshToken:false} });
    const {data:{user},error:authError} = await userDb.auth.getUser(jwt);
    if (authError || !user || user.is_anonymous) return resp({erro:'Sessão inválida'},401);
    const db = createClient(url, chaveServidor(), {auth:{persistSession:false,autoRefreshToken:false}});
    const [{data:usuario,error:eu},{data:pode,error:ep},{data:df,error:ed}] = await Promise.all([
      db.from('usuarios').select('id,nome,ativo,perfil_id').eq('id',user.id).maybeSingle(),
      userDb.rpc('pode',{p_modulo:'marketplaces',p_nivel:'alterar'}),
      userDb.rpc('dois_fatores_status')
    ]);
    if (eu || ep || ed || !usuario?.ativo || !['admin','comercial'].includes(usuario.perfil_id) || pode !== true || !df || (df.exigido && !df.liberado)) return resp({erro:'Acesso não autorizado ou verificação em duas etapas pendente'},403);
    const b = await req.json();
    if (!b || !['consultar','alterar_status','situacao'].includes(b.acao) || ('canal_id' in b) || ('seller_id' in b)) return resp({erro:'Operação inválida'},400);
    const {data:conta,error:ec}=await db.from('ml_contas').select('ml_user_id,situacao,escopos,access_token,expira_em').eq('canal_id',CANAL).maybeSingle();
    if (ec || !conta || String(conta.ml_user_id)!==SELLER || conta.situacao!=='ativo') return resp({erro:'Conta piloto indisponível'},503);
    const escrita = String(conta.escopos??'').split(/\s+/).includes('urn:ml:mktp:publish-sync:/read-write');
    if(b.acao==='situacao') return resp({canal:'NOX ML2',escrita,agentes:false});
    if(typeof b.item_id!=='string' || !/^MLB\d{6,15}$/.test(b.item_id)) return resp({erro:'Código MLB inválido'},400);
    const {data:local,error:el}=await db.from('ml_itens').select('item_id').eq('canal_id',CANAL).eq('item_id',b.item_id).maybeSingle();
    if(el || !local) return resp({erro:'Anúncio não localizado na conta piloto'},404);
    if(Date.parse(conta.expira_em)<Date.now()+60000 || !conta.access_token) return resp({erro:'Aguarde a renovação normal da integração do ERP'},503);
    const headers = {Authorization:'Bearer '+conta.access_token,Accept:'application/json','Content-Type':'application/json'};
    const ler = async () => {
      const r = await fetch(api+b.item_id,{headers,signal:AbortSignal.timeout(12000)});
      if(!r.ok) throw new Error('Não foi possível consultar o anúncio no Mercado Livre');
      const i=await r.json();
      if(i.id!==b.item_id || String(i.seller_id)!==SELLER) throw new Error('Titularidade não confirmada');
      return i;
    };
    const i = await ler(), antes = estado(i);
    const alvo = i.status==='active'?'paused':'active';
    if(b.acao==='consultar') return resp({item:antes,escrita,pode_alterar:escrita && elegivel(i,alvo),alvo,agentes:false});
    if(!escrita) return resp({erro:'Publicação e sincronização ainda está em somente leitura'},403);
    if(b.confirmacao!=='CONFIRMAR' || b.alvo!==alvo || b.ultima_alteracao!==i.last_updated || !elegivel(i,alvo)) return resp({erro:'Anúncio mudou ou não é elegível; consulte novamente'},409);
    // Não prosseguir sem registrar tentativa. A auditoria já existente restringe acesso pela RLS.
    const {data:aud,error:ea}=await db.from('auditoria').insert({usuario_id:user.id,usuario_nome:usuario.nome,tela:'marketplaces',tabela:'ml_itens',acao:'alterou',registro:b.item_id,antes,depois:{pedido:alvo,resultado:'pendente'},campos:['status']}).select('id').single();
    if(ea || !aud) return resp({erro:'Auditoria indisponível; nada enviado'},503);
    // PUT absoluto, uma única tentativa; nunca reenviar automaticamente.
    let resultado='incerto', depois: unknown=null;
    try {
      const r=await fetch(api+b.item_id,{method:'PUT',headers,body:JSON.stringify({status:alvo}),signal:AbortSignal.timeout(12000)});
      const atualizado=await ler(); depois=estado(atualizado);
      resultado=r.ok && atualizado.status===alvo?'confirmado':r.status>=400 && r.status<500 && atualizado.status===i.status?'recusado':'incerto';
    } catch { /* reconciliar manualmente pelo GET, sem repetir */ }
    const {error:ef}=await db.from('auditoria').update({depois:{pedido:alvo,resultado,item:depois}}).eq('id',aud.id);
    return resp({resultado,item:depois,registro:aud.id,avisos:ef?'Auditoria final não registrada; consulte novamente':null},resultado==='confirmado'&&!ef?200:409);
  } catch { return resp({erro:'Não foi possível completar a operação. Consulte novamente antes de tentar alterar.'},503); }
});