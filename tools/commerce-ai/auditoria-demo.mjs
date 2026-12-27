import {AREAS} from './auditoria.mjs';
import {resumoAuditoria} from './auditoria-fluxo.mjs';
const el=id=>document.getElementById(id),no=(t,v)=>{const n=document.createElement(t);n.textContent=v;return n;};
let estado=null,ocupado=false;
for(const [k,n] of Object.entries(AREAS))el('area').append(new Option(n,k));
const data=x=>new Date(x).toLocaleString('pt-BR');
const status=t=>{el('status').textContent=t;};
function render(){
  if(!estado)return;
  const r=resumoAuditoria(estado);el('resumo').replaceChildren(no('strong',r.abertas+' abertas · '+r.criticas+' prioritárias · '+r.vencidas+' vencidas · '+r.resolvidas+' resolvidas'),no('p',estado.varreduras+' varreduras simuladas · '+(estado.ultimaVarredura?.incertas??0)+' verificações inconclusivas na última varredura.'),no('p',r.porArea.filter(x=>x.total).map(x=>x.nome+': '+x.total+' ('+x.vencidas+' vencidas)').join(' · ')));
  const cards=estado.tarefas.filter(t=>!el('area').value||t.area===el('area').value).sort((a,b)=>(a.estado==='resolvida')-(b.estado==='resolvida')||a.prioridade-b.prioridade||a.chave.localeCompare(b.chave)).map(t=>{
    const card=no('article','');card.className='card';
    card.append(no('h3',t.titulo),no('p','P'+t.prioridade+' · '+t.responsavel+' · '+t.estado.replaceAll('_',' ')),no('p',t.escopo.tipo+' '+t.escopo.id+' · '+(t.escopo.empresaId??'Escopo geral')+' · '+(t.escopo.canal??'Sem conta específica')),no('p',t.evidencia),no('small','Prazo ilustrativo '+data(t.prazoEm)+' · ocorrências '+t.ocorrencias+' · última verificação '+t.ultimoResultado));
    if(['encaminhada_simulada','em_tratamento'].includes(t.estado)){
      const row=no('div','');row.className='row';const input=no('input','');input.placeholder='Justificativa (mín. 10 caracteres)';input.maxLength=1000;input.setAttribute('aria-label','Justificativa da pendência');
      const bt=no('button',t.estado==='encaminhada_simulada'?'Iniciar tratamento':'Pedir releitura de verificação');bt.disabled=ocupado;
      bt.onclick=()=>enviar({tipo:t.estado==='encaminhada_simulada'?'iniciar':'solicitar_verificacao',chave:t.chave,area:t.area,motivo:input.value});row.append(input,bt);card.append(row);
    }
    const hist=no('details','');hist.append(no('summary','Histórico'));const lista=no('ul','');for(const h of t.historico)lista.append(no('li',data(h.em)+' · '+h.acao+' · '+h.motivo));hist.append(lista);card.append(hist);return card;
  });
  el('tarefas').replaceChildren(...(cards.length?cards:[no('p','Nenhuma pendência local para exibir.')]));
  el('varrer').disabled=ocupado;
}
async function carregar(){try{const r=await fetch('/api/auditoria',{cache:'no-store',credentials:'omit',redirect:'error'}),j=await r.json();if(!r.ok||!j.ok)throw Error();estado=j.estado;render();status('Memória local disponível.');}catch{status('Abra pelo servidor de homologação local; nenhuma gravação confirmada.');el('varrer').disabled=true;}}
async function enviar(comando){
  if(ocupado||!estado)return;ocupado=true;el('varrer').disabled=true;
  try{const r=await fetch('/api/auditoria',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',redirect:'error',body:JSON.stringify({comando:{id:crypto.randomUUID(),comando},versao:estado.versao})}),j=await r.json();if(j.ok&&r.ok){estado=j.estado;status('Registro simulado confirmado. Nenhuma equipe foi notificada.');}else{status(j.erros?.join(' ')??'Falha na gravação.');if(j.conflito)await carregar();}}catch{status('Falha de conexão; releia a memória antes de tentar novamente.');}finally{ocupado=false;render();}
}
el('varrer').onclick=()=>enviar({tipo:'varrer',cenario:el('cenario').value});el('reler').onclick=carregar;el('area').onchange=render;
if(location.hostname==='127.0.0.1'&&location.protocol==='http:')await carregar();else{el('varrer').disabled=true;status('Somente localhost.');}
