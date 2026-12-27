import {consultarRotina,filaRotina} from './rotina-marketplaces.mjs';
const el=id=>document.getElementById(id), no=(tag,t)=>{const n=document.createElement(tag);n.textContent=t;return n;};
const local=location.protocol==='http:'&&location.hostname==='127.0.0.1';
let dados={},ctrl=null,geracao=0;
function render(){
 const rows=filaRotina(dados,el('conta').value||null);
 el('fila').replaceChildren(...rows.map(r=>{
  const tr=no('tr',''), c=no('td',(r.plataforma==='shopee'?'Shopee':'ML')+' · canal '+r.canal+' / empresa '+r.empresa), t=no('td',r.titulo), n=no('td',r.quantidade??'—'), d=no('td',r.modulo);n.className='numero';
  d.append(no('div',r.escopo==='filtrado'?'Filtro de conta previsto':'Selecionar conta na tela'),no('div','Abertura bloqueada na homologação'));tr.append(c,t,n,d);return tr;
 }));
}
el('conta').onchange=render;render();
el('limpar').onclick=()=>{geracao++;ctrl?.abort();ctrl=null;dados={};el('token').value='';el('buscar').disabled=!local;el('status').textContent='Sessão descartada.';render();};
el('conectar').onsubmit=async e=>{e.preventDefault();if(!local||ctrl)return;const g=++geracao;ctrl=new AbortController();let token=el('token').value.trim();el('token').value='';dados={};render();el('buscar').disabled=true;el('status').textContent='Consultando fila (GET)…';
 try{const r=await consultarRotina({token,chavePublica:el('chave').value.trim(),sinal:ctrl.signal});if(g!==geracao)return;dados=r.contagens;render();el('status').textContent='Consultado em '+new Date(r.consultadoEm).toLocaleString('pt-BR')+' · '+r.falhas.length+' consultas indisponíveis. Sem escrita.';}
 catch(e){if(g===geracao)el('status').textContent=e.message||'Consulta indisponível.';}
 finally{token='';if(g===geracao){ctrl=null;el('buscar').disabled=false;}}};
if(!local){el('buscar').disabled=true;el('token').disabled=true;el('status').textContent='Abra no servidor de homologação local.';}
