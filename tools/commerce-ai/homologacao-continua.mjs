import {rodarHomologacao,metricasValidacao} from './homologacao.mjs';
import {validarManifesto,validarTokenDedicado} from './continua-identidade.mjs';
import {diaOperacional} from './operacao.mjs';
const dia=86400000;
export const POLITICA_CONTINUA=Object.freeze({versao:'continua-1',horaSP:8,janelaDias:28,minPareceres:20});
export async function executarRodada({manifesto,lerToken,historico,fetchFn=fetch,agora=Date.now(),relogio=()=>Date.now(),sinal}){
  const identidade=validarManifesto(manifesto,agora);
  historico.vincular(identidade);historico.limpar(agora);
  const slot=diaOperacional(agora);
  if(!historico.reservar(slot,agora))return {slot,estado:'ja_registrada',executavel:false};
  const fechar=(estado,dado)=>{historico.finalizar(slot,estado,dado,Math.max(agora,relogio()));return {slot,estado,executavel:false};};
  let token;
  try{token=validarTokenDedicado(await lerToken(),identidade,agora);}catch{return fechar('bloqueada',{motivo:'identidade_ou_token_indisponivel'});}
  let r;
  try{
    r=await rodarHomologacao({token,chavePublica:identidade.chavePublica,contas:identidade.contas,identidadeObservador:identidade,fetchFn,agora,sinal});
  }catch{return fechar('falha',{motivo:'coleta_cancelada_ou_falha_de_leitura'});}finally{token=null;}
  if(r.estado!=='observado_com_restricoes')return fechar('bloqueada',{motivo:'escopo_ou_fonte_nao_confirmado'});
  return fechar('observada',historico.resumir(r));
}
export function resumoContinuo(historico,agora=Date.now()){
  const rodadas=historico.listar().filter(r=>r.iniciada>=agora-POLITICA_CONTINUA.janelaDias*dia&&r.iniciada<=agora);
  const observadas=rodadas.filter(r=>r.estado==='observada'),ultima=observadas[0],anterior=observadas[1];
  const slots=new Set(observadas.map(r=>r.slot));
  const pareceres=historico.pareceres().filter(p=>slots.has(p.slot)&&p.em<=agora),m=metricasValidacao(pareceres);
  const porTipo=['auditoria','comercial'].map(tipo=>({tipo,...metricasValidacao(pareceres.filter(p=>p.tipo===tipo))}));
  const vistos=new Set(anterior?.relatorio?.achados.map(a=>a.id)??[]);
  const repetidos=ultima&&anterior?ultima.relatorio.achados.filter(a=>vistos.has(a.id)).length:null;
  const bloqueadas=rodadas.filter(r=>r.estado==='bloqueada').length,falhas=rodadas.filter(r=>r.estado==='falha').length,interrompidas=rodadas.filter(r=>r.estado==='iniciada').length;
  const semRodada=Math.max(0,POLITICA_CONTINUA.janelaDias-rodadas.length);
  return {modo:'observador',executavel:false,janelaDias:POLITICA_CONTINUA.janelaDias,rodadas:rodadas.length,observadas:observadas.length,bloqueadas,falhas,interrompidas,semRodada,ultimoSlot:ultima?.slot??null,ultimaColeta:ultima?.relatorio?.indicadores??null,ultimaTentativa:rodadas[0]?{slot:rodadas[0].slot,estado:rodadas[0].estado}:null,achadosRepetidosNaAmostra:repetidos,pareceres:m,porTipo,minimoRevisaoAtingido:pareceres.length>=POLITICA_CONTINUA.minPareceres,autonomiaLiberada:false,nota:'Contagem de pareceres manuais e recorrência nas amostras armazenadas, não precisão geral nem resolução de ausência. Nenhuma autonomia liberada.'};
}
export function horarioDeColeta(agora=Date.now()){
  const hora=Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/Sao_Paulo',hour:'2-digit',hourCycle:'h23'}).format(new Date(agora)));
  return hora>=POLITICA_CONTINUA.horaSP;
}
