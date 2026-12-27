// Contratos documentais e modelos fictícios. Não existe transporte, assinatura, credencial, rede ou executor real.
export const ACOES_CONECTOR=Object.freeze(['pausar','reativar','estoque','prazo']);
const DOC='https://developers.mercadolivre.com.br/pt_br/referencias-de-dominios-produtos-e-atributos-para-autopecas/produto-sincronizacao-de-publicacoes';
const STATUS_DOC='https://developers.mercadolivre.com.br/pt_br/referencias-de-dominios-produtos-e-atributos-para-autopecas/servico-sincronizacao-de-publicacoes';
const erros=(...erros)=>({ok:false,erros,executavel:false});
const integer=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const status=(acao)=>['pausar','reativar'].includes(acao);
export function contratoML({anuncio,acao,valor}){
 if(typeof anuncio!=='string'||!/^MLB[0-9]{1,20}$/.test(anuncio)||!ACOES_CONECTOR.includes(acao))return null;
 let corpo,condicoes,documentacao=DOC;
 if(status(acao)&&valor===null){corpo={status:acao==='pausar'?'paused':'active'};condicoes=['Titularidade, status e substatus do item verificados.','Sem variações ou efeito no item pai demonstrado.','Reativação: saldo e capacidade confirmados.'];documentacao=STATUS_DOC;}
 else if(acao==='estoque'&&integer(valor,0,100000)){corpo={available_quantity:valor};condicoes=['Somente modelo legado com estoque próprio do item; não aplicar a Full, User Products ou multiorigem.','Confirmar saldo líquido, reservas e possíveis efeitos no status; não reativar implicitamente.'];}
 else if(acao==='prazo'&&integer(valor,0,45)){corpo={sale_terms:[valor===0?{id:'MANUFACTURING_TIME',value_id:null,value_name:null}:{id:'MANUFACTURING_TIME',value_name:valor+' dias'}]};condicoes=['Categoria permite MANUFACTURING_TIME e unidade dias.','Prazo dentro do limite da categoria; sem Flex/Full.','Zero é remoção do termo, não uma garantia de capacidade de despacho imediato.'];}
 else return null;
 return {metodo:'PUT',recurso:'/items/'+anuncio,corpo,documentacao,condicoes,condicional:true,enviado:false,executavel:false};
}
export function candidatoShopee(acao){
 if(!ACOES_CONECTOR.includes(acao))return null;
 return {operacao:acao,referencia:status(acao)?'v2.product.unlist_item':acao==='estoque'?'v2.product.update_stock':'v2.product.update_item / pre_order',contrato:'nao_confirmado_no_portal_oficial',condicoes:status(acao)?['Titularidade da loja, férias, status, bloqueios e permissões.']:acao==='estoque'?['Modelo e localização de estoque do vendedor, reserva de promoção e estoque Shopee separado.']:['Validar pré-venda, limite de categoria, modelo e elegibilidade da loja; não alterar DTS padrão ou converter automaticamente para pré-venda.'],enviado:false,executavel:false};
}
// Este planejamento aceita somente fatos persistidos da aprovação fictícia; nunca os dados lidos do catálogo real.
export function planejarDemo(t){
 const e=t?.evidenciaConector,acao=t?.acao,valor=t?.valor;
 if(!e||e.origem!=='fixture_homologacao_v1'||!ACOES_CONECTOR.includes(acao)||!['mercado_livre','shopee'].includes(e.plataforma)||e.plataforma!==(t.canal==='SHOPEE-DEMO'?'shopee':'mercado_livre')||!['ativo','pausado'].includes(e.situacao)||!integer(e.estoque,0,100000)||!integer(e.prazo,0,90)||!integer(e.saldoLiquido,0,100000)||!integer(e.reservaPromocao,0,100000)||!integer(e.prazoSeguro,0,90)||!e.capacidadeConfirmada||e.calendarioConfirmado!==true||e.ferias!==false)return erros('Evidência fictícia ausente, inválida, férias ou capacidade não confirmada. Gere nova aprovação.');
 if(e.variacao!==''||t.variacao!==''||e.temVariacoes!==false)return erros('Variações exigem contrato por modelo ou item pai homologado.');
 const ml=e.plataforma==='mercado_livre',antes={situacao:e.situacao,estoque:e.estoque,prazo:e.prazo},esperado={...antes};
 if(status(acao)){
  if(valor!==null||acao==='pausar'&&antes.situacao!=='ativo'||acao==='reativar'&&(antes.situacao!=='pausado'||antes.estoque<1||antes.estoque>e.saldoLiquido||e.substatus!=='pausa_manual'))return erros('Transição de status inválida, saldo insuficiente ou motivo da pausa desconhecido.');
  esperado.situacao=acao==='pausar'?'pausado':'ativo';
 }else if(acao==='estoque'){
  if(!integer(valor,0,100000)||valor===antes.estoque||valor>e.saldoLiquido||valor<e.reservaPromocao)return erros('Quantidade fora do saldo líquido/reserva ou sem alteração.');
  if(e.logistica!=='propria'||e.modeloEstoque!==(ml?'legado_item':'seller_simples'))return erros('Full, User Products, multiorigem e estoque Shopee fora deste contrato.');
  if(ml&&(valor===0&&antes.situacao==='ativo'||valor>0&&antes.estoque===0&&antes.situacao==='pausado'))return erros('Estoque pode mudar implicitamente o status ML: use uma operação específica e nova aprovação.');
  esperado.estoque=valor;
 }else{
  if(!integer(valor,0,90)||valor===antes.prazo||valor<e.prazoSeguro||e.logistica!=='propria'||e.prazoCategoriaConfirmado!==true||!integer(e.minPrazoCategoria,0,90)||!integer(e.maxPrazoCategoria,e.minPrazoCategoria,90))return erros('Prazo incompatível com capacidade, categoria ou logística.');
  if(ml&&(!integer(valor,0,45)||valor>e.maxPrazoCategoria))return erros('Prazo acima do limite Mercado Livre/categoria.');
  if(!ml&&(e.preVenda!==true||valor<e.minPrazoCategoria||valor>e.maxPrazoCategoria))return erros('Shopee: prazo padrão não editável; pré-venda e limites da categoria não confirmados.');
  esperado.prazo=valor;
 }
 return {ok:true,antes,esperado,plataforma:e.plataforma,contratoOficial:ml?(status(acao)?'status_documentado_sem_homologacao_conta':'documentado_condicional_sem_homologacao_conta'):'pendente',executavel:false};
}
// Releitura independente por identidade e TODOS os campos, inclusive efeitos colaterais.
// Respostas incompletas, que não correspondem ao alvo ou não são observações frescas, não confirmam.
export function conferirReleitura(alvo,esperado,leitura,agora,desde){
 const mesmaIdentidade=['empresa','canal','anuncio','variacao'].every(k=>leitura?.[k]===alvo[k]);
 const d=Date.parse(leitura?.observadoEm),inicio=Date.parse(desde);
 if(!esperado||!['ativo','pausado'].includes(esperado.situacao)||!integer(esperado.estoque,0,100000)||!integer(esperado.prazo,0,90)||!mesmaIdentidade||!Number.isFinite(d)||!Number.isFinite(inicio)||d<inicio||d>agora||agora-d>300000||!leitura?.estado||!['ativo','pausado'].includes(leitura.estado.situacao)||!integer(leitura.estado.estoque,0,100000)||!integer(leitura.estado.prazo,0,90))return {estado:'incerto',observado:null};
 const observado={situacao:leitura.estado.situacao,estoque:leitura.estado.estoque,prazo:leitura.estado.prazo};
 return {estado:Object.keys(esperado).every(k=>observado[k]===esperado[k])?'confirmado':'divergente',observado};
}
