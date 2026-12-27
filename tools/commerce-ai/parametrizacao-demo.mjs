import {sugerirParametros} from './parametrizacao-industrial.mjs';
import {diaOperacional} from './operacao.mjs';
import {diaMais} from './pcp.mjs';
export function simularParametros({variabilidade=2,lead=8,agora=Date.now()}={}){
 const hoje=diaOperacional(agora),pr={id:'DEMO-DEFLETOR',codigo:'DEFLETOR DEMO',descricao:'Componentes fictícios',tipo:'componente',situacao:'ativo',controla_estoque:true,unidade:'UN',estoque_minimo:null,estoque_maximo:null,lead_time_dias:null},movimentos=[],compras=[],itensCompra=[],recebimentos=[];
 for(let i=175;i>=1;i-=2)movimentos.push({id:'C'+i,tipo:'consumo',produto_id:pr.id,data:diaMais(hoje,-i)+'T12:00:00Z',quantidade:-(2+i%5*variabilidade),unidade:'UN'});
 for(let j=0;j<8;j++){const id='P'+j,dt=diaMais(hoje,-160+j*17),fim=diaMais(dt,lead+j%3);compras.push({id,empresa_id:1,fornecedor_id:'F-DEMO',situacao:'recebido',saldo_encerrado_em:null,data_pedido:dt,enviado_em:diaMais(dt,1)+'T12:00:00Z'});itensCompra.push({id:'I'+j,pedido_id:id,produto_id:pr.id,unidade:'UN',quantidade:30,quantidade_recebida:30,quantidade_cancelada:0});recebimentos.push({id:'R'+j,pedido_id:id,data_recebimento:fim,devolvido_em:null});movimentos.push({id:'M'+j,produto_id:pr.id,tipo:'entrada_compra',pedido_compra_id:id,recebimento_id:'R'+j,data:fim+'T12:00:00Z',quantidade:30,unidade:'UN'});}
 const fontes=Object.fromEntries(['produtos','movimentos','compras','itensCompra','recebimentos','ordens'].map(k=>[k,'lida']));return sugerirParametros({produtos:[pr],movimentos,compras,itensCompra,recebimentos,fontes,agora});
}
