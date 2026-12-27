// Adaptador de integração nativa. Sem fetch, RPC, credenciais ou escrita.
// O contexto de produção deve vir de iniciarTela(), nunca de uma declaração do usuário.
import {filaRotina,destinoRotina} from './rotina-marketplaces.mjs';

const pode=(ctx,mod,nivel='ver')=>{
 try{return ctx?.usuario?.ativo===true&&typeof ctx.pode==='function'&&ctx.pode(mod,nivel)===true;}catch{return false;}
};
// Requisitos vistos no código das telas; não substituem autorização de backend.
const regras=Object.freeze({
 pergunta:{nivel:'alterar',acao:'Responder perguntas'},
 mensagem:{nivel:'alterar',acao:'Responder mensagens'},
 chat:{nivel:'alterar',acao:'Responder chat completo'},
 reclamacao:{nivel:'alterar',acao:'Responder e atualizar andamento'},
 devolucao:{nivel:'alterar',acao:'Conferir devolução'},
 pedidos:{nivel:'alterar',acao:'Alterar pedido'},
 expedicao:{nivel:'alterar',acao:'Avançar expedição',alternativa:'pedidos'},
 full:{nivel:'editar',acao:'Registrar envio interno (não criar remessa na plataforma)'},
 anuncios:{nivel:null,acao:'Vínculo interno; alterações remotas ainda não homologadas'},
 painel_ml:{nivel:null,acao:'Análise; execução de ADS/promoções não homologada'},
 painel_shopee:{nivel:null,acao:'Análise; execução de ADS não homologada'}
});
export function montarRotinaNativa(ctx,{canal=null,contagens={},acaoPosVenda=null}={}){
 if(ctx?.usuario?.ativo!==true||typeof ctx.pode!=='function')return {autenticado:false,linhas:[],lacunas:[]};
 const linhas=filaRotina(contagens,canal).map(r=>{
  const regra=regras[r.tarefa], ver=pode(ctx,r.modulo);
  const acao=ver&&regra.nivel!==null&&(pode(ctx,r.modulo,regra.nivel)||!!regra.alternativa&&pode(ctx,regra.alternativa,regra.nivel));
  let autorizacao=null;
  if(r.tarefa==='reclamacao'&&ver)autorizacao=acaoPosVenda===true?'cadastrada':acaoPosVenda===false?'negada':'nao_verificada';
  return {canal:r.canal,empresa:r.empresa,plataforma:r.plataforma,tarefa:r.tarefa,titulo:r.titulo,
    modulo:r.modulo,escopo:r.escopo,quantidade:ver?r.quantidade:null,acesso:ver?(acao?'acao_cadastrada':'consulta'):'sem_acesso',
    acao:regra.acao,requisito:regra.nivel,autorizacaoPosVenda:autorizacao,executavel:false};
 });
 const lacunas=[...new Map(linhas.filter(r=>r.acesso==='sem_acesso'||r.requisito&&r.acesso!=='acao_cadastrada').map(r=>[r.tarefa,{tarefa:r.tarefa,modulo:r.modulo,titulo:r.titulo,acao:r.acao,acesso:r.acesso,requisito:r.requisito}])).values()];
 return {autenticado:true,linhas,lacunas};
}
// Gera apenas o destino relativo à raiz original do ERP (inclusive GitHub Pages
// publicado em subdiretório), e reavalia permissão; nunca usa URL arbitrária da UI.
export function prepararNavegacaoNativa({ctx,tarefa,canal,raiz,origem,contaConfirmada=null}){
 const destino=destinoRotina(tarefa,canal,m=>pode(ctx,m));
 if(!destino)return {ok:false,motivo:'sem_acesso'};
 if(destino.escopo!=='filtrado'&&contaConfirmada!==destino.canal)return {ok:false,motivo:'confirmar_conta',canal:destino.canal,empresa:destino.empresa};
 try{
  const base=new URL(raiz);
  if(!['https:','http:'].includes(base.protocol)||base.origin!==origem||base.username||base.password||base.search||base.hash||!base.pathname.endsWith('/'))throw Error();
  const url=new URL(destino.rota.slice(1),base);
  if(url.origin!==base.origin||!url.pathname.startsWith(base.pathname+'pages/'))throw Error();
  return {ok:true,url:url.href,canal:destino.canal,empresa:destino.empresa,escopo:destino.escopo,executavel:false};
 }catch{return {ok:false,motivo:'origem_invalida'};}
}
// Recebe um dispatch de navegação do shell nativo somente em instância isolada.
// Não abre tela nenhuma por padrão, nem aceita operação remota.
export function criarAdaptadorRotina({ctx,raiz,origem,despachar=null}={}){
 if(typeof despachar!=='function')return {abrir:()=>({ok:false,motivo:'homologacao_bloqueada'})};
 return {abrir:(tarefa,canal,contaConfirmada=null)=>{
  const r=prepararNavegacaoNativa({ctx,tarefa,canal,raiz,origem,contaConfirmada});
  if(!r.ok)return r;
  despachar({nox:'abrir',url:r.url},origem);
  return r;
 }};
}
