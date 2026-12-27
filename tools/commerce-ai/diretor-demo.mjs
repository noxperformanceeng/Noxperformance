import {coordenar} from './diretor.mjs';
import {evoluirAuditoria,estadoAuditoria} from './auditoria-fluxo.mjs';
import {renderDiretor} from './diretor-interface.mjs';
const el=id=>document.getElementById(id);
let ocupado=false;
const status=t=>el('status').textContent=t;
function render(s){renderDiretor(el('painel'),s.relatorio,{responder});el('historico').replaceChildren(...s.historico.map(d=>{const n=document.createElement('li');n.textContent=new Date(d.em).toLocaleString('pt-BR')+' · '+d.titulo+' · '+d.escolha+' · '+d.motivo;return n;}));}
async function carregar(){if(ocupado)return;try{const r=await fetch('/api/diretor',{credentials:'omit',cache:'no-store',redirect:'error'}),j=await r.json();if(!r.ok||!j.ok)throw Error();render(j.estado);status('Fila local atualizada.');}catch{status('Abra pelo servidor local; nenhuma orientação confirmada.');}}
async function responder(d,escolha,motivo){if(ocupado)return;ocupado=true;try{const r=await fetch('/api/diretor',{method:'POST',credentials:'omit',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({comando:{id:crypto.randomUUID(),chave:d.chave,versao:d.versao,escolha,motivo}})}),j=await r.json();if(r.ok&&j.ok){render(j.estado);status('Orientação simulada registrada. Nenhuma ação autorizada.');}else status(j.erros?.join(' ')??'Não confirmado.');}catch{status('Falha de conexão. Atualize antes de repetir.');}finally{ocupado=false;}}
el('reler').onclick=carregar;
el('exemplo').onclick=()=>{if(ocupado)return;const agora=Date.now(),s=evoluirAuditoria(estadoAuditoria(),{tipo:'varrer',cenario:'pendencias'},agora-72*3600000).estado;renderDiretor(el('painel'),coordenar({modo:'laboratorio',estadoAuditoria:s,agora}));status('Exemplo fictício somente leitura. Nenhum registro criado.');};
if(location.hostname==='127.0.0.1'&&location.protocol==='http:')await carregar();else{el('reler').disabled=true;status('Somente servidor local. Exemplo offline disponível.');}
