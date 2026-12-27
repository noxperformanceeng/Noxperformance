import {auditarERP,AREAS} from './auditoria.mjs';
const texto=x=>typeof x==='string'&&x.trim().length>=10&&x.length<=1000;
const erro=m=>({ok:false,erros:[m]});
export const estadoAuditoria=()=>({versao:0,varreduras:0,tarefas:[],ultimaVarredura:null});
export function cenarioAuditoria(nome,agora){
  const corrigida=nome==='corrigida',parcial=nome==='parcial',em=new Date(agora).toISOString(),f={situacao:'lida'};
  const canal='ML-DEMO-A',empresa='EMP-DEMO-A',anuncio='DEMO-001',produto='PROD-DEMO-A';
  const linhas=[{canal,empresaId:empresa,anuncio,variacao:'',produtoId:produto,plataforma:'mercado_livre',sku:'DEMO-A',custosValidados:corrigida,pendencias:corrigida?[]:['SKU ausente ou divergente','não revisado','situação remota sem leitura recente']}];
  const fontes={canais:f,anuncios:f,produtos:f,ml:parcial?{situacao:'indisponivel'}:f,mlSemana:f,full:f};
  const dados={canais:[{id:canal}],anuncios:[{canal_id:canal,anuncio_id:anuncio,variacao_id:''}]};
  return auditarERP({leitura:{linhas,fontes,consultadoEm:em},dados,custos:{referencias:[{id:produto,custo_referencia:corrigida?300:null,custo_referencia_em:corrigida?em.slice(0,10):null}],fontes:{referencias:f}},extra:{fontes:{encargos:f},encargos:[{id:'ENC-DEMO',codigo:'DEMO-TARIFA',plataforma:'mercado_livre',revisado_em:corrigida?em:null,categoria_financeira_id:corrigida?'CAT-DEMO':null}],eventos:[{canal,empresaId:empresa,situacao:parcial?'indisponivel':'lida',antigos:corrigida?0:5,verificacaoCompleta:corrigida}],fiscal:[]},agora});
}
function log(t,acao,em,motivo){t.historico.push({acao,em,motivo});}
function tarefa(v,agora){const em=new Date(agora).toISOString();return {...v,estado:'encaminhada_simulada',responsavel:AREAS[v.area],detectedEm:em,ultimaEvidenciaEm:em,prazoEm:new Date(agora+v.slaHoras*3600000).toISOString(),ocorrencias:1,ultimoResultado:'falha',historico:[{acao:'detectada_e_encaminhada_simulada',em,motivo:v.evidencia}],notificacaoEnviada:false};}
export function evoluirAuditoria(estado,comando,agora=Date.now()){
  if(!comando||typeof comando!=='object'||!Number.isFinite(agora))return erro('Comando inválido.');
  const s=structuredClone(estado),em=new Date(agora).toISOString();
  if(comando.tipo==='varrer'){
    if(!['pendencias','parcial','corrigida'].includes(comando.cenario)||Object.keys(comando).some(k=>!['tipo','cenario'].includes(k)))return erro('Somente cenários fictícios do laboratório.');
    const r=cenarioAuditoria(comando.cenario,agora);s.varreduras++;s.ultimaVarredura={em,cenario:comando.cenario,pendencias:r.pendencias.length,incertas:r.incertas.length};
    for(const v of r.verificacoes){
      let t=s.tarefas.find(x=>x.chave===v.chave);
      if(!t){if(v.status==='falha')s.tarefas.push(tarefa(v,agora));continue;}
      const antes=t.ultimoResultado;t.ultimoResultado=v.status;t.ultimaEvidenciaEm=em;t.evidencia=v.evidencia;
      if(v.status==='falha'){
        if(t.estado==='resolvida'){t.estado='encaminhada_simulada';t.ocorrencias++;t.prazoEm=new Date(agora+t.slaHoras*3600000).toISOString();log(t,'reaberta_simulada',em,v.evidencia);}
        else if(t.estado==='aguardando_verificacao'){t.estado='em_tratamento';log(t,'verificacao_falhou',em,v.evidencia);}
        else if(antes!==v.status)log(t,'falha_observada_novamente',em,v.evidencia);
      }else if(v.status==='ok'&&t.estado==='aguardando_verificacao'){t.estado='resolvida';t.resolvidaEm=em;log(t,'resolvida_por_releitura_simulada',em,v.evidencia);}
      else if(antes!==v.status)log(t,'resultado_'+v.status,em,v.evidencia);
    }
    // Não encerrar por falta de linha, escopo ausente ou consulta incompleta.
  }else if(['iniciar','solicitar_verificacao'].includes(comando.tipo)){
    if(Object.keys(comando).some(k=>!['tipo','chave','area','motivo'].includes(k))||!texto(comando.motivo))return erro('Informe justificativa de 10 a 1.000 caracteres.');
    const t=s.tarefas.find(x=>x.chave===comando.chave);if(!t||comando.area!==t.area)return erro('Pendência ou área funcional fictícia inválida.');
    if(comando.tipo==='iniciar'&&t.estado==='encaminhada_simulada')t.estado='em_tratamento';
    else if(comando.tipo==='solicitar_verificacao'&&t.estado==='em_tratamento')t.estado='aguardando_verificacao';
    else return erro('Transição de pendência inválida.');
    log(t,comando.tipo,em,comando.motivo.trim());
  }else return erro('Ações reais e encerramento manual não permitidos.');
  s.versao++;return {ok:true,estado:s};
}
export function resumoAuditoria(s,agora=Date.now()){
  const abertas=s.tarefas.filter(t=>t.estado!=='resolvida');
  return {abertas:abertas.length,criticas:abertas.filter(t=>t.prioridade===1).length,vencidas:abertas.filter(t=>Date.parse(t.prazoEm)<agora).length,resolvidas:s.tarefas.length-abertas.length,porArea:Object.entries(AREAS).map(([area,nome])=>({area,nome,total:abertas.filter(t=>t.area===area).length,vencidas:abertas.filter(t=>t.area===area&&Date.parse(t.prazoEm)<agora).length}))};
}
