import {diagnosticarPCP,diaMais} from './pcp.mjs';
import {diaOperacional} from './operacao.mjs';
export function simularPCP({saldo=12,minimo=5,lead=10,compras=0,agora=Date.now()}={}){
 const hoje=diaOperacional(agora),produtos=['KIT-A','KIT-B','DEFLETOR'].map((id,i)=>({id,codigo:id,descricao:i===2?'Defletor compartilhado':'Intake fictício '+id,tipo:i===2?'componente':'kit',unidade:'UN',situacao:'ativo',controla_estoque:true,estoque_minimo:i===2?minimo:null,lead_time_dias:i===2?lead:null}));
 const estrutura=['KIT-A','KIT-B'].map((produto_id,i)=>({id:i+1,produto_id,componente_id:'DEFLETOR',quantidade:i+1,opcional:false,ativo:true}));
 const pedidos=[],itens=[];for(let i=0;i<8;i++){for(let j=0;j<2;j++){const id='D'+i+j;pedidos.push({id,empresa_id:j+1,situacao:'entregue',data_pedido:diaMais(hoje,-(i*7+1)),logistica:'agencia'});itens.push({id,pedido_id:id,produto_id:j?'KIT-B':'KIT-A',quantidade:j?3:4});}}
 const fontes=Object.fromEntries(['produtos','estrutura','pedidos','itens','movimentos','saldos','compras','itensCompra','ordens','anuncios'].map(k=>[k,'lida']));
 return diagnosticarPCP({produtos,estrutura,pedidos,itens,saldos:[{produto_id:'DEFLETOR',disponivel:saldo}],compras:compras?[{id:'PC',empresa_id:1,situacao:'enviado',saldo_encerrado_em:null,data_entrega_prevista:diaMais(hoje,5)}]:[],itensCompra:compras?[{id:'I',pedido_id:'PC',produto_id:'DEFLETOR',quantidade:compras,quantidade_recebida:0,quantidade_cancelada:0,unidade:'UN'}]:[],fontes,agora});
}
