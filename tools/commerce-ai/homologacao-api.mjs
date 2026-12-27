// Matriz de prontidão por operação. Não importa fetch, tokens nem SDK.
export const OPERACOES_TESTE=Object.freeze(['pausar','reativar','estoque','prazo']);
export const ESCOPO_TESTE=Object.freeze([{canal:1,empresa:1,plataforma:'mercado_livre'},{canal:2,empresa:2,plataforma:'mercado_livre'},{canal:3,empresa:2,plataforma:'shopee'}].map(Object.freeze));
export const PRODUCAO='qijeqdfhwwruhoruvvgb';
export const EXTERNO_HABILITADO=false;
const erro=motivo=>({ok:false,motivo,executavel:false});
const num=x=>typeof x==='string'&&/^[0-9]{1,20}$/.test(x);
// Um manifesto é apenas uma avaliação de prontidão, nunca uma autorização de rede.
export function validarIsolamento(m){
 if(!m||m.modo!=='homologacao'||typeof m.projeto!=='string'||!(/^[a-z0-9]{20}$/.test(m.projeto))||m.projeto===PRODUCAO)return erro('projeto_isolado_nao_confirmado');
 if(m.semDadosReais!==true||m.semCredenciaisReais!==true||m.semAgendamentos!==true||m.semFuncoesCopiadas!==true||m.producaoDenylistConfirmada!==true)return erro('isolamento_nao_comprovado');
 if(!Array.isArray(m.contas)||m.contas.length!==3||!ESCOPO_TESTE.every(c=>m.contas.some(a=>a.canal===c.canal&&a.empresa===c.empresa&&a.plataforma===c.plataforma)))return erro('escopo_incompleto');
 const ids=new Set();
 for(const c of m.contas){
  if(!num(c.vendedor)||c.tipo!==(c.plataforma==='mercado_livre'?'usuario_teste_ml':'loja_sandbox_shopee')||c.verificadoEmPortal!==true||c.appTeste!==true||!num(c.appId))return erro('identidade_de_teste_nao_comprovada');
  const k=c.plataforma+':'+c.vendedor;if(ids.has(k))return erro('contas_de_teste_duplicadas');ids.add(k);
  if(c.plataforma==='shopee'&&c.host!=='sandbox_confirmado_no_portal')return erro('sandbox_shopee_nao_confirmado');
 }
 return {ok:true,estado:'manifesto_declarado_requer_verificacao_independente',executavel:false};
}
// Normalização de resultados sem logar URL, corpo bruto, tokens ou mensagens arbitrárias.
export function classificarResposta({plataforma,status,corpo,erroRede=false,releitura=null,esperado=null,vendedor=null,anuncio=null,variacao='',substatusConfirmado=false}={}){
 if(!['mercado_livre','shopee'].includes(plataforma))return 'plataforma_invalida';
 if(erroRede||status===null||status===undefined)return 'incerto_transporte';
 if(status===401)return 'autenticacao_nao_confirmada';
 if(status===403)return 'permissao_ou_regra_negada';
 if(status===429)return 'limite_de_requisicoes';
 if(status>=500)return 'incerto_transporte';
 if(!Number.isInteger(status)||status<200||status>=300)return 'requisicao_rejeitada';
 if(!corpo||typeof corpo!=='object')return 'resposta_incompleta';
 // O HTTP 200 da Shopee pode trazer erro de negócio ou lista de falhas.
 if(plataforma==='shopee'){
  if(typeof corpo.error!=='string')return 'resposta_incompleta';
  if(corpo.error!=='')return 'erro_funcional_shopee';
  // Contrato de escrita oficial ainda não validado; nunca afirmar sucesso por envelope.
  return 'contrato_shopee_pendente';
 }
 if(corpo.error||!releitura||!esperado||!vendedor||!anuncio||substatusConfirmado!==true)return 'aguarda_releitura';
 if(String(releitura.seller_id)!==vendedor||releitura.id!==anuncio||variacao!=='')return 'identidade_divergente';
 const keys=['status','available_quantity','manufacturing_days'];
 if(!keys.every(k=>Object.hasOwn(esperado,k)&&Object.hasOwn(releitura,k)))return 'releitura_incompleta';
 if(!keys.every(k=>Object.is(esperado[k],releitura[k])))return 'divergencia';
 return 'confirmado_somente_fixture';
}
// As evidências locais não promovem a permissão real mesmo quando todos os testes passam.
export function matrizPermissoes(registros,simulacoes={}){
 const rows=Array.isArray(registros)?registros:[];
 return ESCOPO_TESTE.flatMap(c=>OPERACOES_TESTE.map(acao=>{
  const found=rows.filter(x=>x.canal===c.canal&&x.empresa===c.empresa&&x.plataforma===c.plataforma);
  const r=found.length===1?found[0]:null;
  let estado='cadastro_nao_confirmado';
  if(r&&r.canalAtivo===true&&r.integracaoAtiva===true&&r.tokenVigente===true&&r.identidadeIgual===true){
   estado=c.plataforma==='shopee'?'grant_endpoint_pendente':r.publicacaoEscrita===true?'grant_cadastrado_requer_teste':r.publicacaoLeitura===true?'publicacao_somente_leitura':'grant_especifico_pendente';
  }
  return {...c,acao,estado,simulacao:simulacoes[c.canal+':'+acao]===true?'aprovada_local':'nao_testada',permissaoRemotaComprovada:false,executavel:false};
 }));
}
// Snapshot exclusivamente fictício, para a UI de treinamento.
export const METADADOS_DEMO=Object.freeze(ESCOPO_TESTE.map(c=>Object.freeze({...c,canalAtivo:true,integracaoAtiva:true,tokenVigente:true,identidadeIgual:true,publicacaoLeitura:c.plataforma==='mercado_livre'?true:null,publicacaoEscrita:c.plataforma==='mercado_livre'?false:null})));
