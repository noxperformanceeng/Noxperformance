// Porta de autorização do laboratório. Sem executor, rede, chamadas ERP ou identidade humana real.
import {validar as validarDecisao,TIPOS} from './decisoes.mjs';
import {contextoOperacional,diaOperacional} from './operacao.mjs';
import {avaliarReajuste,COMPONENTES_CUSTO,COMPONENTES_DESPESA} from './rentabilidade.mjs';
import {cenarios} from './cenarios-observador.mjs';
export const POLITICA_AUTONOMIA=Object.freeze({versao:'autonomia-demo-1',validadeMin:30,maxProtecoesDiaPorConta:3,maxProtecoesDiaTotal:5,maxPrazoAdicional:2,maxPendenciasDiaPorConta:10});
export const NIVEIS=Object.freeze(['Observação','Recomendação','Rotina interna','Supervisão humana','Proteção condicionada']);
export const ESCOPO_DEMO=Object.freeze([
 Object.freeze({empresa:'EMP-DEMO-A',canal:'ML-DEMO-A',anuncio:'DEMO-001'}),
 Object.freeze({empresa:'EMP-DEMO-B',canal:'ML-DEMO-B',anuncio:'DEMO-002'}),
 Object.freeze({empresa:'EMP-DEMO-B',canal:'SHOPEE-DEMO',anuncio:'DEMO-003'})
]);
const agentesLeitura=['observador','comercial','rentabilidade','industrial','auditoria','operacao','diretor','memoria'];
const regra=(min,max,agentes,papeis=[])=>Object.freeze({min,max,agentes:Object.freeze(agentes),papeis:Object.freeze(papeis)});
export const REGRAS=Object.freeze({
 consultar:regra(0,4,agentesLeitura),recomendar:regra(1,4,agentesLeitura),
 criar_pendencia:regra(2,4,['auditoria','industrial','comercial','rentabilidade','operacao','diretor']),
 pausar:regra(3,4,['operacao'],['operador']),prazo:regra(3,4,['operacao'],['operador']),
 estoque:regra(3,4,['operacao'],['operador']),reativar:regra(3,3,['operacao'],['diretor']),
 preco:regra(3,3,['rentabilidade'],['financeiro','diretor']),
 ads:regra(3,3,['comercial'],['financeiro','diretor']),
 promocao:regra(3,3,['rentabilidade'],['financeiro','diretor'])
});
const cas=['normal','risco','sem_custo','desatualizado','ferias','homologacao_ativo','homologacao_pausado'];
const chave=(...v)=>JSON.stringify(v);
const escopo=(e,c)=>ESCOPO_DEMO.find(s=>s.empresa===e&&s.canal===c);
const autorizacao=(s,a)=>s.permissoes.find(p=>p.empresa===a.empresa&&p.canal===a.canal&&p.agente===a.agente&&p.acao===a.acao);
const erro=(...erros)=>({ok:false,erros});
const texto=x=>typeof x==='string'&&x.trim().length>=10&&x.length<=500;
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const nums=x=>typeof x==='number'&&Number.isFinite(x);
const papeis=['operador','financeiro','diretor'];
const ator=p=>papeis.includes(p)?p+'-ficticio':'agente-ficticio';
const em=t=>new Date(t).toISOString();
const financeiro=new Set(['preco','ads','promocao']);
const protecao=new Set(['pausar','prazo','estoque']);
const alvo=(a)=>chave(a.empresa,a.canal,a.anuncio,a.variacao??'');
export const estadoAutonomia=()=>({versao:0,revisao:0,pausaGlobal:false,pausas:[],permissoes:[],cenarios:[],solicitacoes:[],historico:[]});
function registrar(s,tipo,papel,motivo,agora,detalhes={}){s.historico.push({tipo,ator:ator(papel),motivo,em:em(agora),...detalhes});}
function contexto(s,a,externo,agora){
 const esc=escopo(a.empresa,a.canal),caso=s.cenarios.find(x=>x.canal===a.canal&&x.empresa===a.empresa)?.caso??'normal';
 if(!esc||!Array.isArray(externo?.eventos)||!Array.isArray(externo?.tarefas))return null;
 const base=cenarios(agora).find(x=>x.canal===a.canal);
 // Todos os fatos, inclusive os positivos, são artificialmente gerados no servidor.
 const anuncio={...base,empresa:esc.empresa,variacao:'',produtoId:'PROD-'+base.sku};
 if(['homologacao_ativo','homologacao_pausado'].includes(caso)){
  anuncio.situacao=caso==='homologacao_ativo'?'ativo':'pausado';anuncio.atualizadoEm=em(agora);anuncio.vinculoValidado=true;
 }
 if(caso==='risco'){anuncio.estoqueFisico=1;anuncio.capacidadeConfirmada=true;anuncio.prazoSeguro=4;}
 if(caso==='sem_custo')anuncio.custosValidados=false;
 if(caso==='desatualizado')anuncio.atualizadoEm=em(agora-48*3600000);
 const eventos=[...externo.eventos];
 if(caso==='ferias')eventos.push({id:'FERIAS-DEMO-'+a.canal,tipo:'ferias',escopo:'canal',referencia:a.canal,inicio:'2000-01-01',fimPrevisto:null,encerradoEm:null,motivo:'Fictício'});
 const cal=contextoOperacional(anuncio,eventos,agora);
 const criticos=externo.tarefas.filter(t=>t.estado!=='resolvida'&&t.prioridade===1&&(!t.escopo.canal||t.escopo.canal===a.canal)&&(!t.escopo.empresaId||t.escopo.empresaId===a.empresa)).map(t=>[t.chave,t.estado,t.ocorrencias,t.evidencia]).sort((x,y)=>x[0].localeCompare(y[0]));
 return {caso,anuncio,eventos,cal,criticos,assinatura:chave(s.revisao,caso,anuncio.situacao,anuncio.prazo,anuncio.estoque,anuncio.estoqueFisico,anuncio.preco,anuncio.ads,anuncio.custosValidados,anuncio.vinculoValidado,cal.assinatura,criticos)};
}
function simulacaoFinanceira(a,c,agora){
 // ADS não tem ainda modelo de orçamento incremental/atribuição homologado; permanece bloqueado.
 if(a.acao==='ads')return ['ADS exige orçamento por conta, atribuição e contribuição incremental validados; não homologado.'];
 if(!c.anuncio.custosValidados)return ['Perfil de custo não validado.'];
 const identidade={empresaId:a.empresa,canalId:a.canal,anuncioId:a.anuncio,variacaoId:a.variacao,produtoId:c.anuncio.produtoId,sku:c.anuncio.sku};
 const dia=diaOperacional(agora),meta={...identidade,validado:true,validadoEm:em(agora),versao:'perfil-ficticio-1',responsavel:'Revisor fictício',fonte:'Hipótese explícita',validoDe:dia,validoAte:dia};
 const custo={...meta,origemCusto:'fabricacao',itens:Object.fromEntries(COMPONENTES_CUSTO.map((k,i)=>[k,{cent:i===0?35000:1000,evidencia:'Hipótese explícita'}]))};
 const cenario=a.acao==='promocao'?'promocao':'normal';
 const perfil={...meta,cenario,regimeDeclarado:'Fictício',contextoFiscal:'Base fictícia',unidadeCenario:'pedido_unitario',baseReceita:'receita_produto_apos_desconto_vendedor',faixas:[{minCent:1,maxCent:200000,despesas:Object.fromEntries(COMPONENTES_DESPESA.map((k,i)=>[k,{fixoCent:i===1?500:0,bps:i===0?1000:0,base:'receitaProduto',evidencia:'Hipótese explícita'}]))}]};
 if(!nums(a.valor)||Math.round(a.valor*100)!==a.valor*100&&Math.abs(Math.round(a.valor*100)-a.valor*100)>1e-7)return ['Valor monetário precisa de centavos inteiros.'];
 const r=avaliarReajuste({identidade,custo,perfil,precoAtualCent:Math.round(c.anuncio.preco*100),precoPropostoCent:Math.round(a.valor*100),ultimoReajusteEm:c.anuncio.ultimoReajusteEm,precoAtualizadoEm:c.anuncio.atualizadoEm,calendarioValidado:c.anuncio.calendarioValidado,eventos:c.eventos,capacidadeValidada:c.anuncio.capacidadeConfirmada,cenario,agora});
 return r.ok?r.bloqueios:r.erros;
}
export function avaliarAutonomia(s,a,externo,agora=Date.now()){
 const resultado=(estado,erros=[],extra={})=>({estado,erros,executavel:false,politica:POLITICA_AUTONOMIA.versao,...extra});
 if(!a||!Number.isFinite(agora)||!Object.hasOwn(REGRAS,a.acao)||!escopo(a.empresa,a.canal)||a.anuncio!==escopo(a.empresa,a.canal).anuncio||a.variacao!==''||!REGRAS[a.acao].agentes.includes(a.agente))return resultado('bloqueada',['Ação, agente ou escopo não autorizado no laboratório.']);
 const r=REGRAS[a.acao],p=autorizacao(s,a),nivel=p?.nivel??0;
 if(a.acao==='consultar')return resultado('observacao_permitida',[],{nivel});
 if(s.pausaGlobal||s.pausas.some(x=>x.empresa===a.empresa&&x.canal===a.canal))return resultado('bloqueada',['Bloqueio de emergência ativo.']);
 if(nivel<r.min||nivel>r.max)return resultado('bloqueada',['Nível não concedido para este agente, ação e conta.'],{nivel});
 if(a.acao==='recomendar')return resultado('simulavel',[],{nivel,papeis:[],assinatura:chave(s.revisao,a)});
 const c=contexto(s,a,externo,agora);if(!c)return resultado('bloqueada',['Contexto operacional ou auditoria indisponível.']);
 const erros=[];
 if(a.acao==='criar_pendencia'){
  if(a.valor!==null||!texto(a.motivo))erros.push('Pendência precisa de justificativa e não tem valor.');
 }else{
  if(c.criticos.length)erros.push('Pendência crítica de dados bloqueia proposta operacional.');
  if(!c.anuncio.calendarioValidado||c.cal.indeterminado)erros.push('Calendário não confirmado.');
  if(!c.anuncio.capacidadeConfirmada)erros.push('Capacidade não confirmada.');
  erros.push(...validarDecisao({anuncio:c.anuncio,tipo:a.acao,valor:a.valor,motivo:a.motivo,modo:'supervisionado',eventos:c.eventos,agora}));
  if(financeiro.has(a.acao))erros.push(...simulacaoFinanceira(a,c,agora));
  if(a.acao==='reativar'&&c.anuncio.estoque>c.anuncio.estoqueFisico)erros.push('Estoque anunciado supera saldo físico.');
 }
 let exigidos=[...r.papeis],condicionada=false;
 // N4 é somente proteção comprovada. Fora dos limites, N3 pode ser avaliado com humanos,
 // mas não transforma aumento de exposição em proteção automática.
 if(nivel===4&&protecao.has(a.acao)&&c.caso==='risco'&&!c.cal.vigentes.length){
  condicionada=a.acao==='pausar'||a.acao==='prazo'&&Number.isInteger(a.valor)&&a.valor>c.anuncio.prazo&&a.valor<=c.anuncio.prazo+POLITICA_AUTONOMIA.maxPrazoAdicional&&a.valor<=c.anuncio.prazoSeguro||a.acao==='estoque'&&Number.isInteger(a.valor)&&a.valor>=0&&a.valor<c.anuncio.estoque&&a.valor<=c.anuncio.estoqueFisico;
  if(condicionada)exigidos=[];
 }
 if(c.cal.vigentes.length&&protecao.has(a.acao)&&!exigidos.includes('diretor'))exigidos.push('diretor');
 if(erros.length)return resultado('bloqueada',[...new Set(erros)],{nivel});
 const recentes=s.solicitacoes.filter(t=>t.estado==='simulada_sem_execucao'&&alvo(t)===alvo(a));
 if(['preco','promocao'].includes(a.acao)&&recentes.some(t=>['preco','promocao'].includes(t.acao)&&agora-Date.parse(t.encerradaEm)<168*3600000))return resultado('bloqueada',['Intervalo simulado de sete dias entre preço/promoções não cumprido.'],{nivel});
 const dia=diaOperacional(agora),concluidas=s.solicitacoes.filter(t=>t.estado==='simulada_sem_execucao'&&diaOperacional(Date.parse(t.encerradaEm))===dia);
 if(concluidas.some(t=>alvo(t)===alvo(a)&&t.acao===a.acao&&t.valor===a.valor&&(a.acao!=='criar_pendencia'||t.motivo===a.motivo)))return resultado('bloqueada',['Solicitação equivalente já simulada neste alvo hoje.'],{nivel});
 if(condicionada&&(concluidas.filter(t=>t.condicionada&&t.empresa===a.empresa&&t.canal===a.canal).length>=POLITICA_AUTONOMIA.maxProtecoesDiaPorConta||concluidas.filter(t=>t.condicionada).length>=POLITICA_AUTONOMIA.maxProtecoesDiaTotal))return resultado('bloqueada',['Limite diário ilustrativo de proteção atingido.'],{nivel});
 if(a.acao==='criar_pendencia'&&concluidas.filter(t=>t.acao==='criar_pendencia'&&t.empresa===a.empresa&&t.canal===a.canal).length>=POLITICA_AUTONOMIA.maxPendenciasDiaPorConta)return resultado('bloqueada',['Limite diário de pendências atingido.'],{nivel});
 return resultado(exigidos.length?'aguarda_aprovacao':'simulavel',[],{nivel,papeis:exigidos,condicionada,assinatura:chave(c.assinatura,a,exigidos,condicionada)});
}
export function evoluirAutonomia(estado,cmd,externo,agora=Date.now()){
 if(!cmd||!Number.isFinite(agora)||!texto(cmd.motivo))return erro('Informe justificativa entre 10 e 500 caracteres.');
 const s=structuredClone(estado),tipo=cmd.tipo,papel=cmd.papel;
 const campos={conceder:['tipo','papel','motivo','empresa','canal','agente','acao','nivel'],pausar:['tipo','papel','motivo','empresa','canal'],retomar:['tipo','papel','motivo','empresa','canal','confirmado'],cenario:['tipo','papel','motivo','empresa','canal','caso'],solicitar:['tipo','papel','motivo','empresa','canal','agente','acao','valor','id'],aprovar:['tipo','papel','motivo','id'],rejeitar:['tipo','papel','motivo','id'],simular:['tipo','papel','motivo','id']};
 if(!Object.hasOwn(campos,tipo)||Object.keys(cmd).some(k=>!campos[tipo].includes(k)))return erro('Comando desconhecido ou campos não permitidos.');
 if(['conceder','retomar','cenario'].includes(tipo)&&papel!=='diretor')return erro('Somente diretor fictício pode mudar política, cenário ou retomar.');
 if(tipo==='conceder'){
  const r=Object.hasOwn(REGRAS,cmd.acao)&&REGRAS[cmd.acao];
  if(!r||!escopo(cmd.empresa,cmd.canal)||!r.agentes.includes(cmd.agente)||!Number.isInteger(cmd.nivel)||cmd.nivel<0||cmd.nivel>r.max)return erro('Permissão fora da matriz ou escopo.');
  s.permissoes=s.permissoes.filter(p=>!(p.empresa===cmd.empresa&&p.canal===cmd.canal&&p.agente===cmd.agente&&p.acao===cmd.acao));s.permissoes.push({empresa:cmd.empresa,canal:cmd.canal,agente:cmd.agente,acao:cmd.acao,nivel:cmd.nivel});s.revisao++;
 }else if(tipo==='pausar'||tipo==='retomar'){
  if(tipo==='pausar'&&!papeis.includes(papel))return erro('Somente papel humano fictício pode interromper.');
  const global=cmd.empresa===null&&cmd.canal===null;
  if(!global&&!escopo(cmd.empresa,cmd.canal))return erro('Escopo de parada inválido.');
  if(tipo==='retomar'&&cmd.confirmado!==true)return erro('Retomada exige confirmação explícita.');
  if(global)s.pausaGlobal=tipo==='pausar';else{s.pausas=s.pausas.filter(x=>!(x.empresa===cmd.empresa&&x.canal===cmd.canal));if(tipo==='pausar')s.pausas.push({empresa:cmd.empresa,canal:cmd.canal});}s.revisao++;
 }else if(tipo==='cenario'){
  if(!escopo(cmd.empresa,cmd.canal)||!cas.includes(cmd.caso))return erro('Cenário fictício inválido.');
  s.cenarios=s.cenarios.filter(x=>x.empresa!==cmd.empresa||x.canal!==cmd.canal);s.cenarios.push({empresa:cmd.empresa,canal:cmd.canal,caso:cmd.caso});s.revisao++;
 }else if(tipo==='solicitar'){
  if(papel!=='agente'||!uuid(cmd.id)||s.solicitacoes.some(t=>t.id===cmd.id)||!escopo(cmd.empresa,cmd.canal)||!Object.hasOwn(REGRAS,cmd.acao)||!(cmd.valor===null||nums(cmd.valor)))return erro('Solicitação inválida, repetida ou não fictícia.');
  const a={empresa:cmd.empresa,canal:cmd.canal,anuncio:escopo(cmd.empresa,cmd.canal).anuncio,variacao:'',agente:cmd.agente,acao:cmd.acao,valor:cmd.valor,motivo:cmd.motivo.trim()};
  if(['consultar','recomendar','pausar','reativar','criar_pendencia'].includes(a.acao)&&a.valor!==null)return erro('Esta ação não recebe valor.');
  if(s.solicitacoes.some(t=>alvo(t)===alvo(a)&&(['aguarda_aprovacao','pronta_simulacao'].includes(t.estado)&&Date.parse(t.expiraEm)>agora)))return erro('Já existe solicitação aberta neste anúncio/variação.');
  const g=avaliarAutonomia(s,a,externo,agora);if(g.estado==='bloqueada')return erro(...g.erros);
  s.solicitacoes.push({...a,id:cmd.id,estado:g.estado==='aguarda_aprovacao'?'aguarda_aprovacao':'pronta_simulacao',assinatura:g.assinatura??chave(s.revisao,a),papeis:g.papeis??[],condicionada:g.condicionada??false,aprovacoes:[],criadaEm:em(agora),expiraEm:em(agora+POLITICA_AUTONOMIA.validadeMin*60000),executada:false});
 }else{
  const t=s.solicitacoes.find(x=>x.id===cmd.id);if(!t||!['aguarda_aprovacao','pronta_simulacao'].includes(t.estado))return erro('Solicitação inexistente ou encerrada.');
  if(tipo==='rejeitar'){
   if(!papeis.includes(papel))return erro('Rejeição exige papel humano fictício.');
   t.estado='rejeitada';t.encerradaEm=em(agora);
  }else{
   const a=Object.fromEntries(['empresa','canal','anuncio','variacao','agente','acao','valor','motivo'].map(k=>[k,t[k]])),g=avaliarAutonomia(s,a,externo,agora);
   const assinatura=g.assinatura??chave(s.revisao,a);
   if(Date.parse(t.expiraEm)<=agora||g.estado==='bloqueada'||assinatura!==t.assinatura||chave(g.papeis??[])!==chave(t.papeis)){
    t.estado='invalidada';t.encerradaEm=em(agora);t.razao=g.erros?.join('; ')||'Contexto, política, limite ou prazo mudou.';
   }else if(tipo==='aprovar'){
    if(!t.papeis.includes(papel)||t.aprovacoes.some(x=>x.papel===papel)||t.estado!=='aguarda_aprovacao')return erro('Papel não exigido, já aprovou ou solicitação não aguarda aprovação.');
    t.aprovacoes.push({papel,ator:ator(papel),em:em(agora),motivo:cmd.motivo.trim()});
    if(t.papeis.every(p=>t.aprovacoes.some(x=>x.papel===p)))t.estado='pronta_simulacao';
   }else if(tipo==='simular'){
    if(papel!=='agente'||t.estado!=='pronta_simulacao'||!t.papeis.every(p=>t.aprovacoes.some(x=>x.papel===p)))return erro('Aprovações independentes ainda não concluídas.');
    t.estado='simulada_sem_execucao';t.encerradaEm=em(agora);t.executada=false;
    const c=contexto(s,a,externo,agora);
    if(c&&['pausar','reativar','estoque','prazo'].includes(t.acao)){
     const ml=t.canal!=='SHOPEE-DEMO',an=c.anuncio;
     // Valores abaixo são premissas explícitas de homologação, não informações do ERP/marketplace.
     t.evidenciaConector={origem:'fixture_homologacao_v1',plataforma:ml?'mercado_livre':'shopee',situacao:an.situacao,estoque:an.estoque,prazo:an.prazo,variacao:'',temVariacoes:false,capacidadeConfirmada:an.capacidadeConfirmada,calendarioConfirmado:an.calendarioValidado,ferias:c.cal.vigentes.length>0,substatus:an.situacao==='pausado'?'pausa_manual':'nenhum',saldoLiquido:Math.max(0,an.estoqueFisico-1),reservaPromocao:0,prazoSeguro:2,logistica:'propria',modeloEstoque:ml?'legado_item':'seller_simples',prazoCategoriaConfirmado:true,minPrazoCategoria:ml?0:3,maxPrazoCategoria:ml?45:15,preVenda:!ml};
    }
   }
  }
 }
 if(s.revisao!==estado.revisao)for(const t of s.solicitacoes.filter(x=>['aguarda_aprovacao','pronta_simulacao'].includes(x.estado))){t.estado='invalidada';t.encerradaEm=em(agora);t.razao='Política, cenário ou parada alterada; nova solicitação necessária.';}
 registrar(s,tipo,papel,cmd.motivo.trim(),agora,{id:cmd.id??null,empresa:cmd.empresa??null,canal:cmd.canal??null,acao:cmd.acao??null,nivel:cmd.nivel??null});s.versao++;return {ok:true,estado:s,executavel:false};
}

// Revalidação de política/contexto no momento do transporte fictício. Exclui somente a própria simulação concluída.
export function revalidarConector(s,t,externo,agora=Date.now()){
 if(!t?.evidenciaConector||!Number.isFinite(Date.parse(t.expiraEm))||Date.parse(t.expiraEm)<=agora)return false;
 const a=Object.fromEntries(['empresa','canal','anuncio','variacao','agente','acao','valor','motivo'].map(k=>[k,t[k]]));
 const g=avaliarAutonomia({...s,solicitacoes:s.solicitacoes.filter(x=>x.id!==t.id)},a,externo,agora);
 return g.estado!=='bloqueada'&&g.assinatura===t.assinatura&&chave(g.papeis??[])===chave(t.papeis);
}
