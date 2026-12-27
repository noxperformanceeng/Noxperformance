// Coordenador determinístico: somente leitura, priorização e orientações fictícias.
// Não substitui guardas de cada especialista nem calcula impacto financeiro.
import {contextoOperacional,situacaoEvento} from './operacao.mjs';
import {TIPOS} from './decisoes.mjs';
import {AREAS} from './auditoria.mjs';
export const POLITICA_DIRETOR=Object.freeze({versao:'diretor-demo-1',limite:3,idadeHoras:24,atrasoCriticoHoras:24,reincidencias:2});
const horas=3600000;
const chave=(...v)=>JSON.stringify(v);
const recente=(v,agora)=>Number.isFinite(Date.parse(v))&&Date.parse(v)<=agora&&agora-Date.parse(v)<=POLITICA_DIRETOR.idadeHoras*horas;
const escopo=(empresa,canal)=>[empresa??null,canal??null];
const ordem=(a,b)=>a.prioridade-b.prioridade||a.chave.localeCompare(b.chave);
const financeiro=new Set(['preco','ads','promocao']);
const carteira=['operacao','observador','memoria','comercial','rentabilidade','industrial','auditoria','engenharia','lancamentos'];
export function coordenar({modo='leitura',memoria=null,observacoes=null,auditoria=null,estadoAuditoria=null,comercial=null,custos=null,industrial=null,triagem=null,engenharia=null,lancamentos=null,diretrizes=[],agora=Date.now()}={}){
  if(!['leitura','laboratorio'].includes(modo)||!Number.isFinite(agora))throw Error('Contexto inválido.');
  const lab=modo==='laboratorio',candidatas=[],delegadas=new Map(),bloqueios=new Set(),cobertura={};
  const marcar=(k,x)=>{cobertura[k]=x?'recebido (cobertura não integral)':'não consultado';};
  for(const [k,v] of Object.entries({operacao:lab&&memoria,observador:lab?observacoes:triagem,memoria:lab&&memoria,comercial,rentabilidade:custos,industrial,engenharia,lancamentos,auditoria:lab?estadoAuditoria:auditoria}))marcar(k,v);
  function delegar(area,empresa,canal,motivo,n=1){if(!Number.isInteger(n)||n<=0)return;const k=chave(area,...escopo(empresa,canal),motivo);const anterior=delegadas.get(k);delegadas.set(k,{area,empresaId:empresa??null,canal:canal??null,motivo,total:(anterior?.total??0)+n});}
  function abrir({tipo,ref,prioridade,titulo,contexto,pergunta,recomendacao,alternativa,assinatura}){
    const k=chave(tipo,ref),versao=chave(POLITICA_DIRETOR.versao,k,assinatura);
    candidatas.push({chave:k,versao,tipo,prioridade,titulo,contexto,pergunta,recomendacao,alternativa,opcoes:['priorizar','devolver'],executavel:false});
  }
  // Real: dados da sessão não são a fila persistente, não há SLA comprovado.
  if(auditoria&&!lab){
    if(!recente(auditoria.em,agora))bloqueios.add('Data da auditoria ausente ou antiga: reconsultar antes de interpretar.');
    for(const p of auditoria.pendencias??[])delegar(AREAS[p.area]??'Auditoria',p.escopo.empresaId,p.escopo.canal,p.titulo);
    if(auditoria.incertas?.length)bloqueios.add('Auditoria inconclusiva em '+auditoria.incertas.length+' verificações; não certifica a base.');
  }
  // Local: agrupa tarefas críticas vencidas/reincidentes no escopo da área e empresa/conta.
  if(lab&&estadoAuditoria){
    const grupos=new Map();
    for(const t of estadoAuditoria.tarefas??[]){
      if(t.estado==='resolvida')continue;
      const e=t.escopo,area=AREAS[t.area]??t.responsavel;
      const vencido=Number.isFinite(Date.parse(t.prazoEm))&&agora-Date.parse(t.prazoEm)>=POLITICA_DIRETOR.atrasoCriticoHoras*horas;
      const critico=t.prioridade===1&&(vencido||t.ocorrencias>=POLITICA_DIRETOR.reincidencias);
      if(!critico){delegar(area,e.empresaId,e.canal,t.titulo);continue;}
      const k=chave(t.area,...escopo(e.empresaId,e.canal)),g=grupos.get(k)??{area,empresa:e.empresaId,canal:e.canal,tarefas:[]};g.tarefas.push(t);grupos.set(k,g);
    }
    for(const [k,g] of grupos){
      const ts=g.tarefas.sort((a,b)=>a.chave.localeCompare(b.chave));
      abrir({tipo:'impasse',ref:k,prioridade:1,titulo:'Destravar pendências críticas · '+g.area,contexto:(g.empresa??'Escopo geral')+' · '+(g.canal??'Sem conta específica')+' · '+ts.length+' pendência(s) vencidas ou reincidentes. Causa e impacto econômico não confirmados.',pergunta:'Priorizar investigação e recursos da área?',recomendacao:'Priorizar tratamento e exigir nova evidência.',alternativa:'Devolver à área com justificativa; nenhum item é encerrado.',assinatura:ts.map(t=>[t.chave,t.estado,t.ocorrencias,t.prazoEm,t.ultimoResultado,t.evidencia])});
    }
  }
  if(comercial)for(const c of comercial.contas??[]){
    for(const [frente,f] of Object.entries(c.frentes??{}))delegar('Marketplace',null,c.canal,'Investigar '+frente+' (sem alterar anúncios ou ADS)',f.total);
    if(c.bloqueados)delegar('TI / Marketplace',null,c.canal,'Validar evidência comercial',c.bloqueados);
    if(c.adsConta?.situacao==='bloqueado')delegar('Marketplace',null,c.canal,'Verificar histórico ADS da conta');
    else if(c.adsConta)delegar('Marketplace',null,c.canal,'Revisar ADS de conta sem atribuição por item');
  }
  if(custos)for(const c of custos){
    delegar('Custos / Financeiro',c.empresaId,c.canal,'Homologar custo e despesas por CNPJ',c.anuncios);
    if(c.anuncios>0)bloqueios.add('Precificação real não liberada por referência global de custo.');
  }
  if(industrial)for(const e of industrial.empresas??[])delegar('Compras / Engenharia',e.empresaId,null,'Validar origem industrial; candidato não é custo homologado',Math.max(1,e.folhasSemCandidato?.length??0));
  // Alteração técnica gera tarefas de revisão; somente escalação explícita pede atenção executiva.
  if(engenharia?.executavel===false&&engenharia.id&&engenharia.resumo){
    for(const p of engenharia.pendencias??[])delegar(p.area,null,null,p.texto);
    for(const b of engenharia.bloqueios??[])bloqueios.add(b);
    if(engenharia.escalonar===true)abrir({tipo:'alteracao_tecnica',ref:engenharia.id,prioridade:2,titulo:'Priorizar revisão de alteração técnica',contexto:engenharia.resumo.fichas+' fichas e '+engenharia.resumo.anuncios+' linhas de anúncio potencialmente afetadas; custos e prazos não validados.',pergunta:'Priorizar a revisão multidisciplinar?',recomendacao:'Encaminhar às áreas para validar antes de promover a revisão.',alternativa:'Devolver para reavaliação. Nenhuma alteração será realizada.',assinatura:engenharia.assinatura});
  }
  // Lançamentos: delega somente as próximas etapas, sem confundir evidência local com aprovação.
  for(const l of (Array.isArray(lancamentos)?lancamentos:[])){
    if(l?.executavel!==false||!l.id)continue;
    for(const p of l.pendencias??[])delegar(p.area,p.empresa,p.canal,p.texto);
    for(const b of l.bloqueios??[])bloqueios.add(b);
    if(l.escalonar===true||l.atrasado===true)abrir({tipo:'lancamento',ref:l.id,prioridade:l.atrasado?1:2,titulo:'Priorizar revisão de lançamento · '+l.nome,contexto:l.informadas+' de '+l.total+' etapas com evidência local; lançamento não liberado.',pergunta:'Priorizar recursos para remover impedimentos?',recomendacao:'Encaminhar próximas etapas às áreas e confirmar evidências.',alternativa:'Replanejar o projeto, sem publicar.',assinatura:[l.assinatura,l.atrasado,l.etapas.map(e=>[e.id,e.estado,e.ultimo])]});
  }
  // Observador de leitura é sobreposto à auditoria: não somar nem duplicar a mesma tarefa.
  if(triagem&&!auditoria)for(const g of triagem)delegar('Cadastro / Marketplace',null,g.canal,'Triagem observador; revisar linhas sinalizadas',g.prioridades?.length??0);
  if(lab&&memoria){
    for(const e of memoria.eventos??[])if(situacaoEvento(e,agora)==='retomada_pendente'){
      abrir({tipo:'retomada',ref:e.id,prioridade:1,titulo:'Validar retomada de operação',contexto:e.tipo+' · '+e.escopo+' '+e.referencia+' · fim previsto '+e.fimPrevisto,pergunta:'Priorizar confirmação das condições de retomada?',recomendacao:'Manter bloqueios e pedir confirmação de capacidade.',alternativa:'Devolver à área; bloqueio continua até confirmação no calendário.',assinatura:[e.id,e.fimPrevisto,e.encerradoEm,e.historico]});
    }
    for(const d of memoria.decisoes??[]){
      if(d.situacao!=='aguardando_aprovacao')continue;
      const ctx=contextoOperacional({canal:d.canal,sku:d.evidencia?.sku},memoria.eventos,agora);
      const pendenciaCritica=(estadoAuditoria?.tarefas??[]).some(t=>t.estado!=='resolvida'&&t.prioridade===1&&(!t.escopo.canal||t.escopo.canal===d.canal));
      const invalida=pendenciaCritica||!recente(d.criadoEm,agora)||!recente(d.evidencia?.atualizadoEm,agora)||ctx.indeterminado||ctx.assinatura!==d.evidencia?.contextoOperacional?.assinatura||d.evidencia?.vinculoValidado!==true||d.evidencia?.produtoAtivo!==true;
      if(invalida||financeiro.has(d.tipo)){
        delegar(financeiro.has(d.tipo)?'Rentabilidade / Marketplace':'Marketplace',null,d.canal,'Revalidar proposta '+(TIPOS[d.tipo]?.rotulo??d.tipo)+' com evidência atual e guardas especializadas');continue;
      }
      if(d.exige!=='diretor'){delegar('Marketplace',null,d.canal,'Tratar proposta operacional no módulo de origem');continue;}
      abrir({tipo:'proposta',ref:d.id,prioridade:2,titulo:TIPOS[d.tipo]?.rotulo??d.tipo,contexto:d.canal+' · '+d.anuncio+' · '+String(d.antes)+' → '+String(d.depois)+' · '+d.motivo,pergunta:'Priorizar análise supervisionada desta proposta?',recomendacao:'Revisar na área de origem com capacidade confirmada.',alternativa:'Devolver para revisão. Nenhuma alteração será feita.',assinatura:[d,ctx.assinatura]});
    }
    // Intenções humanas nunca promovem uma recomendação; revisões são evidência limitada.
    for(const o of (observacoes??[]).filter(x=>x.comparacao==='divergente'))delegar('Aprendizado / Marketplace',null,o.identidade?.canal,'Investigar divergência sem presumir erro humano ou acerto do agente');
    const revisadas=new Set((memoria.revisoes??[]).map(x=>x.decisaoId));
    for(const d of (memoria.decisoes??[]).filter(d=>['rejeitada','arquivada_sem_execucao'].includes(d.situacao)&&!revisadas.has(d.id)))delegar('Aprendizado / Marketplace',null,d.canal,'Revisar decisão encerrada; sem promoção automática de regra');
  }
  if(!lab)bloqueios.add('Sem fila de tarefas homologada, calendário validado ou autorização de escrita: nenhuma decisão operacional liberada.');
  const todas=candidatas.sort(ordem),respondidas=todas.filter(c=>diretrizes.some(d=>d.chave===c.chave&&d.versao===c.versao&&recente(d.em,agora))),fila=todas.filter(c=>!respondidas.includes(c));
  return {modo,executavel:false,politica:POLITICA_DIRETOR.versao,em:new Date(agora).toISOString(),cobertura:Object.fromEntries(carteira.map(k=>[k,cobertura[k]])),decisoes:fila.slice(0,POLITICA_DIRETOR.limite),totalDecisoes:fila.length,outrasDecisoes:Math.max(0,fila.length-POLITICA_DIRETOR.limite),respondidas:respondidas.length,delegadas:[...delegadas.values()],bloqueios:[...bloqueios],nota:'Contagens por regra/frente podem se sobrepor. Orientações não fecham tarefas nem aprovam ações.'};
}
export function validarDiretriz(relatorio,entrada,agora=Date.now()){
  const erro=m=>({ok:false,erros:[m]});
  if(relatorio.modo!=='laboratorio'||!entrada||Object.keys(entrada).some(k=>!['id','chave','versao','escolha','motivo'].includes(k))||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(entrada.id??'')||!['priorizar','devolver'].includes(entrada.escolha)||typeof entrada.motivo!=='string'||entrada.motivo.length>1000||entrada.escolha==='devolver'&&entrada.motivo.trim().length<10)return erro('Orientação fictícia inválida; devolução exige justificativa.');
  const item=relatorio.decisoes.find(x=>x.chave===entrada.chave&&x.versao===entrada.versao);
  if(!item)return {...erro('Contexto mudou, item já respondido ou fora da fila atual. Recarregue.'),conflito:true};
  return {ok:true,diretriz:{...entrada,motivo:entrada.motivo.trim(),tipo:item.tipo,titulo:item.titulo,em:new Date(agora).toISOString(),origem:'diretor_ficticio',executada:false}};
}
