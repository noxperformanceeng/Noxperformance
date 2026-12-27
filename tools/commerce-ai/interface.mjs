import { TIPOS, propor, decidir, arquivar } from './decisoes.mjs';
const el = id => document.getElementById(id);
const moeda = v => Number(v).toLocaleString('pt-BR', { style:'currency',currency:'BRL' });
const hoje = Date.now();
const base = { variacao:'', situacao:'ativo', prazo:2, estoque:3, estoqueFisico:5, preco:799, ads:12, promocao:null, vinculoValidado:true, produtoAtivo:true, custosValidados:true, custo:400, taxasPct:.2, atualizadoEm:new Date(hoje).toISOString(), ultimoReajusteEm:new Date(hoje-10*86400000).toISOString() };
const anuncios = [
  {...base, canal:'ML-DEMO-A', anuncio:'DEMO-001', titulo:'Intake demonstrativo A'},
  {...base, canal:'ML-DEMO-B', anuncio:'DEMO-002', titulo:'Intake demonstrativo B', custosValidados:false, vinculoValidado:false},
  {...base, canal:'SHOPEE-DEMO', anuncio:'DEMO-003', titulo:'Kit demonstrativo C', situacao:'pausado', atualizadoEm:new Date(hoje-3*86400000).toISOString()}
];
let fila = [];
const texto = (tag, valor, classe) => { const n = document.createElement(tag); n.textContent = valor; if(classe)n.className=classe; return n; };
const mensagem = (id, resultado) => { const n = el(id); n.className = resultado.ok ? 'ok small' : 'error small'; n.textContent = resultado.ok ? 'Registro atualizado apenas no simulador.' : resultado.erros.join(' '); };
anuncios.forEach((a,i)=>{ const o=texto('option',a.canal+' · '+a.titulo); o.value=String(i);el('anuncio').append(o); });
Object.entries(TIPOS).forEach(([k,t])=>{const o=texto('option',t.rotulo);o.value=k;el('tipo').append(o);});
function contexto() {
  const a=anuncios[Number(el('anuncio').value)];
  const itens=[['Situação',a.situacao],['Estoque anunciado',a.estoque],['Saldo confirmado',a.estoqueFisico],['Prazo',a.prazo+' dias'],['Preço',moeda(a.preco)],['ADS/dia',moeda(a.ads)],['Vínculo',a.vinculoValidado?'Validado':'Pendente'],['Custos',a.custosValidados?'Validados (fictício)':'Pendentes'],['Atualização',new Date(a.atualizadoEm).toLocaleString('pt-BR')]];
  el('contexto').replaceChildren(...itens.map(([k,v])=>{const d=document.createElement('div');d.append(texto('div',k,'muted small'),texto('strong',String(v)));return d;}));
}
function entrada() { const t=TIPOS[el('tipo').value];el('entrada').hidden=t.valor!==undefined;el('valor').required=t.valor===undefined;el('rotulo-valor').textContent=t.rotulo;el('valor').value=''; }
function render() {
  el('resumo').textContent=fila.length+' decisões · '+fila.filter(d=>d.situacao==='aguardando_aprovacao').length+' aguardando aprovação';
  el('exportar').disabled=!fila.length;
  if(!fila.length){el('fila').replaceChildren(texto('li','Nenhuma decisão registrada.','muted'));return;}
  el('fila').replaceChildren(...fila.slice().reverse().map(d=>{
    const li=document.createElement('li'); const linha=document.createElement('div');linha.className='row between';
    linha.append(texto('strong',TIPOS[d.tipo].rotulo+' · '+d.canal+' / '+d.anuncio),texto('span',d.situacao.replaceAll('_',' '),'status'));
    li.append(linha,texto('p','Antes: '+(d.antes??'—')+' → Proposta: '+d.depois),texto('p',d.motivo,'decision-text'),texto('p','Aprovação: '+d.exige,'small muted'));
    const actions=document.createElement('div');actions.className='row';
    if(d.situacao==='aguardando_aprovacao') for(const [acao,rotulo] of [['aprovar','Aprovar simulação'],['rejeitar','Rejeitar']]){
      const b=texto('button',rotulo,acao==='rejeitar'?'secondary':'');b.type='button';b.onclick=()=>alterar(d.id,decidir(d,{acao,papel:el('papel').value,justificativa:el('razao').value}));actions.append(b);
    }
    if(d.situacao==='aprovada_simulacao'){const b=texto('button','Arquivar sem executar','secondary');b.type='button';b.onclick=()=>alterar(d.id,arquivar(d));actions.append(b);}
    li.append(actions,texto('div',d.historico.map(e=>e.evento+' · '+e.ator+' · '+new Date(e.em).toLocaleString('pt-BR')+(e.justificativa?' · '+e.justificativa:'')).join('\n'),'history'));return li;
  }));
}
function alterar(id,r){mensagem('resultado-fila',r);if(r.ok){fila=fila.map(d=>d.id===id?r.decisao:d);render();}}
el('form').addEventListener('submit',e=>{e.preventDefault();const r=propor({anuncio:anuncios[Number(el('anuncio').value)],tipo:el('tipo').value,valor:el('valor').value===''?null:Number(el('valor').value),motivo:el('motivo').value,modo:el('modo').value,fila});mensagem('mensagem',r);if(r.ok){fila.push(r.decisao);el('motivo').value='';render();}});
el('anuncio').onchange=contexto;el('tipo').onchange=entrada;
el('exportar').onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify({ambiente:'simulacao',decisoes:fila},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='nox-decisoes-simuladas.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
contexto();entrada();render();
