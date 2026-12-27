// Motor observador de parâmetros. Não publica nem cria ordens.
import {diaOperacional} from './operacao.mjs';
import {diaMais} from './pcp.mjs';
export const POLITICA_PARAM=Object.freeze({versao:'param-1',janela:180,holdout:28,minCiclos:5,minSemanas:8,minEventos:12,minDiasHistorico:84,percentil:.9,revisaoDias:7,maxLead:90});
const id=x=>String(x??'');
const n=x=>x===null||x===undefined||x===''||!Number.isFinite(Number(x))||Math.abs(Number(x))>1e12?null:Number(x);
const data=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const dia=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))?diaOperacional(Date.parse(x)):null;
const dias=(a,b)=>Math.round((Date.parse(b)-Date.parse(a))/86400000);
const q90=a=>a.length?[...a].sort((x,y)=>x-y)[Math.ceil(a.length*POLITICA_PARAM.percentil)-1]:null;
const media=a=>a.reduce((s,x)=>s+x,0)/a.length;
const arred=(x,u)=>['UN','PC','PÇ','PCT','CX','KIT','PAR'].includes(u)?Math.ceil(x):Math.ceil(x*1000)/1000;
const unico=(a,k)=>a.every(x=>id(x[k]))&&new Set(a.map(x=>id(x[k]))).size===a.length;
const proximos=(a,b)=>Math.abs(a-b)<=Math.max(1e-6,Math.abs(b)*1e-8);
const grupos=(a,fn)=>{const m=new Map();for(const x of a){const k=fn(x);(m.get(k)??m.set(k,[]).get(k)).push(x);}return m;};
const chave=(...xs)=>JSON.stringify(xs.map(id));
const ok=(f,k)=>['lida','vazia'].includes(f[k]);
const somasMoveis=(a,l)=>{if(l<1||l>a.length)return [];const out=[];let v=0;for(let i=0;i<a.length;i++){v+=a[i];if(i>=l)v-=a[i-l];if(i>=l-1)out.push(Math.max(v,0));}return out;};
export function sugerirParametros({produtos=[],movimentos=[],compras=[],itensCompra=[],recebimentos=[],ordens=[],fontes={},agora=Date.now()}={}){
 const pol=POLITICA_PARAM,hoje=diaOperacional(agora),inicio=diaMais(hoje,-pol.janela),corte=diaMais(hoje,-pol.holdout),dentro=d=>data(d)&&d>=inicio&&d<hoje;
 const p=new Map(produtos.map(x=>[id(x.id),x])),comprasMap=new Map(compras.map(x=>[id(x.id),x])),recMap=new Map(recebimentos.map(x=>[id(x.id),x]));
 const movOk=ok(fontes,'movimentos')&&unico(movimentos,'id'),prodOk=ok(fontes,'produtos')&&unico(produtos,'id');
 const comprasOk=prodOk&&movOk&&['compras','itensCompra','recebimentos'].every(k=>ok(fontes,k))&&unico(compras,'id')&&unico(itensCompra,'id')&&unico(recebimentos,'id');
 const opOk=prodOk&&ok(fontes,'ordens')&&unico(ordens,'id');
 const consumo=new Map(),invalidos=new Set(),amostras=new Map(),motivosCompra=new Map();
 function contar(k){motivosCompra.set(k,(motivosCompra.get(k)??0)+1);}
 for(const m of movimentos){if(m.tipo!=='consumo')continue;const k=id(m.produto_id),pr=p.get(k),v=n(m.quantidade),dt=dia(m.data);if(!pr?.unidade||m.unidade!==pr.unidade||v===null||v>=0||!dentro(dt)){invalidos.add(k);continue;}(consumo.get(k)??consumo.set(k,[]).get(k)).push({dia:dt,q:-v});}
 const porCompraProduto=grupos(itensCompra,i=>chave(i.pedido_id,i.produto_id)),entradas=grupos(movimentos.filter(x=>x.tipo==='entrada_compra'),m=>chave(m.pedido_compra_id,m.produto_id));
 function registrar(k,a){(amostras.get(k)??amostras.set(k,[]).get(k)).push(a);}
 if(comprasOk)for(const [key,items] of porCompraProduto){
  const i=items[0],k=id(i.produto_id),pr=p.get(k),h=comprasMap.get(id(i.pedido_id)),ms=entradas.get(key)??[],q=n(i.quantidade),r=n(i.quantidade_recebida),c=n(i.quantidade_cancelada);
  if(!pr||h?.situacao!=='recebido')continue;
  // Uma linha por produto/pedido. Somente pedidos completamente recebidos, sem cancelamento, conversão ou devolução ambígua.
  if(items.length!==1||!['1','2'].includes(id(h.empresa_id))||!id(h.fornecedor_id)||!pr.unidade||pr.unidade!==i.unidade||q===null||q<=0||r===null||c!==0||!proximos(q,r)||!ms.length||h.saldo_encerrado_em!==null){contar(k);continue;}
  let total=0,ultima=null,valido=true;
  for(const m of ms){
   const rec=recMap.get(id(m.recebimento_id)),v=n(m.quantidade);
   if(!rec||id(rec.pedido_id)!==id(h.id)||rec.devolvido_em!==null||!dentro(rec.data_recebimento)||m.unidade!==pr.unidade||v===null||v<=0){valido=false;break;}
   total+=v;ultima=ultima===null||rec.data_recebimento>ultima?rec.data_recebimento:ultima;
  }
  if(!valido||!proximos(total,q)||!dentro(h.data_pedido)||ultima<h.data_pedido){contar(k);continue;}
  const envio=dia(h.enviado_em);
  // Não usa data de lançamento do movimento como data física. Ciclo total separado de prazo após envio.
  if(dias(h.data_pedido,ultima)<=pol.maxLead)registrar(k,{rota:chave('ciclo_compra',h.empresa_id,h.fornecedor_id),tipo:'ciclo_compra',empresa:id(h.empresa_id),fornecedor:id(h.fornecedor_id),referencia:id(h.id),dias:Math.max(1,dias(h.data_pedido,ultima)),fim:ultima});
  if(envio&&envio>=h.data_pedido&&envio<=ultima&&dias(envio,ultima)<=pol.maxLead)registrar(k,{rota:chave('apos_envio',h.empresa_id,h.fornecedor_id),tipo:'apos_envio',empresa:id(h.empresa_id),fornecedor:id(h.fornecedor_id),referencia:id(h.id),dias:Math.max(1,dias(envio,ultima)),fim:ultima});
 }
 if(opOk)for(const o of ordens){const k=id(o.produto_id),pr=p.get(k),a=dia(o.criado_em),b=dia(o.concluida_em),q=n(o.quantidade),r=n(o.produzido),ref=n(o.refugo);
  if(o.situacao!=='concluida'||o.encerrada_manual!==false||o.cancelada_em!==null||!pr?.unidade||o.unidade!==pr.unidade||q===null||q<=0||r===null||r<q||ref===null||ref<0||!dentro(a)||!dentro(b)||b<a||dias(a,b)>pol.maxLead)continue;
  registrar(k,{rota:chave('ciclo_producao'),tipo:'ciclo_producao',empresa:null,fornecedor:null,referencia:id(o.id),dias:Math.max(1,dias(a,b)),fim:b});
 }
 const linhas=[];
 if(prodOk)for(const pr of produtos.filter(x=>x.situacao==='ativo'&&x.controla_estoque===true)){
  const k=id(pr.id),ev=(consumo.get(k)??[]).sort((a,b)=>a.dia.localeCompare(b.dia)),primeiro=ev[0]?.dia??null,ultimo=ev.at(-1)?.dia??null;
  const series=primeiro?Array.from({length:dias(primeiro,hoje)},()=>0):[];
  for(const e of ev)series[dias(primeiro,e.dia)]+=e.q;
  const semanas=new Set(ev.map(e=>Math.floor(dias(inicio,e.dia)/7))).size;
  const demandaOk=movOk&&!invalidos.has(k)&&!!pr.unidade&&series.length>=pol.minDiasHistorico&&ev.length>=pol.minEventos&&semanas>=pol.minSemanas&&ultimo>=corte;
  const rotas=[...grupos(amostras.get(k)??[],x=>x.rota).values()].map(a=>({tipo:a[0].tipo,empresa:a[0].empresa,fornecedor:a[0].fornecedor,amostras:a.length,p50:a.length>=pol.minCiclos?[...a.map(x=>x.dias)].sort((x,y)=>x-y)[Math.ceil(a.length/2)-1]:null,p90:a.length>=pol.minCiclos?q90(a.map(x=>x.dias)):null,evidencias:a.map(x=>({referencia:x.referencia,dias:x.dias,fim:x.fim})),rota:a[0].rota}));
  // Para ponto de reposição usa ciclo total desde cadastro, não apenas transporte. Rotas múltiplas não são misturadas.
  const totais=rotas.filter(x=>x.tipo!=='apos_envio');
  const rota=totais.length===1&&totais[0].p90!==null?totais[0]:null,lead=rota?.p90??null;
  let proposta=null,validacao=null;
  const motivos=[];
  if(!movOk)motivos.push('Fonte de movimentos incompleta');
  if(invalidos.has(k))motivos.push('Consumo com unidade, data ou quantidade inválida');
  if(!demandaOk)motivos.push('Consumo físico insuficiente ou intermitente; não interpretar ajustes/inventário como consumo');
  if(!comprasOk)motivos.push('Histórico de compras/recebimentos incompleto');
  if(!opOk)motivos.push('Histórico de ordens incompleto');
  if(!rota)motivos.push(totais.length>1?'Rotas/CNPJs/fornecedores distintos; selecionar rota sem misturar amostras':'Menos de cinco ciclos completos conciliados');
  if(demandaOk&&lead!==null&&comprasOk&&opOk){
   const janela=somasMoveis(series,lead),forte=somasMoveis(series,lead+pol.revisaoDias);
   if(janela.length>=20&&forte.length>=20){
    const taxa=media(series),seg=arred(Math.max(0,q90(janela)-taxa*lead),pr.unidade),ponto=arred(taxa*lead+seg,pr.unidade),maximo=arred(Math.max(ponto,q90(forte),ponto+taxa*pol.revisaoDias),pr.unidade);
    // Retrospectiva sem utilizar os últimos 28 dias para treinar o limiar ou o lead.
    const treino=series.slice(0,-pol.holdout),teste=series.slice(-pol.holdout),trainLead=(amostras.get(k)??[]).filter(x=>x.rota===rota.rota&&x.fim<corte);
    const l=trainLead.length>=pol.minCiclos?q90(trainLead.map(x=>x.dias)):null;
    if(l&&treino.length-l+1>=20&&teste.length-l+1>=4){
     const lim=arred(Math.max(q90(somasMoveis(treino,l)),media(treino)*l),pr.unidade),ws=somasMoveis(teste,l);
     validacao={janelas:ws.length,cobertas:ws.filter(x=>x<=lim+1e-8).length,taxa:ws.filter(x=>x<=lim+1e-8).length/ws.length,leadTreino:l,limiar:lim};
    }
    // PCP interpreta estoque mínimo como segurança, e ponto separadamente.
    proposta={estoque_minimo:seg,estoque_seguranca:seg,ponto_reposicao:ponto,estoque_maximo:maximo,lead_time_dias:lead,frequencia_revisao_dias:pol.revisaoDias,lote_referencia:arred(maximo-ponto,pr.unidade),mediaDiaria:Math.round(taxa*10000)/10000,escopo:'simulação global; não é parâmetro por CNPJ',status:validacao&&validacao.taxa>=.8?'candidato_validacao_humana':'candidato_sem_validacao_suficiente',executavel:false};
   }
  }
  if(proposta&&!validacao)motivos.push('Retrospectiva insuficiente, não liberar');
  if(validacao&&validacao.taxa<.8)motivos.push('Retrospectiva abaixo de 80%, revisar método/variabilidade');
  motivos.push('Consumo e estoque globais; validar integridade física, ficha, unidade, alocação e estoque mínimo zero com PCP.');
  linhas.push({produto:k,codigo:pr.codigo??null,descricao:pr.descricao??null,unidade:pr.unidade??null,tipo:pr.tipo,atuais:{minimo:n(pr.estoque_minimo),maximo:n(pr.estoque_maximo),lead:n(pr.lead_time_dias)},historico:{eventos:ev.length,semanas,dias:series.length,quantidade:ev.reduce((s,x)=>s+x.q,0),primeiro,ultimo,utilizavel:demandaOk},rotas,leadCandidato:lead,comprasDescartadas:motivosCompra.get(k)??0,proposta,validacao,estado:proposta?'parametros_candidatos':lead!==null?'lead_candidato':'revisar_dados',motivos,executavel:false});
 }
 const ordem={parametros_candidatos:0,lead_candidato:1,revisar_dados:2};linhas.sort((a,b)=>ordem[a.estado]-ordem[b.estado]||b.historico.eventos-a.historico.eventos||a.produto.localeCompare(b.produto));
 return {executavel:false,versao:pol.versao,inicio,hoje,politica:pol,indicadores:{produtos:linhas.length,comConsumo:linhas.filter(x=>x.historico.eventos>0).length,demandaUtilizavel:linhas.filter(x=>x.historico.utilizavel).length,leadCandidatos:linhas.filter(x=>x.leadCandidato!==null).length,parametrosCandidatos:linhas.filter(x=>x.proposta).length,retrospectivaSuficiente:linhas.filter(x=>x.proposta?.status==='candidato_validacao_humana').length},linhas,nota:'Sugestões, não gravações. P90 empírico, revisão em 7 dias e critérios de amostra são política experimental. A retrospectiva usa janelas sobrepostas, não comprova nível de serviço. Consumo registrado não é demanda integral.'};
}
