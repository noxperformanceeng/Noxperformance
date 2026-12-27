import {ESCOPO_DEMO,NIVEIS,REGRAS} from './autonomia.mjs';
const el=id=>document.getElementById(id),no=(tag,v)=>{const n=document.createElement(tag);n.textContent=v??'';return n;};
let estado=null,ocupado=false;
for(const [i,s] of ESCOPO_DEMO.entries())el('conta').append(new Option(s.empresa+' · '+s.canal,String(i)));
for(const a of Object.keys(REGRAS))el('acao').append(new Option(a,a));
function regra(){const r=REGRAS[el('acao').value];el('agente').replaceChildren(...r.agentes.map(x=>new Option(x,x)));el('nivel').replaceChildren(...NIVEIS.slice(0,r.max+1).map((x,i)=>new Option('N'+i+' · '+x,String(i))));el('regra').textContent='Mínimo N'+r.min+'; limite N'+r.max+'; aprovação padrão: '+(r.papeis.join(' + ')||'nenhuma')+'.';}
el('acao').onchange=regra;regra();
const esc=()=>{const {empresa,canal}=ESCOPO_DEMO[Number(el('conta').value)];return {empresa,canal};};
const base=()=>({papel:el('papel').value,motivo:el('motivo').value});
const status=t=>el('status').textContent=t;
function render(){if(!estado)return;
 el('estado').textContent=(estado.pausaGlobal?'PARADA GLOBAL ATIVA':'Sem parada global')+' · '+estado.pausas.length+' conta(s) bloqueadas · revisão '+estado.revisao;
 el('permissoes').replaceChildren(...estado.permissoes.map(p=>no('li',p.empresa+' · '+p.canal+' · '+p.agente+' / '+p.acao+' = N'+p.nivel)));
 el('fila').replaceChildren(...estado.solicitacoes.slice().reverse().map(t=>{
 const n=no('article','');n.className='card';n.append(no('h3',t.acao+' · '+t.canal),no('p',t.empresa+' · '+t.agente+' · '+t.estado+' · '+(t.valor??'sem valor')),no('p','Aprovações: '+(t.aprovacoes.map(x=>x.papel).join(' + ')||'nenhuma')+' / '+(t.papeis.join(' + ')||'não exigida')),no('p',t.razao??t.motivo),no('small','Validade '+new Date(t.expiraEm).toLocaleString('pt-BR')));
 if(['aguarda_aprovacao','pronta_simulacao'].includes(t.estado)){const row=no('div','');row.className='row';for(const [tipo,label] of [['aprovar','Aprovar como papel selecionado'],['rejeitar','Rejeitar'],['simular','Revalidar e simular']]){const b=no('button',label);b.onclick=()=>enviar({tipo,id:t.id,...base(),...(tipo==='simular'?{papel:'agente'}:{})});row.append(b);}n.append(row);}
 return n;}));
 el('recusas').replaceChildren(...(estado.recusas??[]).map(r=>no('li',new Date(r.em).toLocaleString('pt-BR')+' · '+r.erros.join('; '))));
 el('historico').replaceChildren(...estado.historico.slice(-30).reverse().map(h=>no('li',new Date(h.em).toLocaleString('pt-BR')+' · '+h.tipo+' · '+h.ator+' · '+h.motivo)));
}
async function carregar(){try{const r=await fetch('/api/autonomia',{credentials:'omit',cache:'no-store',redirect:'error'}),j=await r.json();if(!r.ok||!j.ok)throw Error();estado=j.estado;render();status('Estado local atualizado.');}catch{status('Abra no servidor local.');}}
async function enviar(cmd){if(ocupado||!estado)return;ocupado=true;try{const r=await fetch('/api/autonomia',{method:'POST',credentials:'omit',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({comando:{id:crypto.randomUUID(),comando:cmd},versao:estado.versao})}),j=await r.json();if(r.ok&&j.ok){estado=j.estado;await carregar();status('Registro fictício confirmado. Nada executado.');}else{status(j.erros?.join(' ')??'Não confirmado.');if(j.conflito){await carregar();}else{const mensagem=j.erros?.join(' ')??'Não confirmado.';await carregar();status(mensagem);}}}catch{status('Falha de conexão; atualize antes de repetir.');}finally{ocupado=false;}}
el('conceder').onclick=()=>enviar({tipo:'conceder',...base(),...esc(),acao:el('acao').value,agente:el('agente').value,nivel:Number(el('nivel').value)});
for(const [id,tipo,global] of [['parar','pausar',true],['parar-conta','pausar',false],['retomar','retomar',true],['retomar-conta','retomar',false]])el(id).onclick=()=>enviar({tipo,...base(),...(global?{empresa:null,canal:null}:esc()),...(tipo==='retomar'?{confirmado:el('confirmar').checked}:{})});
el('mudar').onclick=()=>enviar({tipo:'cenario',...base(),...esc(),caso:el('cenario').value});
el('solicitar').onclick=()=>enviar({tipo:'solicitar',...base(),papel:'agente',...esc(),acao:el('acao').value,agente:el('agente').value,valor:el('valor').value===''?null:Number(el('valor').value),id:crypto.randomUUID()});
el('recarregar').onclick=carregar;
if(location.hostname==='127.0.0.1'&&location.protocol==='http:')await carregar();else status('Somente laboratório localhost.');
