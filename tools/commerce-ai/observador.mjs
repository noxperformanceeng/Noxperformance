// Motor independente de recomendações; não recebe escolhas humanas, nem chama APIs.
// Limites demonstrativos, não aprovados como política comercial da NOX.
import { contextoOperacional, avaliarJanela, diaOperacional } from './operacao.mjs';
export const POLITICA_OBSERVADOR=Object.freeze({versao:'observador-demo-1',idadeHoras:24,minDias:28,maxDias:56,minVisitas:500,minVendas:10,acosMax:0.025});
const n=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
const dia=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T12:00:00Z'))&&new Date(x+'T12:00:00Z').toISOString().slice(0,10)===x;
const dias=(a,b)=>(Date.parse(b+'T12:00:00Z')-Date.parse(a+'T12:00:00Z'))/86400000+1;
const recente=(v,agora)=>Number.isFinite(Date.parse(v))&&Date.parse(v)<=agora&&agora-Date.parse(v)<=POLITICA_OBSERVADOR.idadeHoras*3600000;
const rec=(codigo,prioridade,acao,titulo,motivo,evidencia=[],alternativas=[])=>({codigo,prioridade,acao,titulo,motivo,evidencia,alternativas});
const idOk=x=>typeof x==='string'&&Boolean(x.trim());
function metricasValidas(a,eventos,agora){
  const m=a.metricas;
  return !!m&&m.escopo==='anuncio'&&!a.variacao&&m.completas===true&&dia(m.de)&&dia(m.ate)&&m.ate<diaOperacional(agora)&&dias(m.de,m.ate)>=POLITICA_OBSERVADOR.minDias&&dias(m.de,m.ate)<=POLITICA_OBSERVADOR.maxDias&&recente(m.atualizadoEm,agora)&&
    [m.visitas,m.vendas,m.adsGasto,m.adsReceita].every(n)&&Number.isInteger(m.visitas)&&Number.isInteger(m.vendas)&&
    avaliarJanela(a,eventos,m.de,m.ate,agora).comparavel;
}
export function recomendar(a,{eventos=null,agora=Date.now()}={}){
  const r=[],faltas=[];
  const resultado=()=>({modo:'observador',politica:POLITICA_OBSERVADOR.versao,executavel:false,conta:a?.canal??null,anuncio:a?.anuncio??null,variacao:a?.variacao??'',recomendacoes:r,pendencias:faltas});
  if(!a||!Number.isFinite(agora)||![a.canal,a.anuncio,a.sku].every(idOk)){r.push(rec('identidade',1,'investigar','Confirmar identidade','Conta, anúncio e SKU precisam ser conhecidos.'));return resultado();}
  if(a.vinculoValidado!==true||a.produtoAtivo!==true){r.push(rec('cadastro',1,'investigar','Revisar vínculo anúncio × produto','Não inferir que o produto inativo no ERP está pausado na plataforma.'));return resultado();}
  if(!recente(a.atualizadoEm,agora)||!['ativo','pausado'].includes(a.situacao)){r.push(rec('sincronizacao',1,'investigar','Confirmar situação sincronizada','Status recente e reconhecido é obrigatório.'));return resultado();}
  if(!Array.isArray(eventos)||a.calendarioValidado!==true){r.push(rec('calendario',1,'investigar','Confirmar calendário operacional','Férias, feriados e atrasos podem invalidar comparações.'));return resultado();}
  const ctx=contextoOperacional(a,eventos,agora);
  if(ctx.indeterminado){r.push(rec('calendario',1,'investigar','Confirmar calendário operacional','O contexto não é determinável.'));return resultado();}
  if(ctx.vigentes.length){r.push(rec('excecao',1,'investigar','Proteger capacidade e reputação','Exceção em vigor; confirmar capacidade antes de decidir pausa, estoque ou prazo.',ctx.vigentes.map(e=>e.tipo),['manter até verificar capacidade','avaliar pausa ou prazo com responsável']));return resultado();}
  if(a.capacidadeConfirmada===true&&recente(a.capacidadeEm,agora)&&a.situacao==='ativo'&&n(a.estoqueFisico)&&a.estoqueFisico===0&&n(a.estoque)&&a.estoque>0){
    r.push(rec('risco_estoque',1,'pausar','Avaliar pausa preventiva','Estoque anunciado positivo e saldo físico confirmado zero; verificar capacidade de reposição.',[{estoqueAnunciado:a.estoque,saldoFisico:a.estoqueFisico}],['reduzir estoque','reavaliar prazo se reposição confirmada']));return resultado();
  }
  if(a.capacidadeConfirmada!==true||!recente(a.capacidadeEm,agora))faltas.push('Capacidade e estoque próprio não confirmados.');
  if(a.custosValidados!==true)faltas.push('Custo real, tarifas e margem não validados: decisão financeira bloqueada.');
  if(!metricasValidas(a,eventos,agora)){
    faltas.push('Faltam 4–8 semanas completas, comparáveis e recentes de métricas por anúncio.');
    r.push(rec('historico',2,'investigar','Completar histórico antes de otimizar','Não usar semana parcial, contador acumulado ou período excepcional como evidência.'));
    return resultado();
  }
  const m=a.metricas;
  const acos=m.adsReceita>0?m.adsGasto/m.adsReceita:null;
  const conversao=m.visitas>0?m.vendas/m.visitas:null;
  // A janela é hipótese descritiva, não atribuição causal. Nunca propõe preço ou orçamento.
  if(m.adsGasto>0&&m.visitas>=POLITICA_OBSERVADOR.minVisitas&&((acos!==null&&acos>POLITICA_OBSERVADOR.acosMax)||m.adsReceita===0)){
    r.push(rec('ads_diagnostico',2,'investigar','Investigar eficiência dos ADS','Conferir atribuição, campanha, termos, margem e vendas orgânicas antes de alterar verba.',[{acos,visitas:m.visitas,adsGasto:m.adsGasto,adsReceita:m.adsReceita,de:m.de,ate:m.ate}],['manter verba durante diagnóstico','avaliar teste controlado após margem validada']));
  }
  if(m.visitas>=POLITICA_OBSERVADOR.minVisitas&&m.vendas===0){
    r.push(rec('conversao',2,'investigar','Investigar ausência de conversão','Revisar compatibilidade, imagens, descrição, disponibilidade e oferta; não presumir que preço seja a causa.',[{visitas:m.visitas,vendas:m.vendas,conversao}]));
  }
  if(a.situacao==='ativo'&&!r.length&&m.vendas>=POLITICA_OBSERVADOR.minVendas&&a.capacidadeConfirmada===true&&recente(a.capacidadeEm,agora)&&n(a.estoqueFisico)&&a.estoqueFisico>0){
    r.push(rec('estabilidade',3,'manter','Manter e monitorar','Não há sinal suficiente neste recorte para justificar alteração; não confundir estabilidade com ótimo.',[{vendas:m.vendas,visitas:m.visitas,acos}],['reavaliar após nova janela comparável']));
  }
  if(!r.length)r.push(rec('evidencia_insuficiente',2,'investigar','Coletar evidência adicional','A ausência de alerta não comprova oportunidade nem segurança.'));
  return resultado();
}
// Comparação após recomendação congelada. Concordância não é acerto e divergência não é erro.
export function compararIntencao(analise,tentativa){
  if(!analise||!tentativa)return 'nao_comparavel';
  const acao=analise.recomendacoes[0]?.acao;
  if(!acao||acao==='investigar')return 'evidencia_insuficiente';
  return acao===tentativa.tipo?'alinhada':'divergente';
}
// Leitura real: não presume calendário, custo ou saldo físico. Não persiste nem envia dados.
export function triagemLeitura(leitura){
  const grupos=new Map();
  for(const x of leitura.linhas??[]){
    const g=grupos.get(x.canal)??{canal:x.canal,conta:x.conta,total:0,cadastro:0,sincronizacao:0,metricas:0,prioridades:[]};
    g.total++;
    const p=x.pendencias??[];
    const cadastro=p.some(v=>/cadastro|produto|SKU|não revisado|empresa do canal/i.test(v));
    const sync=p.some(v=>/situação remota|foto mais recente|foto antiga|preço sem leitura/i.test(v));
    const met=p.some(v=>/métricas|contador de visitas/i.test(v));
    if(cadastro)g.cadastro++;if(sync)g.sincronizacao++;if(met)g.metricas++;
    if(cadastro||sync||met)g.prioridades.push({anuncio:x.anuncio,variacao:x.variacao,sku:x.sku,prioridade:cadastro?1:sync?2:3,acao:cadastro?'Revisar cadastro/vínculo':sync?'Validar atualização':'Investigar qualidade das métricas',pendencias:p});
    grupos.set(x.canal,g);
  }
  return [...grupos.values()].map(g=>({...g,prioridades:g.prioridades.sort((a,b)=>a.prioridade-b.prioridade||String(a.anuncio).localeCompare(String(b.anuncio))).slice(0,5)}));
}
