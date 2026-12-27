const el=id=>document.getElementById(id),no=(tag,t)=>{const x=document.createElement(tag);x.textContent=t;return x;};
let s,cat,ocupado=false;
const empresa=()=>el('empresa').value;
function botao(t,fn){const b=no('button',t);b.onclick=fn;return b;}
async function carregar(){const r=await fetch('/api/kits',{cache:'no-store'});const j=await r.json();if(!j.ok)throw Error('Falha de leitura');s=j.estado;cat=s.catalogo;render();}
async function cmd(tipo,papel,campos={}){
 if(ocupado)return;ocupado=true;
 try{const r=await fetch('/api/kits',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({versao:s.versao,comando:{id:crypto.randomUUID(),tipo,papel,motivo:el('motivo').value,...campos}})});const j=await r.json();el('status').textContent=j.ok?'Registro local concluído.':(j.erros??['Falha']).join(' ');await carregar();}catch(e){el('status').textContent=e.message;}finally{ocupado=false;}
}
function render(){
 if(!el('empresa').options.length){for(const p of cat.empresas){const o=no('option',p);o.value=p;el('empresa').append(o);}for(const x of cat.componentes){const l=no('label',x.produto+' · '+x.unidade+' '),i=document.createElement('input');i.type='number';i.step='1';i.min='0';i.value=x.quantidade;i.id='q-'+x.produto;l.append(i);el('componentes').append(l);}}
 const emp=empresa(),fs=s.fichas.filter(x=>x.empresa===emp),vs=s.vinculos.filter(x=>x.empresa===emp),f=fs.find(x=>x.estado==='aprovada');
 el('fichas').replaceChildren(...fs.map(x=>{const a=no('article','');a.append(no('p',x.estado+' · '+x.id),no('small',x.componentes.map(y=>y.produto+' × '+y.quantidade).join(' · ')));if(x.estado==='rascunho')a.append(botao('Aprovar como Engenharia fictícia',()=>cmd('revisar','engenharia',{ficha:x.id})));return a;}));
 el('anuncios').replaceChildren(...cat.anuncios.filter(x=>x.empresa===emp).map(x=>{const a=no('article',x.canal+' · '+x.anuncio+' '+x.variacao+' · '+x.quantidade+' kit(s) por venda ');if(f&&!vs.some(v=>v.anuncio===x.anuncio&&['proposto','aprovado'].includes(v.estado)))a.append(botao('Propor vínculo da ficha aprovada',()=>cmd('propor','operador',{...x,ficha:f.id})));return a;}));
 el('vinculos').replaceChildren(...vs.map(x=>{const a=no('article',x.anuncio+' · '+x.estado+' ');if(x.estado==='proposto')a.append(botao('Aprovar como Comercial fictício',()=>cmd('aprovar','comercial',{vinculo:x.id})));return a;}));
 el('avaliacoes').replaceChildren(...s.avaliacoes.filter(x=>x.empresa===emp).flatMap(a=>a.resultados.flatMap(r=>[no('p','Prazo sugerido: '+(r.prazoDias??'aguarda previsão')+' · kits prontos: '+r.prontos),...r.recomendacoes.map(x=>no('p',x.anuncio+' · '+x.acao+' '+(x.dias??'')+' '+(x.motivo??'')))])));
 el('recados').replaceChildren(...s.recados.filter(x=>x.empresa===emp).map(r=>{const a=no('article','');a.append(no('h3',r.produto+' · '+r.estado),no('p',r.area+' · '+r.previaERP.texto),no('small','Impactados: '+r.impactos.map(x=>x.anuncio+' '+x.variacao).join(', ')+' · sem destinatário real'));if(r.resposta)a.append(no('p','Previsão registrada: '+r.resposta.data+' · '+r.resposta.quantidade));if(['aberto','respondido'].includes(r.estado)){const d=document.createElement('input'),q=document.createElement('input');d.type='date';d.value=r.resposta?.data??'';q.type='number';q.min='1';q.value=r.quantidadeMaxIsolada;d.setAttribute('aria-label','Data de reposição');q.setAttribute('aria-label','Quantidade de reposição');a.append(d,q,botao('Registrar previsão fictícia',()=>cmd('responder',r.area==='PCP'?'pcp':'compras',{recado:r.id,data:d.value,quantidade:Number(q.value)})));}return a;}));
}
el('empresa').onchange=()=>{if(!ocupado)render();};
el('rascunho').onclick=()=>cmd('rascunhar','operador',{empresa:empresa(),kit:cat.kit,componentes:cat.componentes.map(x=>({...x,quantidade:Number(el('q-'+x.produto).value)}))});
for(const c of ['falta','reposto'])el(c).onclick=()=>cmd('avaliar','operador',{empresa:empresa(),cenario:c});
carregar().catch(e=>el('status').textContent=e.message);
