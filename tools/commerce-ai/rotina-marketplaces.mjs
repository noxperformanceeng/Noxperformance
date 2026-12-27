// Central da rotina: consultas GET de contagem, sem conteúdo de clientes, sem escrita.
import {validarToken} from './leitura.mjs';
import {ESCOPO_NOX} from './central-real.mjs';
const PROJ='https://qijeqdfhwwruhoruvvgb.supabase.co';
const ML=['mercado_livre'], SH=['shopee'], AMBAS=[...ML,...SH];
// Rotas e permissões conferidas no layout do ERP e nas telas correspondentes.
// Filtro "conta" foi confirmado somente no módulo de perguntas.
export const ROTINA=Object.freeze([
 ['pergunta','Perguntas sem resposta',ML,'perguntas_ml','pages/comercial/perguntas-ml.html',1,'ml_perguntas','situacao=eq.UNANSWERED',true],
 ['mensagem','Mensagens aguardando',ML,'mensagens_ml','pages/comercial/mensagens-ml.html',1,'ml_conversas','aguardando=is.true'],
 ['chat','Chats aguardando',SH,'chat_shopee','pages/comercial/chat-shopee.html',1,'shopee_conversas','aguardando=is.true'],
 ['reclamacao','Reclamações exigindo ação',AMBAS,'reclamacoes','pages/comercial/reclamacoes.html',0,'reclamacoes','or=(precisa_acao.is.true,and(aberta.is.true,andamento.eq.nova))'],
 ['devolucao','Devoluções para conferir',AMBAS,'devolucoes','pages/comercial/devolucoes.html',1,'devolucoes','etapa=eq.chegou'],
 ['pedidos','Pedidos e acompanhamento',AMBAS,'pedidos','pages/comercial/pedidos-venda.html',2],
 ['expedicao','Separação e expedição',AMBAS,'separacao','pages/expedicao/separacao.html',2],
 ['full','Reposição Full',ML,'reposicao_full','pages/comercial/reposicao-full.html',2],
 ['anuncios','Vínculo de anúncios e produtos',AMBAS,'marketplaces','pages/comercial/anuncios.html',2],
 ['painel_ml','ADS, promoções e reputação',ML,'painel_ml','pages/comercial/painel-ml.html',3],
 ['painel_shopee','Desempenho, visitas e ADS',SH,'painel_shopee','pages/comercial/painel-shopee.html',3]
].map(([id,titulo,plataformas,modulo,rota,prioridade,tabela,filtro,conta])=>Object.freeze({id,titulo,plataformas:Object.freeze(plataformas),modulo,rota,prioridade,tabela,filtro,conta:!!conta})));
const escopo=(canal)=>ESCOPO_NOX.find(x=>x.canal===String(canal));
export function destinoRotina(tarefa,canal,pode){
 const c=escopo(canal), t=ROTINA.find(x=>x.id===tarefa&&x.plataformas.includes(c?.plataforma));
 // Não utiliza URL, origem ou parâmetro fornecido pelo operador; sem acesso externo.
 if(!t||typeof pode!=='function'||pode(t.modulo)!==true)return null;
 return {rota:'/'+t.rota+(t.conta?'?conta='+encodeURIComponent(c.canal):''),modulo:t.modulo,canal:c.canal,empresa:c.empresa,escopo:t.conta?'filtrado':'selecionar-conta-na-tela'};
}
export function filaRotina(contagens={},canal=null){
 return ESCOPO_NOX.filter(c=>canal==null||c.canal===String(canal)).flatMap(c=>ROTINA.filter(t=>t.plataformas.includes(c.plataforma)).map(t=>{
  const v=contagens[c.canal+':'+t.id];return {...c,tarefa:t.id,titulo:t.titulo,prioridade:t.prioridade,modulo:t.modulo,rota:t.rota,escopo:t.conta?'filtrado':'selecionar-conta-na-tela',quantidade:t.tabela&&Number.isSafeInteger(v)&&v>=0?v:null,medido:!!t.tabela,executavel:false};
 })).sort((a,b)=>a.prioridade-b.prioridade||(b.quantidade??-1)-(a.quantidade??-1)||a.canal.localeCompare(b.canal)||a.tarefa.localeCompare(b.tarefa));
}
export async function consultarRotina({token,chavePublica,agora=Date.now(),fetchFn=fetch,sinal}){
 validarToken(token,agora);
 if(!/^sb_publishable_[A-Za-z0-9_-]+$/.test(chavePublica??''))throw Error('Use somente chave pública publishable.');
 const headers={apikey:chavePublica,Authorization:'Bearer '+token,Accept:'application/json'};
 const get=(tab,p,extras={})=>fetchFn(PROJ+'/rest/v1/'+tab+'?'+new URLSearchParams(p),{method:'GET',headers:{...headers,...extras},credentials:'omit',cache:'no-store',redirect:'error',signal:sinal});
 const r=await get('canais_venda',{select:'id,empresa_id,plataforma',id:'in.(1,2,3)'});
 if(!r.ok)throw Error('Não foi possível verificar as contas.');
 const canais=await r.json();
 if(!Array.isArray(canais)||canais.length!==3||!ESCOPO_NOX.every(c=>canais.some(x=>String(x.id)===c.canal&&String(x.empresa_id)===c.empresa&&x.plataforma===c.plataforma)))throw Error('Escopo de contas não confirmado.');
 const contagens={}, falhas=[];
 for(const c of ESCOPO_NOX)for(const t of ROTINA.filter(t=>t.tabela&&t.plataformas.includes(c.plataforma))){
  if(sinal?.aborted)throw Error('Consulta cancelada.');
  const k=c.canal+':'+t.id, i=t.filtro.indexOf('='), params={select:'canal_id',canal_id:'eq.'+c.canal,[t.filtro.slice(0,i)]:t.filtro.slice(i+1)};
  try{
   const rr=await get(t.tabela,params,{Prefer:'count=exact',Range:'0-0','Range-Unit':'items'});
   // Não baixar ou exibir registros de clientes; apenas a contagem acessível pela sessão.
   const m=/^(?:0-0|\*)\/(\d+)$/.exec(rr.headers.get('content-range')??'');
   const n=m?Number(m[1]):NaN;
   if(!rr.ok||!Number.isSafeInteger(n)||n<0)throw Error();
   if(rr.body)await rr.body.cancel();
   contagens[k]=n;
  }catch{falhas.push(k);}
 }
 return {consultadoEm:new Date(agora).toISOString(),contagens,falhas,executavel:false};
}
// Integração candidata para a tela nativa. Recebe o CTX de iniciarTela,
// nunca um papel declarado no formulário. O laboratório não invoca esta função.
export function atalhosNativos(ctx,canal){
 if(typeof ctx?.pode!=='function')return [];
 return filaRotina({},canal).flatMap(r=>{
  const destino=destinoRotina(r.tarefa,r.canal,m=>ctx.pode(m)===true);
  return destino?[{...destino,tarefa:r.tarefa,titulo:r.titulo}]:[];
 });
}
