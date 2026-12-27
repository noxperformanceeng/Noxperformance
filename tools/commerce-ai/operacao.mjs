// Calendário operacional do laboratório. Datas civis de São Paulo; sem rede, banco ou execução.
export const EVENTOS = Object.freeze({ferias:'Férias / modo férias',feriado:'Feriado',paralisacao:'Paralisação',atraso_producao:'Atraso na produção'});
export const ROTULOS_ESCOPO=Object.freeze({global:'Toda a operação',canal:'Uma conta',sku:'Um SKU'});
export function diaOperacional(agora=Date.now()){
  if(!Number.isFinite(agora))throw Error('Data de avaliação inválida.');
  const partes=new Intl.DateTimeFormat('en-US',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(agora));
  const p=Object.fromEntries(partes.map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day;
}
const dataValida=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+'T12:00:00Z'))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
const id=x=>String(x??'').trim();
const sku=x=>id(x).toUpperCase();
const erro=m=>({ok:false,erros:[m]});
const numerico=v=>typeof v==='number'&&Number.isFinite(v);

export function registrarEvento({tipo,escopo,referencia,inicio,fimPrevisto,motivo,agora=Date.now(),papel='diretor'}){
  if(papel!=='diretor')return erro('Somente o papel diretor pode registrar exceções no laboratório.');
  if(!Object.hasOwn(EVENTOS,tipo)||!Object.hasOwn(ROTULOS_ESCOPO,escopo))return erro('Tipo ou escopo inválido.');
  if(escopo!=='global'&&(!id(referencia)||id(referencia).length>120))return erro('Identifique a conta ou o SKU.');
  if(!dataValida(inicio)||fimPrevisto&&(!dataValida(fimPrevisto)||fimPrevisto<inicio))return erro('Período inválido.');
  if(typeof motivo!=='string'||motivo.trim().length<10||motivo.length>1000)return erro('Informe o motivo (10 a 1.000 caracteres).');
  const em=new Date(agora).toISOString();
  return {ok:true,evento:{id:globalThis.crypto.randomUUID(),tipo,escopo,referencia:escopo==='global'?'':escopo==='sku'?sku(referencia):id(referencia),inicio,fimPrevisto:fimPrevisto||null,motivo:motivo.trim(),criadoEm:em,encerradoEm:null,
    historico:[{evento:'registrado',em,ator:papel}]}};
}
export function situacaoEvento(e,agora=Date.now()){
  const hoje=diaOperacional(agora);
  if(e.encerradoEm&&Date.parse(e.encerradoEm)<=agora)return 'encerrado';
  if(hoje<e.inicio)return 'programado';
  return e.fimPrevisto&&hoje>e.fimPrevisto?'retomada_pendente':'ativo';
}
export function encerrarEvento(e,{confirmado,motivo,papel,agora=Date.now()}){
  if(!e||!['ativo','retomada_pendente'].includes(situacaoEvento(e,agora)))return erro('Somente uma exceção vigente pode ser encerrada.');
  if(papel!=='diretor'||confirmado!==true)return erro('Retomada requer confirmação explícita do diretor no laboratório.');
  if(typeof motivo!=='string'||motivo.trim().length<10||motivo.length>1000)return erro('Registre a confirmação da retomada (10 a 1.000 caracteres).');
  const em=new Date(agora).toISOString();
  return {ok:true,evento:{...e,encerradoEm:em,historico:[...e.historico,{evento:'retomada_confirmada',em,ator:papel,motivo:motivo.trim()}]}};
}
export function cancelarEvento(e,{papel,motivo,agora=Date.now()}){
  if(!e||situacaoEvento(e,agora)!=='programado'||papel!=='diretor')return erro('Somente o diretor pode cancelar uma exceção ainda programada.');
  if(typeof motivo!=='string'||motivo.trim().length<10||motivo.length>1000)return erro('Informe o motivo do cancelamento (10 a 1.000 caracteres).');
  const em=new Date(agora).toISOString();
  return {ok:true,evento:{...e,encerradoEm:em,historico:[...e.historico,{evento:'programacao_cancelada',em,ator:papel,motivo:motivo.trim()}]}};
}
export function abrange(e,a){
  return e.escopo==='global'||e.escopo==='canal'&&id(e.referencia)===id(a.canal)||e.escopo==='sku'&&Boolean(sku(a.sku))&&sku(e.referencia)===sku(a.sku);
}
// SKU desconhecido não pode ser considerado fora de uma exceção por SKU.
// A situação é conservadora: exige confirmação do produto antes de avaliar operações.
export function contextoOperacional(a,eventos,agora=Date.now()){
  if(!Array.isArray(eventos))return {vigentes:[],programados:[],indeterminado:true,assinatura:null};
  const todos=eventos.filter(e=>abrange(e,a));
  const vigentes=todos.filter(e=>['ativo','retomada_pendente'].includes(situacaoEvento(e,agora))).map(e=>({id:e.id,tipo:e.tipo,escopo:e.escopo,referencia:e.referencia,inicio:e.inicio,fimPrevisto:e.fimPrevisto,situacao:situacaoEvento(e,agora)})).sort((x,y)=>x.id.localeCompare(y.id));
  const programados=todos.filter(e=>situacaoEvento(e,agora)==='programado');
  const indeterminado=!sku(a.sku)&&eventos.some(e=>e.escopo==='sku'&&['ativo','retomada_pendente'].includes(situacaoEvento(e,agora)));
  return {vigentes,programados,indeterminado,assinatura:JSON.stringify({vigentes,indeterminado,revisoes:todos.map(e=>[e.id,e.tipo,e.escopo,e.referencia,e.inicio,e.fimPrevisto,e.encerradoEm]).sort((x,y)=>x[0].localeCompare(y[0]))})};
}
// Nenhuma exceção autoriza execução. Durante exceção, só propostas conservadoras e supervisionadas.
// Reduzir ADS/estoque, alongar prazo ou pausar evita aumentar exposição/volume prometido.
export function guardaOperacional({anuncio,tipo,valor,modo,eventos,agora=Date.now()}){
  const contexto=contextoOperacional(anuncio,eventos,agora);
  if(contexto.indeterminado)return {contexto,erros:['Contexto operacional desconhecido ou SKU insuficiente para conferir exceções.'],exigeDiretor:true};
  if(!contexto.vigentes.length)return {contexto,erros:[],exigeDiretor:false};
  const erros=[];
  if(modo!=='supervisionado')erros.push('Exceção vigente: somente propostas supervisionadas de proteção são permitidas.');
  const protecao=tipo==='pausar'||tipo==='estoque'&&numerico(valor)&&numerico(anuncio.estoque)&&valor<anuncio.estoque||
      tipo==='prazo'&&numerico(valor)&&numerico(anuncio.prazo)&&valor>anuncio.prazo||
      tipo==='ads'&&numerico(valor)&&numerico(anuncio.ads)&&valor<anuncio.ads;
  if(!protecao)erros.push('Exceção vigente: bloqueadas alterações de preço, promoções, reativação, aumento de estoque/ADS ou redução de prazo.');
  return {contexto,erros,exigeDiretor:true};
}
// Só classifica a comparabilidade; não inventa métricas nem elimina histórico.
// O fim efetivo é o dia civil da confirmação; não se usa o fim previsto como liberação.
export function avaliarJanela(anuncio,eventos,de,ate,agora=Date.now()){
  if(!Array.isArray(eventos)||!dataValida(de)||!dataValida(ate)||de>ate||ate>diaOperacional(agora))return {comparavel:false,motivo:'Janela ou contexto inválido.',eventos:[]};
  if(!sku(anuncio.sku)&&eventos.some(e=>e.escopo==='sku'&&(!e.encerradoEm||diaOperacional(Date.parse(e.encerradoEm))>=e.inicio)&&e.inicio<=ate&&(!e.encerradoEm||diaOperacional(Date.parse(e.encerradoEm))>=de)))return {comparavel:false,motivo:'SKU desconhecido para avaliar exceções históricas.',eventos:[]};
  const sobrepostos=eventos.filter(e=>{
    if(!abrange(e,anuncio)||e.inicio>ate||e.inicio>diaOperacional(agora))return false;
    const fim=e.encerradoEm&&Date.parse(e.encerradoEm)<=agora?diaOperacional(Date.parse(e.encerradoEm)):diaOperacional(agora);
    return fim>=e.inicio&&fim>=de;
  }).map(e=>({id:e.id,tipo:e.tipo,inicio:e.inicio,encerradoEm:e.encerradoEm}));
  return {comparavel:sobrepostos.length===0,motivo:sobrepostos.length?'Período afetado por exceção operacional; não usar como base automática de otimização.':null,eventos:sobrepostos};
}
