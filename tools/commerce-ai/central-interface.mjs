import {ACOES,EXCECOES,MODULOS,previa} from './central-marketplaces.mjs';
import {ESCOPO_DEMO} from './autonomia.mjs';
const el=id=>document.getElementById(id),node=(tag,text)=>{const n=document.createElement(tag);n.textContent=text??'';return n;};
let estado=null,ocupado=false;
const local=location.hostname==='127.0.0.1'&&location.protocol==='http:';
for(const [i,s] of ESCOPO_DEMO.entries())el('conta').append(new Option(s.empresa+' · '+s.canal,i));
for(const [k,v] of Object.entries(ACOES))el('acao').append(new Option(v,k));
for(const [k,v] of Object.entries(EXCECOES))el('excecao').append(new Option(v,k));
for(const [m,s] of MODULOS)el('modulos').append(node('li',m+' — '+s));
const esc=()=>ESCOPO_DEMO[Number(el('conta').value)],motivo=()=>el('motivo').value;
const status=t=>el('status').textContent=t;
const numero=id=>el(id).value.trim()===''?null:Number(el(id).value);
const botao=(nome,fn)=>{const b=node('button',nome);b.onclick=fn;return b;};
function render(){if(!estado)return;
 const e=esc(),c=estado.catalogo.find(a=>a.canal===e.canal&&a.empresa===e.empresa);
 const card=node('article');card.className='card';card.append(node('h3',c.titulo),node('p',c.anuncio+' · '+c.sku+' · '+c.situacao),node('p','R$ '+c.preco+' · estoque '+c.estoque+' · prazo '+c.prazo+' dias'),node('small','Dados demonstrativos de referência; cenário vigente: '+(estado.autonomia.cenarios.find(x=>x.empresa===e.empresa&&x.canal===e.canal)?.caso??'normal')+'. A evidência efetiva está na solicitação e é revalidada antes do conector.'));
 el('catalogo').replaceChildren(card);
 const f=estado.autonomia.solicitacoes.filter(t=>t.empresa===e.empresa&&t.canal===e.canal&&Object.hasOwn(ACOES,t.acao)).reverse();
 el('fila').replaceChildren(...(f.length?f.map(t=>{
  const n=node('article');n.className='card';n.append(node('h3',ACOES[t.acao]+' · '+t.estado),node('p',t.motivo),node('p','Aprovações: '+(t.aprovacoes.map(a=>a.papel).join(', ')||'nenhuma')+' / '+(t.papeis.join(', ')||'não exigida')),node('small',t.razao??'Expira: '+new Date(t.expiraEm).toLocaleString('pt-BR')),node('pre',JSON.stringify(previa(t),null,2)));
  if(['aguarda_aprovacao','pronta_simulacao'].includes(t.estado)){const row=node('div');row.className='row';if(t.estado==='aguarda_aprovacao')row.append(botao('Aprovar',()=>autonomia(t.id,'aprovar',el('papel').value)));row.append(botao('Rejeitar',()=>autonomia(t.id,'rejeitar',el('papel').value)));if(t.estado==='pronta_simulacao')row.append(botao('Revalidar e simular',()=>autonomia(t.id,'simular','agente')));n.append(row);}
  if(t.estado==='simulada_sem_execucao'&&['pausar','reativar','estoque','prazo'].includes(t.acao)){
   const r=estado.conector.registros.find(x=>x.solicitacao===t.id);
   if(r){n.append(node('p','Conector fictício: '+r.estado+' · '+r.tentativas+' tentativa(s) · nenhuma chamada externa'));if(r.versaoConector===2)n.append(node('pre',JSON.stringify({antes:r.antes,esperado:r.esperado,observado:r.observado,contrato:r.contratoOficial},null,2)));else if(['incerto','divergente'].includes(r.estado))n.append(node('p','Registro legado: revisão manual necessária.'));}
   if(!r||r.versaoConector===2&&['incerto','divergente'].includes(r.estado)){
    const row=node('div');row.className='row';const select=node('select');const op=r?['confirmar','divergir','indisponivel','alvo_trocado','efeito_colateral']:['confirmar','rejeitar','timeout','divergir','ack_sem_releitura','alvo_trocado','efeito_colateral'];for(const x of op)select.append(new Option(x,x));
    row.append(select,botao(r?'Simular releitura':'Testar conector fictício',()=>enviar('/api/conector',{id:crypto.randomUUID(),solicitacao:t.id,tipo:r?'reconciliar':'testar',cenario:select.value},estado.conector.versao)));n.append(row);
   }
  }return n;
 }):[node('p','Nenhuma operação registrada nesta conta.')]));
 const rs=estado.registros.filter(r=>r.empresa===e.empresa&&r.canal===e.canal).reverse();el('registros').replaceChildren(...(rs.length?rs.map(r=>{const n=node('article');n.className='card';n.append(node('h3',r.tipo+' · '+r.estado),node('p',r.motivo),node('pre',JSON.stringify(r.detalhes,null,2)));if(r.estado!=='arquivado'){const row=node('div');row.className='row';if(r.estado!=='revisado_sem_execucao')row.append(botao('Registrar revisão',()=>registro({tipo:'revisar',registro:r.id})));row.append(botao('Arquivar',()=>registro({tipo:'arquivar',registro:r.id})));n.append(row);}return n;}):[node('p','Nenhum rascunho ou pendência nesta conta.')]));
}
async function carregar(){if(!local)return false;try{const r=await fetch('/api/central',{credentials:'omit',redirect:'error',cache:'no-store'}),j=await r.json();if(!r.ok||!j.ok)throw Error();estado=j.estado;render();document.querySelectorAll('button').forEach(b=>b.disabled=false);return true;}catch{status('Servidor local indisponível.');return false;}}
async function enviar(url,comando,versao){if(!local||!estado||ocupado)return;ocupado=true;try{const r=await fetch(url,{method:'POST',credentials:'omit',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({comando,versao})}),j=await r.json();const atualizado=await carregar();status(r.ok&&j.ok?(atualizado?'Registro local confirmado. Nada executado.':'Registro local confirmado; recarregue a tela.'):(j.erros?.join(' ')??'Registro não confirmado.'));}catch{status('Falha de conexão; atualize antes de repetir.');}finally{ocupado=false;}}
function autonomia(id,tipo,papel){enviar('/api/autonomia',{id:crypto.randomUUID(),comando:{id,tipo,papel,motivo:motivo()}},estado.autonomia.versao);}
function registro(cmd){enviar('/api/central',{...cmd,id:crypto.randomUUID(),motivo:motivo()},estado.versao);}
el('conta').onchange=()=>{render();el('titulo').value='';el('descricao').value='';el('sku').value='';el('categoria').value='';el('preco').value='';el('estoque').value='';el('prazo').value='';el('motivo').value='';el('valor').value='';};
function acao(){const a=el('acao').value;el('valor-label').hidden=['pausar','reativar'].includes(a);el('valor').disabled=el('valor-label').hidden;el('valor').value='';}
el('acao').onchange=acao;acao();
el('atualizar').onclick=async()=>{if(await carregar())status('Dados locais atualizados.');};
el('solicitar').onclick=()=>enviar('/api/central-operacao',{...esc(),id:crypto.randomUUID(),acao:el('acao').value,valor:el('valor').disabled?null:numero('valor'),motivo:motivo()},estado.autonomia.versao);
el('rascunho').onclick=()=>registro({tipo:'rascunho',...esc(),anuncio:el('tipo').value==='novo'?null:esc().anuncio,titulo:el('titulo').value,descricao:el('descricao').value,sku:el('sku').value,categoria:el('categoria').value,precoCent:numero('preco')===null?null:Math.round(numero('preco')*100),estoque:numero('estoque'),prazo:numero('prazo')});
el('registrar-excecao').onclick=()=>registro({tipo:'excecao',...esc(),categoria:el('excecao').value});
if(local){document.querySelectorAll('button').forEach(b=>b.disabled=true);if(await carregar()){document.querySelectorAll('button').forEach(b=>b.disabled=false);status('Dados fictícios carregados.');}else el('atualizar').disabled=false;}else{status('A central só funciona no servidor de homologação local.');document.querySelectorAll('button').forEach(b=>b.disabled=true);}
