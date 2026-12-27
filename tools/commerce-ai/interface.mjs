import {carregarMemoria,salvarMemoria,carregarObservacoes,observarIntencao} from './memoria-client.mjs';
import {estadoVazio,recuperarLicoes,METRICAS} from './memoria.mjs';
import { TIPOS, propor, decidir, arquivar } from './decisoes.mjs';
import { EVENTOS, ROTULOS_ESCOPO, diaOperacional, registrarEvento, encerrarEvento, cancelarEvento, situacaoEvento, contextoOperacional, avaliarJanela } from './operacao.mjs';
const el = id => document.getElementById(id);
const moeda = v => Number(v).toLocaleString('pt-BR', { style:'currency',currency:'BRL' });
import {cenarios} from './cenarios-observador.mjs';
const hoje = Date.now();
const anuncios=cenarios(hoje);
let fila = [], eventos = [], memoria=estadoVazio(), pronta=false, ocupada=false;
const texto = (tag, valor, classe) => { const n = document.createElement(tag); n.textContent = valor; if(classe)n.className=classe; return n; };
const mensagem = (id, resultado) => { const n = el(id); n.className = resultado.ok ? 'ok small' : 'error small'; n.textContent = resultado.ok ? 'Registro confirmado na memória local.' : resultado.erros.join(' '); };
anuncios.forEach((a,i)=>{ const o=texto('option',a.canal+' · '+a.titulo); o.value=String(i);el('anuncio').append(o); });
el('tipo').append(new Option('Manter sem alteração','manter'));
Object.entries(TIPOS).forEach(([k,t])=>{const o=texto('option',t.rotulo);o.value=k;el('tipo').append(o);});
function contexto() {
  const a=anuncios[Number(el('anuncio').value)];
  const itens=[['Situação',a.situacao],['SKU',a.sku],['Estoque anunciado',a.estoque],['Saldo confirmado',a.estoqueFisico],['Prazo',a.prazo+' dias'],['Preço',moeda(a.preco)],['ADS/dia',moeda(a.ads)],['Vínculo',a.vinculoValidado?'Validado':'Pendente'],['Custos',a.custosValidados?'Validados (fictício)':'Pendentes'],['Atualização',new Date(a.atualizadoEm).toLocaleString('pt-BR')]];
  el('contexto').replaceChildren(...itens.map(([k,v])=>{const d=document.createElement('div');d.append(texto('div',k,'muted small'),texto('strong',String(v)));return d;}));
}
function janelaAnalise(){const de=el('analise-de').value,ate=el('analise-ate').value;return de||ate?{de,ate}:null;}
function contextoExcecao(){
  const a=anuncios[Number(el('anuncio').value)],ctx=contextoOperacional(a,eventos);
  const div=el('contexto-excecao');
  div.replaceChildren(texto('p',ctx.vigentes.length?'Exceções vigentes: '+ctx.vigentes.map(e=>EVENTOS[e.tipo]+(e.situacao==='retomada_pendente'?' (retomada pendente)':'')).join(', '):'Sem exceções vigentes neste anúncio.',ctx.vigentes.length?'error':'ok'));
  if(ctx.programados.length)div.append(texto('p','Programadas: '+ctx.programados.map(e=>EVENTOS[e.tipo]+' em '+e.inicio).join(', '),'small'));
  const j=janelaAnalise();const n=el('comparabilidade');
  if(j){const r=avaliarJanela(a,eventos,j.de,j.ate);n.className=r.comparavel?'ok':'error';n.textContent=r.comparavel?'Janela sem exceções registradas.':r.motivo;}
  else n.textContent='Informe uma janela se a decisão se basear em métricas históricas.';
}
function entrada() { const t=TIPOS[el('tipo').value]??{rotulo:'Manter',valor:'manter'};el('entrada').hidden=t.valor!==undefined;el('valor').required=t.valor===undefined;el('rotulo-valor').textContent=t.rotulo;el('valor').value=''; }
function render() {
  renderAprendizado();
  el('resumo').textContent=fila.length+' decisões · '+fila.filter(d=>d.situacao==='aguardando_aprovacao').length+' aguardando aprovação';
  el('exportar').disabled=!fila.length&&!eventos.length;
  if(!fila.length){el('fila').replaceChildren(texto('li','Nenhuma decisão registrada.','muted'));return;}
  el('fila').replaceChildren(...fila.slice().reverse().map(d=>{
    const li=document.createElement('li'); const linha=document.createElement('div');linha.className='row between';
    linha.append(texto('strong',TIPOS[d.tipo].rotulo+' · '+d.canal+' / '+d.anuncio),texto('span',d.situacao.replaceAll('_',' '),'status'));
    li.append(linha,texto('p','Antes: '+(d.antes??'—')+' → Proposta: '+d.depois),texto('p',d.motivo,'decision-text'),texto('p','Aprovação: '+d.exige,'small muted'));
    const actions=document.createElement('div');actions.className='row';
    if(d.situacao==='aguardando_aprovacao') for(const [acao,rotulo] of [['aprovar','Aprovar simulação'],['rejeitar','Rejeitar']]){
      const b=texto('button',rotulo,acao==='rejeitar'?'secondary':'');b.type='button';b.onclick=()=>alterar(d.id,decidir(d,{acao,papel:el('papel').value,justificativa:el('razao').value,eventos}));actions.append(b);
    }
    if(d.situacao==='aprovada_simulacao'){const b=texto('button','Arquivar sem executar','secondary');b.type='button';b.onclick=()=>alterar(d.id,arquivar(d));actions.append(b);}
    li.append(actions,texto('div',d.historico.map(e=>e.evento+' · '+e.ator+' · '+new Date(e.em).toLocaleString('pt-BR')+(e.justificativa?' · '+e.justificativa:'')).join('\n'),'history'));return li;
  }));
}
function aplicarEstado(s){memoria=s;fila=s.decisoes;eventos=s.eventos;renderEventos();contextoExcecao();render();}
async function persistir(comando,id){
  if(!pronta||ocupada){mensagem(id,{ok:false,erros:['Memória indisponível ou registro em andamento.']});return false;}
  ocupada=true;
  try{const r=await salvarMemoria(comando,memoria.versao);mensagem(id,r);
    if(r.ok){aplicarEstado(r.estado);return true;}
    if(r.conflito){const atual=await carregarMemoria();if(atual.ok)aplicarEstado(atual.estado);else pronta=false;}
    return false;
  }finally{ocupada=false;}
}
async function alterar(id,r){if(!r.ok)return mensagem('resultado-fila',r);await persistir({tipo:'decisao',dado:r.decisao},'resultado-fila');}
let observando=false;
function exibirObservacoes(lista){
  const rotulos={alinhada:'Alinhada — não prova acerto',divergente:'Divergente — investigar',evidencia_insuficiente:'Evidência insuficiente para comparar',nao_comparavel:'Não comparável'};
  el('observacoes').replaceChildren(...lista.slice(0,10).map(o=>{
    const li=texto('li','');li.append(texto('strong',o.identidade.canal+' · '+o.identidade.sku+' · '+rotulos[o.comparacao]),texto('p','Intenção fictícia: '+(TIPOS[o.tentativa.tipo]?.rotulo??o.tentativa.tipo)+' | '+o.tentativa.motivo),...o.analise.recomendacoes.map(r=>texto('p','Motor: '+r.titulo+' — '+r.motivo)),...o.analise.pendencias.map(x=>texto('p',x,'small muted')),texto('p','Sem execução ou resultado observado · '+new Date(o.em).toLocaleString('pt-BR'),'small muted'));return li;
  }));
  el('obs-resumo').textContent=lista.length+' observações recentes (até 100 recuperadas).';
}
async function atualizarObservacoes(){const r=await carregarObservacoes();if(r.ok)exibirObservacoes(r.estado);else el('obs-resumo').textContent=r.erros.join(' ');}
el('form').addEventListener('submit',async e=>{
  e.preventDefault();if(!pronta||ocupada||observando)return mensagem('mensagem',{ok:false,erros:['Memória indisponível ou ocupada.']});
  observando=true;const a=anuncios[Number(el('anuncio').value)],tipo=el('tipo').value,modo=el('modo').value,valor=el('valor').value===''?null:Number(el('valor').value),motivo=el('motivo').value;
  try{
    const cap=await observarIntencao({id:crypto.randomUUID(),canal:a.canal,anuncio:a.anuncio,variacao:a.variacao,sku:a.sku,tipo,modo,valor,motivo,papel:el('papel').value},memoria.versao);
    if(!cap.ok){mensagem('mensagem',cap);if(cap.conflito){const atual=await carregarMemoria();if(atual.ok)aplicarEstado(atual.estado);}return;}
    await atualizarObservacoes();
    if(modo==='observador'){el('mensagem').textContent='Intenção capturada. Nenhuma proposta operacional criada.';el('mensagem').className='ok';return;}
    if(tipo==='manter'){el('mensagem').textContent='Intenção de manter registrada, sem alteração.';return;}
    const r=propor({anuncio:a,tipo,valor,motivo,modo,fila,eventos,janelaAnalise:janelaAnalise()});
    if(!r.ok)return mensagem('mensagem',r);
    if(await persistir({tipo:'decisao',dado:r.decisao},'mensagem'))el('motivo').value='';
  }finally{observando=false;}
});
el('anuncio').onchange=()=>{contexto();contextoExcecao();renderLicoes();};el('tipo').onchange=()=>{entrada();renderLicoes();};
el('exportar').onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify({ambiente:'simulacao',...memoria},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='nox-decisoes-simuladas.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
for(const [k,v] of Object.entries(EVENTOS)){const o=texto('option',v);o.value=k;el('evento-tipo').append(o);}
for(const [k,v] of Object.entries(ROTULOS_ESCOPO)){const o=texto('option',v);o.value=k;el('evento-escopo').append(o);}
el('evento-inicio').value=diaOperacional();
function listarReferencias(){
  const escopo=el('evento-escopo').value;
  el('evento-ref-bloco').hidden=escopo==='global';
  const v=[...new Set(anuncios.map(a=>escopo==='canal'?a.canal:a.sku))];
  el('evento-ref').replaceChildren(...v.map(x=>{const o=texto('option',x);o.value=x;return o;}));
}
function renderEventos(){
  el('eventos').replaceChildren(...(eventos.length?eventos.slice().reverse().map(e=>{
    const li=document.createElement('li'),sit=situacaoEvento(e);
    li.append(texto('strong',EVENTOS[e.tipo]+' · '+(e.referencia||'Toda a operação')),
      texto('p',e.inicio+' → '+(e.fimPrevisto??'sem fim previsto')+' · '+sit.replaceAll('_',' ')),
      texto('p',e.motivo,'decision-text'));
    if(sit!=='encerrado'){
      const b=texto('button',sit==='programado'?'Cancelar programação':'Confirmar retomada','secondary');b.type='button';
      b.onclick=async()=>{const args={motivo:el('retomada-motivo').value,papel:el('papel').value,confirmado:el('retomada-confirmada').checked};
        const r=sit==='programado'?cancelarEvento(e,args):encerrarEvento(e,args);if(!r.ok)return mensagem('evento-msg',r);
        if(await persistir({tipo:'evento',dado:r.evento},'evento-msg')){el('retomada-confirmada').checked=false;el('retomada-motivo').value='';}
      };li.append(b);
    }
    return li;
  }):[texto('li','Nenhuma exceção registrada na memória.','muted')]));
}
el('evento-escopo').onchange=listarReferencias;
el('evento-form').onsubmit=async e=>{e.preventDefault();const r=registrarEvento({tipo:el('evento-tipo').value,escopo:el('evento-escopo').value,referencia:el('evento-ref').value,inicio:el('evento-inicio').value,fimPrevisto:el('evento-fim').value,motivo:el('evento-motivo').value,papel:el('papel').value});if(!r.ok)return mensagem('evento-msg',r);if(await persistir({tipo:'evento',dado:r.evento},'evento-msg'))el('evento-motivo').value='';};
for(const k of ['analise-de','analise-ate'])el(k).oninput=contextoExcecao;
contexto();entrada();listarReferencias();renderEventos();contextoExcecao();render();

function renderLicoes(){
  const a=anuncios[Number(el('anuncio').value)];
  const l=recuperarLicoes(memoria,{canal:a.canal,sku:a.sku,tipo:el('tipo').value});
  el('licoes').replaceChildren(...(l.length?l.map(x=>texto('li',x.orientacao+' — '+(x.resultado?'comparação hipotética: '+METRICAS[x.resultado.metrica]+' Δ '+x.resultado.diferenca:'orientação humana, sem resultado medido'))):[texto('li','Nenhuma orientação revisada para este contexto.','muted')]));
}
function renderAprendizado(){
  const sel=el('revisao-decisao'),anterior=sel.value;
  sel.replaceChildren(...fila.filter(d=>['rejeitada','arquivada_sem_execucao'].includes(d.situacao)).map(d=>{const o=texto('option',TIPOS[d.tipo].rotulo+' · '+d.canal+' · '+d.id.slice(0,8));o.value=d.id;return o;}));
  if([...sel.options].some(o=>o.value===anterior))sel.value=anterior;
  el('memoria-resumo').textContent=memoria.revisoes.length+' revisões · '+memoria.resultados.length+' comparações hipotéticas · versão '+memoria.versao;
  el('revisoes').replaceChildren(...memoria.revisoes.slice().reverse().map(r=>texto('li',r.classificacao+' · '+r.decisaoId.slice(0,8)+' · '+(r.orientacao??'Descartada')+' · '+r.justificativa)));
  renderLicoes();
}
for(const [k,v] of Object.entries(METRICAS)){const o=texto('option',v);o.value=k;el('resultado-metrica').append(o);}
el('revisao-form').onsubmit=async e=>{e.preventDefault();await persistir({tipo:'revisao',decisaoId:el('revisao-decisao').value,papel:el('papel').value,classificacao:el('revisao-classe').value,orientacao:el('revisao-orientacao').value,justificativa:el('revisao-justificativa').value},'revisao-msg');};
const periodo=p=>({de:el(p+'-de').value,ate:el(p+'-ate').value,valor:el(p+'-valor').valueAsNumber,amostra:el(p+'-amostra').valueAsNumber});
el('resultado-form').onsubmit=async e=>{e.preventDefault();await persistir({tipo:'resultado',decisaoId:el('revisao-decisao').value,papel:el('papel').value,metrica:el('resultado-metrica').value,antes:periodo('antes'),depois:periodo('depois'),fonte:el('resultado-fonte').value,limitacoes:el('resultado-limitacoes').value},'resultado-msg');};
const inicial=await carregarMemoria();
if(inicial.ok){pronta=true;aplicarEstado(inicial.estado);await atualizarObservacoes();el('memoria-status').textContent='Memória local conectada — registros sobrevivem ao reinício.';el('memoria-status').className='ok';}
else{el('memoria-status').textContent=inicial.erros.join(' ');el('memoria-status').className='error';}
