import {coordenar} from './diretor.mjs';
import {renderDiretor} from './diretor-interface.mjs';
import {auditarERP,AREAS} from './auditoria.mjs';
import {diagnosticarIndustrial} from './custos-industriais.mjs';
import {diagnosticarCustos} from './rentabilidade.mjs';
import {analisarComercial} from './comercial.mjs';
import {renderComercial} from './comercial-interface.mjs';
import {triagemLeitura} from './observador.mjs';
import {consultar,consolidar} from './leitura.mjs';
const el=id=>document.getElementById(id);
const local=['localhost','127.0.0.1','[::1]'].includes(location.hostname)&&['http:','https:'].includes(location.protocol);
let leitura=null,comercial=null,custos=null,industrial=null,auditoria=null,pagina=0,geracao=0,controle=null;
const tamanho=40;
const node=(tag,text,cls)=>{const n=document.createElement(tag);n.textContent=text??'—';if(cls)n.className=cls;return n;};
const fmt=v=>v===null||v===undefined?'—':Number(v).toLocaleString('pt-BR');
const brl=v=>v===null||v===undefined?'—':Number(v).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const data=v=>v&&Number.isFinite(Date.parse(v))?new Date(v).toLocaleString('pt-BR'):'—';
const status=(t,erro=false)=>{el('estado').textContent=t;el('estado').className=erro?'error':'muted';};
if(!local){el('buscar').disabled=true;el('token').disabled=true;status('Consulta bloqueada fora de localhost.',true);}
async function chaveLocal(){
  // Lê apenas o código estático existente; nunca executa supabase.js, que é usado pelo ERP oficial.
  const r=await fetch('../../assets/js/supabase.js',{method:'GET',credentials:'omit',cache:'no-store',redirect:'error'});
  if(!r.ok)throw Error('Configuração pública do ERP não encontrada.');
  const texto=await r.text();const url=texto.match(/const SUPABASE_URL\s*=\s*['"]([^'"]+)['"]/);
  const chave=texto.match(/const SUPABASE_KEY\s*=\s*['"]([^'"]+)['"]/);
  if(url?.[1]!=='https://qijeqdfhwwruhoruvvgb.supabase.co'||!chave?.[1]?.startsWith('sb_publishable_'))throw Error('Configuração pública inesperada.');
  return chave[1];
}
function limpar(){controle?.abort();controle=null;geracao++;leitura=null;comercial=null;custos=null;industrial=null;auditoria=null;pagina=0;el('token').value='';el('resultado').hidden=true;el('linhas').replaceChildren();el('fontes').replaceChildren();el('indicadores').replaceChildren();el('triagem').replaceChildren();el('comercial').replaceChildren();el('custos').replaceChildren();el('industrial').replaceChildren();el('auditoria').replaceChildren();el('diretor').replaceChildren();el('conta').replaceChildren(new Option('Todas',''));el('busca').value='';el('filtro').value='';el('total').textContent='';el('buscar').disabled=!local;status('Consulta removida da memória da interface.');}
el('limpar').onclick=limpar;
el('conectar').onsubmit=async e=>{
  e.preventDefault();if(!local)return;
  controle?.abort();const ctrl=new AbortController();controle=ctrl;const g=++geracao;let token=el('token').value.trim();el('token').value='';el('buscar').disabled=true;el('resultado').hidden=true;leitura=null;comercial=null;custos=null;industrial=null;auditoria=null;el('comercial').replaceChildren();el('custos').replaceChildren();el('industrial').replaceChildren();el('auditoria').replaceChildren();el('diretor').replaceChildren();el('linhas').replaceChildren();status('Consultando fontes em leitura…');
  try{const chavePublica=await chaveLocal();const r=await consultar({token,chavePublica,sinal:ctrl.signal,historicoComercial:el('historico-comercial').checked,diagnosticoCustos:el('diagnostico-custos').checked,produtoIndustrial:el('produto-industrial').value.trim(),auditoriaERP:el('auditoria-erp').checked});if(g!==geracao)return;leitura=consolidar(r);comercial=r.comercial?analisarComercial({leitura,...r.comercial,agora:Date.parse(r.consultadoEm)}):null;custos=r.custos?diagnosticarCustos({leitura,...r.custos}):null;industrial=r.industrial?diagnosticarIndustrial(r.industrial):null;auditoria=auditarERP({leitura,dados:r.dados,custos:r.custos,industrial,extra:r.auditoria,agora:Date.parse(r.consultadoEm)});mostrar();status('Consulta concluída em '+data(r.consultadoEm)+'. Nenhum registro alterado.');}
  catch(e){if(g===geracao)status(e instanceof Error?e.message:'Não foi possível consultar.',true);}
  finally{token='';if(g===geracao){controle=null;el('buscar').disabled=false;}}
};
function mostrar(){
  el('resultado').hidden=false;
  el('fontes').replaceChildren(...Object.entries(leitura.fontes).map(([k,f])=>node('span',k+' · '+f.situacao+' ('+fmt(f.linhas)+')','pill source')));
  const a=leitura.linhas;
  renderDiretor(el('diretor'),coordenar({modo:'leitura',auditoria,comercial,custos,industrial,triagem:triagemLeitura(leitura)}));
  renderComercial(el('comercial'),comercial);
  if(auditoria){
    const dest=el('auditoria');dest.replaceChildren(node('p',auditoria.pendencias.length+' sinais de pendência · '+auditoria.incertas.length+' verificações inconclusivas. Sem envio de tarefas. Áreas sugeridas, não pessoas validadas.'));
    for(const g of auditoria.grupos.filter(x=>x.total)){
      dest.append(node('strong',g.nome+' · '+g.total+' pendências ('+g.criticas+' prioritárias)'));
      const l=node('ul','');for(const p of auditoria.pendencias.filter(x=>x.area===g.area).slice(0,5))l.append(node('li',p.titulo+' · '+(p.escopo.empresaId?'Empresa '+p.escopo.empresaId+' · ':'')+(p.escopo.canal?'Conta '+p.escopo.canal+' · ':'')+p.escopo.id+' — '+p.evidencia));dest.append(l);
    }
  }
  if(industrial){
    const d=node('div','');d.append(node('strong','Produto '+industrial.raiz+' · '+(industrial.completo?'leitura dentro dos limites (não comprova cobertura total)':'leitura parcial/indisponível')),node('p',industrial.produtosMapeados+' produtos mapeados · '+industrial.componentesAtivos+' componentes ativos · '+industrial.opcionais+' opcionais · '+industrial.servicosReferencia+' referências de usinagem'),node('p',industrial.movimentosIdentidadeIndefinida+' movimentos sem dupla evidência de CNPJ/unidade. '+industrial.nota));
    for(const e of industrial.empresas)d.append(node('p','Empresa ID '+e.empresaId+' · '+e.movimentosComDuplaEvidencia+' movimentos candidatos · '+e.folhasComCandidato+' componentes-folha com candidato · '+e.folhasSemCandidato.length+' sem candidato · 0 custos aprovados.'));
    el('industrial').replaceChildren(d);
  }else el('industrial').replaceChildren(node('p','Informe um ID de produto vinculado para consultar a estrutura e evidências.'));
  el('custos').replaceChildren(...(custos?custos.map(c=>{
    const d=node('div','');d.append(node('strong',c.conta+' · empresa ID '+(c.empresaId??'indisponível')+' · regime '+(c.regime??'não confirmado')),node('p',c.comReferencia+' linhas com custo de referência · '+c.semReferencia+' sem referência datada positiva · '+c.indisponiveis+' indisponíveis · '+c.precosLiberados+' preços liberados'),node('p',c.motivo));
    for(const p of c.pendencias)d.append(node('p','Revisar: '+(p.sku??'sem SKU')+' · '+p.anuncio+(p.variacao?' / '+p.variacao:'')));
    return d;
  }):[node('p','Marque a consulta adicional de cobertura de custos.')]));
  el('triagem').replaceChildren(...triagemLeitura(leitura).map(g=>{
    const d=node('div','');d.append(node('strong',g.conta+' · '+g.total+' linhas consultadas'),node('p','Cadastro: '+g.cadastro+' · Sincronização: '+g.sincronizacao+' · Métricas: '+g.metricas+' (podem sobrepor)'));
    const ul=node('ul','');for(const p of g.prioridades)ul.append(node('li',p.acao+' · '+p.anuncio+(p.variacao?' / '+p.variacao:'')+' · '+(p.sku??'SKU indisponível')));d.append(ul);return d;
  }));
  el('indicadores').replaceChildren(...[['Linhas anúncio/variação',a.length],['Contas encontradas',new Set(a.map(x=>x.canal)).size],['Linhas com pendências',a.filter(x=>x.pendencias.length).length],['Sem preço observado',a.filter(x=>x.preco===null).length]].map(([k,v])=>{const d=node('div','');d.append(node('small',k),node('div',fmt(v),'metric'));return d;}));
  el('conta').replaceChildren(new Option('Todas',''),...[...new Map(a.map(x=>[x.canal,x.conta]))].map(([k,v])=>new Option(v,k)));
  pagina=0;render();
}
const celula=(tr,a)=>{const td=document.createElement('td');for(const [txt,sub] of a)td.append(node(sub?'small':'div',txt));tr.append(td);};
function render(){
  if(!leitura)return;
  const q=el('busca').value.toLowerCase().trim(),conta=el('conta').value,f=el('filtro').value;
  const linhas=leitura.linhas.filter(x=>(!conta||x.canal===conta)&&(!q||[x.anuncio,x.variacao,x.titulo,x.sku,x.produto].some(y=>String(y??'').toLowerCase().includes(q)))&&(!f||(f==='pendente')===Boolean(x.pendencias.length)));
  const max=Math.max(0,Math.ceil(linhas.length/tamanho)-1);pagina=Math.max(0,Math.min(pagina,max));
  el('total').textContent=fmt(linhas.length)+' linhas · página '+(pagina+1)+' de '+(max+1);el('anterior').disabled=pagina===0;el('proxima').disabled=pagina===max;
  el('linhas').replaceChildren(...linhas.slice(pagina*tamanho,(pagina+1)*tamanho).map(x=>{
    const tr=document.createElement('tr');
    celula(tr,[[x.conta,false],[x.anuncio+(x.variacao?' / '+x.variacao:''),true],['Empresa ID: '+(x.empresaId??'—'),true]]);
    celula(tr,[[x.titulo,false],[x.sku??'SKU não disponível',true]]);
    celula(tr,[[x.produto??'—',false],['ID: '+(x.produtoId??'indisponível'),true]]);
    celula(tr,[[x.situacao??'Situação sincronizada desconhecida',false],['Cadastro: '+(x.situacaoCadastro??'—'),true],[data(x.situacaoEm),true]]);
    celula(tr,[[brl(x.preco),false],[x.precoFonte??'Sem fonte',true],[data(x.precoEm),true]]);
    celula(tr,[['Full: '+fmt(x.estoqueFull),false],['Anúncio: '+fmt(x.estoqueAnuncio),true],[data(x.estoqueEm),true]]);
    celula(tr,x.plataforma==='shopee'?[['Visitas acumuladas: '+fmt(x.visitasAcumuladas),false],[x.diaShopee??'Sem foto',true]]:[['Vendas: '+fmt(x.vendasSemana)+' · visitas: '+fmt(x.visitasSemana),false],['ADS: '+brl(x.adsGastoSemana)+' / '+brl(x.adsReceitaSemana),true],[x.semana??'Sem semana',true],['Atualização: '+data(x.semanaEm),true],[x.semanaValida?'Semana atual / recente':'Histórico ou leitura incompleta',true]]);
    const td=document.createElement('td');for(const p of x.pendencias)td.append(node('span',p,'pill'));if(!x.pendencias.length)td.append(node('small','Nenhuma detectada'));tr.append(td);return tr;
  }));
}
for(const k of ['busca','conta','filtro'])el(k).oninput=()=>{pagina=0;render();};
el('anterior').onclick=()=>{pagina--;render();};el('proxima').onclick=()=>{pagina++;render();};
