// Contrato candidato para backend ERP. Nenhuma credencial, nenhuma chamada externa.
// Produção bloqueada por código; alterar esta constante não instala transporte.
export const ESCRITA_REAL_HABILITADA=false;
export const ESCOPO_CONTAS=Object.freeze([
 Object.freeze({canal:1,empresa:1,plataforma:'mercado_livre'}),
 Object.freeze({canal:2,empresa:2,plataforma:'mercado_livre'}),
 Object.freeze({canal:3,empresa:2,plataforma:'shopee'})
]);
const acoes=['pausar','reativar','estoque','prazo'];
const nums=x=>typeof x==='string'&&/^[0-9]{1,20}$/.test(x);
export function avaliarGrant(registro){
 const c=ESCOPO_CONTAS.find(x=>x.canal===registro?.canal&&x.empresa===registro?.empresa&&x.plataforma===registro?.plataforma);
 if(!c||registro.identidadeIgual!==true||registro.canalAtivo!==true||registro.integracaoAtiva!==true||registro.tokenVigente!==true)return {estado:'bloqueado_identidade_ou_vigencia',escritaComprovada:false};
 if(c.plataforma==='shopee')return {estado:'pendente_grant_por_endpoint',escritaComprovada:false};
 const scopes=new Set(typeof registro.escopos==='string'?registro.escopos.trim().split(/\s+/):[]);
 const granular=[...scopes].filter(s=>/^urn:ml:(all|mktp):publish-sync:\/read-(only|write)$/.test(s));
 const rw=granular.some(s=>s.endsWith('/read-write'));
 return {estado:rw?'grant_cadastrado_requer_teste':granular.length?'bloqueado_publicacao_somente_leitura':'pendente_grant_especifico',escritaComprovada:false};
}
export function contratoLeitura(alvo){
 const c=ESCOPO_CONTAS.find(x=>x.canal===alvo?.canal&&x.empresa===alvo?.empresa&&x.plataforma===alvo?.plataforma);
 if(!c||!nums(alvo.vendedor)||alvo.variacao!==''&& !nums(alvo.variacao))return null;
 if(c.plataforma==='mercado_livre'&&/^MLB[0-9]{1,20}$/.test(alvo.anuncio))return {metodo:'GET',origem:'mlGet existente (token ainda vigente, sem refresh)',caminho:'/items/'+alvo.anuncio,identidade:'/users/me',executavel:false};
 if(c.plataforma==='shopee'&&nums(alvo.anuncio))return {metodo:'GET',origem:'assinatura Shopee existente (adaptar sem refresh)',caminho:'/api/v2/product/get_item_base_info',params:{item_id_list:alvo.anuncio},identidade:'shop_id da conta assinante; validar loja e item na resposta',executavel:false};
 return null;
}
// Payload documental ML, não autorização de envio. Não permite variações nem rota livre.
// Exige snapshot bruto confirmado para o item e vendedor; logística e modelo
// de estoque são evidência do cadastro/integração, não parâmetros de UI em produção.
export function planejarML({alvo,acao,valor,remoto,grant,evidencia}={}){
 const bloqueado=motivo=>({ok:false,motivo,executavel:false});
 if(!acoes.includes(acao)||!contratoLeitura(alvo)||alvo.plataforma!=='mercado_livre'||alvo.variacao!==''||remoto?.id!==alvo.anuncio||String(remoto?.seller_id)!==alvo.vendedor)return bloqueado('alvo_ou_titularidade_nao_confirmado');
 if(grant?.estado!=='grant_cadastrado_requer_teste')return bloqueado('grant_publicacao_nao_confirmado');
 if(!Array.isArray(remoto.variations)||remoto.variations.length||evidencia?.modelo!=='legado_item'||evidencia?.logistica!=='propria'||evidencia?.capacidadeConfirmada!==true||!Array.isArray(remoto.sub_status))return bloqueado('modelo_logistica_ou_capacidade_nao_confirmados');
 if(!Number.isSafeInteger(remoto.available_quantity)||remoto.available_quantity<0||!['active','paused'].includes(remoto.status))return bloqueado('estado_remoto_incompleto');
 let corpo;
 if(acao==='pausar'||acao==='reativar'){
  if(valor!==null||acao==='pausar'&&(remoto.status!=='active'||remoto.sub_status.length!==0)||acao==='reativar'&&(remoto.status!=='paused'||evidencia.pausaManualConfirmada!==true||remoto.sub_status.length!==0||remoto.available_quantity<1||!Number.isSafeInteger(evidencia.saldoAlocado)||evidencia.saldoAlocado<remoto.available_quantity||evidencia.prazoAtualSeguro!==true))return bloqueado('transicao_nao_segura');
  corpo={status:acao==='pausar'?'paused':'active'};
 }else if(acao==='estoque'){
  if(!Number.isSafeInteger(valor)||valor<1||valor>100000||!Number.isSafeInteger(evidencia.saldoAlocado)||valor>evidencia.saldoAlocado||!Number.isSafeInteger(evidencia.reservaPromocao)||evidencia.reservaPromocao<0||valor<evidencia.reservaPromocao||valor===remoto.available_quantity||remoto.sub_status.length!==0)return bloqueado('estoque_ou_efeito_de_status');
  corpo={available_quantity:valor};
 }else{
  if(!Number.isSafeInteger(valor)||valor<1||valor>45||evidencia.categoriaPrazo!==true||!Number.isSafeInteger(evidencia.prazoSeguro)||evidencia.prazoSeguro<0||valor<evidencia.prazoSeguro||!Number.isSafeInteger(evidencia.maxPrazo)||valor>evidencia.maxPrazo)return bloqueado('prazo_ou_categoria_nao_confirmado');
  corpo={sale_terms:[{id:'MANUFACTURING_TIME',value_name:valor+' dias'}]};
 }
 return {ok:true,metodo:'PUT',caminho:'/items/'+alvo.anuncio,corpo,executavel:false,homologado:false};
}
export function enviarReal(){throw Error('Escrita real desabilitada nesta branch; não existe transporte ativo.');}
// Interface com leitor do conector existente. Sem leitor injetado no servidor
// de teste, não há nenhuma consulta. Não aceita URL arbitrária nem token aqui.
export async function preflightML({alvo,registro,ler}={}){
 const grant=avaliarGrant(registro),plano=contratoLeitura(alvo);
 if(!plano||alvo.plataforma!=='mercado_livre'||registro?.canal!==alvo.canal||registro?.empresa!==alvo.empresa||registro?.plataforma!==alvo.plataforma||grant.estado!=='grant_cadastrado_requer_teste'||typeof ler!=='function')return {ok:false,grant,executavel:false};
 try{
  const user=await ler('/users/me');
  if(String(user?.id)!==alvo.vendedor)return {ok:false,motivo:'vendedor_do_token_divergente',executavel:false};
  const item=await ler(plano.caminho);
  if(item?.id!==alvo.anuncio||String(item.seller_id)!==alvo.vendedor)return {ok:false,motivo:'item_de_outro_vendedor_ou_inexistente',executavel:false};
  // Retorna somente campos operacionais; nunca respostas inteiras, tokens ou URLs assinadas.
  return {ok:true,grant,remoto:{id:item.id,seller_id:item.seller_id,status:item.status,sub_status:item.sub_status,available_quantity:item.available_quantity,variations:item.variations?.map(v=>({id:v.id})),sale_terms:item.sale_terms?.filter(t=>t.id==='MANUFACTURING_TIME').map(t=>({id:t.id,value_name:t.value_name}))},executavel:false};
 }catch{return {ok:false,motivo:'leitura_indisponivel',executavel:false};}
}
