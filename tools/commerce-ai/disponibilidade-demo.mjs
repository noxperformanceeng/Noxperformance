// Cenário inteiramente fictício de kit de intake, sem dados ou IDs de produção.
import {avaliarDisponibilidade,agruparPendencias} from './disponibilidade-industrial.mjs';
import {diaOperacional} from './operacao.mjs';
export function fixtureDisponibilidade({defletores=0,prontos=0,previsao=null,quantidadeReposicao=1,agora=Date.now()}={}){
 const em=new Date(agora).toISOString(),empresa='EMP-DEMO-A',pool='FABRICA-DEMO',raiz='KIT-DEMO-ASTRA';
 const componente=(id,quantidade)=>({id:'rel-'+id,produto:id,quantidade:String(quantidade),unidade:'UN',conversaoValidada:true,opcional:false,incluir:true});
 const materiais=[['TUBO-DEMO',25,1],['MANGOTE-DEMO',40,1],['ABRACADEIRA-DEMO',80,2],['DEFLETOR-DEMO',defletores,1],['FILTRO-DEMO',30,1]];
 const nos=[{empresa,id:raiz,unidade:'UN',ativo:true,revisado:true,fabricado:true,estruturaCompleta:true,componentes:materiais.map(([id,,quantidade])=>componente(id,quantidade))},...materiais.map(([id])=>({empresa,id,unidade:'UN',ativo:true,revisado:true,fabricado:false,reposicao:id==='DEFLETOR-DEMO'?'fabricacao':'compra',componentes:[]}))];
 const saldos=[[raiz,prontos],...materiais].map(([produto,fisico])=>({empresa,pool,produto,unidade:'UN',fisico,reservado:0,fora:0,comprometido:0,seguranca:0,confirmado:true,em}));
 const anuncios=['ML-DEMO-A'].map(canal=>({empresa,pool,produto:raiz,canal,anuncio:'DEMO-001',variacao:'',ativo:true,logistica:'propria',ferias:false,prazoPermitido:true,prazoNormal:2,prazoAtual:prontos?7:2,maxPrazo:45,em,vinculoValidado:true,restauracaoValidada:true}));
 const previsoes=previsao?[{empresa,pool,produto:'DEFLETOR-DEMO',unidade:'UN',data:previsao,quantidade:quantidadeReposicao,responsavel:'PCP fictício',referencia:'Previsão manual fictícia',confirmado:true,confirmadoEm:em}]:[];
 return {empresa,pool,raiz,nos,saldos,anuncios,previsoes,calendario:{validado:true,em,fechados:[]},capacidade:{confirmada:true,em,quantidade:1,montagemDiasUteis:1,expedicaoDiasUteis:1},agora};
}
export function simularDisponibilidade(op){const f=fixtureDisponibilidade(op),r=avaliarDisponibilidade(f);return {...r,hoje:diaOperacional(f.agora),pendenciasAgrupadas:agruparPendencias([r])};}
