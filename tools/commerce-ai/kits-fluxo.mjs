// Laboratório estritamente fictício: papéis são simulados, não autenticação ERP.
import {fixtureDisponibilidade} from './disponibilidade-demo.mjs';
import {avaliarDisponibilidade,agruparPendencias} from './disponibilidade-industrial.mjs';
import {diaOperacional} from './operacao.mjs';
const materiais=[['TUBO-DEMO',1],['MANGOTE-DEMO',1],['ABRACADEIRA-DEMO',2],['DEFLETOR-DEMO',1],['FILTRO-DEMO',1]];
export function catalogoKits(){return {empresas:['EMP-DEMO-A','EMP-DEMO-B'],kit:'KIT-DEMO-ASTRA',componentes:materiais.map(([produto,quantidade])=>({produto,quantidade,unidade:'UN',opcional:false,incluir:true})),anuncios:[
 {empresa:'EMP-DEMO-A',canal:'ML-DEMO-A',anuncio:'DEMO-001',variacao:'',quantidade:1},
 {empresa:'EMP-DEMO-B',canal:'ML-DEMO-B',anuncio:'DEMO-002',variacao:'',quantidade:1},
 {empresa:'EMP-DEMO-B',canal:'SHOPEE-DEMO',anuncio:'DEMO-003',variacao:'V-DEMO',quantidade:2}]};}
const mesmo=(a,b)=>['empresa','canal','anuncio','variacao'].every(k=>a[k]===b[k]);
const erro=m=>({ok:false,erros:[m],executada:false});
const texto=x=>typeof x==='string'&&x.trim().length>=5&&x.length<=500;
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const quantidade=x=>/^\d{1,6}(\.\d{1,6})?$/.test(String(x??''))&&Number(x)>0;
const data=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
export const estadoKits=()=>({versao:0,fichas:[],vinculos:[],recados:[],avaliacoes:[],executavel:false});
export function evoluirKits(s,c,agora=Date.now()){
 if(!c||!uuid(c.id)||!texto(c.motivo)||!Number.isFinite(agora))return erro('Identificador e justificativa obrigatórios.');
 const tipos={rascunhar:['operador','empresa','kit','componentes'],revisar:['engenharia','ficha'],propor:['operador','ficha','empresa','canal','anuncio','variacao','quantidade'],aprovar:['comercial','vinculo'],avaliar:['operador','empresa','cenario'],responder:['responsavel','recado','data','quantidade']};
 const t=tipos[c.tipo];if(!t||Object.keys(c).some(k=>!['id','tipo','papel','motivo',...t.slice(1)].includes(k))||t[0]!=='responsavel'&&c.papel!==t[0])return erro('Comando ou papel não permitido.');
 const n=structuredClone(s),cat=catalogoKits(),em=new Date(agora).toISOString(),ativo=f=>f?.estado==='aprovada',ficha=id=>n.fichas.find(x=>x.id===id);
 if(c.empresa&&!cat.empresas.includes(c.empresa))return erro('Somente empresas fictícias.');
 function invalidar(f){
  for(const v of n.vinculos)if(v.ficha===f.id&&['proposto','aprovado'].includes(v.estado))v.estado='invalidado';
  for(const r of n.recados)if(r.fichas.includes(f.id)&&['aberto','respondido'].includes(r.estado))r.estado='revisao_obsoleta';
  n.avaliacoes=n.avaliacoes.filter(x=>x.empresa!==f.empresa);
 }
 switch(c.tipo){
 case 'rascunhar':{
  if(!cat.empresas.includes(c.empresa)||c.kit!==cat.kit||!Array.isArray(c.componentes)||c.componentes.length>materiais.length)return erro('Ficha fora do catálogo fictício.');
  const vistos=new Set();
  for(const x of c.componentes){
   if(!x||Object.keys(x).some(k=>!['produto','quantidade','unidade','opcional','incluir'].includes(k))||!materiais.some(([p])=>p===x.produto)||vistos.has(x.produto)||!quantidade(x.quantidade)||x.unidade!=='UN'||typeof x.opcional!=='boolean'||typeof x.incluir!=='boolean'||!x.opcional&&!x.incluir)return erro('Componente, quantidade, unidade ou inclusão inválida.');
   vistos.add(x.produto);
  }
  n.fichas.push({id:c.id,empresa:c.empresa,kit:c.kit,componentes:c.componentes,estado:'rascunho',motivo:c.motivo,em});break;
 }
 case 'revisar':{
  const f=ficha(c.ficha);if(f?.estado!=='rascunho'||materiais.some(([p])=>!f.componentes.some(x=>x.produto===p&&x.incluir&&!x.opcional)))return erro('Ficha incompleta: os cinco componentes essenciais são obrigatórios neste exemplo.');
  for(const old of n.fichas.filter(x=>x.empresa===f.empresa&&x.kit===f.kit&&ativo(x))){old.estado='substituida';invalidar(old);}
  f.estado='aprovada';f.revisao={em,motivo:c.motivo,papel:c.papel};break;
 }
 case 'propor':{
  const f=ficha(c.ficha),a=cat.anuncios.find(x=>mesmo(x,c));
  if(!ativo(f)||!a||f.empresa!==a.empresa||a.quantidade!==c.quantidade)return erro('Ficha, CNPJ, anúncio/variação ou multiplicador não homologado.');
  if(n.vinculos.some(x=>mesmo(x,a)&&x.ficha===f.id&&['proposto','aprovado'].includes(x.estado)))return erro('Vínculo já existe.');
  n.vinculos.push({...a,id:c.id,ficha:f.id,estado:'proposto',motivo:c.motivo,em});break;
 }
 case 'aprovar':{
  const v=n.vinculos.find(x=>x.id===c.vinculo);if(v?.estado!=='proposto'||!ativo(ficha(v.ficha))||n.vinculos.some(x=>mesmo(x,v)&&x.estado==='aprovado'))return erro('Vínculo indisponível ou já aprovado.');
  v.estado='aprovado';v.revisao={em,motivo:c.motivo,papel:c.papel};
  n.avaliacoes=n.avaliacoes.filter(x=>x.empresa!==v.empresa);break;
 }
 case 'avaliar':{
  if(!cat.empresas.includes(c.empresa)||!['falta','reposto'].includes(c.cenario))return erro('Somente cenários fictícios.');
  const vs=n.vinculos.filter(v=>v.empresa===c.empresa&&v.estado==='aprovado'&&ativo(ficha(v.ficha)));if(!vs.length)return erro('Nenhum vínculo aprovado.');
  const resultados=vs.map(v=>{
   const f=ficha(v.ficha),prontos=c.cenario==='reposto'?10:0,input=fixtureDisponibilidade({defletores:prontos?20:0,prontos,agora});
   input.empresa=v.empresa;input.pool='POOL-'+v.empresa;input.pedido=v.quantidade;
   input.nos=input.nos.map(x=>({...x,empresa:v.empresa,componentes:x.id===f.kit?f.componentes.map(e=>({...e,id:'rel-'+e.produto,conversaoValidada:true})):x.componentes}));
   input.saldos=input.saldos.map(x=>({...x,empresa:v.empresa,pool:input.pool}));
   input.anuncios=[{...input.anuncios[0],...v,empresa:v.empresa,pool:input.pool,maxPrazo:v.canal==='SHOPEE-DEMO'?15:45}];input.capacidade.quantidade=10;
   input.previsoes=n.recados.filter(r=>r.empresa===v.empresa&&r.fichas.includes(f.id)&&r.estado==='respondido').map(r=>({empresa:r.empresa,pool:input.pool,produto:r.produto,unidade:r.unidade,confirmado:true,confirmadoEm:r.resposta.em,responsavel:r.resposta.papel,referencia:r.resposta.motivo,data:r.resposta.data,quantidade:r.resposta.quantidade}));
   return avaliarDisponibilidade(input);
  });
  if(resultados.some(x=>!x.ok))return erro('Dados do cenário insuficientes.');
  const pend=agruparPendencias(resultados),fs=[...new Set(vs.map(x=>x.ficha))];
  for(const p of pend){
   let r=n.recados.find(x=>x.chave===p.chave&&['aberto','respondido'].includes(x.estado)&&x.fichas.every(id=>fs.includes(id))&&fs.every(id=>x.fichas.includes(id)));
   const msg='Confirmar data e quantidade de reposição de '+p.produto+' ('+p.unidade+'). Mínimo isolado: '+p.quantidadeMaxIsolada+'. Não é demanda consolidada.';
   if(!r){r={id:c.id+'-'+n.recados.length,chave:p.chave,empresa:c.empresa,produto:p.produto,unidade:p.unidade,area:p.area,estado:'aberto',fichas:fs,criadoEm:em,executavel:false};n.recados.push(r);}
   r.quantidadeMaxIsolada=p.quantidadeMaxIsolada;r.impactos=p.impactos;
   if(r.resposta&&(!resultados.flatMap(x=>x.pendencias).filter(x=>x.chave===p.chave).every(x=>x.previsao))){r.estado='aberto';}
   r.previaERP={texto:msg,automatico:true,prazo:null,de_id:null,para_id:null,quadro_id:null,lista_id:null,link:null};
  }
  if(c.cenario==='reposto')for(const r of n.recados)if(r.empresa===c.empresa&&['aberto','respondido'].includes(r.estado)&&!pend.some(p=>p.chave===r.chave)&&r.fichas.every(id=>fs.includes(id)))r.estado='resolvido_ficticio';
  n.avaliacoes=n.avaliacoes.filter(x=>x.empresa!==c.empresa);n.avaliacoes.push({empresa:c.empresa,cenario:c.cenario,em,resultados,executavel:false});break;
 }
 case 'responder':{
  const r=n.recados.find(x=>x.id===c.recado);
  if(!r||!['aberto','respondido'].includes(r.estado)||c.papel!==(r.area==='PCP'?'pcp':'compras')||!r.fichas.every(id=>ativo(ficha(id)))||!data(c.data)||c.data<diaOperacional(agora)||!quantidade(c.quantidade))return erro('Recado fora de escopo, papel, data ou quantidade inválida.');
  r.resposta={data:c.data,quantidade:c.quantidade,papel:c.papel,motivo:c.motivo,em};r.estado='respondido';n.avaliacoes=n.avaliacoes.filter(x=>x.empresa!==r.empresa);break;
 }
 }
 n.versao++;return {ok:true,estado:n,executada:false};
}
