// Leitura apenas, escopo fixo e sem campos pessoais/financeiros.
import {validarToken} from './leitura.mjs';
import {diaOperacional} from './operacao.mjs';
import {diaMais} from './pcp.mjs';
import {ESCOPO_NOX} from './central-real.mjs';
import {POLITICA_PARAM,sugerirParametros} from './parametrizacao-industrial.mjs';
const base='https://qijeqdfhwwruhoruvvgb.supabase.co/rest/v1/';
const fontes={
 canais:['canais_venda','id,empresa_id,plataforma'],
 produtos:['produtos','id,codigo,descricao,tipo,unidade,situacao,controla_estoque,estoque_minimo,estoque_maximo,lead_time_dias'],
 movimentos:['estoque_movimentos','id,produto_id,tipo,data,quantidade,unidade,pedido_compra_id,recebimento_id'],
 compras:['pedidos_compra','id,empresa_id,fornecedor_id,situacao,data_pedido,enviado_em,saldo_encerrado_em'],
 itensCompra:['pedidos_compra_itens','id,pedido_id,produto_id,quantidade,quantidade_recebida,quantidade_cancelada,unidade'],
 recebimentos:['pedidos_compra_recebimentos','id,pedido_id,data_recebimento,devolvido_em'],
 ordens:['producao_ordens','id,produto_id,quantidade,unidade,situacao,produzido,refugo,encerrada_manual,cancelada_em,concluida_em,criado_em']
};
const id=x=>String(x??'');
const ident=x=>/^[1-9]\d{0,17}$/.test(id(x));
const filtro=xs=>'in.('+xs.join(',')+')';
const lotes=(xs,n=100)=>Array.from({length:Math.ceil(xs.length/n)},(_,i)=>xs.slice(i*n,(i+1)*n));
const unicos=xs=>xs.every(x=>ident(x.id))&&new Set(xs.map(x=>id(x.id))).size===xs.length;
export async function consultarParametrosERP({token,chavePublica,agora=Date.now(),fetchFn=fetch,sinal,tamanho=500,maxPaginas=24}={}){
 validarToken(token,agora);if(!/^sb_publishable_[A-Za-z0-9_-]+$/.test(chavePublica??'')||!Number.isInteger(tamanho)||tamanho<1||tamanho>500||!Number.isInteger(maxPaginas)||maxPaginas<1||maxPaginas>24)throw Error('Configuração inválida.');
 const hoje=diaOperacional(agora),inicio=diaMais(hoje,-POLITICA_PARAM.janela),est={},dados={};let chamadas=0;
 const periodo=(k,t=false)=>'('+k+'.gte.'+inicio+(t?'T00:00:00-03:00':'')+','+k+'.lt.'+hoje+(t?'T00:00:00-03:00':'')+')';
 const diaOk=(d,t=false)=>{if(typeof d!=='string'||!Number.isFinite(Date.parse(d)))return false;const x=t?diaOperacional(Date.parse(d)):d;return x>=inicio&&x<hoje;};
 async function get(u){if(sinal?.aborted)throw Error('Cancelado');if(++chamadas>160)throw Error('Limite de consultas');const r=await fetchFn(u.toString(),{method:'GET',headers:{apikey:chavePublica,Authorization:'Bearer '+token,Accept:'application/json'},cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:sinal});if(!r.ok)throw Error('HTTP '+r.status);const j=await r.json();if(!Array.isArray(j))throw Error('Resposta inválida');return j;}
 async function ler(k,f){const [t,c]=fontes[k],xs=[];
  for(let i=0;i<maxPaginas;i++){const u=new URL(base+t);u.searchParams.set('select',c);u.searchParams.set('order','id');u.searchParams.set('limit',tamanho);u.searchParams.set('offset',xs.length);for(const [key,v] of Object.entries(f))u.searchParams.set(key,v);const a=await get(u);if(a.length>tamanho)throw Error('Página excedida');xs.push(...a);if(a.length<tamanho){if(!unicos(xs))throw Error('Duplicatas');return xs;}}
  throw Error('Paginação não concluída');
 }
 function salvar(k,xs){dados[k]=xs;est[k]=xs.length?'lida':'vazia';return xs;}
 function falhar(k){dados[k]=[];est[k]='indisponivel_ou_incompleta';return [];}
 async function fonte(k,f,v=()=>true){try{const a=await ler(k,f);if(!a.every(v))throw Error('Fora de escopo');return salvar(k,a);}catch(e){if(sinal?.aborted)throw e;return falhar(k);}}
 async function lote(k,ids){try{const xs=[];for(const l of lotes(ids)){const a=await ler(k,{pedido_id:filtro(l)});if(a.some(x=>!l.includes(id(x.pedido_id))))throw Error('Fora de escopo');xs.push(...a);}if(!unicos(xs))throw Error('Duplicatas');return salvar(k,xs);}catch(e){if(sinal?.aborted)throw e;return falhar(k);}}
 const cs=await fonte('canais',{id:filtro(ESCOPO_NOX.map(x=>x.canal))});
 if(cs.length!==3||!ESCOPO_NOX.every(e=>cs.some(x=>id(x.id)===e.canal&&id(x.empresa_id)===e.empresa&&x.plataforma===e.plataforma)))return {ok:false,executavel:false,motivo:'Escopo das contas não confirmado.'};
 await fonte('produtos',{situacao:'eq.ativo',controla_estoque:'eq.true'},x=>x.situacao==='ativo'&&x.controla_estoque===true);
 await fonte('movimentos',{tipo:'in.(consumo,entrada_compra)',and:periodo('data',true)},x=>['consumo','entrada_compra'].includes(x.tipo)&&ident(x.produto_id)&&diaOk(x.data,true));
 const h=await fonte('compras',{empresa_id:'in.(1,2)',situacao:'eq.recebido',and:periodo('data_pedido')},x=>['1','2'].includes(id(x.empresa_id))&&x.situacao==='recebido'&&diaOk(x.data_pedido));
 if(est.compras==='indisponivel_ou_incompleta'){falhar('itensCompra');falhar('recebimentos');}else{await lote('itensCompra',h.map(x=>id(x.id)));await lote('recebimentos',h.map(x=>id(x.id)));}
 await fonte('ordens',{and:periodo('concluida_em',true)},x=>ident(x.produto_id)&&diaOk(x.concluida_em,true));
 return {ok:true,executavel:false,chamadasGET:chamadas,fontes:est,relatorio:sugerirParametros({...dados,fontes:est,agora}),limite:'Histórico visível à sessão, leituras não atômicas. Ausência de registros não comprova ausência de atividade.'};
}
