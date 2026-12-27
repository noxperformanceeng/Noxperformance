// PCP observador: previsão bruta de reposição, não MRP executável.
// Demanda comercial e consumo físico são sinais independentes, nunca somados.
import {diaOperacional} from './operacao.mjs';
const id=x=>String(x??'');
const n=x=>x===null||x===undefined||x===''||!Number.isFinite(Number(x))||Math.abs(Number(x))>1e12?null:Number(x);
const data=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
export const diaMais=(d,q)=>new Date(Date.parse(d+'T12:00:00Z')+q*86400000).toISOString().slice(0,10);
const arred=x=>Math.round(x*10000)/10000;
const soma=(m,k,v)=>m.set(k,(m.get(k)??0)+v);
const estados=new Set(['aberto','enviado','faturado','entregue']);
export function diagnosticarPCP({produtos=[],estrutura=[],pedidos=[],itens=[],saldos=[],movimentos=[],compras=[],itensCompra=[],ordens=[],anuncios=[],fontes={},agora=Date.now(),horizonte=30}={}){
 const hoje=diaOperacional(agora),inicio=diaMais(hoje,-56),recente=diaMais(hoje,-28);
 const completo=k=>fontes[k]==='lida'||fontes[k]==='vazia';
 const p=new Map(produtos.map(x=>[id(x.id),x])),edges=new Map(),inverso=new Map();
 const pendencias=[],falha=(codigo,detalhe)=>pendencias.push({codigo,detalhe});
 for(const e of estrutura){if(e.ativo!==true)continue;const k=id(e.produto_id),f=id(e.componente_id);(edges.get(k)??edges.set(k,[]).get(k)).push(e);(inverso.get(f)??inverso.set(f,new Set()).get(f)).add(k);}
 const raizCache=new Map();
 // Expande todas as ocorrências do mesmo insumo. Opcionais não são assumidos.
 function ficha(k){
  if(raizCache.has(k))return raizCache.get(k);
  const res=new Map();let erro=null;let passos=0;
  function dfs(x,q,pilha){
   if(++passos>10000||pilha.size>10||pilha.has(x)){erro='Ciclo ou limite da composição';return;}
   const pr=p.get(x);if(!pr||pr.situacao!=='ativo'||!pr.unidade||pr.controla_estoque!==true||!Number.isFinite(q)||q>1e12){erro='Produto, unidade ou quantidade não confirmada';return;}
   soma(res,x,q);
   const es=edges.get(x)??[],vistos=new Set(),prox=new Set(pilha).add(x);
   for(const e of es){const f=id(e.componente_id),v=n(e.quantidade);if(vistos.has(f)||v===null||v<=0||e.opcional!==false){erro='Componente duplicado, quantidade inválida ou opcional por confirmar';return;}vistos.add(f);dfs(f,q*v,prox);if(erro)return;}
  }
  dfs(k,1,new Set());const out={mapa:erro?new Map():res,erro};raizCache.set(k,out);return out;
 }
 const heads=new Map(),vistos=new Set();let integridade=true,semProduto=0,semFicha=0,linhas=0,linhasBOM=0,quantidadeInvalida=0;
 for(const h of pedidos){const k=id(h.id);if(!k||heads.has(k)||!['1','2'].includes(id(h.empresa_id))||!estados.has(h.situacao)||!data(h.data_pedido)||h.data_pedido<inicio||h.data_pedido>=hoje){integridade=false;continue;}heads.set(k,h);}
 const demanda=new Map();
 function acumular(k,h,q,tipo){const a=demanda.get(k)??{empresas:new Map(),dias:new Set(),diasRecentes:new Set(),full:0,direta:0,indireta:0,semana:new Set()};const empresa=id(h.empresa_id),b=a.empresas.get(empresa)??{empresa,janela56:0,janela28:0};b.janela56+=q;if(h.data_pedido>=recente){b.janela28+=q;a.diasRecentes.add(h.data_pedido);}a.empresas.set(empresa,b);a.dias.add(h.data_pedido);a.semana.add(Math.floor((Date.parse(h.data_pedido)-Date.parse(inicio))/604800000));if(h.logistica==='full')a.full+=q;a[tipo]+=q;demanda.set(k,a);}
 for(const i of itens){
  const k=id(i.id),h=heads.get(id(i.pedido_id)),pr=id(i.produto_id),q=n(i.quantidade);
  if(!k||vistos.has(k)||!h){integridade=false;continue;}vistos.add(k);linhas++;
  if(q===null||q<=0){quantidadeInvalida++;continue;}
  if(!pr||!p.has(pr)){semProduto++;continue;}
  const produto=p.get(pr);if(produto.situacao!=='ativo'||!produto.unidade||produto.controla_estoque!==true){semProduto++;continue;}
  // Quantidade já cadastrada na linha ERP; não multiplicar novamente pelo anúncio.
  acumular(pr,h,q,'direta');
  if(!edges.has(pr)){if(['kit','acabado','semiacabado'].includes(produto.tipo))semFicha++;continue;}
  const f=ficha(pr);if(f.erro){semFicha++;continue;}linhasBOM++;
  for(const [k,v] of f.mapa)if(k!==pr)acumular(k,h,q*v,'indireta');
 }
 if(!integridade)falha('integridade_vendas','Pedidos ou itens duplicados/fora de escopo; previsão comercial bloqueada.');
 if(semProduto||semFicha||quantidadeInvalida)falha('cobertura_vendas','Há linhas sem produto válido, composição utilizável ou quantidade válida. A demanda observada é parcial.');
 const vendasOk=integridade&&['pedidos','itens','produtos','estrutura'].every(completo);
 const saldoMap=new Map(saldos.map(x=>[id(x.produto_id),x])),consumo=new Map(),consumoRecente=new Map(),semanasConsumo=new Map(),movIds=new Set(),movInvalidos=new Set();
 for(const m of movimentos){const k=id(m.produto_id),q=n(m.quantidade);if(movIds.has(id(m.id))||m.tipo!=='consumo'||q===null||q>=0||p.get(k)?.unidade!==m.unidade||!data(m.dia)||m.dia<inicio||m.dia>=hoje){movInvalidos.add(k);continue;}movIds.add(id(m.id));soma(consumo,k,-q);if(m.dia>=recente)soma(consumoRecente,k,-q);(semanasConsumo.get(k)??semanasConsumo.set(k,new Set()).get(k)).add(Math.floor((Date.parse(m.dia)-Date.parse(inicio))/604800000));}
 const ch=new Map(compras.map(x=>[id(x.id),x])),comprasPor=new Map(),compIds=new Set();
 for(const i of itensCompra){const h=ch.get(id(i.pedido_id)),k=id(i.produto_id);if(!h||compIds.has(id(i.id)))continue;compIds.add(id(i.id));const q=n(i.quantidade),r=n(i.quantidade_recebida),c=n(i.quantidade_cancelada),dt=i.data_entrega_prevista??h.data_entrega_prevista;const restante=q!==null&&r!==null&&c!==null&&r>=0&&c>=0&&q>=r+c?q-r-c:null;
  if(restante===0)continue;const candidata=h.situacao==='enviado'&&h.saldo_encerrado_em===null&&['1','2'].includes(id(h.empresa_id))&&restante!==null&&restante>0&&i.unidade===p.get(k)?.unidade&&data(dt)&&dt>hoje;
  const o={id:id(i.id),pedido:id(h.id),empresa:id(h.empresa_id),situacao:h.situacao,data:dt??null,quantidade:restante,unidade:i.unidade,candidata,atrasada:data(dt)&&dt<hoje};(comprasPor.get(k)??comprasPor.set(k,[]).get(k)).push(o);
 }
 const opPor=new Map();for(const o of ordens){const k=id(o.produto_id);(opPor.get(k)??opPor.set(k,[]).get(k)).push({id:id(o.id),situacao:o.situacao,prazo:o.prazo??null,quantidade:n(o.quantidade),produzido:n(o.produzido),unidade:o.unidade,encerrada:o.encerrada_manual});}
 const adsPor=new Map();for(const a of anuncios){const k=id(a.produto_id);if(a.situacao==='ativo'&&k)(adsPor.get(k)??adsPor.set(k,[]).get(k)).push({canal:id(a.canal_id),anuncio:id(a.anuncio_id),variacao:id(a.variacao_id)});}
 const alvos=new Set([...demanda.keys(),...inverso.keys(),...consumo.keys(),...comprasPor.keys(),...opPor.keys(),...produtos.filter(x=>n(x.estoque_minimo)>0||n(x.lead_time_dias)>0).map(x=>id(x.id))]);
 const linhasR=[];
 for(const k of alvos){
  const pr=p.get(k);if(!pr||pr.situacao!=='ativo'||pr.controla_estoque!==true)continue;
  const s=saldoMap.get(k),saldo=completo('saldos')&&s?n(s.disponivel):null, minimo=n(pr.estoque_minimo),lead=n(pr.lead_time_dias),d=demanda.get(k);
  const empresas=[...(d?.empresas.values()??[])].map(x=>({...x,taxaDia:arred(Math.max(x.janela56/56,x.janela28/28))}));
  // Somar demanda entre CNPJs uma vez apenas contra o saldo global, não replicar saldo por empresa.
  const total56=empresas.reduce((a,b)=>a+b.janela56,0),total28=empresas.reduce((a,b)=>a+b.janela28,0);
  const taxa=vendasOk&&d&&d.semana.size>=2?Math.max(total56/56,total28/28):null;
  const taxaConsumo=completo('movimentos')&&!movInvalidos.has(k)&&(semanasConsumo.get(k)?.size??0)>=2?Math.max(consumo.get(k)/56,(consumoRecente.get(k)??0)/28):null;
  const diasConsumo=taxaConsumo>0&&saldo!==null?Math.max(0,Math.floor(saldo/taxaConsumo)):null;
  const dias=taxa>0&&saldo!==null?Math.max(0,Math.floor(saldo/taxa)):null;
  const minimoValido=minimo!==null&&minimo>0,leadValido=lead!==null&&Number.isSafeInteger(lead)&&lead>0&&lead<=365;
  const ponto=taxa>0&&minimoValido&&leadValido?minimo+taxa*lead:null;
  const cs=completo('compras')&&completo('itensCompra')?(comprasPor.get(k)??[]):[];
  // Cenário hipotético com compras enviadas elegíveis: não trata ETA como recebimento.
  let faltaComCompras=null;
  if(taxa>0&&saldo!==null&&completo('compras')&&completo('itensCompra')){
   let b=saldo;for(let i=0;i<=horizonte;i++){if(i>0){b-=taxa;}if(b<taxa){faltaComCompras=diaMais(hoje,i);break;}for(const c of cs)if(c.candidata&&c.data===diaMais(hoje,i))b+=c.quantidade;}
  }
  const motivos=[];if(saldo===null)motivos.push('Saldo não observado');if(!pr.unidade)motivos.push('Unidade ausente');if(!vendasOk||taxa===null)motivos.push('Histórico comercial insuficiente ou intermitente');if(!minimoValido)motivos.push('Estoque mínimo não definido');if(!leadValido)motivos.push('Lead time não definido');if(semProduto||semFicha||quantidadeInvalida)motivos.push('Cobertura parcial das vendas/composições');motivos.push('Saldo global; validar pool, composição integral, reservas e capacidade');
  let prioridade='revisar_dados';if(saldo!==null&&saldo<=0)prioridade='saldo_nao_positivo';else if(saldo!==null&&minimoValido&&saldo<=minimo)prioridade='abaixo_minimo';else if(saldo!==null&&ponto!==null&&saldo<=ponto||dias!==null&&leadValido&&dias<=lead)prioridade='repor_preventivamente';else if(dias!==null&&dias<=horizonte||diasConsumo!==null&&diasConsumo<=horizonte)prioridade='risco_no_horizonte';else if(dias!==null)prioridade='monitorar';
  const pais=new Set([k]),fila=[k];while(fila.length){for(const pai of inverso.get(fila.shift())??[])if(!pais.has(pai)){pais.add(pai);fila.push(pai);}}
  const impactos=[...pais].flatMap(v=>adsPor.get(v)??[]);
  linhasR.push({produto:k,codigo:pr.codigo??null,descricao:pr.descricao??null,unidade:pr.unidade??null,tipo:pr.tipo,prioridade,saldoGlobal:saldo,fisicoGlobal:saldo!==null?n(s.fisico):null,reservadoGlobal:saldo!==null?n(s.reservado):null,estoqueMinimo:minimoValido?minimo:null,leadTimeDias:leadValido?lead:null,taxaDia:taxa===null?null:arred(taxa),janela56:total56,janela28:total28,empresas,fullIncluido:d?.full??0,demandaDireta:d?.direta??0,demandaIndireta:d?.indireta??0,consumoRegistrado56:completo('movimentos')&&!movInvalidos.has(k)?consumo.get(k)??0:null,taxaConsumoDia:taxaConsumo===null?null:arred(taxaConsumo),diasCoberturaConsumo:diasConsumo,diasCobertura:dias,dataRisco:dias===null||dias>365?null:diaMais(hoje,dias),dataRiscoComComprasHipoteticas:faltaComCompras,pontoReposicao:ponto===null?null:arred(ponto),compras:cs,ordens:completo('ordens')?opPor.get(k)??[]:null,impactos,motivos,executavel:false,recado:prioridade==='monitorar'?null:{area:'PCP / Compras / Almoxarifado — confirmar responsável',texto:'Revisar '+(pr.codigo??k)+' · '+prioridade+'; confirmar saldo, demanda, reposição e capacidade.',para_id:null,executavel:false}});
 }
 const ordem=['saldo_nao_positivo','abaixo_minimo','repor_preventivamente','risco_no_horizonte','revisar_dados','monitorar'];linhasR.sort((a,b)=>ordem.indexOf(a.prioridade)-ordem.indexOf(b.prioridade)||(a.diasCobertura??Infinity)-(b.diasCobertura??Infinity)||a.produto.localeCompare(b.produto));
 return {executavel:false,modo:'observador',hoje,inicio,horizonte,indicadores:{pedidos:pedidos.length,linhas,semProduto,semFicha,linhasBOM,quantidadeInvalida,produtos:linhasR.length,risco:linhasR.filter(x=>ordem.slice(0,4).includes(x.prioridade)).length},pendencias,linhas:linhasR,nota:'Cenário bruto de demanda ERP não cancelada; inclui Full como reposição futura, não consumo físico imediato. Não desconta acabados/submontagens, não prova demanda total e não autoriza compras nem produção. Datas em dias corridos; ETA hipotética sem confirmação.'};
}
