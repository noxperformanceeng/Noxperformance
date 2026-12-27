// Motor puro de homologação. Não acessa banco, rede, credenciais ou marketplace.
import {validarLote} from './fichas-revisao.mjs';
export const POLITICA='nox-validacao-fichas-v1';
const norm=x=>String(x??'').normalize('NFC').trim().toUpperCase().replace(/\s+/g,' ');
const arr=x=>Array.isArray(x)?x:[];
const coord=o=>JSON.stringify([o?.fonte??null,o?.aba??null,o?.linha??null]);
const key=(...x)=>JSON.stringify(x);
const unique=x=>[...new Set(x.filter(Boolean))].sort();
const direto=l=>['base_candidata','direta_candidata'].includes(l.escopo)&&l.categoria==='componente';
const fora=l=>l.categoria==='servico'||l.escopo==='excluido_pelo_rotulo';
const ativo=e=>e?.estado==='ativo_unico'&&e.produto?.id!=null&&norm(e.produto.codigo);
const codigo=e=>norm(e?.produto?.codigo);
const bloco=l=>arr(l.pendencias).includes('sku_divergente_entre_fontes');
const texto=l=>norm(l.chave_texto||l.descricao);
function ads(f){return arr(f.erp?.produto?.anuncios).reduce((n,a)=>n+(Number.isSafeInteger(a.linhas)&&a.linhas>0?a.linhas:0),0);}
function obs(e){return {sku:codigo(e),produto_id:String(e.produto.id),descricao:e.produto.descricao??null,unidade:e.produto.unidade??null};}
function indexar(lote){
 const byText=new Map(),cad=new Map(),bad=new Set();
 function add(e){if(!ativo(e))return;const c=codigo(e),v=obs(e);if(cad.has(c)&&cad.get(c).produto_id!==v.produto_id)bad.add(c);else cad.set(c,v);}
 for(const f of lote.fichas){add(f.erp);for(const l of f.linhas){add(l.erp);add(l.erp_candidato_textual);
  if(fora(l)||!l.sku||!ativo(l.erp)||codigo(l.erp)!==norm(l.sku)||!texto(l))continue;
  const t=texto(l),m=byText.get(t)??new Map(),c=norm(l.sku),items=m.get(c)??[];
  items.push({origem:l.origem,seguro:direto(l)&&!bloco(l)&&!arr(l.evidencia_historica).some(h=>h.sku&&norm(h.sku)!==c)});m.set(c,items);byText.set(t,m);
 }}
 return {byText,cad,bad};
}
function avaliarLinha(l,f,idx){
 const refs=idx.byText.get(texto(l))??new Map(), explicito=norm(l.sku), emb=unique(arr(l.candidatos_embutidos).map(norm)), hist=unique(arr(l.evidencia_historica).map(h=>norm(h.sku))), tc=ativo(l.erp_candidato_textual)?codigo(l.erp_candidato_textual):'';
 const todos=unique([explicito,...emb,...hist,tc,...refs.keys()]);
 const result=(estado,sku,motivo,evidencias=[])=>({estado,sku:sku||null,produto:sku&&!idx.bad.has(sku)?idx.cad.get(sku)??null:null,candidatos:todos,motivo,evidencias,executavel:false});
 if(fora(l))return result('fora_escopo',null,'Serviço ou exclusão histórica: revisar função, não associar estoque.');
 if(bloco(l)||unique([explicito,...emb,...hist,tc]).length>1)return result('conflito',null,'Códigos divergentes na própria linha ou histórico; nenhuma substituição.');
 if(explicito){
  if(!ativo(l.erp)||codigo(l.erp)!==explicito||idx.bad.has(explicito))return result('bloqueado',null,'SKU explícito não confirmado em cadastro ativo único.');
  return result('codigo_confirmado',explicito,'SKU explícito coincide com cadastro ativo único; não confirma composição.',[l.origem]);
 }
 if(todos.length>1)return result('conflito',null,'Descrição compartilhada por códigos diferentes; nenhuma associação inferida.');
 const c=todos[0];if(!c||!idx.cad.has(c)||idx.bad.has(c))return result('sem_associacao',null,'Sem código ativo único sustentado no lote.');
 const evid=arr(refs.get(c)).filter(x=>x.seguro&&x.origem?.aba===l.origem?.aba&&coord(x.origem)!==coord(l.origem));
 const coords=new Map(evid.map(x=>[coord(x.origem),x.origem]));
 // Não contar variantes duplicadas nem duas versões da mesma linha como evidências independentes.
 const fisicas=new Set([...coords.values()].map(o=>key(o.aba,o.linha)));
 const provaEmbutida=emb.length===1&&tc===c;
 const sensivel=f.erp?.estado!=='ativo_unico'||!direto(l)||arr(l.pendencias).some(p=>['material_atual_inox_aluminio','escopo_variante_pendente','validar_filtro_atual_nox'].includes(p));
 if(!sensivel&&(provaEmbutida||fisicas.size>=2))return result('candidato_forte',c,provaEmbutida?'Código escrito na descrição e confirmado no cadastro.':'Descrição exata repetida em duas linhas físicas da mesma aba, com SKU explícito ativo.',[...coords.values()]);
 return result('candidato_revisar',c,'Evidência parcial ou contexto técnico sensível; não associar automaticamente.',[...coords.values()]);
}
const CAD=new Set(['unidade_raiz_pendente','unidade_pendente','produto_nao_encontrado','produto_inativo','componente_inativo','componente_nao_encontrado','componente_sem_sku','sku_repetido_na_fonte_principal','ean_divergente']);
const PCP=new Set(['quantidade_pendente']);
const area=p=>CAD.has(p)?'Cadastro':PCP.has(p)?'PCP / Almoxarifado':'Engenharia';
const instr={
 unidade_pendente:'Conferir e cadastrar unidade correta, sem presumir UN.',
 unidade_raiz_pendente:'Conferir unidade de venda e de estoque do produto.',
 quantidade_pendente:'Conferir quantidade e unidade física por kit; não somar cortes ou linhas repetidas.',
 componente_sem_sku:'Identificar código correto no cadastro; não criar produto automaticamente.',
 confirmar_candidato_forte:'Validar a associação sugerida e a aplicação da peça.',
 confirmar_candidato_revisar:'Conferir sugestão parcial com a ficha e a peça física.',
 associacao_conflitante:'Resolver códigos divergentes e preservar o histórico.',
 sem_linhas_proprias_nao_herdar:'Definir composição da variante sem copiar outra ficha automaticamente.',
 revisao_engenharia_obrigatoria:'Validar composição completa e versão técnica atual.',
 validar_filtro_atual_nox:'Confirmar aplicação e filtro NOX do kit atual.',
 material_atual_inox_aluminio:'Confirmar material e revisão industrial vigente (inox/alumínio).',
 materia_prima_vs_submontagem:'Definir se controla matéria-prima ou submontagem; evitar baixa duplicada.',
 grupos_sem_sku:'Identificar SKU raiz da estrutura antes da importação.'
};
export function analisarValidacao(lote){
 validarLote(lote);const idx=indexar(lote),fila=new Map(),fichas=[],contagem={},pendenciasPorArea={};
 function tarefa(f,l,i,p,alvo,associacao){
  const a=area(p),o=l?.origem??f.principal,global=['unidade_pendente','unidade_raiz_pendente','componente_inativo','componente_nao_encontrado','produto_inativo','produto_nao_encontrado'].includes(p)&&alvo;
  const tipo=p==='unidade_raiz_pendente'?'unidade_pendente':p;
  const id=key(a,tipo,global?['codigo',alvo]:['origem',coord(o),alvo??null, l?null:f.sku]);
  let t=fila.get(id);
  if(!t){t={id,area:a,tipo,alvo:alvo??null,origem:o??null,descricao:l?.descricao??f.titulo??null,instrucao:instr[p]??'Conferir '+p.replaceAll('_',' ')+'.',impactos:new Map(),referencias:[],sugestoes:new Set(),executavel:false};fila.set(id,t);}
  t.impactos.set(f.sku,{sku:f.sku,versao:f.versao,ativo:f.erp?.estado==='ativo_unico',anuncios:ads(f)});
  t.referencias.push({sku:f.sku,versao:f.versao,linha:i,origem:o??null});
  if(associacao?.sku)t.sugestoes.add(associacao.sku);
 }
 for(const f of lote.fichas){
  const linhas=f.linhas.map((l,i)=>{
   const a=avaliarLinha(l,f,idx);contagem[a.estado]=(contagem[a.estado]??0)+1;
   const ps=arr(l.pendencias).filter(p=>!fora(l)||['servico_nao_e_componente_estoque','exclusao_historica_confirmar','escopo_variante_pendente'].includes(p));
   if(a.estado==='candidato_forte'||a.estado==='candidato_revisar'){tarefa(f,l,i,'confirmar_'+a.estado,a.sku,a);}
   if(a.estado==='conflito')tarefa(f,l,i,'associacao_conflitante',null,a);
   for(const p of ps){
    if(p==='componente_sem_sku'&&['candidato_forte','candidato_revisar'].includes(a.estado))continue;
    tarefa(f,l,i,p,l.sku?norm(l.sku):null,a);
   }
   if(!fora(l)&&!l.sku&&!ps.includes('componente_sem_sku')&&a.estado==='sem_associacao')tarefa(f,l,i,'componente_sem_sku',null,a);
   return {linha:i,origem:l.origem,descricao:l.descricao,escopo:l.escopo,quantidade_candidata:l.quantidade_candidata,pendencias:ps,...a};
  });
  for(const p of arr(f.pendencias).filter(p=>p!=='linhas_com_pendencias'))tarefa(f,null,null,p,f.sku);
  fichas.push({sku:f.sku,versao:f.versao,titulo:f.titulo,ativo:f.erp?.estado==='ativo_unico',anuncios:ads(f),linhas,estado:'proposta_nao_aprovada',executavel:false});
 }
 for(const g of arr(lote.grupos_sem_sku)){const id=key('grupo',coord(g.origem));fila.set(id,{id,area:'Cadastro',tipo:'grupos_sem_sku',alvo:null,origem:g.origem,descricao:g.titulo,instrucao:instr.grupos_sem_sku,impactos:new Map(),referencias:[{origem:g.origem}],sugestoes:new Set(),executavel:false});}
 const tarefas=[...fila.values()].map(t=>{
  const impactos=[...t.impactos.values()],prioridade=impactos.some(i=>i.ativo&&i.anuncios>0)?'alta':impactos.some(i=>i.ativo)?'media':'baixa';
  const {sugestoes,...rest}=t;pendenciasPorArea[t.area]=(pendenciasPorArea[t.area]??0)+1;
  return {...rest,impactos,prioridade,sugestoes:[...sugestoes].sort(),estado:'pendente_homologacao',recado:{texto:t.instrucao+' '+(t.alvo??t.descricao??'')+' | '+impactos.length+' ficha(s).',automatico:true,prazo:null,link:null,de_id:null,para_id:null,quadro_id:null,lista_id:null,executavel:false}};
 }).sort((a,b)=>['alta','media','baixa'].indexOf(a.prioridade)-['alta','media','baixa'].indexOf(b.prioridade)||a.area.localeCompare(b.area)||a.id.localeCompare(b.id));
 // Um resumo por área e prioridade, não milhares de recados individuais.
 const lotes=new Map();
 for(const t of tarefas){
  const id=key(t.area,t.prioridade),b=lotes.get(id)??{id,area:t.area,prioridade:t.prioridade,tarefas:[],tipos:{},executavel:false};
  b.tarefas.push(t.id);b.tipos[t.tipo]=(b.tipos[t.tipo]??0)+1;lotes.set(id,b);
 }
 const encaminhamentos=[...lotes.values()].map(b=>({...b,recado:{texto:b.area+' · '+b.prioridade+' · '+b.tarefas.length+' pendências de fichas técnicas para triagem em homologação.',automatico:true,prazo:null,link:null,de_id:null,para_id:null,quadro_id:null,lista_id:null,executavel:false}}));
 return {schema:POLITICA,executavel:false,encaminhamentos,fontes:lote.fontes,gerado_em:lote.gerado_em,resumo:{fichas:fichas.length,linhas:contagem,tarefas:tarefas.length,por_area:pendenciasPorArea,por_prioridade:Object.fromEntries(['alta','media','baixa'].map(p=>[p,tarefas.filter(t=>t.prioridade===p).length]))},fichas,tarefas};
}
