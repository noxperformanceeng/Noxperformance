// Máquina de estados de execução exclusivamente fictícia. Não importa HTTP, SDK, tokens ou fetch.
import {ESCOPO_DEMO} from './autonomia.mjs';
import {previa} from './central-marketplaces.mjs';
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const erro=(...erros)=>({ok:false,erros,executada:false});
const em=t=>new Date(t).toISOString();
const mesma=(a,b)=>a.empresa===b.empresa&&a.canal===b.canal&&a.anuncio===b.anuncio&&a.variacao===b.variacao;
const iguais=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export const estadoConector=()=>({versao:0,registros:[],historico:[]});
export function evoluirConector(estado,cmd,autonomia,agora=Date.now()){
 if(!cmd||!uuid(cmd.id)||!uuid(cmd.solicitacao)||!Number.isFinite(agora)||Object.keys(cmd).some(k=>!['id','tipo','solicitacao','cenario'].includes(k))||!['testar','reconciliar'].includes(cmd.tipo))return erro('Comando inválido; somente cenários fictícios são permitidos.');
 const s=structuredClone(estado),t=autonomia.solicitacoes.find(x=>x.id===cmd.solicitacao);
 if(!t||!ESCOPO_DEMO.some(e=>mesma({...e,variacao:''},t))||t.executada!==false||t.estado!=='simulada_sem_execucao')return erro('Solicitação fictícia aprovada e simulada não encontrada.');
 let r=s.registros.find(x=>x.solicitacao===t.id);
 if(cmd.tipo==='testar'){
  if(!['confirmar','rejeitar','timeout','divergir'].includes(cmd.cenario))return erro('Cenário fictício inválido.');
  if(r)return erro('Solicitação já processada; não reenviar.');
  if(autonomia.pausaGlobal||autonomia.pausas.some(p=>p.empresa===t.empresa&&p.canal===t.canal)||Date.parse(t.expiraEm)<=agora||!t.papeis.every(p=>t.aprovacoes.some(a=>a.papel===p)))return erro('Aprovação expirada ou parada de emergência ativa.');
  const pos=autonomia.historico.findLastIndex(h=>h.tipo==='simular'&&h.id===t.id);
  if(pos<0||autonomia.historico.slice(pos+1).some(h=>['conceder','pausar','retomar','cenario'].includes(h.tipo)))return erro('Política ou contexto mudou; nova solicitação necessária.');
  if(s.registros.some(x=>mesma(x,t)&&['incerto','divergente'].includes(x.estado)))return erro('Alvo com resultado incerto ou divergente; reconciliar antes de nova tentativa.');
  // Confirma somente intenção de status; demais contratos continuam bloqueados nesta fase.
  if(!['pausar','reativar'].includes(t.acao))return erro('Contrato de operação ainda não homologado para teste de transporte.');
  const p=previa(t);if(!p)return erro('Intenção inválida.');
  const desejado=p.alteracao.situacao;
  const plataforma=t.canal==='SHOPEE-DEMO'?'shopee':'mercado_livre';
  const esperado=plataforma==='mercado_livre'?(desejado==='pausado'?'paused':'active'):(desejado==='pausado'?'UNLIST':'NORMAL');
  // Os estados Shopee são modelos fictícios: não há contrato HTTP confirmado.
  const resultado={confirmar:'confirmado_ficticio',rejeitar:'rejeitado_ficticio',timeout:'incerto',divergir:'divergente'}[cmd.cenario];
  r={solicitacao:t.id,empresa:t.empresa,canal:t.canal,anuncio:t.anuncio,variacao:t.variacao,plataforma,acao:t.acao,esperado,observado:cmd.cenario==='confirmar'?esperado:cmd.cenario==='divergir'?'DIFERENTE':null,estado:resultado,tentativas:1,executada:false,contratoOficial:plataforma==='mercado_livre'?'status_documentado_sem_homologacao_conta':'pendente',criadoEm:em(agora)};
  s.registros.push(r);
 }else{
  if(!r||!['incerto','divergente'].includes(r.estado)||!['confirmar','divergir','indisponivel'].includes(cmd.cenario))return erro('Somente resultado incerto/divergente admite reconciliação fictícia.');
  const observado=cmd.cenario==='confirmar'?r.esperado:cmd.cenario==='divergir'?'DIFERENTE':null;
  // Simula GET posterior: nunca repete a mutação em caso de timeout.
  r.observado=observado;r.estado=observado===null?'incerto':iguais(observado,r.esperado)?'confirmado_por_releitura_ficticia':'divergente';r.reconciliadoEm=em(agora);
 }
 s.historico.push({id:cmd.id,solicitacao:t.id,tipo:cmd.tipo,cenario:cmd.cenario,estado:r.estado,em:em(agora),executada:false});s.versao++;
 return {ok:true,estado:s,registro:r,executada:false};
}
