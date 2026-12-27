// Agente determinístico. Tudo é recomendação; não cria reservas, recados ou alterações reais.
import {diaOperacional} from './operacao.mjs';
const id=x=>String(x??'');
const chave=(...x)=>JSON.stringify(x.map(id));
const valido=(x)=>typeof x==='string'&&x.length>0&&x.length<=150;
const data=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T12:00:00Z'))&&new Date(x+'T12:00:00Z').toISOString().slice(0,10)===x;
const fresco=(x,agora,horas=24)=>Number.isFinite(Date.parse(x))&&Date.parse(x)<=agora&&agora-Date.parse(x)<=horas*3600000;
const inteiro=(x,max=365)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
const ESCALA=1000000n;
function qtd(v){const s=String(v??'');if(!/^\d{1,9}(\.\d{1,6})?$/.test(s))throw Error('Quantidade inválida ou unidades não reconciliadas.');const [a,b='']=s.split('.');return BigInt(a)*ESCALA+BigInt(b.padEnd(6,'0'));}
const num=v=>Number(v)/Number(ESCALA);
const ceil=(a,b)=>(a+b-1n)/b;
const falha=(m)=>({ok:false,estado:'dados_insuficientes',motivo:m,executavel:false,prontos:null,limiteMontagem:null,pendencias:[],recomendacoes:[]});
// Calendário explícito, com feriados e encerramentos confirmados. Datas civis de São Paulo.
export function somarUteis(d,dias,calendario){
 if(!data(d)||!inteiro(dias)||calendario?.validado!==true||!Array.isArray(calendario.fechados)||!calendario.fechados.every(data))throw Error('Calendário operacional não validado.');
 const fechado=new Set(calendario.fechados),t=new Date(d+'T12:00:00Z');
 for(let i=0,c=0;c<dias;i++){if(i>=730)throw Error('Horizonte excedido.');t.setUTCDate(t.getUTCDate()+1);if(![0,6].includes(t.getUTCDay())&&!fechado.has(t.toISOString().slice(0,10)))c++;}
 return t.toISOString().slice(0,10);
}
const diasCorridos=(a,b)=>Math.max(0,Math.round((Date.parse(b+'T12:00:00Z')-Date.parse(a+'T12:00:00Z'))/86400000));
// Uma disponibilidade isolada por empresa/pool/kit; jamais somar os limites de kits que compartilham insumo.
export function avaliarDisponibilidade({empresa,pool,raiz,nos,saldos,pedido=1,anuncios=[],previsoes=[],calendario,capacidade,agora=Date.now()}={}){
 try{
  if(!valido(empresa)||!valido(pool)||!valido(raiz)||!inteiro(pedido,100000)||pedido===0||!Array.isArray(nos)||nos.length>250||!Array.isArray(saldos)||saldos.length>250||!Number.isFinite(agora)||!Array.isArray(anuncios)||!Array.isArray(previsoes))return falha('Escopo, quantidade ou fontes inválidas.');
  const map=new Map(),estoque=new Map(),grafo=new Map(),visitando=new Set(),ordem=[];
  for(const n of nos){if(n.empresa!==empresa||!valido(n.id)||!valido(n.unidade)||map.has(n.id)||n.ativo!==true||n.revisado!==true||!Array.isArray(n.componentes))throw Error('Estrutura/empresa não confirmada.');map.set(n.id,n);}
  for(const s of saldos){
   if(s.empresa!==empresa||s.pool!==pool||!map.has(s.produto)||map.get(s.produto).unidade!==s.unidade||estoque.has(s.produto)||s.confirmado!==true||!fresco(s.em,agora))throw Error('Saldo sem confirmação física, escopo, unidade ou atualização.');
   const fis=qtd(s.fisico),reserv=qtd(s.reservado),fora=qtd(s.fora),comp=qtd(s.comprometido),seg=qtd(s.seguranca);
   estoque.set(s.produto,fis>reserv+fora+comp+seg?fis-reserv-fora-comp-seg:0n);
  }
  if(!map.has(raiz)||map.get(raiz).unidade!=='UN')throw Error('Kit raiz deve ter unidade UN validada.');
  function dfs(k,prof){
   if(prof>10||visitando.has(k))throw Error('Ciclo/profundidade da composição.');
   if(grafo.has(k))return;
   const n=map.get(k);if(!n||!estoque.has(k))throw Error('Componente sem ficha ou saldo confirmado: '+k);
   if(n.fabricado===true&&!n.componentes.length)throw Error('Produto fabricado sem composição: '+k);
   if(n.componentes.length&&n.estruturaCompleta!==true)throw Error('Composição não revisada: '+k);
   visitando.add(k);const edges=[],vistos=new Set();
   for(const e of n.componentes){
    if(!valido(e.id)||vistos.has(e.id)||typeof e.opcional!=='boolean'||typeof e.incluir!=='boolean'||!e.opcional&&!e.incluir)throw Error('Componente opcional/obrigatório ou vínculo inválido.');
    vistos.add(e.id);if(!e.incluir)continue;
    const filho=map.get(e.produto);if(!filho||e.unidade!==filho.unidade||e.conversaoValidada!==true)throw Error('Conversão de unidade não validada.');
    const q=qtd(e.quantidade);if(q===0n)throw Error('Quantidade zero na composição.');
    edges.push({produto:e.produto,q});dfs(e.produto,prof+1);
   }
   if(n.fabricado===true&&!edges.length)throw Error('Nenhum componente obrigatório/incluído confirmado.');
   grafo.set(k,edges);visitando.delete(k);ordem.push(k);
  }
  dfs(raiz,0);ordem.reverse();
  // Primeiro aloca acabados e submontagens; agrega todas as demandas antes de consumir um estoque compartilhado.
  function tentar(kits){
   const demandas=new Map([[raiz,BigInt(kits)*ESCALA]]),faltas=[];
   for(const k of ordem){const d=demandas.get(k)??0n,s=estoque.get(k),rest=d>s?d-s:0n;if(!rest)continue;
    const edges=grafo.get(k);if(!edges.length){faltas.push({produto:k,quantidade:num(rest),unidade:map.get(k).unidade});continue;}
    for(const e of edges)demandas.set(e.produto,(demandas.get(e.produto)??0n)+ceil(rest*e.q,ESCALA));
   }
   return faltas;
  }
  const prontos=Number(estoque.get(raiz)/ESCALA);let lo=0,hi=100001;
  while(hi-lo>1){const m=Math.floor((hi+lo)/2);if(tentar(m).length===0)lo=m;else hi=m;}
  const faltas=tentar(pedido),hoje=diaOperacional(agora);
  const dependentes=new Set(ordem);
  const afetados=anuncios.filter(a=>a.empresa===empresa&&a.pool===pool&&a.produto===raiz&&a.ativo===true);
  const pendencias=faltas.map(f=>{
   const p=previsoes.filter(x=>x.empresa===empresa&&x.pool===pool&&x.produto===f.produto&&x.unidade===f.unidade&&x.confirmado===true&&valido(x.responsavel)&&valido(x.referencia)&&fresco(x.confirmadoEm,agora)&&data(x.data)&&x.data>=hoje&&qtd(x.quantidade)>=qtd(f.quantidade));
   // Não acumular previsões potencialmente duplicadas; usar primeira fonte única suficiente para a necessidade.
   const unica=p.length===1?p[0]:null;const n=map.get(f.produto);
   return {...f,chave:chave(empresa,pool,f.produto),area:n.fabricado===true||n.reposicao==='fabricacao'?'PCP':'Compras / Almoxarifado',pergunta:'Qual a data e quantidade confirmada para repor '+f.produto+'?',previsao:unica?.data??null,referencia:unica?.referencia??null,executavel:false};
  });
  let dataPronta=null,prazoDias=null;
  if(capacidade?.confirmada===true&&fresco(capacidade.em,agora)&&inteiro(capacidade.montagemDiasUteis)&&inteiro(capacidade.expedicaoDiasUteis)&&inteiro(capacidade.montagemDiasUteis+capacidade.expedicaoDiasUteis)&&inteiro(capacidade.quantidade,100000)&&capacidade.quantidade>=pedido&&calendario?.validado===true&&Array.isArray(calendario.fechados)&&calendario.fechados.every(data)&&fresco(calendario.em,agora)&&pendencias.every(p=>p.previsao)){
   // Inclui montagem mesmo para reposição futura; prontos dispensam montagem. Não promete antes de dia útil.
   const base=pendencias.reduce((d,p)=>p.previsao>d?p.previsao:d,hoje);
   let inicio=base;
   const fechados=new Set(calendario.fechados??[]);
   while([0,6].includes(new Date(inicio+'T12:00:00Z').getUTCDay())||fechados.has(inicio)){inicio=somarUteis(inicio,1,calendario);break;}
   dataPronta=somarUteis(inicio,(prontos>=pedido?0:capacidade.montagemDiasUteis)+capacidade.expedicaoDiasUteis,calendario);
   prazoDias=diasCorridos(hoje,dataPronta);
  }
  const recomendacoes=afetados.map(a=>{
   const base={empresa,canal:a.canal,anuncio:a.anuncio,variacao:a.variacao??'',executavel:false};
   if(a.logistica!=='propria'||a.ferias!==false||a.prazoPermitido!==true||!inteiro(a.prazoAtual)||!inteiro(a.prazoNormal)||!inteiro(a.maxPrazo)||!fresco(a.em,agora)||a.vinculoValidado!==true)return {...base,acao:'revisar',motivo:'Logística, férias, vínculo, prazo ou estado não homologado.'};
   if(prazoDias===null)return {...base,acao:faltas.length?'avaliar_pausa_preventiva':'solicitar_capacidade',motivo:'Sem previsão/calendário/capacidade confirmados; não inventar prazo.'};
   const alvo=Math.max(a.prazoNormal,prazoDias);
   if(alvo>a.maxPrazo)return {...base,acao:'avaliar_pausa_preventiva',motivo:'Prazo seguro excede limite do canal.'};
   if(alvo>a.prazoAtual)return {...base,acao:'aumentar_prazo',dias:alvo};
   if(alvo<a.prazoAtual&&prontos>=pedido&&a.restauracaoValidada===true)return {...base,acao:'reduzir_prazo',dias:alvo};
   return {...base,acao:'manter'};
  });
  return {ok:true,estado:faltas.length?'falta_componentes':prontos>=pedido?'pronto':'montagem_necessaria',prontos,limiteMontagem:lo,limiteTruncado:lo===100000,dependencias:[...dependentes],faltas,pendencias,dataPronta,prazoDias,recomendacoes,executavel:false,nota:'Limite isolado de materiais; não é estoque publicável nem reserva. Compartilhamento entre kits e canais exige alocação.'};
 }catch(e){return falha(e.message);}
}
// Agrupa pendência por componente/pool/empresa e lista impacto; não soma quantidades de propostas concorrentes.
export function agruparPendencias(resultados){
 const m=new Map();for(const r of resultados??[])for(const p of r.pendencias??[]){
  const a=m.get(p.chave)??{...p,impactos:[],quantidadeMaxIsolada:p.quantidade,executavel:false};
  a.quantidadeMaxIsolada=Math.max(a.quantidadeMaxIsolada,p.quantidade);
  for(const x of r.recomendacoes??[])if(!a.impactos.some(y=>chave(y.empresa,y.canal,y.anuncio,y.variacao)===chave(x.empresa,x.canal,x.anuncio,x.variacao)))a.impactos.push(x);
  m.set(p.chave,a);
 }return [...m.values()];
}
