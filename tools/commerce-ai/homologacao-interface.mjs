import {rodarHomologacao,avaliarCandidata,metricasValidacao} from './homologacao.mjs';
import {renderDiretor} from './diretor-interface.mjs';
const el=id=>document.getElementById(id),no=(tag,t)=>{const n=document.createElement(tag);n.textContent=t??'';return n;};
const local=location.hostname==='127.0.0.1'&&location.protocol==='http:';
let ctrl=null,geracao=0,relatorio=null,avaliacoes=[];
const status=t=>el('status').textContent=t;
const limpar=()=>{geracao++;ctrl?.abort();ctrl=null;relatorio=null;avaliacoes=[];el('token').value='';el('resultado').hidden=true;for(const k of ['indicadores','escopo','bloqueios','fontes','diretor','achado','evidencia','avaliacoes','avaliacao-status'])el(k).replaceChildren();el('referencia').value='';el('justificativa').value='';el('buscar').disabled=!local;status('Sessão descartada. Nenhum dado foi persistido.');};
el('limpar').onclick=limpar;
function renderAvaliacao(){
 const elegiveis=relatorio.candidatas.filter(c=>!avaliacoes.some(a=>a.coleta===relatorio.em&&a.chave===c.chave));
 el('achado').replaceChildren(...elegiveis.slice(0,100).map(c=>new Option('P'+c.prioridade+' · '+(c.canal??'global')+' · '+c.titulo,c.chave)));
 const c=elegiveis[0];el('evidencia').textContent=c?.evidencia??'Nenhum achado elegível nesta rodada.';el('avaliar').disabled=!c;
 const m=metricasValidacao(avaliacoes);el('avaliacoes').replaceChildren(no('strong',m.total+' parecer(es) nesta sessão'),no('p',m.procedentes+' procedentes · '+m.improcedentes+' improcedentes · '+m.inconclusivas+' inconclusivos'),no('p',m.nota));
}
el('achado').onchange=()=>{el('evidencia').textContent=relatorio?.candidatas.find(c=>c.chave===el('achado').value)?.evidencia??'';};
el('avaliar').onclick=()=>{if(!relatorio||ctrl)return;const r=avaliarCandidata(relatorio,avaliacoes,{chave:el('achado').value,resultado:el('parecer').value,referencia:el('referencia').value,justificativa:el('justificativa').value});el('avaliacao-status').textContent=r.ok?'Parecer registrado nesta aba, sem ação real.':r.erro;if(r.ok){avaliacoes.push(r.avaliacao);el('referencia').value='';el('justificativa').value='';renderAvaliacao();}};
function render(r){
 el('resultado').hidden=false;
 const infos=[['Linhas',r.indicadores.linhas],['Pendências',r.indicadores.pendencias],['Inconclusivas',r.indicadores.inconclusivas],['Preços liberados',0],['GET realizados',r.chamadasGET]];
 el('indicadores').replaceChildren(...infos.map(([k,v])=>{const n=no('div','');n.className='metric';n.append(no('small',k),no('strong',String(v)));return n;}));
 el('escopo').replaceChildren(...r.contas.map(c=>no('p',c.plataforma+' · canal '+c.id+' · empresa '+c.empresaId+' · '+c.linhas+' linhas')));
 el('bloqueios').replaceChildren(...r.bloqueios.map(b=>no('p',b)));el('fontes').replaceChildren(...r.fontes.map(f=>no('li',f.fonte+' · '+f.situacao+' · '+(f.linhas??'sem contagem'))));
 renderDiretor(el('diretor'),r.diretor);renderAvaliacao();
}
el('conectar').onsubmit=async e=>{
 e.preventDefault();if(!local||ctrl)return;
 const g=++geracao;ctrl=new AbortController();const sinal=ctrl.signal;let token=el('token').value.trim();el('token').value='';el('buscar').disabled=true;el('resultado').hidden=true;relatorio=null;status('Coletando fontes em modo observador…');
 try{const contas=el('contas').value.split(',').map(x=>x.trim());const r=await rodarHomologacao({token,chavePublica:el('chave').value.trim(),contas,produtoIndustrial:el('produto').value.trim()||null,sinal});if(g!==geracao)return;if(r.estado==='bloqueado'){status(r.motivo);return;}relatorio=r;render(r);status('Coleta concluída em '+new Date(r.em).toLocaleString('pt-BR')+'. Nenhuma alteração feita.');}
 catch(e){if(g===geracao)status(e instanceof Error?e.message:'Falha na coleta.');}
 finally{token='';if(g===geracao){ctrl=null;el('buscar').disabled=false;}}
};
if(local){try{const r=await fetch('/config-publica.json',{method:'GET',credentials:'omit',cache:'no-store',redirect:'error'});if(r.ok){const j=await r.json();if(j.chavePublica)el('chave').value=j.chavePublica;}}catch{}}else{el('buscar').disabled=true;status('Abra no servidor local exclusivo de homologação.');}
