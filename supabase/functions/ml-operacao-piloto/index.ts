// Operações manuais NOX 30 e 37: sem agentes, sem jobs e sem refresh de token.
import { createClient } from 'npm:@supabase/supabase-js@2.89.0';
import { chaveServidor, chavePublica } from '../_shared/chaves.ts';
import { modeloConta, planoVariacao, pedidoVariacao, assinaturaEstoqueVariacoes, conferirVariacao } from './estoque-variacao.mjs';

const CONTAS: Record<number,{seller:string,nome:string}> = {1:{seller:'94932308',nome:'NOX 30'},2:{seller:'392799893',nome:'NOX 37'}};
const ORIGEM = 'https://erp.noxperfeng.com.br';
const CORS = { 'Access-Control-Allow-Origin': ORIGEM, 'Access-Control-Allow-Headers': 'authorization,apikey,x-client-info,content-type', 'Access-Control-Allow-Methods': 'POST,OPTIONS', 'Cache-Control': 'no-store' };
const resp = (data: unknown, status = 200) => new Response(JSON.stringify(data), {status, headers: {...CORS, 'Content-Type':'application/json'}});
const url = Deno.env.get('SUPABASE_URL')!;
const api = 'https://api.mercadolibre.com/items/';
function prazoDias(i: any) {
  if(!Array.isArray(i.sale_terms))return null;
  const t=i.sale_terms.find((x:any)=>x.id==='MANUFACTURING_TIME');
  if(!t || (t.value_name==null && t.value_struct==null)) return 0;
  const n=String(t.value_name??'').match(/^(\d+)\s+(dias|días|days|dia|day)$/i);
  return n?Number(n[1]):null;
}
// Somente metadados de variações necessários ao operador e à auditoria.
function listaVariacoes(i:any){
  if(!Array.isArray(i.variations))return [];
  return i.variations.map((raw:any)=>{
    const v=raw??{};
    const partes=Array.isArray(v.attribute_combinations)?v.attribute_combinations.map((a:any)=>[a.name||a.id,a.value_name].filter(Boolean).join(': ')).filter(Boolean):[];
    const sku=Array.isArray(v.attributes)?v.attributes.find((a:any)=>a.id==='SELLER_SKU')?.value_name:null;
    return {id:String(v.id??''),nome:partes.join(' · ')||'Variação '+String(v.id??''),sku:sku||v.seller_custom_field||null,quantidade:Number.isSafeInteger(v.available_quantity)&&v.available_quantity>=0?v.available_quantity:null};
  });
}
function estado(i: any) {
  return { id: i.id, titulo: i.title, status: i.status, substatus: i.sub_status ?? [], quantidade: i.available_quantity ?? null, prazo_dias:prazoDias(i), prazo: (Array.isArray(i.sale_terms)?i.sale_terms:[]).find((t: any) => t.id === 'MANUFACTURING_TIME')?.value_name ?? null, ultima_alteracao: i.last_updated ?? null, logistica: i.shipping?.logistic_type ?? null, variacoes: Array.isArray(i.variations)?i.variations.length:0, detalhes_variacoes:listaVariacoes(i) };
}
// Situação, estoque e prazo têm critérios independentes.
function base(i:any):string|null {
  if(!i.last_updated || !Array.isArray(i.sub_status) || !Array.isArray(i.tags)) return 'Dados de segurança incompletos no Mercado Livre.';
  if(i.sub_status.some((x:string)=>!(i.status==='paused'&&x==='paused_by_seller'))) return 'Restrição do Mercado Livre: '+i.sub_status.join(', ')+'.';
  if(i.tags.some((t:string)=>['moderation_penalty','fbm_in_process'].includes(t))) return 'Anúncio em moderação ou processamento logístico.';
  return null;
}
function motivoStatus(i:any, alvo:string):string|null {
  const motivo=base(i);if(motivo)return motivo;
  if(alvo==='paused' && i.status==='active')return null;
  if(alvo==='active' && i.status==='paused')return Number.isSafeInteger(i.available_quantity)&&i.available_quantity>0?null:'Reativação exige estoque positivo.';
  return 'Situação '+i.status+' não permite pausa ou reativação.';
}
function motivoEstoqueComum(i:any):string|null {
  const motivo=base(i);if(motivo)return motivo;
  if(i.shipping?.logistic_type==='fulfillment'||i.inventory_id)return 'Estoque Full: gerenciado pelo Mercado Livre.';
  if(i.user_product_id || (i.stock_locations&&Object.keys(i.stock_locations).length))return 'User Product ou estoque por local: exige edição do estoque compartilhado.';
  if(typeof i.catalog_listing!=='boolean')return 'Mercado Livre não informou se a publicação é de catálogo.';
  if(i.catalog_listing || (Array.isArray(i.item_relations)&&i.item_relations.length))return 'Catálogo ou anúncio relacionado: estoque pode ser compartilhado.';
  if(!Array.isArray(i.variations))return 'Variações não identificadas.';
  if(i.status!=='active' && !(i.status==='paused'&&i.sub_status.includes('paused_by_seller')))return 'Estoque disponível para anúncios ativos ou pausados pelo vendedor.';
  if(!['cross_docking','drop_off','xd_drop_off'].includes(i.shipping?.logistic_type))return 'Modalidade logística não suportada para edição direta.';
  return null;
}
function motivoEstoque(i:any):string|null {
  const motivo=motivoEstoqueComum(i);if(motivo)return motivo;
  if(i.variations.length)return 'Anúncio com variações: estoque deve ser editado por variação.';
  if(!Number.isSafeInteger(i.available_quantity)||i.available_quantity<=0)return 'Estoque atual inválido ou zerado.';
  return null;
}
function motivoEstoqueVariacao(i:any):string|null {
  const motivo=motivoEstoqueComum(i);if(motivo)return motivo;
  if(!i.variations.length)return 'Anúncio sem variações.';
  const ids=new Set<number>();
  for(const v of i.variations){
    if(!Number.isSafeInteger(v?.id)||v.id<=0||ids.has(v.id)||!Number.isSafeInteger(v.available_quantity)||v.available_quantity<0)return 'Dados de variações incompletos ou duplicados.';
    
    ids.add(v.id);
  }
  return null;
}
function motivoPrazo(i:any):string|null {
  const motivo=base(i);if(motivo)return motivo;
  if(i.status!=='active')return 'Prazo disponível apenas para anúncio ativo nesta etapa.';
  if(i.shipping?.logistic_type==='fulfillment'||i.inventory_id)return 'Full não aceita prazo de fabricação.';
  if(!['cross_docking','drop_off','xd_drop_off'].includes(i.shipping?.logistic_type))return 'Modalidade logística não suportada para prazo.';
  if(!Array.isArray(i.shipping?.tags)||!Array.isArray(i.sale_terms)||prazoDias(i)===null)return 'Dados de logística ou prazo incompletos.';
  if([...i.tags,...i.shipping.tags].includes('self_service_in'))return 'Flex não aceita prazo de fabricação.';
  if(!/^MLB\d+$/.test(i.category_id??''))return 'Categoria não identificada.';
  if(typeof i.catalog_listing!=='boolean')return 'Mercado Livre não informou se a publicação é de catálogo.';
  if(i.catalog_listing||(Array.isArray(i.item_relations)&&i.item_relations.length))return 'Catálogo ou anúncio relacionado: prazo pode afetar publicações vinculadas.';
  return null;
}
function assinatura(i:any){
  return JSON.stringify([estado(i),i.tags,i.shipping,i.category_id,i.catalog_listing,i.user_product_id,i.inventory_id,i.item_relations,i.stock_locations,i.variations,i.sale_terms]);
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
    if (!b || typeof b!=='object' || !['consultar','alterar_status','alterar_estoque','alterar_estoque_variacao','alterar_prazo','situacao'].includes(b.acao) || ('seller_id' in b)) return resp({erro:'Operação inválida'},400);
    // Compatibilidade com a tela ML2 anterior; nenhuma operação sem canal explícito pode ir à ML1.
    const CANAL=b.canal_id===undefined?2:b.canal_id;
    if(!Number.isInteger(CANAL)||![1,2].includes(CANAL)) return resp({erro:'Conta inválida'},400);
    const {seller:SELLER,nome}=CONTAS[CANAL];
    const {data:conta,error:ec}=await db.from('ml_contas').select('ml_user_id,situacao,escopos,access_token,expira_em').eq('canal_id',CANAL).maybeSingle();
    if (ec || !conta || String(conta.ml_user_id)!==SELLER || conta.situacao!=='ativo') return resp({erro:'Conta selecionada indisponível'},503);
    const escrita = String(conta.escopos??'').split(/\s+/).includes('urn:ml:mktp:publish-sync:/read-write');
    if(b.acao==='situacao') return resp({canal:nome,canal_id:CANAL,escrita,agentes:false});
    if(typeof b.item_id!=='string' || !/^MLB\d{6,15}$/.test(b.item_id)) return resp({erro:'Código MLB inválido'},400);
    const {data:local,error:el}=await db.from('ml_itens').select('item_id').eq('canal_id',CANAL).eq('item_id',b.item_id).maybeSingle();
    if(el || !local) return resp({erro:'Anúncio não localizado na conta selecionada'},404);
    if(!Number.isFinite(Date.parse(conta.expira_em)) || Date.parse(conta.expira_em)<Date.now()+60000 || !conta.access_token) return resp({erro:'Aguarde a renovação normal da integração do ERP'},503);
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
    const semEscrita='Autorização de escrita pendente.';
    const razaoStatus=escrita?motivoStatus(i,alvo):semEscrita;
    let razaoEstoque=escrita?motivoEstoque(i):semEscrita;
    let razaoVariacao=escrita?motivoEstoqueVariacao(i):semEscrita;
    let razaoPrazo=escrita?motivoPrazo(i):semEscrita;
    let unidade:string|null=null;
    // Estoque multiorigem é da conta, não apenas do item.
    const consultarModeloConta=async()=>{
      try {
        const u=await fetch('https://api.mercadolibre.com/users/me',{headers,signal:AbortSignal.timeout(10000)});
        const eu=u.ok?await u.json():null;
        return modeloConta(eu,SELLER);
      }catch{return null;}
    };
    const verificarContaEstoque=async()=>{const m=await consultarModeloConta();return m==='direto'?null:m==='armazem'?'Conta com estoque por armazém: exige seleção de local.':'Modelo de estoque da conta não confirmado.';};
    const consultarStock=async(up:string)=>{
      try{
        const r=await fetch('https://api.mercadolibre.com/user-products/'+up+'/stock',{headers,signal:AbortSignal.timeout(10000)});
        if(r.status===404)return {ausente:true};
        if(!r.ok)return {erro:true};
        const a=await r.json();
        if(a.id!==up||String(a.user_id)!==SELLER||!Array.isArray(a.locations))return {erro:true};
        return {locais:a.locations,versao:r.headers.get('x-version')};
      }catch{return {erro:true};}
    };
    let planos:any[]=[];
    const verificarCategoria=async()=>{
      try {
        const r=await fetch('https://api.mercadolibre.com/categories/'+i.category_id+'/sale_terms',{headers,signal:AbortSignal.timeout(10000)});
        const termos=r.ok?await r.json():null;
        const t=Array.isArray(termos)?termos.find((x:any)=>x.id==='MANUFACTURING_TIME'):null;
        const dias=t?.allowed_units?.find((u:any)=>typeof u.id==='string' && /^(dias|días|days|dia|day)$/i.test(u.id));
        return dias&&!t?.tags?.read_only?dias.id:null;
      }catch{return null;}
    };
    await Promise.all([
      (async()=>{if(!razaoEstoque||!razaoVariacao){
        const modelo=await consultarModeloConta();
        if(!razaoEstoque&&modelo!=='direto')razaoEstoque=modelo==='armazem'?'Conta com estoque por armazém: exige seleção de local.':'Modelo de estoque da conta não confirmado.';
        if(!razaoVariacao){
          // Consultas em grupos limitados, sem enviar alterações.
          for(let k=0;k<i.variations.length;k+=5)planos.push(...await Promise.all(i.variations.slice(k,k+5).map((v:any)=>planoVariacao(i,v,modelo,consultarStock))));
          if(!planos.some(p=>p.pode))razaoVariacao='Nenhuma variação elegível; veja o motivo de cada opção.';
        }
      }})(),
      (async()=>{if(!razaoPrazo){unidade=await verificarCategoria();if(!unidade)razaoPrazo='Categoria sem prazo em dias confirmado pelo Mercado Livre.';}})()
    ]);
    const estoque=!razaoEstoque, podeStatus=!razaoStatus;
    if(b.acao==='consultar') return resp({canal_id:CANAL,canal:nome,item:{...antes,detalhes_variacoes:antes.detalhes_variacoes.map((v:any)=>({...v,operacao:planos.find(p=>p.id===v.id)??{pode:false,motivo:razaoVariacao}}))},escrita,pode_alterar:podeStatus,pode_estoque:estoque,pode_estoque_variacao:!razaoVariacao,pode_prazo:!!unidade,alvo,agentes:false,motivos:{status:razaoStatus,estoque:razaoEstoque,variacao:razaoVariacao,prazo:razaoPrazo},aviso_vinculo:i.catalog_listing===true||!!i.user_product_id||(Array.isArray(i.item_relations)&&i.item_relations.length>0)});
    if(!escrita) return resp({erro:'Publicação e sincronização ainda está em somente leitura'},403);
    if(b.confirmacao!=='CONFIRMAR' || (b.acao==='alterar_estoque_variacao' && typeof b.status_anterior==='string' ? b.status_anterior!==i.status : b.ultima_alteracao!==i.last_updated)) return resp({erro:'Anúncio mudou; consulte novamente'},409);
    let payload:Record<string,unknown>, campo:string, pedido:unknown, verificar:(x:any)=>boolean, plano:any=null, variacao:any=null;
    if(b.acao==='alterar_status') {
      if(b.alvo!==alvo || !podeStatus) return resp({erro:razaoStatus||'Situação mudou; consulte novamente'},409);
      payload={status:alvo};campo='status';pedido=alvo;verificar=x=>x.status===alvo;
    } else if(b.acao==='alterar_estoque') {
      if(!estoque || b.quantidade_anterior!==i.available_quantity || !Number.isSafeInteger(b.quantidade) || b.quantidade<1 || b.quantidade>9999 || b.quantidade===i.available_quantity)
        return resp({erro:razaoEstoque||'Estoque inválido ou alterado; use 1 a 9999 unidades. Para zero, pause separadamente.'},409);
      payload={available_quantity:b.quantidade};campo='available_quantity';pedido=b.quantidade;verificar=x=>x.available_quantity===b.quantidade && x.status===i.status;
    } else if(b.acao==='alterar_estoque_variacao') {
      if(razaoVariacao)return resp({erro:razaoVariacao},409);
      if(typeof b.variacao_id!=='string'||!/^\d{1,16}$/.test(b.variacao_id))return resp({erro:'Identificador de variação inválido'},400);
      const v=i.variations.find((x:any)=>String(x.id)===b.variacao_id);
      plano=planos.find(p=>p.id===b.variacao_id);variacao=v;
      if(!v||!plano?.pode||b.quantidade_anterior!==plano.quantidade||b.chave_estoque!==plano.chave)return resp({erro:plano?.motivo||'Estoque mudou ou tela desatualizada. Consulte novamente.'},409);
      if(plano.vinculado&&b.confirmar_vinculo!==true)return resp({erro:'Confirme o possível impacto em outras ofertas do mesmo produto.'},409);
      const p=pedidoVariacao(i,v,plano,b.quantidade);
      if(!p)return resp({erro:'Quantidade inválida, igual à atual ou zeraria todas as variações.'},409);
      payload=p.body;campo='variations';pedido={variacao_id:String(v.id),quantidade:b.quantidade,quantidade_anterior:plano.quantidade,modo:plano.modo,produto_vinculado:v.user_product_id??null,local:plano.local??null};
      verificar=x=>x.status===i.status&&Array.isArray(x.variations)&&x.variations.length===p.esperado.length&&p.esperado.every((e:any)=>x.variations.some((a:any)=>String(a.id)===e.id&&a.available_quantity===e.quantidade));
    } else {
      if(!unidade || b.prazo_anterior!==prazoDias(i) || !Number.isInteger(b.dias) || b.dias<0 || b.dias>45 || b.dias===prazoDias(i))
        return resp({erro:razaoPrazo||'Prazo inválido ou alterado; use 0 a 45 dias em anúncio elegível.'},409);
      payload={sale_terms:[b.dias===0?{id:'MANUFACTURING_TIME',value_id:null,value_name:null}:{id:'MANUFACTURING_TIME',value_name:b.dias+' '+unidade}]};
      campo='MANUFACTURING_TIME';pedido=b.dias;verificar=x=>prazoDias(x)===b.dias && x.status===i.status;
    }
    // Registra primeiro a tentativa, incluindo conta e campo, sem armazenar credenciais.
    const {data:aud,error:ea}=await db.from('auditoria').insert({usuario_id:user.id,usuario_nome:usuario.nome,tela:'marketplaces',tabela:'ml_itens',acao:'alterou',registro:b.item_id,antes:{...antes,canal_id:CANAL},depois:{canal_id:CANAL,campo,pedido,resultado:'pendente'},campos:[campo]}).select('id').single();
    if(ea || !aud) return resp({erro:'Auditoria indisponível; nada enviado'},503);
    let resultado='incerto', depois:unknown=null, motivo:string|null=null, httpML:number|null=null;
    let enviado=false;
    try {
      // Segunda leitura imediatamente antes da escrita. Não há compare-and-swap na API;
      // não reenviar e reconciliar mesmo em caso de timeout.
      const motivoConta=campo==='available_quantity'?await verificarContaEstoque():null;
      const unidadeAtual=campo==='MANUFACTURING_TIME'?await verificarCategoria():null;
      const recente=await ler();
      const vRecente=campo==='variations'?recente.variations?.find((v:any)=>String(v.id)===b.variacao_id):null;
      const planoRecente=vRecente&&!motivoEstoqueVariacao(recente)?await planoVariacao(recente,vRecente,await consultarModeloConta(),consultarStock):null;
      if((campo==='variations'?assinaturaEstoqueVariacoes(recente)!==assinaturaEstoqueVariacoes(i):assinatura(recente)!==assinatura(i)) ||
        (campo==='status' && motivoStatus(recente,alvo)) ||
        (campo==='available_quantity' && (motivoEstoque(recente)||motivoConta)) ||
        (campo==='variations' && (motivoEstoqueVariacao(recente)||!planoRecente?.pode||planoRecente.chave!==plano.chave)) ||
        (campo==='MANUFACTURING_TIME' && (motivoPrazo(recente)||unidadeAtual!==unidade))) {
        resultado='cancelado';depois=estado(recente);motivo=campo==='variations'?(motivoEstoqueVariacao(recente)||planoRecente?.motivo||'O estoque, versão do depósito ou situação mudou antes do envio. Nenhuma alteração enviada.'):'Anúncio mudou antes do envio.';
      } else {
        const armazem=campo==='variations'&&plano.modo==='armazem';
        const destino=armazem?'https://api.mercadolibre.com/user-products/'+variacao.user_product_id+'/stock/type/seller_warehouse':api+b.item_id;
        enviado=true;
        const r=await fetch(destino,{method:'PUT',headers:armazem?{...headers,'x-version':plano.versao}:headers,body:JSON.stringify(payload),signal:AbortSignal.timeout(12000)});
        httpML=r.status;
        const retorno=await r.json().catch(()=>null);
        const alerta=Array.isArray(retorno?.warnings)&&retorno.warnings.length>0 || Array.isArray(retorno?.cause)&&retorno.cause.length>0;
        if(campo==='variations'){
          // O depósito e a publicação podem refletir a mudança em momentos diferentes.
          // Somente GETs limitados; jamais reenvia o PUT.
          const ver=await conferirVariacao({ler,consultarSaldo:armazem?()=>consultarStock(variacao.user_product_id):null,plano,quantidade:b.quantidade,verificar,aceito:r.ok&&!alerta,esperar:ms=>new Promise(resolve=>setTimeout(resolve,ms))});
          depois=ver.item?estado(ver.item):null;
          if(r.ok&&!alerta&&ver.confirmado){resultado='confirmado';}
          else if(r.ok&&!alerta&&ver.localOk&&armazem){motivo='Estoque do depósito confirmado; publicação ainda sincronizando. Consulte novamente.';}
          else if(r.status>=400&&r.status<500&&!ver.confirmado){resultado='recusado';motivo='Mercado Livre recusou a solicitação (HTTP '+r.status+'). Consulte novamente.';}
          else {motivo=alerta?'Mercado Livre devolveu avisos; confira o saldo antes de repetir.':'Ainda não foi possível confirmar o saldo no Mercado Livre. Não repita sem consultar.';}
        }else{
          const atualizado=await ler(); depois=estado(atualizado);
          resultado=r.ok && verificar(atualizado) && !alerta?(campo==='MANUFACTURING_TIME'?'verificado_inicialmente':'confirmado'):r.status>=400 && r.status<500 && !verificar(atualizado)?'recusado':'incerto';
        }
      }
    } catch { motivo=enviado?'Resposta não confirmada. Consulte o saldo antes de repetir.':'Não foi possível revalidar antes do envio; nenhuma alteração enviada.';if(!enviado)resultado='cancelado'; }
    const {error:ef}=await db.from('auditoria').update({depois:{canal_id:CANAL,campo,pedido,resultado,item:depois,motivo,http_ml:httpML,enviado}}).eq('id',aud.id);
    return resp({resultado,item:depois,registro:aud.id,motivo,http_ml:httpML,enviado,avisos:ef?'Auditoria final não registrada; consulte novamente':campo==='MANUFACTURING_TIME'?'Confira novamente o prazo após processamento do ML.':null},['confirmado','verificado_inicialmente'].includes(resultado)&&!ef?200:409);
  } catch { return resp({erro:'Não foi possível completar a operação. Consulte novamente antes de tentar alterar.'},503); }
});