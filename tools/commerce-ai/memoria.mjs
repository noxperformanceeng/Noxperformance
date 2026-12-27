// Memória do laboratório: domínio puro. Nenhum resultado aqui é resultado real de marketplace.
import { TIPOS, chaveAnuncio } from './decisoes.mjs';
import { avaliarJanela, diaOperacional, contextoOperacional } from './operacao.mjs';
const DEMO = Object.freeze({'ML-DEMO-A':{anuncio:'DEMO-001',sku:'DEMO-A'},'ML-DEMO-B':{anuncio:'DEMO-002',sku:'DEMO-B'},'SHOPEE-DEMO':{anuncio:'DEMO-003',sku:'DEMO-C'}});
const TERMINAIS=new Set(['rejeitada','arquivada_sem_execucao']);
export const METRICAS=Object.freeze({vendas:'Unidades vendidas',visitas:'Visitas',gasto_ads:'Gasto ADS (R$)',receita:'Receita (R$)',contribuicao:'Margem de contribuição (R$)'});
const erro=mensagem=>({ok:false,erros:[mensagem]});
const texto=(v,min=10,max=1000)=>typeof v==='string'&&v.trim().length>=min&&v.length<=max;
const idValido=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const dataValida=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+'T12:00:00Z'))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
const dias=(a,b)=>(Date.parse(b+'T12:00:00Z')-Date.parse(a+'T12:00:00Z'))/86400000+1;
const numero=v=>typeof v==='number'&&Number.isFinite(v);
const clonar=x=>structuredClone(x);
const canon=x=>JSON.stringify(x,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const igual=(a,b)=>canon(a)===canon(b);
const fixos=(x,omitir)=>Object.fromEntries(Object.entries(x).filter(([k])=>!omitir.includes(k)));
export function estadoVazio(){return {versao:0,decisoes:[],eventos:[],revisoes:[],resultados:[]};}
export function reduzir(estado,registro){
  const s=clonar(estado);
  const colecao={decisao:'decisoes',evento:'eventos',revisao:'revisoes',resultado:'resultados'}[registro.tipo];
  if(!colecao)throw Error('Tipo de memória desconhecido.');
  if(registro.tipo==='decisao'||registro.tipo==='evento'){
    s[colecao]=s[colecao].filter(x=>x.id!==registro.dado.id);s[colecao].push(clonar(registro.dado));
  }else s[colecao].push(clonar(registro.dado));
  s.versao++;return s;
}
const ultimo=(lista,decisaoId)=>lista.filter(r=>r.decisaoId===decisaoId).at(-1);
function snapshotDecisao(s,d,agora){
  if(!d||!idValido(d.id)||!Object.hasOwn(DEMO,d.canal)||d.anuncio!==DEMO[d.canal].anuncio||d.evidencia?.sku!==DEMO[d.canal].sku||d.variacao!==''||d.chave!==chaveAnuncio(d)||d.origem!=='simulador'||!Object.hasOwn(TIPOS,d.tipo)||!texto(d.motivo)||!Array.isArray(d.historico)||!d.historico.length||!['operador','diretor'].includes(d.exige))return erro('Somente decisões de demonstração válidas podem entrar na memória local.');
  if(!Number.isFinite(Date.parse(d.criadoEm))||!d.historico.every((h,i)=>h&&Number.isFinite(Date.parse(h.em))&&Date.parse(h.em)<=agora&&(!i||Date.parse(h.em)>=Date.parse(d.historico[i-1].em))))return erro('Datas do histórico inválidas.');
  if(['aguardando_aprovacao','aprovada_simulacao'].includes(d.situacao)){
    const ctx=contextoOperacional({canal:d.canal,sku:d.evidencia.sku},s.eventos,agora);
    if(ctx.assinatura!==d.evidencia.contextoOperacional?.assinatura)return erro('Contexto operacional mudou; reavalie a decisão.');
    if((ctx.vigentes.length||['preco','ads','promocao'].includes(d.tipo))&&d.exige!=='diretor')return erro('Requer diretor.');
  }
  const anterior=s.decisoes.find(x=>x.id===d.id);
  if(!anterior){
    if(d.situacao!=='aguardando_aprovacao'||d.historico.length!==1||d.historico[0].evento!=='proposta')return erro('A primeira revisão precisa ser uma proposta.');
    if(s.decisoes.some(x=>x.chave===d.chave&&['aguardando_aprovacao','aprovada_simulacao'].includes(x.situacao)))return erro('Já há uma decisão aberta para este anúncio.');
  }else{
    const permitidas={aguardando_aprovacao:['aprovada_simulacao','rejeitada'],aprovada_simulacao:['arquivada_sem_execucao']};
    if(!permitidas[anterior.situacao]?.includes(d.situacao)||!igual(fixos(d,['situacao','historico']),fixos(anterior,['situacao','historico']))||d.historico.length!==anterior.historico.length+1||!igual(d.historico.slice(0,-1),anterior.historico)||d.historico.at(-1).evento!==d.situacao)return erro('Transição inválida ou tentativa de alterar o histórico anterior.');
    if(['aprovada_simulacao','rejeitada'].includes(d.situacao)&&!['operador','diretor'].includes(d.historico.at(-1).ator))return erro('Papel fictício inválido.');
    if(d.exige==='diretor'&&['aprovada_simulacao','rejeitada'].includes(d.situacao)&&d.historico.at(-1).ator!=='diretor')return erro('Requer diretor.');
  }
  return {ok:true,registro:{tipo:'decisao',dado:clonar(d)}};
}
function snapshotEvento(s,e){
  if(!e||!idValido(e.id)||!['ferias','feriado','paralisacao','atraso_producao'].includes(e.tipo)||!['global','canal','sku'].includes(e.escopo)||e.escopo==='global'&&e.referencia!==''||e.escopo==='canal'&&!Object.hasOwn(DEMO,e.referencia)||e.escopo==='sku'&&!Object.values(DEMO).some(x=>x.sku===e.referencia)||!texto(e.motivo)||!dataValida(e.inicio)||e.fimPrevisto!==null&&(!dataValida(e.fimPrevisto)||e.fimPrevisto<e.inicio)||!Array.isArray(e.historico)||!e.historico.length)return erro('Somente eventos fictícios válidos são aceitos.');
  const ant=s.eventos.find(x=>x.id===e.id);
  if(!ant){if(e.encerradoEm!==null||e.historico.length!==1||e.historico[0].evento!=='registrado'||e.historico[0].ator!=='diretor')return erro('Evento inicial inválido.');}
  else if(ant.encerradoEm||!Number.isFinite(Date.parse(e.encerradoEm))||e.historico.length!==ant.historico.length+1||!igual(e.historico.slice(0,-1),ant.historico)||!igual(fixos(e,['encerradoEm','historico']),fixos(ant,['encerradoEm','historico']))||(!['retomada_confirmada','programacao_cancelada'].includes(e.historico.at(-1).evento)||e.historico.at(-1).ator!=='diretor'))return erro('Encerramento inválido ou histórico alterado.');
  return {ok:true,registro:{tipo:'evento',dado:clonar(e)}};
}
export function prepararRegistro(s,comando,agora=Date.now()){
  if(!comando||!Number.isFinite(agora))return erro('Comando inválido.');
  if(comando.tipo==='decisao')return snapshotDecisao(s,comando.dado,agora);
  if(comando.tipo==='evento')return snapshotEvento(s,comando.dado);
  const d=s.decisoes.find(x=>x.id===comando.decisaoId);
  if(!d||!TERMINAIS.has(d.situacao))return erro('Finalize a decisão simulada antes de revisar ou medir.');
  if(comando.papel!=='diretor')return erro('A revisão ou medição exige o papel fictício diretor.');
  if(comando.tipo==='revisao'){
    if(!['validada','corrigida','descartada'].includes(comando.classificacao)||!texto(comando.justificativa))return erro('Classificação ou justificativa inválida.');
    if(comando.classificacao!=='descartada'&&!texto(comando.orientacao))return erro('Registre uma orientação de aprendizado (10 a 1.000 caracteres).');
    return {ok:true,registro:{tipo:'revisao',dado:{id:globalThis.crypto.randomUUID(),decisaoId:d.id,classificacao:comando.classificacao,orientacao:comando.classificacao==='descartada'?null:comando.orientacao.trim(),justificativa:comando.justificativa.trim(),origem:'revisao_simulada',em:new Date(agora).toISOString(),ator:'diretor'}}};
  }
  if(comando.tipo==='resultado'){
    const r=ultimo(s.revisoes,d.id);
    if(d.situacao!=='arquivada_sem_execucao'||!r||r.classificacao==='descartada')return erro('A comparação fictícia exige uma decisão arquivada e uma revisão elegível.');
    if(!Object.hasOwn(METRICAS,comando.metrica)||!texto(comando.fonte)||!texto(comando.limitacoes))return erro('Informe métrica, fonte hipotética e limitações.');
    const b=comando.antes,p=comando.depois;
    if(!b||!p||![b,p].every(x=>dataValida(x.de)&&dataValida(x.ate)&&x.de<=x.ate&&numero(x.valor)&&Number.isInteger(x.amostra)&&x.amostra>0)||b.ate>=p.de||p.ate>diaOperacional(agora)||dias(b.de,b.ate)!==dias(p.de,p.ate))return erro('Use períodos encerrados, não sobrepostos, de mesma duração e amostras positivas.');
    const diaDecisao=diaOperacional(Date.parse(d.historico.at(-1).em));
    if(b.ate>=diaDecisao||p.de<=diaDecisao)return erro('A demonstração exige linha de base anterior e janela posterior ao arquivamento, sem incluir o dia da decisão.');
    if(comando.metrica!=='contribuicao'&&(b.valor<0||p.valor<0)||['vendas','visitas'].includes(comando.metrica)&&(!Number.isInteger(b.valor)||!Number.isInteger(p.valor)))return erro('Valor incompatível com a métrica.');
    const a={canal:d.canal,sku:d.evidencia.sku};
    for(const x of [b,p]){const j=avaliarJanela(a,s.eventos,x.de,x.ate,agora);if(!j.comparavel)return erro(j.motivo);}
    return {ok:true,registro:{tipo:'resultado',dado:{id:globalThis.crypto.randomUUID(),decisaoId:d.id,revisaoId:r.id,metrica:comando.metrica,antes:clonar(b),depois:clonar(p),diferenca:p.valor-b.valor,variacaoPct:b.valor===0?null:(p.valor-b.valor)/Math.abs(b.valor)*100,fonte:comando.fonte.trim(),limitacoes:comando.limitacoes.trim(),origem:'comparacao_hipotetica',em:new Date(agora).toISOString(),ator:'diretor'}}};
  }
  return erro('Comando não reconhecido.');
}
// Retrieve only exact account + SKU + action. No automatic rule modifications, ranking or API execution.
export function recuperarLicoes(s,{canal,sku,tipo},limite=5){
  if(!canal||!sku||!Object.hasOwn(TIPOS,tipo)||!Number.isInteger(limite)||limite<1||limite>10)return [];
  const encontrados=[];
  for(const d of s.decisoes){
    if(d.canal!==canal||d.evidencia?.sku!==sku||d.tipo!==tipo||!TERMINAIS.has(d.situacao))continue;
    const r=ultimo(s.revisoes,d.id);
    if(!r||r.classificacao==='descartada')continue;
    const resultado=s.resultados.filter(x=>x.decisaoId===d.id&&x.revisaoId===r.id).at(-1)??null;
    encontrados.push({decisaoId:d.id,acaoOriginal:d.tipo,desfecho:d.situacao,revisao:r.classificacao,orientacao:r.orientacao,revisadoEm:r.em,resultado,origem:'aprendizado_simulado',evidencia:resultado?'hipotese_comparativa':'orientacao_humana_sem_resultado'});
  }
  return encontrados.sort((a,b)=>b.revisadoEm.localeCompare(a.revisadoEm)||a.decisaoId.localeCompare(b.decisaoId)).slice(0,limite);
}
