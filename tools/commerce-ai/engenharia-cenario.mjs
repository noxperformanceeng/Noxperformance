// Simulação inteiramente fictícia de revisão de um defletor: testa a conexão
// entre especialistas com evidências artificialmente completas, sem tocar lotes reais.
import {fixtureDisponibilidade} from './disponibilidade-demo.mjs';
import {avaliarDisponibilidade} from './disponibilidade-industrial.mjs';
import {formarCustoIndustrial} from './custos-industriais.mjs';
import {diagnosticarPCP,diaMais} from './pcp.mjs';
import {diaOperacional} from './operacao.mjs';
export function simularAlteracaoFicticia(agora=Date.now()){
 const hoje=diaOperacional(agora),em=new Date(agora).toISOString(),a=fixtureDisponibilidade({defletores:10,agora}),b=structuredClone(a);
 const velho='DEFLETOR-DEMO',novo='DEFLETOR-NOVO-DEMO';
 b.nos.find(x=>x.id===b.raiz).componentes.find(e=>e.produto===velho).produto=novo;
 b.nos.push({...b.nos.find(n=>n.id===velho),id:novo});b.saldos.push({...b.saldos.find(s=>s.produto===velho),produto:novo,fisico:0});
 const disponibilidade={antes:avaliarDisponibilidade(a),depois:avaliarDisponibilidade(b)};
 const meta={validado:true,versao:'DEMO',fonte:'Evidência fictícia',responsavel:'Revisor fictício',validoDe:hoje,validoAte:hoje,validadoEm:em};
 function custo(empresaId,sku,valor){const compra={...meta,empresaId,produtoId:sku,sku,unidade:'UN',ativo:true,metodo:'aquisicao',amostraCompleta:true,metodoAmostra:'media_ponderada_recebimentos_revisados',lotes:[{...meta,empresaId,produtoId:sku,unidade:'UN',documentoLinhaId:empresaId+'-'+sku,conciliado:true,custoLiquidoValidado:true,dataRecebimento:hoje,custoLiquidoTotalCent:valor,quantidadeLiquida:'1',tipo:'compra_documentada'}]};
 const kit={...meta,empresaId,produtoId:'KIT-DEMO',sku:'KIT-DEMO',unidade:'UN',ativo:true,metodo:'fabricacao',estruturaCompleta:true,operacoesCompletas:true,evidenciaOperacoes:'Teste fictício',semOperacoesJustificado:true,operacoes:[],componentes:[{...meta,id:'REL',produtoId:sku,funcao:'material',quantidade:'1',unidadeConsumo:'UN',unidadeDestino:'UN',fatorConversao:'1',evidenciaConversao:'Teste fictício',perdaBps:0,baseQuantidade:'liquida_sem_perda',opcional:false,incluir:true}]};
 return formarCustoIndustrial({empresaId,produtoId:'KIT-DEMO',nos:[compra,kit],agora});}
 const custos=[['DEMO-A',1000,1500],['DEMO-B',1200,1800]].map(([empresa,ant,dep])=>{const antes=custo(empresa,velho,ant),depois=custo(empresa,novo,dep);return {empresa,antesCent:antes.totalCent??null,depoisCent:depois.totalCent??null,deltaCent:antes.ok&&depois.ok?depois.totalCent-antes.totalCent:null,validado:false};});
 const produtos=['KIT-DEMO',velho,novo].map(id=>({id,codigo:id,tipo:id==='KIT-DEMO'?'kit':'componente',unidade:'UN',situacao:'ativo',controla_estoque:true,estoque_minimo:2,lead_time_dias:7}));
 const pedidos=[],itens=[];for(let i=0;i<8;i++){const id='PED-DEMO-'+i;pedidos.push({id,empresa_id:i%2+1,situacao:'entregue',data_pedido:diaMais(hoje,-(i*7+1)),logistica:'agencia'});itens.push({id,pedido_id:id,produto_id:'KIT-DEMO',quantidade:4});}
 const fontes=Object.fromEntries(['produtos','estrutura','pedidos','itens','movimentos','saldos','compras','itensCompra','ordens','anuncios'].map(k=>[k,'lida']));
 function prever(componente){return diagnosticarPCP({produtos,estrutura:[{produto_id:'KIT-DEMO',componente_id:componente,ativo:true,quantidade:1,opcional:false}],pedidos,itens,saldos:[{produto_id:velho,disponivel:10},{produto_id:novo,disponivel:0}],fontes,agora}).linhas.filter(l=>[velho,novo].includes(l.produto));}
 return {schema:'nox-engenharia-cenario-ficticio-v1',ficticio:true,executavel:false,disponibilidade,custos,pcp:{antes:prever(velho),depois:prever(novo),nota:'Reaplicação hipotética da demanda histórica do kit à nova estrutura; não representa consumo realizado.'},rentabilidade:{estado:'bloqueado',motivo:'Candidatos de custo não aprovados; nenhum perfil de margem/tributos homologado.'}};
}
