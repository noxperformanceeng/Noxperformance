// Carteira local de desenvolvimento de produtos — homologação, sem escrita ERP.
import {validarLote} from './fichas-revisao.mjs';
import {analisarValidacao} from './validacao-fichas.mjs';
import {diagnosticarIndustrial} from './custos-industriais.mjs';
import {diagnosticarPCP} from './pcp.mjs';
import {coordenar} from './diretor.mjs';
import {diaOperacional} from './operacao.mjs';
export const POLITICA_LANC='nox-lancamentos-v1';
const texto=(v,n=200)=>typeof v==='string'&&v.trim().length>0&&v.length<=n;
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const data=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const arr=v=>Array.isArray(v)?v:[];
const norm=v=>String(v??'').trim().toUpperCase();
const assinatura=p=>JSON.stringify([p.id,p.revisao,p.nome,p.aplicacao,p.sku,p.versaoFicha,p.empresas,p.canais,p.alvo,p.escalonar]);
function validarProjeto(p){
 if(!p||!uuid(p.id)||!Number.isInteger(p.revisao)||p.revisao<1||!texto(p.nome)||!texto(p.aplicacao,500)||p.sku!==null&&(!texto(p.sku,100)||norm(p.sku)!==p.sku||!sha(p.versaoFicha))||p.sku===null&&p.versaoFicha!==null||p.alvo!==null&&!data(p.alvo)||typeof p.escalonar!=='boolean')throw Error('Identidade, aplicação, revisão ou prazo inválido.');
 if(!Array.isArray(p.empresas)||p.empresas.length>2||new Set(p.empresas).size!==p.empresas.length||p.empresas.some(e=>!['1','2'].includes(e)))throw Error('Escopo de empresa inválido.');
 if(!Array.isArray(p.canais)||p.canais.length>3||p.canais.some(c=>!p.empresas.includes(c.empresa)||!['1','2','3'].includes(c.canal))||new Set(p.canais.map(c=>c.canal)).size!==p.canais.length)throw Error('Conta deve estar explicitamente vinculada a uma empresa do projeto.');
 return p;
}
function criarProjeto(x,id,revisao){
 const p={id,revisao,nome:String(x.nome??'').trim(),aplicacao:String(x.aplicacao??'').trim(),sku:x.sku?norm(x.sku):null,versaoFicha:x.sku?x.versaoFicha:null,empresas:arr(x.empresas).slice().sort(),canais:arr(x.canais).map(c=>({empresa:c.empresa,canal:c.canal})).sort((a,b)=>a.canal.localeCompare(b.canal)),alvo:x.alvo||null,escalonar:x.escalonar===true};
 return validarProjeto(p);
}
export const novaCarteira=()=>({schema:POLITICA_LANC,executavel:false,projetos:[],eventos:[]});
function validarCarteira(s){
 if(s?.schema!==POLITICA_LANC||s.executavel!==false||!Array.isArray(s.projetos)||s.projetos.length>100||!Array.isArray(s.eventos)||s.eventos.length>10000)throw Error('Carteira inválida.');
 const ids=new Set();for(const p of s.projetos){validarProjeto(p);if(ids.has(p.id))throw Error('Projeto duplicado.');ids.add(p.id);}return s;
}
// Etapas dependentes; cada custo e preço é individual por CNPJ, publicação por conta.
export function etapasProjeto(p){
 validarProjeto(p);const e=[];
 const add=(id,area,titulo,dep=[],empresa=null,canal=null)=>e.push({id,area,titulo,dep,empresa,canal});
 add('escopo','Produto / Engenharia','Definir aplicação, versões, requisitos e especificação.');
 add('prototipo','Engenharia','Concluir protótipo e desenhos da revisão.',['escopo']);
 add('testes','Engenharia','Documentar testes de montagem, compatibilidade e desempenho.',['prototipo']);
 add('ficha','Engenharia / Cadastro','Vincular SKU e revisar composição, unidades, revisão e aplicação.',['testes']);
 add('compras','Compras / Almoxarifado','Confirmar fornecedores, componentes, prazos e saldo físico.',['ficha']);
 add('piloto','PCP / Produção','Produzir lote piloto, confirmar capacidade, qualidade e embalagem.',['compras']);
 add('midia','Marketing / Marketplace','Preparar fotos, vídeos, descrição e compatibilidades da revisão.',['testes']);
 for(const emp of p.empresas){
  add('custo:'+emp,'Custos / Financeiro','Conferir custo industrial e origem por empresa.',['ficha','compras','piloto'],emp);
  add('preco:'+emp,'Rentabilidade / Financeiro','Conferir preço, tributos, despesas e margem por empresa.',['custo:'+emp],emp);
 }
 for(const c of p.canais){
  add('anuncio:'+c.canal,'Marketplace','Preparar anúncio e validar conta, estoque, logística e prazo.',['midia','piloto','preco:'+c.empresa],c.empresa,c.canal);
 }
 add('revisao_final','Produto / Direção','Revisar prontidão do lançamento e riscos; nenhuma autorização de publicação.', ['ficha','piloto','midia',...p.empresas.map(e=>'preco:'+e),...p.canais.map(c=>'anuncio:'+c.canal)]);
 return e;
}
function calcularEtapas(p,todos,limite=todos.length){
 const etapas=etapasProjeto(p),map=new Map(),ativos=todos.slice(0,limite).map((v,i)=>({...v,i})).filter(v=>v.projeto===p.id&&v.assinatura===assinatura(p));
 for(const e of etapas){
  const ev=ativos.filter(v=>v.etapa===e.id).at(-1),dep=e.dep.map(id=>map.get(id)),faltam=dep.filter(d=>d.estado!=='evidencia_informada').map(d=>d.id);
  const atualizado=ev&&dep.every(d=>d.indice<ev.i),escopoFinal=e.id==='revisao_final'&&(!p.empresas.length||!p.canais.length||p.empresas.some(emp=>!p.canais.some(c=>c.empresa===emp)));
  let estado='pendente';if(faltam.length||escopoFinal)estado='aguardando_dependencias';else if(ev?.resultado==='bloqueio')estado='impedimento_informado';else if(ev?.resultado==='evidencia'&&atualizado)estado='evidencia_informada';else if(ev?.resultado==='evidencia')estado='revalidar_evidencia';
  if(e.id==='ficha'&&!p.sku)estado='aguardando_sku';
  map.set(e.id,{...e,estado,faltam,indice:estado==='evidencia_informada'?ev.i:-1,ultimo:ev?{responsavel:ev.responsavel,evidencia:ev.evidencia,em:ev.em,resultado:ev.resultado}:null,executavel:false});
 }
 return [...map.values()];
}
function adicionar(s,e){
 validarCarteira(s);if(!uuid(e?.id)||s.eventos.some(v=>v.id===e.id)||s.eventos.length>=10000||!data(e.dia)||!Number.isFinite(Date.parse(e.em))||e.executavel!==false)throw Error('Evento inválido ou repetido.');
 if(e.tipo==='criar'){
  const p=validarProjeto(e.projetoNovo);if(p.revisao!==1||s.projetos.some(x=>x.id===p.id)||s.projetos.length>=100)throw Error('Projeto já existe ou limite alcançado.');
  return {...s,projetos:[...s.projetos,p],eventos:[...s.eventos,e]};
 }
 const p=s.projetos.find(x=>x.id===e.projeto);if(!p||e.assinatura!==assinatura(p))throw Error('Projeto ou revisão desatualizada.');
 if(e.tipo==='revisar'){
  const n=validarProjeto(e.projetoNovo);if(n.id!==p.id||n.revisao!==p.revisao+1||!texto(e.motivo,1000))throw Error('Nova revisão inválida.');
  return {...s,projetos:s.projetos.map(x=>x.id===p.id?n:x),eventos:[...s.eventos,e]};
 }
 if(e.tipo!=='parecer'||!texto(e.responsavel,100)||!texto(e.evidencia,1000)||!['evidencia','bloqueio'].includes(e.resultado))throw Error('Parecer precisa de responsável, evidência e resultado.');
 const t=calcularEtapas(p,s.eventos).find(x=>x.id===e.etapa);if(!t||t.area!==e.area)throw Error('Etapa ou área inválida.');
 if(e.resultado==='evidencia'&&['aguardando_dependencias','aguardando_sku'].includes(t.estado))throw Error('Tratar dependências e SKU antes de informar evidência.');
 return {...s,eventos:[...s.eventos,e]};
}
export function registrarLancamento(s,c,agora=Date.now()){
 if(!Number.isFinite(agora))throw Error('Data inválida.');
 const e={id:c.id,tipo:c.tipo,em:new Date(agora).toISOString(),dia:diaOperacional(agora),executavel:false};
 if(c.tipo==='criar')return adicionar(s,{...e,projetoNovo:criarProjeto(c,c.projetoId,1)});
 const p=s.projetos.find(x=>x.id===c.projeto);if(!p||c.revisao!==p.revisao)throw Error('Revisão não corresponde ao projeto vigente.');
 if(c.tipo==='revisar')return adicionar(s,{...e,projeto:p.id,assinatura:assinatura(p),motivo:c.motivo,projetoNovo:criarProjeto(c,p.id,p.revisao+1)});
 return adicionar(s,{...e,projeto:p.id,assinatura:assinatura(p),etapa:c.etapa,area:c.area,responsavel:c.responsavel,evidencia:c.evidencia,resultado:c.resultado});
}
export function importarCarteira(s){validarCarteira(s);let novo=novaCarteira();for(const e of s.eventos)novo=adicionar(novo,e);if(JSON.stringify(novo.projetos)!==JSON.stringify(s.projetos))throw Error('Carteira diverge do histórico.');return novo;}
export function localizarFichas(lote,termo){
 validarLote(lote);const t=norm(termo);if(t.length<3)return [];
 return lote.fichas.filter(f=>[f.sku,f.titulo,f.variante,f.erp?.produto?.descricao].some(v=>norm(v).includes(t))).map(f=>({sku:f.sku,versao:f.versao,titulo:f.titulo,descricao:f.erp?.produto?.descricao??null,estado:f.erp?.estado??null,nota:'Candidato textual, não comprova aplicação.'}));
}
function cruzar(p,lote,validacao,agora){
 if(!lote||!p.sku)return {estado:'sem_ficha_vinculada_verificada',bloqueio:'Selecionar SKU e versão exatos; não associar por título.',pcp:null,industrial:null};
 const f=lote.fichas.find(f=>f.sku===p.sku&&f.versao===p.versaoFicha),v=validacao.fichas.find(f=>f.sku===p.sku&&f.versao===p.versaoFicha);
 if(!f||!v)return {estado:'versao_nao_encontrada',bloqueio:'Ficha ou versão não observada; revalidar.',pcp:null,industrial:null};
 const produtos=new Map(),estrutura=[];
 function add(e){const a=e?.produto;if(a?.id!=null&&!produtos.has(String(a.id)))produtos.set(String(a.id),{...a,id:String(a.id)});}
 add(f.erp);for(const x of f.linhas){add(x.erp);add(x.erp_candidato_textual);}
 for(const a of produtos.values())for(const r of arr(a.estrutura))estrutura.push({produto_id:a.id,componente_id:String(r.componente_id),quantidade:r.quantidade,opcional:r.opcional,ativo:true});
 const ps=[...produtos.values()],pcp=diagnosticarPCP({produtos:ps,estrutura,fontes:{produtos:'parcial',estrutura:'parcial'},agora});
 const industrial=diagnosticarIndustrial({raiz:f.erp?.produto?.id??p.sku,produtos:ps,estrutura,empresas:p.empresas,completo:false});
 const contagem={};for(const l of v.linhas)contagem[l.estado]=(contagem[l.estado]??0)+1;
 return {estado:'ficha_candidata_nao_aprovada',bloqueio:'Versão encontrada apenas como proposta; validar BOM, conversões, componentes e aplicação.',linhas:contagem,pendencias:f.pendencias,pcp:{estado:'parcial',alvos:pcp.linhas.map(a=>({sku:a.codigo,saldo:a.saldoGlobal,demanda:a.taxaDia,prioridade:a.prioridade}))},industrial:{estado:'sem_custo_homologado',empresas:industrial.empresas}};
}
export function avaliarCarteira(s,{lote=null,agora=Date.now()}={}){
 importarCarteira(s);if(!Number.isFinite(agora))throw Error('Data inválida.');if(lote)validarLote(lote);
 const validacao=lote?analisarValidacao(lote):null,hoje=diaOperacional(agora);
 const projetos=s.projetos.map(p=>{
  const etapas=calcularEtapas(p,s.eventos),v=cruzar(p,lote,validacao,agora),prontas=etapas.filter(e=>['pendente','impedimento_informado','revalidar_evidencia','aguardando_sku'].includes(e.estado)&&!e.faltam.length),pendencias=prontas.map(e=>({area:e.area,texto:p.nome+' — '+e.titulo+(e.ultimo?.resultado==='bloqueio'?' Impedimento: '+e.ultimo.evidencia:''),empresa:e.empresa,canal:e.canal,para_id:null,quadro_id:null,lista_id:null,executavel:false}));
  if(!p.empresas.length||!p.canais.length||p.empresas.some(emp=>!p.canais.some(c=>c.empresa===emp)))pendencias.push({area:'Produto / Marketplace',texto:p.nome+' — confirmar CNPJ(s) e conta(s) de lançamento.',empresa:null,canal:null,para_id:null,quadro_id:null,lista_id:null,executavel:false});
  const informadas=etapas.filter(e=>e.estado==='evidencia_informada').length,atrasado=p.alvo!==null&&p.alvo<hoje&&informadas<etapas.length;
  return {id:p.id,nome:p.nome,projeto:p,assinatura:assinatura(p),etapas,informadas,total:etapas.length,estado:informadas===etapas.length?'evidencias_locais_completas_sem_liberacao':'em_planejamento_sem_liberacao',atrasado,pendencias,especialistas:v,bloqueios:[v.bloqueio,'Saldo, capacidade, custos/margens por CNPJ e permissões de publicação não homologados. Pareceres manuais não autenticados. Nenhuma ação externa liberada.'],escalonar:p.escalonar,executavel:false};
 });
 const diretor=coordenar({lancamentos:projetos,agora});
 return {schema:'nox-lancamentos-avaliacao-v1',executavel:false,hoje,projetos,diretor};
}
