// Identidades e fatos exclusivamente artificiais, compartilhados pelo servidor e laboratório.
import {diaOperacional} from './operacao.mjs';
const deslocar=(dia,n)=>new Date(Date.parse(dia+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);
export function cenarios(agora=Date.now()){
  const hoje=diaOperacional(agora),em=new Date(agora).toISOString();
  const base={variacao:'',situacao:'ativo',prazo:2,estoque:3,estoqueFisico:5,preco:799,ads:12,promocao:null,vinculoValidado:true,produtoAtivo:true,custosValidados:true,custo:400,taxasPct:.2,atualizadoEm:em,ultimoReajusteEm:new Date(agora-10*86400000).toISOString(),calendarioValidado:true,capacidadeConfirmada:true,capacidadeEm:em};
  const metricas={escopo:'anuncio',completas:true,de:deslocar(hoje,-28),ate:deslocar(hoje,-1),atualizadoEm:em,visitas:1200,vendas:30,adsGasto:50,adsReceita:5000};
  return [
    {...base,canal:'ML-DEMO-A',anuncio:'DEMO-001',sku:'DEMO-A',titulo:'Intake demonstrativo A',metricas},
    {...base,canal:'ML-DEMO-B',anuncio:'DEMO-002',sku:'DEMO-B',titulo:'Intake demonstrativo B',custosValidados:false,vinculoValidado:false,metricas:{...metricas,adsGasto:300}},
    {...base,canal:'SHOPEE-DEMO',anuncio:'DEMO-003',sku:'DEMO-C',titulo:'Kit demonstrativo C',situacao:'pausado',atualizadoEm:new Date(agora-3*86400000).toISOString(),metricas:null}
  ];
}
