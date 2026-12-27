// Orquestração de homologação, sem execução. Dados reais somente na memória do processo/aba.
import {consultar,consolidar,selecaoConhecida} from './leitura.mjs';
import {auditarERP} from './auditoria.mjs';
import {analisarComercial} from './comercial.mjs';
import {diagnosticarCustos} from './rentabilidade.mjs';
import {diagnosticarIndustrial} from './custos-industriais.mjs';
import {triagemLeitura} from './observador.mjs';
import {coordenar} from './diretor.mjs';
export const POLITICA_HOMOLOGACAO=Object.freeze({versao:'homologacao-1',contasML:2,contasShopee:1,empresas:2,maxGET:180,timeoutMs:120000,maxAvaliacoes:100});
const PROJETO='https://qijeqdfhwwruhoruvvgb.supabase.co';
const tabelas=new Set(['canais_venda','anuncios','produtos','ml_itens','ml_anuncio_semana','ml_full_estoque','shopee_item_dia','empresas','encargos_tipos','impostos_mes','ml_contas','ml_eventos','produto_estrutura','produto_usinagem','estoque_movimentos','nfe_entrada','pedidos_compra','shopee_ads_dia']);
const id=x=>String(x??'');
const numerico=x=>/^\d+$/.test(id(x));
const ch=(...xs)=>JSON.stringify(xs);
// Defesa adicional: só GET na Data API, tabela conhecida, sem corpo, cookies, redirects, RPC ou APIs das lojas.
export function transporteObservador({fetchFn=fetch,maxGET=POLITICA_HOMOLOGACAO.maxGET}={}){
  let chamadas=0;
  const buscar=async(url,op={})=>{
    const u=new URL(url);
    if(u.origin!==PROJETO||u.username||u.password||u.hash||!/^\/rest\/v1\/[a-z_]+$/.test(u.pathname)||!tabelas.has(u.pathname.split('/').at(-1))||op.method!=='GET'||op.body!=null||op.credentials!=='omit'||op.redirect!=='error'||op.cache!=='no-store')throw Error('Transporte observador bloqueou operação.');
    if(u.searchParams.getAll('select').length!==1||!selecaoConhecida(u.pathname.split('/').at(-1),u.searchParams.get('select')))throw Error('Seleção explícita de colunas obrigatória.');
    if(chamadas>=maxGET)throw Error('Limite de consultas atingido.');
    chamadas++;return fetchFn(url,op);
  };
  return {buscar,contagem:()=>Math.min(chamadas,maxGET)};
}
export function escopoConfirmado(canais,esperados){
  if(!Array.isArray(canais)||!Array.isArray(esperados)||esperados.length!==3||new Set(esperados.map(id)).size!==3||esperados.some(x=>!numerico(x)))return false;
  return canais.length===3&&new Set(canais.map(x=>id(x.id))).size===3&&canais.every(x=>esperados.map(id).includes(id(x.id))&&numerico(x.empresa_id))&&new Set(canais.map(x=>id(x.empresa_id))).size===2&&canais.filter(x=>x.plataforma==='mercado_livre').length===2&&canais.filter(x=>x.plataforma==='shopee').length===1;
}
export async function rodarHomologacao({token,chavePublica,contas,produtoIndustrial=null,fetchFn=fetch,sinal,agora=Date.now(),identidadeObservador=null}={}){
  if(!Array.isArray(contas)||contas.length!==3||new Set(contas.map(id)).size!==3||contas.some(x=>!numerico(x)))throw Error('Informe os três IDs de canal da homologação.');
  const transporte=transporteObservador({fetchFn});
  const limite=AbortSignal.timeout(POLITICA_HOMOLOGACAO.timeoutMs),signal=sinal?AbortSignal.any([sinal,limite]):limite;
  const r=await consultar({token,chavePublica,agora,fetchFn:transporte.buscar,sinal:signal,contasPermitidas:contas.map(id),identidadeObservador,historicoComercial:true,diagnosticoCustos:true,auditoriaERP:true,produtoIndustrial});
  if(signal.aborted)throw Error('Coleta cancelada ou tempo limite excedido.');
  const relatorio=avaliarSnapshot(r,{contas,agora,origem:'rest_autenticada'});
  return {...relatorio,chamadasGET:transporte.contagem()};
}
export function avaliarSnapshot(r,{contas,agora=Date.now(),origem='amostra_sql'}={}){
  if(!r||!Number.isFinite(agora)||!['rest_autenticada','amostra_sql','teste'].includes(origem))throw Error('Snapshot inválido.');
  const canais=r.dados?.canais??[],encontrados=escopoConfirmado(canais,contas)&&r.fontes?.canais?.situacao==='lida';
  const em=Date.parse(r.consultadoEm),recente=Number.isFinite(em)&&em<=agora&&agora-em<=3600000;
  // O manifesto das contas deve corresponder exatamente: não processar uma conta inesperada.
  if(!encontrados||!recente)return {modo:'observador',origem,versao:POLITICA_HOMOLOGACAO.versao,executavel:false,estado:'bloqueado',motivo:'Escopo das três contas ou data da consulta não confirmado. Nenhuma análise liberada.',contas:[],fontes:[],candidatas:[],bloqueios:['Confirmar escopo e repetir a leitura.'],diretor:null};
  const permitidos=new Set(contas.map(id));
  for(const [k,rows] of Object.entries(r.dados??{})){
    if(!Array.isArray(rows))throw Error('Fonte inválida.');
    if(k!=='canais'&&rows.some(x=>x.canal_id!==undefined&&!permitidos.has(id(x.canal_id))))throw Error('Registro fora do escopo.');
  }
  const empresas=new Set(canais.map(c=>id(c.empresa_id)));
  const validaCanal=rows=>!(rows??[]).some(x=>!permitidos.has(id(x.canal_id??x.canal)));
  const validaEmpresa=rows=>!(rows??[]).some(x=>!empresas.has(id(x.empresa_id??x.empresaId??x.id)));
  if(!validaCanal(r.comercial?.linhasHistorico)||!validaCanal(r.comercial?.linhasShopeeAds)||!validaEmpresa(r.custos?.empresas)||!validaEmpresa(r.auditoria?.fiscal)||!validaCanal(r.auditoria?.eventos)||!validaEmpresa(r.auditoria?.eventos)||r.industrial?.empresas?.some(e=>!empresas.has(id(e))))throw Error('Diagnóstico adicional fora do escopo.');
  const leitura=consolidar(r,em),triagem=triagemLeitura(leitura);
  const comercial=r.comercial?analisarComercial({leitura,...r.comercial,eventos:null,calendariosValidados:[],agora:em}):null;
  const custos=r.custos?diagnosticarCustos({leitura,...r.custos}):null;
  const industrial=r.industrial?diagnosticarIndustrial(r.industrial):null;
  const auditoria=auditarERP({leitura,dados:r.dados,custos:r.custos,industrial,extra:r.auditoria,agora:em});
  const diretor=coordenar({modo:'leitura',auditoria,comercial,custos,industrial,triagem,agora});
  const fontes=Object.entries(r.fontes??{}).map(([fonte,f])=>({fonte,situacao:f.situacao,linhas:f.linhas??null}));
  for(const [prefixo,colecao] of [['custos',r.custos?.fontes],['auditoria',r.auditoria?.fontes],['histórico ML',r.comercial?.fontesHistorico],['ADS Shopee',r.comercial?.fontesShopeeAds]])for(const [k,f] of Object.entries(colecao??{}))fontes.push({fonte:prefixo+' · '+k,situacao:f.situacao,linhas:f.linhas??null});
  const bloqueios=['Modo observador: nenhuma ação real, nenhuma estimativa de lucro.','Calendário real não validado (incluindo férias Shopee).','Memória e comparação de decisões reais ainda não integradas; nenhuma decisão do Caio é verdade automática.'];
  if(!fontes.length||fontes.some(x=>x.situacao!=='lida'))bloqueios.push('Fontes vazias, parciais ou indisponíveis: cobertura não confirmada.');
  if(!industrial?.completo)bloqueios.push('Estrutura industrial não consultada integralmente; uma raiz por coleta.');
  if(origem!=='rest_autenticada')bloqueios.push('Amostra fora da sessão REST autenticada; não comprova permissões RLS ou cobertura.');
  const candidatas=[];
  // Comparáveis para revisão independente: achados de auditoria com falha, nunca execução.
  for(const p of auditoria.pendencias)candidatas.push({chave:p.chave,tipo:'auditoria',prioridade:p.prioridade,empresaId:p.escopo.empresaId,canal:p.escopo.canal,titulo:p.titulo,evidencia:p.evidencia,area:p.area,executavel:false});
  for(const c of comercial?.contas??[])for(const [frente,f] of Object.entries(c.frentes??{}))for(const s of f.prioridades??[])candidatas.push({chave:ch('comercial',c.canal,s.anuncio,s.codigo),tipo:'comercial',prioridade:s.prioridade,empresaId:canais.find(x=>id(x.id)===id(c.canal))?.empresa_id??null,canal:c.canal,titulo:s.titulo,evidencia:s.motivo+' · '+s.qualidade,area:frente,executavel:false});
  const unicas=[...new Map(candidatas.map(c=>[c.chave,c])).values()].sort((a,b)=>a.prioridade-b.prioridade||a.chave.localeCompare(b.chave));
  return {modo:'observador',origem,versao:POLITICA_HOMOLOGACAO.versao,executavel:false,estado:'observado_com_restricoes',em:r.consultadoEm,contas:canais.map(c=>({id:id(c.id),empresaId:id(c.empresa_id),plataforma:c.plataforma,linhas:leitura.linhas.filter(x=>id(x.canal)===id(c.id)).length})),fontes,candidatas:unicas,bloqueios,diretor,indicadores:{linhas:leitura.linhas.length,pendencias:auditoria.pendencias.length,inconclusivas:auditoria.incertas.length,sinaisComerciais:unicas.filter(x=>x.tipo==='comercial').length,precosLiberados:0}};
}
// Julgamentos da sessão, ligados a uma coleta e evidência; não definem política nem executam ação.
export function avaliarCandidata(relatorio,avaliacoes,{chave,resultado,justificativa,referencia}={},agora=Date.now()){
  if(relatorio?.estado!=='observado_com_restricoes'||relatorio.origem!=='rest_autenticada'||!Number.isFinite(agora)||!Array.isArray(avaliacoes)||avaliacoes.length>=POLITICA_HOMOLOGACAO.maxAvaliacoes||!['procedente','improcedente','inconclusiva'].includes(resultado)||typeof justificativa!=='string'||justificativa.trim().length<10||justificativa.length>500||typeof referencia!=='string'||referencia.trim().length<5||referencia.length>200)return {ok:false,erro:'Informe parecer e referência de evidência; somente sessão real autenticada.'};
  const c=relatorio.candidatas.find(x=>x.chave===chave);
  if(!c||avaliacoes.some(a=>a.coleta===relatorio.em&&a.chave===chave))return {ok:false,erro:'Achado já avaliado ou ausente da coleta.'};
  const avaliacao={coleta:relatorio.em,chave,tipo:c.tipo,empresaId:c.empresaId,canal:c.canal,resultado,justificativa:justificativa.trim(),referencia:referencia.trim(),em:new Date(agora).toISOString(),origem:'parecer_manual_nao_autenticado',executavel:false};
  return {ok:true,avaliacao};
}
export function metricasValidacao(avaliacoes=[]){
  const procedentes=avaliacoes.filter(x=>x.resultado==='procedente').length,improcedentes=avaliacoes.filter(x=>x.resultado==='improcedente').length,inconclusivas=avaliacoes.filter(x=>x.resultado==='inconclusiva').length;
  return {procedentes,improcedentes,inconclusivas,total:avaliacoes.length,taxaParecerFavoravel:procedentes+improcedentes?procedentes/(procedentes+improcedentes):null,nota:'Pareceres manuais na amostra avaliada, não acurácia geral, comparação causal ou autorização de autonomia.'};
}
