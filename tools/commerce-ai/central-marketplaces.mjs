// Central de operações: somente dados e registros fictícios, nenhum conector de escrita.
import {ESCOPO_DEMO,REGRAS} from './autonomia.mjs';
import {cenarios} from './cenarios-observador.mjs';
export const ACOES=Object.freeze({pausar:'Pausar anúncio',reativar:'Reativar anúncio',prazo:'Alterar prazo',estoque:'Alterar estoque',preco:'Alterar preço',ads:'Alterar ADS',promocao:'Alterar promoção'});
export const EXCECOES=Object.freeze({anexo_ml:'Anexo de mensagem ML',pos_venda:'Decisão de pós-venda não coberta',full:'Envio ou movimentação Full',permissao:'Permissão de API',outro:'Outra operação não coberta'});
export const MODULOS=Object.freeze([
 ['Pedidos e expedição','Existente no ERP; validar cobertura da operação diária'],
 ['Perguntas e mensagens ML','Existente; anexos ainda são exceção'],
 ['Chat Shopee','Envio de mensagens existente; validar casos especiais'],
 ['Reclamações e devoluções','Cobertura parcial; decisões livres são exceção'],
 ['Anúncios e variações','Vínculo existente; edição e criação iniciadas nesta central'],
 ['Reposição Full','Sugestões e registro ERP existentes; execução externa pendente'],
 ['ADS e promoções','Painéis existentes; alteração externa não habilitada']
]);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const txt=(x,min,max)=>typeof x==='string'&&x.trim().length>=min&&x.length<=max;
const inteiro=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const erro=(...erros)=>({ok:false,erros,executada:false});
const escopo=(x)=>ESCOPO_DEMO.find(s=>s.empresa===x?.empresa&&s.canal===x?.canal);
export function catalogoDemo(agora=Date.now()){return ESCOPO_DEMO.map(s=>({...cenarios(agora).find(c=>c.canal===s.canal),...s}));}
export function prepararOperacao(x){
 const s=escopo(x);
 if(!s||x.anuncio!==s.anuncio||!Object.hasOwn(ACOES,x.acao)||!uuid(x.id)||!txt(x.motivo,10,500))return erro('Conta, anúncio, ação ou justificativa inválida.');
 const a=x.acao,v=x.valor;
 if(['pausar','reativar'].includes(a)?v!==null:a==='estoque'?!inteiro(v,0,100000):a==='prazo'?!inteiro(v,0,90):typeof v!=='number'||!Number.isFinite(v)||v<=0||v>1000000||Math.abs(v*100-Math.round(v*100))>1e-7)return erro('Valor inválido para esta operação.');
 return {ok:true,comando:{tipo:'solicitar',papel:'agente',empresa:s.empresa,canal:s.canal,acao:a,agente:REGRAS[a].agentes[0],valor:v,id:x.id,motivo:x.motivo.trim()},executada:false};
}
// Prévia de intenção interna, não é uma requisição HTTP nem um contrato API homologado.
export function previa(t){
 const p=prepararOperacao(t);if(!p.ok)return null;
 const campos={pausar:{situacao:'pausado'},reativar:{situacao:'ativo'},prazo:{prazoDias:t.valor},estoque:{quantidade:t.valor},preco:{precoCent:Math.round(t.valor*100)},ads:{orcamentoCent:Math.round(t.valor*100)},promocao:{precoPromocionalCent:Math.round(t.valor*100)}};
 return {empresa:t.empresa,canal:t.canal,anuncio:t.anuncio,variacao:'',alteracao:campos[t.acao],estado:t.estado,executada:false,contratoApi:'pendente_de_validacao'};
}
export const estadoCentral=()=>({versao:0,registros:[],historico:[]});
export function evoluirCentral(estado,cmd,agora=Date.now()){
 if(!cmd||!uuid(cmd.id)||!Number.isFinite(agora)||!txt(cmd.motivo,10,500))return erro('Identificador ou justificativa inválida.');
 const permitidos={rascunho:['tipo','id','empresa','canal','anuncio','motivo','titulo','descricao','sku','categoria','precoCent','estoque','prazo'],excecao:['tipo','id','empresa','canal','anuncio','motivo','categoria'],revisar:['tipo','id','registro','motivo'],arquivar:['tipo','id','registro','motivo']};
 if(!Object.hasOwn(permitidos,cmd.tipo)||Object.keys(cmd).some(k=>!permitidos[cmd.tipo].includes(k)))return erro('Comando ou campo não permitido.');
 const s=structuredClone(estado),em=new Date(agora).toISOString();
 if(s.historico.some(h=>h.id===cmd.id))return erro('Identificador já utilizado.');
 if(['rascunho','excecao'].includes(cmd.tipo)){
  const conta=escopo(cmd);if(!conta||!(cmd.anuncio===conta.anuncio||cmd.tipo==='rascunho'&&cmd.anuncio===null))return erro('Escopo fictício inválido.');
  let detalhes;
  if(cmd.tipo==='rascunho'){
   if(!txt(cmd.titulo,5,150)||!txt(cmd.descricao,10,4000)||!txt(cmd.sku,1,80)||!txt(cmd.categoria,1,80)||!inteiro(cmd.precoCent,1,100000000)||!inteiro(cmd.estoque,0,100000)||!inteiro(cmd.prazo,0,90))return erro('Rascunho incompleto ou valores inválidos.');
   detalhes=Object.fromEntries(['titulo','descricao','sku','categoria','precoCent','estoque','prazo'].map(k=>[k,typeof cmd[k]==='string'?cmd[k].trim():cmd[k]]));
  }else{
   if(!Object.hasOwn(EXCECOES,cmd.categoria)||(['anexo_ml','full'].includes(cmd.categoria)&&cmd.canal==='SHOPEE-DEMO'))return erro('Exceção não aplicável ao canal.');
   detalhes={categoria:cmd.categoria,responsavel:cmd.categoria==='permissao'?'Integrações':cmd.categoria==='full'?'Logística':'Operação marketplace'};
  }
  s.registros.push({id:cmd.id,tipo:cmd.tipo,empresa:conta.empresa,canal:conta.canal,anuncio:cmd.anuncio,estado:cmd.tipo==='rascunho'?'rascunho':'pendente',motivo:cmd.motivo.trim(),detalhes,criadoEm:em,executada:false});
 }else{
  const r=s.registros.find(x=>x.id===cmd.registro);if(!r||r.estado==='arquivado'||cmd.tipo==='revisar'&&r.estado==='revisado_sem_execucao')return erro('Registro indisponível para transição.');
  r.estado=cmd.tipo==='revisar'?'revisado_sem_execucao':'arquivado';r.atualizadoEm=em;
 }
 s.historico.push({id:cmd.id,tipo:cmd.tipo,registro:cmd.registro??cmd.id,motivo:cmd.motivo.trim(),em,ator:'operador-ficticio'});s.versao++;
 return {ok:true,estado:s,executada:false};
}
