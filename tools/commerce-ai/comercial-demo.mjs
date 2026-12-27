import {analisarComercial,semanasComerciais} from './comercial.mjs';
import {renderComercial} from './comercial-interface.mjs';
const agora=Date.now(),em=new Date(agora).toISOString(),semanas=semanasComerciais(agora);
const perfis=[
  ['A','Intake demonstrativo — queda de taxa',[250,12,100,5000],[250,4,100,5000]],
  ['B','Intake demonstrativo — queda de tráfego',[500,20,10,1000],[300,12,10,1000]],
  ['C','Kit demonstrativo — demanda crescente',[200,10,3,600],[210,15,3,800]],
  ['D','Kit demonstrativo — ADS acima da referência',[200,8,35,500],[200,8,60,500]],
  ['E','Kit demonstrativo — ADS sem receita',[200,8,20,400],[200,8,40,0]],
  ['F','Kit demonstrativo — ADS eficiente',[200,8,20,900],[200,9,20,1000]]
];
const linhas=[],linhasHistorico=[];
for(const [id,titulo,antes,depois] of perfis){
 linhas.push({canal:'ML-DEMO',empresaId:'DEMO',conta:'Mercado Livre fictício',plataforma:'mercado_livre',anuncio:id,variacao:'',titulo,sku:'SKU-DEMO-'+id,situacao:'ativo',situacaoEm:em,pendencias:[]});
 for(const [i,s] of semanas.entries()){const [visitas,unidades,gasto,receita]=i<4?antes:depois;linhasHistorico.push({canal_id:'ML-DEMO',item_id:id,semana:s,situacao:'active',visitas,vendas_qtd:unidades,vendas_valor:unidades*500,ads_custo:gasto,ads_receita:receita,atualizado_em:em});}
}
const report=analisarComercial({leitura:{linhas},linhasHistorico,fontesHistorico:{'ML-DEMO':{situacao:'lida'}},eventos:[],calendariosValidados:['ML-DEMO'],agora});
renderComercial(document.getElementById('resultado'),report);
