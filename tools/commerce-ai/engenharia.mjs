// Gestão de alteração técnica (ECR) em observação. Nenhum adaptador de escrita.
import {validarLote} from './fichas-revisao.mjs';
import {analisarValidacao} from './validacao-fichas.mjs';
import {diagnosticarPCP} from './pcp.mjs';
import {diagnosticarIndustrial} from './custos-industriais.mjs';
import {avaliarDisponibilidade} from './disponibilidade-industrial.mjs';
import {coordenar} from './diretor.mjs';
export const POLITICA_ENG='nox-engenharia-alteracoes-v1';
const norm=x=>String(x??'').trim().toUpperCase(), arr=x=>Array.isArray(x)?x:[], key=(...x)=>JSON.stringify(x);
const texto=(x,n=250)=>typeof x==='string'&&x.trim().length>0&&x.length<=n;
const sku=x=>texto(x,100)&&norm(x)===x;
const decimal=x=>typeof x==='string'&&/^\d{1,8}(?:\.\d{1,6})?$/.test(x)&&Number(x)>0;
const versao=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x);
function validarPedido(c){
 if(!c||!uuid(c.id)||!sku(c.componente)||!texto(c.motivo,1000)||!['substituicao','especificacao','quantidade'].includes(c.tipo)||!['global','ficha'].includes(c.escopo))throw Error('Preencha tipo, componente, escopo e justificativa.');
 if(c.escopo==='ficha'&&(!sku(c.ficha)||!versao(c.versaoFicha))||c.escopo==='global'&&(c.ficha!=null||c.versaoFicha!=null))throw Error('Escopo precisa corresponder à versão explícita da ficha.');
 if(c.tipo==='substituicao'&&(!sku(c.novoComponente)||c.componente===c.novoComponente)||c.tipo!=='substituicao'&&c.novoComponente!=null)throw Error('Substituição requer outro SKU.');
 if(c.tipo==='quantidade'&&(c.escopo!=='ficha'||!decimal(c.novaQuantidade)||!texto(c.unidade,20))||c.tipo!=='quantidade'&&(c.novaQuantidade!=null||c.unidade!=null))throw Error('Mudança de quantidade requer ficha, quantidade positiva e unidade explícita.');
 if(c.escalonar!==undefined&&typeof c.escalonar!=='boolean')throw Error('Escalação inválida.');
 return {id:c.id,tipo:c.tipo,escopo:c.escopo,componente:c.componente,ficha:c.ficha??null,versaoFicha:c.versaoFicha??null,novoComponente:c.novoComponente??null,novaQuantidade:c.novaQuantidade??null,unidade:c.unidade??null,motivo:c.motivo.trim(),escalonar:c.escalonar===true};
}
function preparar(lote){
 validarLote(lote);const v=analisarValidacao(lote),prod=new Map(),amb=new Set(),arestas=new Map(),fichas=new Map(lote.fichas.map(f=>[norm(f.sku),f]));
 function catalogar(e){const p=e?.produto;if(!p?.codigo||p.id==null)return;const c=norm(p.codigo);
  if(prod.has(c)&&String(prod.get(c).id)!==String(p.id))amb.add(c);else if(!prod.has(c))prod.set(c,p);}
 for(const f of lote.fichas)catalogar(f.erp);
 for(const f of lote.fichas){for(const l of f.linhas){catalogar(l.erp);catalogar(l.erp_candidato_textual);}}
 function add(pai,filho,tipo,evid){if(!pai||!filho)return;const k=key(pai,filho),e=arestas.get(k)??{pai,filho,evidencias:[],tipos:new Set()};e.tipos.add(tipo);e.evidencias.push({tipo,...evid});arestas.set(k,e);}
 for(const [c,p] of prod)for(const e of arr(p.estrutura)){if(e.codigo)add(c,norm(e.codigo),'erp',{produtoId:String(p.id),componenteId:String(e.componente_id),quantidade:e.quantidade,opcional:e.opcional});}
 for(let i=0;i<lote.fichas.length;i++){
  const f=lote.fichas[i],vf=v.fichas[i],pai=norm(f.sku);
  for(const l of vf.linhas){const original=f.linhas[l.linha];if(l.estado==='fora_escopo')continue;
   const ev={ficha:f.sku,versao:f.versao,linha:l.linha,origem:l.origem,escopo:l.escopo,descricao:l.descricao};
   if(original.sku)add(pai,norm(original.sku),'planilha_codigo',ev);
   if(l.sku&&!original.sku)add(pai,norm(l.sku),'sugestao',ev);
   if(l.estado==='conflito')for(const c of l.candidatos)add(pai,norm(c),'conflito',ev);
  }
 }
 const inverso=new Map(),direto=new Map();
 for(const e of arestas.values()){e.tipos=[...e.tipos];e.nivel=e.tipos.includes('erp')&&!amb.has(e.pai)&&!amb.has(e.filho)?'estrutura_erp':e.tipos.includes('planilha_codigo')?'planilha_codigo':'hipotese';
  (inverso.get(e.filho)??inverso.set(e.filho,[]).get(e.filho)).push(e);
  (direto.get(e.pai)??direto.set(e.pai,[]).get(e.pai)).push(e);}
 return {v,prod,amb,arestas,inverso,direto,fichas};
}
const grau={estrutura_erp:0,planilha_codigo:1,hipotese:2};
const nivel=n=>Object.keys(grau).find(k=>grau[k]===n);
// Busca por nível de evidência e distância; preserva o melhor caminho por classe,
// sem multiplicar anúncios por número de caminhos ou prometer cobertura integral.
function propagar(g,c){
 const resultados=new Map(),vistos=new Set(),fila=[],alertas=new Set();
 function inserir(e,prev){const caminho=[...prev.caminho,e.pai];if(prev.caminho.includes(e.pai)){alertas.add('Ciclo observado em dependências: '+caminho.join(' → '));return;}
  const r=Math.max(prev.grau,grau[e.nivel]),k=key(e.pai,r);if(vistos.has(k))return;vistos.add(k);
  const item={sku:e.pai,grau:r,caminho,evidencias:[...prev.evidencias,e]};fila.push(item);
  const a=resultados.get(e.pai)??[];a.push(item);resultados.set(e.pai,a);}
 const inicial={caminho:[c.componente],grau:0,evidencias:[]};
 const primeiras=(g.inverso.get(c.componente)??[]).filter(e=>c.escopo==='global'||e.pai===c.ficha);
 for(const e of primeiras)inserir(e,inicial);
 if(c.tipo==='especificacao'&&c.escopo==='global'&&g.fichas.has(c.componente))resultados.set(c.componente,[{sku:c.componente,grau:0,caminho:[c.componente],evidencias:[],proprio:true}]);
 for(let i=0;i<fila.length;i++){const p=fila[i];if(p.caminho.length>=11){alertas.add('Limite de profundidade: cobertura incompleta.');continue;}for(const e of g.inverso.get(p.sku)??[])inserir(e,p);}
 return {resultados,primeiras,alertas:[...alertas]};
}
function alcanca(g,inicio,alvo){const fila=[inicio],vistos=new Set();for(let i=0;i<fila.length;i++){const k=fila[i];if(k===alvo)return true;if(vistos.has(k))continue;vistos.add(k);for(const e of g.direto.get(k)??[])if(!vistos.has(e.filho))fila.push(e.filho);}return false;}
function resumoAnuncios(p){const canais={};for(const a of arr(p?.anuncios)){if(Number.isSafeInteger(a.linhas)&&a.linhas>0)canais[String(a.canal)]=(canais[String(a.canal)]??0)+a.linhas;}return canais;}
export function listarComponentes(lote){const g=preparar(lote);return [...new Set([...g.inverso.keys(),...g.fichas.keys()])].sort().map(c=>({sku:c,descricao:g.prod.get(c)?.descricao??null,pais:g.inverso.get(c)?.length??0}));}
export function analisarAlteracao(lote,pedido,{agora=Date.now()}={}){
 if(!Number.isFinite(agora))throw Error('Data inválida.');
 const c=validarPedido(pedido),g=preparar(lote);
 if(c.escopo==='ficha'&&g.fichas.get(c.ficha)?.versao!==c.versaoFicha)throw Error('Versão da ficha mudou ou não existe; reabrir solicitação.');
 if(!g.inverso.has(c.componente)&&!g.prod.has(c.componente)&&!g.fichas.has(c.componente))throw Error('Componente fora do snapshot.');
 const prop=propagar(g,c),bloqueios=new Set(['Nenhuma ficha deste lote está aprovada para execução.','Dados históricos parciais: saldo físico, pedidos abertos, compras, OP e custos atuais não observados neste lote.','Aplicação, compatibilidade, revisão técnica, destino do material antigo e vigência precisam de validação.']);
 for(const a of prop.alertas)bloqueios.add(a);
 if(!prop.primeiras.length&&!(c.tipo==='especificacao'&&g.fichas.has(c.componente)))bloqueios.add('Nenhuma dependência no escopo observado; não prova ausência de impacto.');
 if(g.amb.has(c.componente)||!g.prod.has(c.componente))bloqueios.add('Identidade do componente atual não confirmada.');
 if(c.novoComponente){const p=g.prod.get(c.novoComponente);if(!p||p.situacao!=='ativo'||g.amb.has(c.novoComponente))bloqueios.add('Novo componente sem cadastro ativo único observado.');
  for(const e of prop.primeiras){if(alcanca(g,c.novoComponente,e.pai))bloqueios.add('Substituição pode criar ciclo em '+e.pai+'.');if(g.arestas.has(key(e.pai,c.novoComponente)))bloqueios.add('Novo componente já aparece em '+e.pai+': não somar quantidades automaticamente.');}
  if(p&&g.prod.get(c.componente)?.unidade!==p.unidade)bloqueios.add('Unidades diferentes ou ausentes: validar conversão.');}
 if(c.tipo==='quantidade'){const e=g.arestas.get(key(c.ficha,c.componente)),erp=e?.evidencias.filter(x=>x.tipo==='erp')??[];
  if(erp.length!==1||erp[0].opcional!==false||!g.prod.get(c.componente)?.unidade||g.prod.get(c.componente).unidade!==c.unidade)bloqueios.add('Quantidade anterior, opcionalidade ou unidade sem confirmação suficiente.');}
 const afetados=[...prop.resultados].map(([s,rs])=>{const best=rs.reduce((a,b)=>a.grau<=b.grau?a:b),f=g.fichas.get(s),p=g.prod.get(s);return {sku:s,versaoFicha:f?.versao??null,produtoId:p?.id!=null?String(p.id):null,descricao:p?.descricao??f?.titulo??null,ativo:p?.situacao==='ativo',evidencia:best.proprio?'produto_alvo':nivel(best.grau),caminhos:rs.map(r=>({nivel:r.proprio?'produto_alvo':nivel(r.grau),caminho:r.caminho,evidencias:r.evidencias})),anuncios:resumoAnuncios(p),executavel:false};}).sort((a,b)=>a.sku.localeCompare(b.sku));
 const canais={},contados=new Set();for(const x of afetados){if(!x.produtoId||contados.has(x.produtoId))continue;contados.add(x.produtoId);for(const [k,n] of Object.entries(x.anuncios))canais[k]=(canais[k]??0)+n;}
 const ids=new Set([c.componente,c.novoComponente,...afetados.map(a=>a.sku)].filter(Boolean)),produtos=[...g.prod].filter(([k])=>!g.amb.has(k)).map(([,p])=>({...p,id:String(p.id)}));
 const estrutura=[...g.arestas.values()].flatMap(e=>e.evidencias.filter(x=>x.tipo==='erp').map(x=>({produto_id:x.produtoId,componente_id:x.componenteId,quantidade:x.quantidade,opcional:x.opcional,ativo:true})));
 // Executa os especialistas existentes com fontes explicitamente incompletas:
 // não injeta BOM candidata nem inventa saldos, custos, CNPJ, calendário ou demanda.
 const pcp=diagnosticarPCP({produtos,estrutura,fontes:{produtos:'parcial',estrutura:'parcial'},agora});
 const pcpAlvos=pcp.linhas.filter(x=>ids.has(norm(x.codigo))).map(x=>({sku:x.codigo,saldoGlobal:x.saldoGlobal,taxaDia:x.taxaDia,prioridade:x.prioridade,motivos:x.motivos}));
 const industrial=diagnosticarIndustrial({raiz:g.prod.get(c.componente)?.id??c.componente,produtos:produtos.filter(p=>ids.has(norm(p.codigo))),estrutura:estrutura.filter(e=>produtos.some(p=>ids.has(norm(p.codigo))&&p.id===e.produto_id)),empresas:['1','2'],completo:false});
 // Sem pool/empresa confirmados, a guarda de disponibilidade rejeita o cenário.
 const disp=avaliarDisponibilidade({raiz:g.prod.get(c.componente)?.id??c.componente,nos:[],saldos:[],agora});
 const pendencias=[
  ['Engenharia','Validar aplicação, compatibilidade, desenhos, testes e nova revisão; não aplicar a fichas automaticamente.'],
  ['Cadastro / Auditoria','Conferir SKUs, unidades, versões, vínculos e evidências divergentes.'],
  ['Compras / Almoxarifado','Conferir saldo físico, reservas, pedidos em aberto, material antigo e reposição do substituto.'],
  ['PCP / Produção','Recalcular necessidade, capacidade, OP e prazo após revisão da estrutura e demanda.'],
  ['Custos / Financeiro','Recalcular custos e margens separadamente por CNPJ; não alterar preços.'],
  ['Marketplace','Revisar compatibilidade, descrição, fotos e disponibilidade; reavaliar prazos sem pausa ou publicação automática.']
 ].map(([area,texto])=>({area,texto,para_id:null,quadro_id:null,lista_id:null,executavel:false}));
 const resumo={produtos:afetados.length,fichas:afetados.filter(x=>x.versaoFicha).length,erp:afetados.filter(x=>x.evidencia==='estrutura_erp').length,planilha:afetados.filter(x=>x.evidencia==='planilha_codigo').length,hipotese:afetados.filter(x=>x.evidencia==='hipotese').length,anuncios:Object.values(canais).reduce((a,b)=>a+b,0),canais};
 const engenharia={id:c.id,executavel:false,escalonar:c.escalonar,resumo,pendencias,assinatura:key(c,afetados.map(a=>[a.sku,a.versaoFicha,a.evidencia,a.anuncios]),lote.fontes),bloqueios:[...bloqueios]};
 const diretor=coordenar({engenharia,agora});
 return {schema:POLITICA_ENG,executavel:false,estado:'em_analise_sem_aprovacao',pedido:c,assinatura:engenharia.assinatura,snapshot:{gerado_em:lote.gerado_em,fontes:lote.fontes},resumo,afetados,bloqueios:[...bloqueios],pendencias,especialistas:{validacao:{politica:g.v.schema,estado:'propostas_nao_aprovadas'},pcp:{estado:'dados_parciais',alvos:pcpAlvos},industrial:{estado:'sem_custos_homologados',empresas:industrial.empresas},disponibilidade:{estado:'bloqueado_sem_pool_estoque_capacidade',resultado:disp},rentabilidade:{estado:'aguardar_custo_e_perfil_por_cnpj',deltaCent:null},marketplace:{estado:'revisar_vinculos_e_prazo',linhasPotenciais:resumo.anuncios,acao:null},diretor}};
}

// Pareceres locais: append-only, vinculados à assinatura da avaliação (não autenticação).
export const novoHistoricoEng=()=>({schema:'nox-pareceres-engenharia-v1',executavel:false,eventos:[]});
export function registrarParecerEng(r,h,e,agora=Date.now()){
 if(r?.schema!==POLITICA_ENG||r.executavel!==false||h?.schema!=='nox-pareceres-engenharia-v1'||h.executavel!==false||!Array.isArray(h.eventos)||h.eventos.length>=10000||!Number.isFinite(agora))throw Error('Relatório ou histórico inválido.');
 if(!uuid(e?.id)||h.eventos.some(x=>x.id===e.id)||e.alteracao!==r.pedido.id||e.assinatura!==r.assinatura||!r.pendencias.some(p=>p.area===e.area)||!texto(e.responsavel,100)||!texto(e.motivo,1000)||!['evidencia_registrada','solicitar_correcao','devolver'].includes(e.acao))throw Error('Parecer sem identificação, versão vigente, justificativa ou ação permitida.');
 return {...h,eventos:[...h.eventos,{id:e.id,alteracao:e.alteracao,assinatura:e.assinatura,area:e.area,responsavel:e.responsavel.trim(),motivo:e.motivo.trim(),acao:e.acao,em:new Date(agora).toISOString(),executavel:false}]};
}
export function importarPareceresEng(r,h){
 if(h?.schema!=='nox-pareceres-engenharia-v1'||h.executavel!==false||!Array.isArray(h.eventos)||h.eventos.length>10000)throw Error('Histórico inválido.');
 let out=novoHistoricoEng();for(const e of h.eventos){if(e.executavel!==false||typeof e.em!=='string'||!Number.isFinite(Date.parse(e.em)))throw Error('Parecer inválido.');out=registrarParecerEng(r,out,e,Date.parse(e.em));}return out;
}
