// Central privada de revisão em homologação. Não grava ERP nem libera precificação.
import {validarLote} from './fichas-revisao.mjs';
import {analisarValidacao} from './validacao-fichas.mjs';
import {diaOperacional} from './operacao.mjs';
export const POLITICA_CC='nox-composicao-custos-v1';
const norm=x=>String(x??'').normalize('NFC').trim().toUpperCase();
const arr=x=>Array.isArray(x)?x:[];
const txt=(x,n=500)=>typeof x==='string'&&x.trim().length>0&&x.length<=n;
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x);
const data=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const key=(...x)=>JSON.stringify(x);
const ESC=1000000n;
function micro(x){if(typeof x!=='string'||!/^\d{1,8}(?:\.\d{1,6})?$/.test(x))throw Error('Use decimal positivo com até seis casas.');const [a,b='']=x.split('.');const n=BigInt(a)*ESC+BigInt(b.padEnd(6,'0'));if(n<=0n)throw Error('Valor ou quantidade deve ser positivo.');return n;}
function centavos(n){const d=ESC*ESC/100n;const c=(n+d-1n)/d;if(c>BigInt(Number.MAX_SAFE_INTEGER))throw Error('Subtotal fora do limite.');return Number(c);}
const firma=x=>['1','2'].includes(x);
const unidade=x=>txt(x,20)&&norm(x)===x;
export function prepararComposicao(lote){
 validarLote(lote);const validacao=analisarValidacao(lote),prod=new Map(),ambiguos=new Set();
 function incluir(e){if(e?.estado!=='ativo_unico'||e.produto?.id==null||!txt(e.produto.codigo,100))return;const p=e.produto,c=norm(p.codigo),u=norm(p.unidade)||null,old=prod.get(c);if(old&&(old.id!==String(p.id)||old.unidade&&u&&old.unidade!==u))ambiguos.add(c);else if(!old||!old.unidade&&u)prod.set(c,{sku:c,id:String(p.id),descricao:p.descricao??null,unidade:u,tipo:p.tipo??null});}
 for(const f of lote.fichas){incluir(f.erp);for(const l of f.linhas){incluir(l.erp);incluir(l.erp_candidato_textual);}}
 const codigosPorId=new Map();for(const p of prod.values()){const ant=codigosPorId.get(p.id);if(ant&&ant!==p.sku){ambiguos.add(ant);ambiguos.add(p.sku);}else codigosPorId.set(p.id,p.sku);}for(const c of ambiguos)prod.delete(c);
 return {lote,validacao,prod,fichas:new Map(lote.fichas.map(f=>[f.sku,f])),vf:new Map(validacao.fichas.map(f=>[f.sku,f]))};
}
export const novaComposicao=()=>({schema:POLITICA_CC,executavel:false,eventos:[]});
function indices(s){
 if(s?.schema!==POLITICA_CC||s.executavel!==false||!Array.isArray(s.eventos)||s.eventos.length>30000)throw Error('Histórico inválido.');
 const unidades=new Map(),custos=new Map(),linhas=new Map(),extras=new Map(),ids=new Set();
 for(const e of s.eventos){if(ids.has(e.id))throw Error('Evento repetido.');ids.add(e.id);
  if(e.tipo==='unidade')unidades.set(key(e.sku,e.produtoId),e);
  if(e.tipo==='custo')custos.set(key(e.empresa,e.sku,e.produtoId),e);
  if(e.tipo==='linha')linhas.set(key(e.ficha,e.versao,e.linha),e);
  if(e.tipo==='complemento')extras.set(key(e.empresa,e.ficha,e.versao),e);
 }
 return {unidades,custos,linhas,extras,ids};
}
const unidadeDe=(p,i)=>p?.unidade??i.unidades.get(key(p?.sku,p?.id))?.unidade??null;
export function registrarComposicao(ctx,s,c,agora=Date.now()){
 const i=indices(s);if(!uuid(c?.id)||i.ids.has(c.id)||!txt(c.responsavel,100)||!txt(c.motivo,1000)||!Number.isFinite(agora)||s.eventos.length>=30000)throw Error('Evento repetido, sem responsável ou evidência.');
 const e={id:c.id,tipo:c.tipo,responsavel:c.responsavel.trim(),motivo:c.motivo.trim(),em:new Date(agora).toISOString(),executavel:false};
 if(c.tipo==='unidade'||c.tipo==='custo'){
  const p=ctx.prod.get(norm(c.sku));if(!p||p.id!==String(c.produtoId))throw Error('SKU e ID cadastral ativo único obrigatórios.');
  if(!unidade(c.unidade))throw Error('Unidade explícita obrigatória.');
  if(c.tipo==='unidade'){if(p.unidade&&p.unidade!==c.unidade)throw Error('Unidade ERP divergente: requer revisão de cadastro, não sobreposição local.');const anterior=i.unidades.get(key(p.sku,p.id));if(anterior&&anterior.unidade!==c.unidade)throw Error('Unidade local já declarada; corrigir cadastro e refazer a revisão.');Object.assign(e,{sku:p.sku,produtoId:p.id,unidade:c.unidade});}
  else {if(!firma(c.empresa)||unidadeDe(p,i)!==c.unidade||!['aquisicao','transferencia','fabricacao_referencia'].includes(c.origem)||!data(c.validoDe)||!data(c.validoAte)||c.validoAte<c.validoDe||!txt(c.fonte,500))throw Error('Custo exige empresa, unidade confirmada, origem documental e vigência.');micro(c.valor);Object.assign(e,{sku:p.sku,produtoId:p.id,empresa:c.empresa,unidade:c.unidade,origem:c.origem,valor:c.valor,validoDe:c.validoDe,validoAte:c.validoAte,fonte:c.fonte.trim()});}
 }else if(c.tipo==='linha'||c.tipo==='complemento'){
  const f=ctx.fichas.get(c.ficha);if(!f||f.versao!==c.versao)throw Error('Ficha ou versão desatualizada.');
  Object.assign(e,{ficha:f.sku,versao:f.versao});
  if(c.tipo==='linha'){
   if(!Number.isInteger(c.linha)||c.linha<0||c.linha>=f.linhas.length||!['incluir','excluir'].includes(c.decisao))throw Error('Linha e decisão obrigatórias.');
   const l=f.linhas[c.linha];Object.assign(e,{linha:c.linha,decisao:c.decisao});
   if(c.decisao==='incluir'){
    if(l.categoria==='servico'||l.escopo==='excluido_pelo_rotulo')throw Error('Serviço/exclusão histórica não pode virar material automaticamente. Revisar na Engenharia.');
    const p=ctx.prod.get(norm(c.sku));if(!p||p.id!==String(c.produtoId)||norm(f.sku)===p.sku||!unidade(c.unidade)||unidadeDe(p,i)!==c.unidade||typeof c.repeticaoJustificada!=='boolean')throw Error('Componente ativo, unidade exata e tratamento de repetição obrigatórios.');
    micro(c.quantidade);Object.assign(e,{sku:p.sku,produtoId:p.id,unidade:c.unidade,quantidade:c.quantidade,repeticaoJustificada:c.repeticaoJustificada});
   }
  }else {
   if(!firma(c.empresa)||!c.valores||Object.keys(c.valores).length!==4||!['maoObra','terceiros','perdas','outros'].every(k=>Number.isSafeInteger(c.valores[k])&&c.valores[k]>=0&&c.valores[k]<=100000000)||c.semDuplicidade!==true||!data(c.validoDe)||!data(c.validoAte)||c.validoAte<c.validoDe)throw Error('Complementos exigem valores por categoria, vigência e confirmação de não duplicidade.');
   Object.assign(e,{empresa:c.empresa,valores:{...c.valores},semDuplicidade:true,validoDe:c.validoDe,validoAte:c.validoAte});
  }
 }else throw Error('Tipo não permitido.');
 return {...s,eventos:[...s.eventos,e]};
}
export function importarComposicao(ctx,s){indices(s);let r=novaComposicao();for(const e of s.eventos){if(e.executavel!==false||!Number.isFinite(Date.parse(e.em)))throw Error('Evento importado inválido.');r=registrarComposicao(ctx,r,e,Date.parse(e.em));}return r;}
function vigente(e,hoje){return e&&e.validoDe<=hoje&&hoje<=e.validoAte;}
function ciclo(ctx,i,raiz){
 const edges=new Map();for(const e of i.linhas.values()){if(e.decisao!=='incluir'||ctx.fichas.get(e.ficha)?.versao!==e.versao)continue;const k=norm(e.ficha);(edges.get(k)??edges.set(k,[]).get(k)).push(e.sku);}
 const done=new Set(),stack=new Set();function dfs(k,prof){if(stack.has(k)||prof>10)return true;if(done.has(k))return false;stack.add(k);for(const c of edges.get(k)??[])if(dfs(c,prof+1))return true;stack.delete(k);done.add(k);return false;}return dfs(norm(raiz),0);
}
export function avaliarComposicao(ctx,s,sku,empresa,{agora=Date.now()}={}){
 if(!firma(empresa)||!Number.isFinite(agora))throw Error('Empresa ou data inválida.');
 const f=ctx.fichas.get(sku),v=ctx.vf.get(sku);if(!f||!v)throw Error('Ficha indisponível.');
 const i=indices(s),hoje=diaOperacional(agora),bloqueios=[],res=[],repetidos=new Map();let soma=0n,comPreco=0,excluidas=0;
 for(const [n,l] of f.linhas.entries()){const candidato=v.linhas[n],e=i.linhas.get(key(f.sku,f.versao,n)),p=e?.decisao==='incluir'?ctx.prod.get(e.sku):null;let estado='revisar_linha',valor=null,custo=null;
  if(e?.decisao==='excluir'){excluidas++;estado='exclusao_local_informada';}
  else if(e?.decisao==='incluir'&&p?.id===e.produtoId&&unidadeDe(p,i)===e.unidade){
   const total=repetidos.get(p.sku)??[];total.push({e,l});repetidos.set(p.sku,total);
   custo=i.custos.get(key(empresa,p.sku,p.id));estado='falta_custo_vigente';
   if(vigente(custo,hoje)&&custo.unidade===e.unidade&&!referenciaFabricadaObsoleta(ctx,s,i,custo,empresa)){const n=micro(e.quantidade)*micro(custo.valor);soma+=n;valor=centavos(n);comPreco++;estado='material_calculado_local';}
  }
  res.push({linha:n,descricao:l.descricao,origem:l.origem,categoria:l.categoria,escopo:l.escopo,candidato:{...candidato,quantidade:l.quantidade_candidata},decisao:e??null,estado,custo:estado==='material_calculado_local'?custo:null,subtotalCent:valor});
 }
 for(const [c,ls] of repetidos)if(ls.length>1&&(!ls.every(x=>x.e.repeticaoJustificada)||new Set(ls.map(x=>key(x.l.origem?.fonte,x.l.origem?.aba,x.l.origem?.linha))).size!==ls.length))bloqueios.push('Componente repetido '+c+': separar cortes/ocorrências e justificar antes de calcular total.');
 if(ciclo(ctx,i,f.sku))bloqueios.push('Ciclo ou profundidade excessiva nas composições revisadas localmente.');
 if(f.erp?.estado!=='ativo_unico'||!unidadeDe(ctx.prod.get(norm(f.sku)),i))bloqueios.push('Raiz ativa e unidade de estoque/venda não confirmadas.');
 if(!f.linhas.length||!repetidos.size)bloqueios.push('Ficha sem materiais próprios incluídos; não herdar de variante.');
 if(arr(f.pendencias).some(x=>['sku_repetido_na_fonte_principal','sem_linhas_proprias_nao_herdar','ean_divergente'].includes(x)))bloqueios.push('Divergência de raiz/variante exige Engenharia.');
 if(comPreco+excluidas!==f.linhas.length)bloqueios.push('Há linhas sem revisão ou sem custo vigente da empresa.');
 // Subtotal apenas conhecido; preço não disponível jamais entra como zero.
 const materialCent=centavos(soma),materialCompleto=bloqueios.length===0?materialCent:null;
 const extra=i.extras.get(key(empresa,f.sku,f.versao));const ultimoLinha=s.eventos.reduce((n,e,j)=>e.tipo==='linha'&&e.ficha===f.sku&&e.versao===f.versao?j:n,-1);const complementoCent=vigente(extra,hoje)&&s.eventos.indexOf(extra)>ultimoLinha?Object.values(extra.valores).reduce((a,b)=>a+b,0):null;
 if(complementoCent===null)bloqueios.push('Complementos de fabricação/perdas não conferidos na empresa.');
 return {schema:'nox-composicao-custos-analise-v1',executavel:false,estado:'candidato_local_nao_aprovado',sku,empresa,versao:f.versao,estruturaERP:arr(f.erp?.produto?.estrutura),linhas:res,materialConhecidoCent:bloqueios.some(b=>b.startsWith('Componente repetido')||b.startsWith('Ciclo'))?null:materialCent,materialCompletoCent:materialCompleto,complementoCent,totalCandidatoCent:materialCompleto!==null&&complementoCent!==null?materialCompleto+complementoCent:null,bloqueios,nota:'Valores manuais e referências parciais, não CMV/custo contábil. Não liberam preço nem estoque. Arredondamento conservador no total; subtotais exibidos por linha podem não somar exatamente.'};
}
function referenciaFabricadaObsoleta(ctx,s,i,c,empresa){
 if(c.origem!=='fabricacao_referencia')return false;
 const visitados=new Set(),fila=[c.sku];for(let j=0;j<fila.length;j++){const k=fila[j];if(visitados.has(k))continue;visitados.add(k);for(const e of i.linhas.values())if(norm(e.ficha)===k&&e.decisao==='incluir'&&ctx.fichas.get(e.ficha)?.versao===e.versao)fila.push(e.sku);}
 const idx=s.eventos.indexOf(c);return s.eventos.slice(idx+1).some(e=>e.tipo==='custo'&&e.empresa===empresa&&visitados.has(e.sku)||e.tipo==='linha'&&visitados.has(norm(e.ficha))||e.tipo==='complemento'&&e.empresa===empresa&&visitados.has(norm(e.ficha)));
}
export function impactoCusto(ctx,s,sku){
 const c=norm(sku),i=indices(s),confirmados=new Set(),potenciais=new Set(),pais=new Map();
 for(const e of i.linhas.values())if(e.decisao==='incluir'&&ctx.fichas.get(e.ficha)?.versao===e.versao){if(e.sku===c)confirmados.add(e.ficha);(pais.get(e.sku)??pais.set(e.sku,new Set()).get(e.sku)).add(e.ficha);}
 const indiretos=new Set(),fila=[...confirmados];for(let j=0;j<fila.length;j++)for(const p of pais.get(norm(fila[j]))??[])if(!confirmados.has(p)&&norm(p)!==c&&!indiretos.has(p)){indiretos.add(p);fila.push(p);}
 for(const f of ctx.validacao.fichas){const original=ctx.fichas.get(f.sku);if(f.linhas.some(l=>l.estado!=='fora_escopo'&&(norm(original.linhas[l.linha]?.sku)===c||l.sku===c||l.estado==='conflito'&&l.candidatos?.includes(c))))potenciais.add(f.sku);}
 return {sku:c,fichasDiretasRevisadas:[...confirmados].sort(),fichasIndiretasRevalidar:[...indiretos].sort(),fichasPotenciais:[...potenciais].sort(),executavel:false};
}
export function recalcularKitsImpactados(ctx,s,sku,empresa,{agora=Date.now()}={}){
 const impacto=impactoCusto(ctx,s,sku);return {...impacto,empresa,totais:impacto.fichasDiretasRevisadas.map(f=>{const r=avaliarComposicao(ctx,s,f,empresa,{agora});return {sku:f,materialConhecidoCent:r.materialConhecidoCent,totalCandidatoCent:r.totalCandidatoCent,bloqueios:r.bloqueios};}),executavel:false};
}
export function referenciasComposicao(ctx,lote,sku){
 if(lote?.schema!=='nox-referencias-custos-v1'||lote.executavel!==false||lote.escopo!=='referencias_globais_sem_cnpj'||!Array.isArray(lote.linhas)||lote.linhas.length>10000)throw Error('Arquivo de referências inválido.');
 const p=ctx.prod.get(norm(sku));if(!p)return [];
 return lote.linhas.filter(l=>l.produto_id===p.id&&norm(l.codigo)===p.sku&&['referencia','cotacao','tabela'].includes(l.tipo)).map(l=>{let bruto=null;try{const v=micro(l.valor);if(l.tipo==='referencia'&&norm(l.unidade)===p.unidade&&p.unidade)bruto=Number(v)/1e6;else if(l.tipo!=='referencia'&&norm(l.unidade)===p.unidade&&p.unidade&&txt(l.unidade_compra,20)){const fator=micro(l.fator);if(norm(l.unidade_compra)!==p.unidade||fator===ESC)bruto=Number(v)/Number(fator);}}catch{}return {...l,brutoPorUnidadeEstoque:bruto,empresa:null,validado:false,nota:'Referência global: não inclui validação de tributos, frete, origem ou custo líquido por empresa.'};});
}
