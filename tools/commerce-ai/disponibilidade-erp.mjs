// Origem de observação isolada. GET apenas: tabelas específicas e uma função ERP STABLE de consulta,
// inspecionada no banco. Nenhum RPC genérico, credencial persistida ou escrita.
import {diagnosticarVinculos,prepararRecadosObservados} from './kits-diagnostico.mjs';
import {validarToken} from './leitura.mjs';
import {ESCOPO_NOX} from './central-real.mjs';
const projeto='https://qijeqdfhwwruhoruvvgb.supabase.co';
const fontes=Object.freeze({
 canais:{t:'canais_venda',c:'id,nome,plataforma,empresa_id,situacao',o:'id'},
 anuncios:{t:'anuncios',c:'id,canal_id,anuncio_id,variacao_id,sku,titulo,produto_id,quantidade,situacao,revisado_em,atualizado_em',o:'id'},
 estrutura:{t:'produto_estrutura',c:'id,produto_id,componente_id,quantidade,opcional,ativo,compra_obrigatoria,atualizado_em',o:'id'},
 produtos:{t:'produtos',c:'id,codigo,descricao,tipo,unidade,situacao,controla_estoque,lead_time_dias,revisado_em,atualizado_em',o:'id'},
 falta:{t:'almox_sem_estoque',c:'id,produto_id,marcado_em,liberado_em',o:'id'},
 compras:{t:'pedidos_compra',c:'id,empresa_id,situacao,data_entrega_prevista,atualizado_em',o:'id'},
 itensCompra:{t:'pedidos_compra_itens',c:'id,pedido_id,produto_id,unidade,quantidade,quantidade_recebida,quantidade_cancelada,data_entrega_prevista',o:'id'},
 producao:{t:'producao_ordens',c:'id,produto_id,quantidade,unidade,prazo,situacao,produzido,refugo,encerrada_manual,atualizado_em',o:'id'}
});
const id=x=>String(x??'');
const ident=x=>/^\d{1,18}$/.test(id(x));
const inFiltro=xs=>'in.('+xs.join(',')+')';
const unica=(r,k)=>new Set(r.map(x=>id(x[k]))).size===r.length;
const numero=x=>x===null||x===undefined||x===''||!Number.isFinite(Number(x))?null:Number(x);
const corte=(x,n)=>Array.from({length:Math.ceil(x.length/n)},(_,i)=>x.slice(i*n,(i+1)*n));
export async function consultarDisponibilidadeERP({token,chavePublica,produto=null,agora=Date.now(),fetchFn=fetch,sinal,tamanho=500,maxPaginas=24}={}){
 validarToken(token,agora);
 if(!/^sb_publishable_[A-Za-z0-9_-]+$/.test(chavePublica??'')||produto!==null&&!ident(produto)||!Number.isInteger(tamanho)||tamanho<1||tamanho>500||!Number.isInteger(maxPaginas)||maxPaginas<1||maxPaginas>24)throw Error('Configuração inválida.');
 const rel={ok:false,executavel:false,consultadoEm:new Date(agora).toISOString(),fontes:{},contas:[],indicadores:null,produtos:[],detalhe:null};
 let chamadas=0;
 async function obter(u){if(sinal?.aborted)throw Error('Consulta cancelada.');if(++chamadas>160)throw Error('Limite de solicitações atingido.');
  const r=await fetchFn(u.toString(),{method:'GET',headers:{apikey:chavePublica,Authorization:'Bearer '+token,Accept:'application/json'},cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:sinal});
  if(!r.ok)throw Error('HTTP '+r.status);const j=await r.json();if(!Array.isArray(j))throw Error('Formato inválido.');return j;
 }
 async function ler(nome,filtros={}){
  const f=fontes[nome],a=[];
  try{
   for(let p=0;p<maxPaginas;p++){const u=new URL(projeto+'/rest/v1/'+f.t);u.searchParams.set('select',f.c);u.searchParams.set('order',f.o);u.searchParams.set('limit',tamanho);u.searchParams.set('offset',a.length);
    for(const [k,v] of Object.entries(filtros))u.searchParams.set(k,v);
    const rows=await obter(u);if(rows.length>tamanho)throw Error('Página inválida.');a.push(...rows);
    if(rows.length<tamanho){if(!unica(a,'id'))throw Error('Duplicatas.');return {ok:true,rows:a};}
   }
  }catch(e){if(sinal?.aborted)throw e;}
  return {ok:false,rows:[]};
 }
 async function fonte(nome,filtros){const r=await ler(nome,filtros);rel.fontes[nome]={situacao:r.ok?(r.rows.length?'lida':'vazia'):'indisponivel_ou_incompleta',linhas:r.rows.length};return r;}
 async function lote(nome,campo,ids,outros={}){
  const rows=[];let ok=true;
  for(const l of corte(ids,100)){const r=await ler(nome,{...outros,[campo]:inFiltro(l)});if(!r.ok||r.rows.some(x=>!l.includes(id(x[campo])))){ok=false;break;}rows.push(...r.rows);}
  if(!unica(rows,'id'))ok=false;
  rel.fontes[nome]={situacao:ok?(rows.length?'lida':'vazia'):'indisponivel_ou_incompleta',linhas:ok?rows.length:0};return {ok,rows:ok?rows:[]};
 }
 const c=await fonte('canais',{id:inFiltro(ESCOPO_NOX.map(e=>e.canal))});
 if(!c.ok||c.rows.length!==3||!ESCOPO_NOX.every(e=>c.rows.some(x=>id(x.id)===e.canal&&id(x.empresa_id)===e.empresa&&x.plataforma===e.plataforma)))return {...rel,motivo:'Escopo das três contas não confirmado.'};
 rel.contas=c.rows;
 const a=await fonte('anuncios',{canal_id:inFiltro(ESCOPO_NOX.map(e=>e.canal)),situacao:'eq.ativo'});
 const e=await fonte('estrutura',{ativo:'eq.true'});
 if(!a.ok||!e.ok||a.rows.some(x=>!ESCOPO_NOX.some(y=>y.canal===id(x.canal_id))||x.situacao!=='ativo')||e.rows.some(x=>x.ativo!==true||!ident(x.produto_id)||!ident(x.componente_id)))return {...rel,motivo:'Cadastro ou estrutura incompleta/fora de escopo.'};
 const roots=new Set(e.rows.map(x=>id(x.produto_id))),ids=[...new Set([...a.rows.map(x=>id(x.produto_id)),...e.rows.flatMap(x=>[id(x.produto_id),id(x.componente_id)])].filter(ident))];
 if(ids.length>4000)return {...rel,motivo:'Limite do catálogo excedido; não interpretar ausências.'};
 const ps=await lote('produtos','id',ids);
 if(!ps.ok)return {...rel,motivo:'Cadastro de produtos indisponível.'};
 const mapa=new Map(ps.rows.map(x=>[id(x.id),x])),vinc=[...new Set(a.rows.filter(x=>ident(x.produto_id)).map(x=>id(x.produto_id)))];
 const porRaiz=new Map();for(const x of e.rows){const k=id(x.produto_id),l=porRaiz.get(k)??[];l.push(x);porRaiz.set(k,l);}
 const adsPorRaiz=new Map();for(const x of a.rows){const k=id(x.produto_id),l=adsPorRaiz.get(k)??[];l.push(x);adsPorRaiz.set(k,l);}
 rel.indicadores={linhasAtivas:a.rows.length,semVinculo:a.rows.filter(x=>!ident(x.produto_id)).length,comEstrutura:a.rows.filter(x=>roots.has(id(x.produto_id))).length,semEstrutura:a.rows.filter(x=>ident(x.produto_id)&&!roots.has(id(x.produto_id))).length,produtosComEstrutura:roots.size,relacoes:e.rows.length,produtosAnunciados:vinc.length,produtosNaoVisiveis:ids.filter(x=>!mapa.has(x)).length};
 rel.produtos=[...new Set([...roots,...vinc])].map(k=>({id:k,codigo:mapa.get(k)?.codigo??null,descricao:mapa.get(k)?.descricao??null,tipo:mapa.get(k)?.tipo??null,componentes:(porRaiz.get(k)??[]).length,anuncios:(adsPorRaiz.get(k)??[]).length})).sort((a,b)=>b.componentes-a.componentes||b.anuncios-a.anuncios);
 rel.revisaoKits=diagnosticarVinculos({anuncios:a.rows,produtos:ps.rows,estrutura:e.rows,contas:c.rows});
 rel.ok=true;rel.bloqueios=['Estrutura ativa não comprova composição integral/revisada do kit.','Saldo ERP tem escopo global por produto, sem propriedade por CNPJ ou alocação entre kits.','Reservas ERP não comprovam reserva recursiva de componentes nem capacidade de montagem.','Não liberar prazo, pausa ou estoque com dados incompletos.'];
 if(produto===null)return {...rel,chamadasGET:chamadas};
 const raiz=id(produto);
 if(!roots.has(raiz)&&!vinc.includes(raiz))return {...rel,detalhe:{motivo:'Produto fora do catálogo/estrutura consultada.'},chamadasGET:chamadas};
 // Descendentes, detecta ciclos e preserva opcionais sem assumir inclusão.
 const visitados=new Set(),pilha=new Set(),arestas=[];let completo=true;
 function dfs(k,p){if(p>10||pilha.has(k)||visitados.size>=250){completo=false;return;}if(visitados.has(k))return;visitados.add(k);pilha.add(k);if(!mapa.has(k))completo=false;for(const x of porRaiz.get(k)??[]){arestas.push(x);dfs(id(x.componente_id),p+1);}pilha.delete(k);}
 dfs(raiz,0);
 const alvos=[...visitados],saldos=[];let saldoOk=completo;
 if(completo){
  try{
   for(const l of corte(alvos,100)){
    // GET PostgREST de função STABLE já existente; argumento obrigatório e não vazio.
    const u=new URL(projeto+'/rest/v1/rpc/estoque_disponivel');u.searchParams.set('p_produtos','{'+l.join(',')+'}');u.searchParams.set('select','produto_id,fisico,reservado,disponivel,pedidos');u.searchParams.set('limit',l.length);
    const rows=await obter(u);if(rows.length>l.length||!unica(rows,'produto_id')||rows.some(x=>!l.includes(id(x.produto_id))||['fisico','reservado','disponivel','pedidos'].some(k=>numero(x[k])===null)))throw Error('Saldo fora do escopo.');
    saldos.push(...rows);
   }
  }catch(err){if(sinal?.aborted)throw err;saldoOk=false;saldos.length=0;}
 }
 rel.fontes.saldos={situacao:saldoOk?(saldos.length?'lida':'vazia'):'indisponivel_ou_incompleta',linhas:saldos.length};
 const falta=completo?await lote('falta','produto_id',alvos,{liberado_em:'is.null'}):{ok:false,rows:[]};
 if(falta.rows.some(x=>x.liberado_em!==null)){falta.ok=false;falta.rows=[];rel.fontes.falta={situacao:'indisponivel_ou_incompleta',linhas:0};}
 const prod=completo?await lote('producao','produto_id',alvos):{ok:false,rows:[]};
 const pc=await fonte('compras',{empresa_id:'in.(1,2)',situacao:'in.(aprovado,enviado)'});
 const comprasOk=pc.ok&&pc.rows.every(x=>['1','2'].includes(id(x.empresa_id))&&['aprovado','enviado'].includes(x.situacao));
 if(!comprasOk)rel.fontes.compras={situacao:'indisponivel_ou_incompleta',linhas:0};
 const heads=new Map((comprasOk?pc.rows:[]).map(x=>[id(x.id),x]));
 // Dupla filtragem: somente itens da estrutura e cabeçalhos de compra identificados no escopo.
 let itens={ok:comprasOk,rows:[]};
 if(completo&&comprasOk&&heads.size){if(heads.size>100)itens={ok:false,rows:[]};else itens=await lote('itensCompra','produto_id',alvos,{pedido_id:inFiltro([...heads.keys()])});}
 if(itens.rows.some(x=>!heads.has(id(x.pedido_id))))itens={ok:false,rows:[]};
 if(!itens.ok)rel.fontes.itensCompra={situacao:'indisponivel_ou_incompleta',linhas:0};
 const saldoMap=new Map(saldos.map(x=>[id(x.produto_id),x]));
 const impacto=[];
 // Impacto inclui outros kits/raízes que usam qualquer componente do conjunto, não promete saldo a cada anúncio.
 const inverso=new Map();for(const x of e.rows){const k=id(x.componente_id),l=inverso.get(k)??[];l.push(id(x.produto_id));inverso.set(k,l);}
 const ascend=new Set(alvos),fila=[...alvos];while(fila.length){const k=fila.shift();for(const v of inverso.get(k)??[])if(!ascend.has(v)){ascend.add(v);fila.push(v);}}
 for(const k of ascend)for(const x of adsPorRaiz.get(k)??[])impacto.push({empresa:ESCOPO_NOX.find(y=>y.canal===id(x.canal_id)).empresa,canal:id(x.canal_id),anuncio:x.anuncio_id,variacao:x.variacao_id??'',produto:k});
 rel.detalhe={raiz,completo,arestas,impactos:impacto,componentes:alvos.map(k=>{
  const p=mapa.get(k),s=saldoMap.get(k);
  const candidatas=(itens.ok?itens.rows:[]).filter(i=>id(i.produto_id)===k).map(i=>{const h=heads.get(id(i.pedido_id));return {empresa:id(h.empresa_id),pedido:id(h.id),situacao:h.situacao,data:i.data_entrega_prevista??h.data_entrega_prevista??null,quantidade:numero(i.quantidade),recebida:numero(i.quantidade_recebida),cancelada:numero(i.quantidade_cancelada),unidade:i.unidade};});
  return {id:k,codigo:p?.codigo??null,descricao:p?.descricao??null,unidade:p?.unidade??null,leadTimeReferencia:p?.lead_time_dias??null,saldoERP:s?{fisico:numero(s.fisico),reservado:numero(s.reservado),disponivel:numero(s.disponivel),pedidos:numero(s.pedidos)}:null,marcadoSemEstoque:falta.ok?falta.rows.some(x=>id(x.produto_id)===k&&x.liberado_em===null):null,compras:candidatas,producao:(prod.ok?prod.rows:[]).filter(x=>id(x.produto_id)===k).map(x=>({id:id(x.id),situacao:x.situacao,prazo:x.prazo,quantidade:x.quantidade,produzido:x.produzido,encerrada:x.encerrada_manual})),pendencia:s&&numero(s.disponivel)<=0?'Confirmar reposição com PCP/Compras (saldo global ERP não positivo).':!s?'Confirmar saldo físico e reservas; ausência não equivale a zero.':null};
 }),executavel:false,motivo:'Dados reais observados, sem validar disponibilidade por CNPJ ou autorizar prazo.'};
 rel.detalhe.recadosObservados=prepararRecadosObservados(rel.detalhe);
 return {...rel,chamadasGET:chamadas};
}
