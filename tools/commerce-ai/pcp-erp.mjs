// GET exclusivamente, sessão existente, sem persistência e sem campos pessoais.
import {validarToken} from './leitura.mjs';
import {diaOperacional} from './operacao.mjs';
import {ESCOPO_NOX} from './central-real.mjs';
import {diagnosticarPCP,diaMais} from './pcp.mjs';
const base='https://qijeqdfhwwruhoruvvgb.supabase.co/rest/v1/';
const fontes={
 canais:['canais_venda','id,empresa_id,plataforma'],
 produtos:['produtos','id,codigo,descricao,tipo,unidade,situacao,controla_estoque,lead_time_dias,estoque_minimo'],
 estrutura:['produto_estrutura','id,produto_id,componente_id,quantidade,opcional,ativo'],
 pedidos:['pedidos_venda','id,empresa_id,canal_id,situacao,data_pedido,logistica'],
 itens:['pedidos_venda_itens','id,pedido_id,produto_id,quantidade'],
 movimentos:['estoque_movimentos','id,produto_id,tipo,data,quantidade,unidade'],
 compras:['pedidos_compra','id,empresa_id,situacao,data_entrega_prevista,saldo_encerrado_em'],
 itensCompra:['pedidos_compra_itens','id,pedido_id,produto_id,unidade,quantidade,quantidade_recebida,quantidade_cancelada,data_entrega_prevista'],
 ordens:['producao_ordens','id,produto_id,quantidade,unidade,prazo,situacao,produzido,encerrada_manual'],
 anuncios:['anuncios','id,canal_id,anuncio_id,variacao_id,produto_id,situacao']
};
const id=x=>String(x??'');
const ident=x=>/^[1-9]\d{0,17}$/.test(id(x));
const filtro=xs=>'in.('+xs.join(',')+')';
const lotes=(xs,n=100)=>Array.from({length:Math.ceil(xs.length/n)},(_,i)=>xs.slice(i*n,(i+1)*n));
const unicos=(xs,k)=>xs.every(x=>ident(x[k]))&&new Set(xs.map(x=>id(x[k]))).size===xs.length;
export async function consultarPCPERP({token,chavePublica,agora=Date.now(),fetchFn=fetch,sinal,tamanho=500,maxPaginas=24}={}){
 validarToken(token,agora);if(!/^sb_publishable_[A-Za-z0-9_-]+$/.test(chavePublica??'')||!Number.isInteger(tamanho)||tamanho<1||tamanho>500||!Number.isInteger(maxPaginas)||maxPaginas<1||maxPaginas>24)throw Error('Configuração inválida.');
 const hoje=diaOperacional(agora),inicio=diaMais(hoje,-56),est={},dados={};let chamadas=0;
 async function get(u){if(sinal?.aborted)throw Error('Cancelado');if(++chamadas>160)throw Error('Limite de consultas');const r=await fetchFn(u.toString(),{method:'GET',headers:{apikey:chavePublica,Authorization:'Bearer '+token,Accept:'application/json'},cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:sinal});if(!r.ok)throw Error('HTTP '+r.status);const j=await r.json();if(!Array.isArray(j))throw Error('Resposta inválida');return j;}
 async function ler(k,params){
  const [t,c]=fontes[k],xs=[];
  for(let i=0;i<maxPaginas;i++){const u=new URL(base+t);u.searchParams.set('select',c);u.searchParams.set('order','id');u.searchParams.set('limit',tamanho);u.searchParams.set('offset',xs.length);for(const [key,v] of Object.entries(params))u.searchParams.set(key,v);
   const p=await get(u);if(p.length>tamanho)throw Error('Página excedida');xs.push(...p);if(p.length<tamanho){if(!unicos(xs,'id'))throw Error('Duplicatas');return xs;}
  }throw Error('Paginação não concluída');
 }
 function salvar(k,xs){dados[k]=xs;est[k]=xs.length?'lida':'vazia';return xs;}
 function indisponivel(k){dados[k]=[];est[k]='indisponivel_ou_incompleta';return [];}
 async function fonte(k,f,validar=()=>true){try{const xs=await ler(k,f);if(!xs.every(validar))throw Error('Escopo inválido');return salvar(k,xs);}catch(e){if(sinal?.aborted)throw e;return indisponivel(k);}}
 async function lote(k,campo,ids){try{const xs=[];for(const l of lotes(ids)){const r=await ler(k,{[campo]:filtro(l)});if(r.some(x=>!l.includes(id(x[campo]))))throw Error('Fora de escopo');xs.push(...r);}if(!unicos(xs,'id'))throw Error('Duplicatas');return salvar(k,xs);}catch(e){if(sinal?.aborted)throw e;return indisponivel(k);}}
 const c=await fonte('canais',{id:filtro(ESCOPO_NOX.map(x=>x.canal))});
 if(c.length!==3||!ESCOPO_NOX.every(e=>c.some(x=>id(x.id)===e.canal&&id(x.empresa_id)===e.empresa&&x.plataforma===e.plataforma)))return {ok:false,executavel:false,motivo:'Escopo das contas não confirmado.'};
 await fonte('produtos',{});
 await fonte('estrutura',{ativo:'eq.true'},x=>x.ativo===true&&ident(x.produto_id)&&ident(x.componente_id));
 const permitidos=['aberto','faturado','enviado','entregue'];
 const h=await fonte('pedidos',{empresa_id:'in.(1,2)',situacao:filtro(permitidos),and:'(data_pedido.gte.'+inicio+',data_pedido.lt.'+hoje+')'},x=>['1','2'].includes(id(x.empresa_id))&&permitidos.includes(x.situacao)&&x.data_pedido>=inicio&&x.data_pedido<hoje&&(!ESCOPO_NOX.some(e=>e.canal===id(x.canal_id))||ESCOPO_NOX.some(e=>e.canal===id(x.canal_id)&&e.empresa===id(x.empresa_id))));
 if(est.pedidos==='indisponivel_ou_incompleta')indisponivel('itens');else await lote('itens','pedido_id',h.map(x=>id(x.id)));
 const m=await fonte('movimentos',{tipo:'eq.consumo',and:'(data.gte.'+inicio+'T00:00:00-03:00,data.lt.'+hoje+'T00:00:00-03:00)'},x=>x.tipo==='consumo'&&ident(x.produto_id)&&Number.isFinite(Date.parse(x.data))&&diaOperacional(Date.parse(x.data))>=inicio&&diaOperacional(Date.parse(x.data))<hoje);
 dados.movimentos=m.map(x=>({...x,dia:diaOperacional(Date.parse(x.data))}));
 const pc=await fonte('compras',{empresa_id:'in.(1,2)',situacao:'in.(aprovado,enviado)',saldo_encerrado_em:'is.null'},x=>['1','2'].includes(id(x.empresa_id))&&['aprovado','enviado'].includes(x.situacao)&&x.saldo_encerrado_em===null);
 if(est.compras==='indisponivel_ou_incompleta')indisponivel('itensCompra');else await lote('itensCompra','pedido_id',pc.map(x=>id(x.id)));
 await fonte('ordens',{},x=>ident(x.produto_id));
 await fonte('anuncios',{canal_id:'in.(1,2,3)',situacao:'eq.ativo'},x=>['1','2','3'].includes(id(x.canal_id))&&x.situacao==='ativo');
 const alvos=[...new Set([...dados.estrutura.flatMap(x=>[x.produto_id,x.componente_id]),...dados.itens.map(x=>x.produto_id),...dados.movimentos.map(x=>x.produto_id),...dados.itensCompra.map(x=>x.produto_id),...dados.ordens.map(x=>x.produto_id),...dados.produtos.filter(x=>Number(x.estoque_minimo)>0||Number(x.lead_time_dias)>0).map(x=>x.id)].filter(ident).map(id))];
 try{if(alvos.length>2500)throw Error('Limite do catálogo');const xs=[];for(const l of lotes(alvos)){const u=new URL(base+'rpc/estoque_disponivel');u.searchParams.set('p_produtos','{'+l.join(',')+'}');u.searchParams.set('select','produto_id,fisico,reservado,disponivel,pedidos');u.searchParams.set('limit',l.length);const a=await get(u);if(a.length>l.length||a.some(x=>!l.includes(id(x.produto_id))||['fisico','reservado','disponivel','pedidos'].some(k=>x[k]===null||x[k]===''||!Number.isFinite(Number(x[k])))))throw Error('Saldo inválido');xs.push(...a);}if(!unicos(xs,'produto_id'))throw Error('Duplicatas');salvar('saldos',xs);}catch(e){if(sinal?.aborted)throw e;indisponivel('saldos');}
 return {ok:true,executavel:false,chamadasGET:chamadas,fontes:est,relatorio:diagnosticarPCP({...dados,fontes:est,agora}),limite:'Visibilidade conforme permissão da sessão. Leituras não atômicas; uma fonte vazia não prova ausência no banco.'};
}
