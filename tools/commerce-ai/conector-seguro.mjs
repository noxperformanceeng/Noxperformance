// Máquina de estados de execução exclusivamente fictícia. Não importa HTTP, SDK, tokens ou fetch.
import {ESCOPO_DEMO,revalidarConector} from './autonomia.mjs';
import {ACOES_CONECTOR,planejarDemo,conferirReleitura} from './contratos-operacionais.mjs';
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const erro=(...erros)=>({ok:false,erros,executada:false});
const em=t=>new Date(t).toISOString();
const mesma=(a,b)=>a.empresa===b.empresa&&a.canal===b.canal&&a.anuncio===b.anuncio&&a.variacao===b.variacao;
export const estadoConector=()=>({versao:0,registros:[],historico:[]});
const testes=['confirmar','rejeitar','timeout','divergir','ack_sem_releitura','alvo_trocado','efeito_colateral'];
const releituras=['confirmar','divergir','indisponivel','alvo_trocado','efeito_colateral'];
function observar(r,cenario,agora){
 if(['timeout','ack_sem_releitura','indisponivel'].includes(cenario))return null;
 const estado={...r.esperado};
 if(cenario==='divergir')estado[r.acao==='estoque'?'estoque':r.acao==='prazo'?'prazo':'situacao']=r.acao==='estoque'?r.antes.estoque:r.acao==='prazo'?r.antes.prazo:r.antes.situacao;
 if(cenario==='efeito_colateral'){const campo=r.acao==='estoque'?'situacao':'estoque';estado[campo]=campo==='situacao'?(estado.situacao==='ativo'?'pausado':'ativo'):estado.estoque+1;}
 return {empresa:cenario==='alvo_trocado'?'EMP-DEMO-OUTRA':r.empresa,canal:r.canal,anuncio:r.anuncio,variacao:r.variacao,estado,observadoEm:em(agora)};
}
export function evoluirConector(estado,cmd,autonomia,agora=Date.now(),externo=null){
 if(!cmd||!uuid(cmd.id)||!uuid(cmd.solicitacao)||!Number.isFinite(agora)||Object.keys(cmd).some(k=>!['id','tipo','solicitacao','cenario'].includes(k))||!['testar','reconciliar'].includes(cmd.tipo))return erro('Comando inválido; somente cenários fictícios são permitidos.');
 const s=structuredClone(estado),t=autonomia.solicitacoes.find(x=>x.id===cmd.solicitacao);
 if(!t||!ESCOPO_DEMO.some(e=>mesma({...e,variacao:''},t))||t.executada!==false||t.estado!=='simulada_sem_execucao')return erro('Solicitação fictícia aprovada e simulada não encontrada.');
 let r=s.registros.find(x=>x.solicitacao===t.id);
 if(cmd.tipo==='testar'){
  if(!testes.includes(cmd.cenario))return erro('Cenário fictício inválido.');
  if(r)return erro('Solicitação já processada; não reenviar.');
  if(!Number.isFinite(Date.parse(t.expiraEm))||Date.parse(t.expiraEm)<=agora||autonomia.pausaGlobal||autonomia.pausas.some(p=>p.empresa===t.empresa&&p.canal===t.canal)||!t.papeis.every(p=>t.aprovacoes.some(a=>a.papel===p)))return erro('Aprovação expirada ou parada de emergência ativa.');
  const pos=autonomia.historico.findLastIndex(h=>h.tipo==='simular'&&h.id===t.id);
  if(pos<0||autonomia.historico.slice(pos+1).some(h=>['conceder','pausar','retomar','cenario'].includes(h.tipo))||!revalidarConector(autonomia,t,externo,agora))return erro('Política, evidência ou contexto mudou; nova solicitação necessária.');
  if(s.registros.some(x=>mesma(x,t)&&['incerto','divergente'].includes(x.estado)))return erro('Alvo com resultado incerto ou divergente; reconciliar antes de nova tentativa.');
  if(!ACOES_CONECTOR.includes(t.acao))return erro('Contrato de operação ainda não homologado para teste de transporte.');
  const p=planejarDemo(t);if(!p.ok)return p;
  r={solicitacao:t.id,empresa:t.empresa,canal:t.canal,anuncio:t.anuncio,variacao:t.variacao,plataforma:p.plataforma,acao:t.acao,antes:p.antes,esperado:p.esperado,observado:null,estado:'incerto',tentativas:1,executada:false,contratoOficial:p.contratoOficial,criadoEm:em(agora),versaoConector:2};
  if(cmd.cenario==='rejeitar')r.estado='rejeitado_ficticio';
  else{
   const v=conferirReleitura(r,r.esperado,observar(r,cmd.cenario,agora),agora,r.criadoEm);
   r.estado=v.estado==='confirmado'?'confirmado_ficticio':v.estado;r.observado=v.observado;
  }
  s.registros.push(r);
 }else{
  if(!r||r.versaoConector!==2||!['incerto','divergente'].includes(r.estado)||!releituras.includes(cmd.cenario))return erro('Somente resultado v2 incerto/divergente admite reconciliação fictícia; registros anteriores requerem revisão manual.');
  const v=conferirReleitura(r,r.esperado,observar(r,cmd.cenario,agora),agora,r.criadoEm);
  r.observado=v.observado;r.estado=v.estado==='confirmado'?'confirmado_por_releitura_ficticia':v.estado;r.reconciliadoEm=em(agora);
 }
 s.historico.push({id:cmd.id,solicitacao:t.id,tipo:cmd.tipo,cenario:cmd.cenario,estado:r.estado,em:em(agora),executada:false});s.versao++;
 return {ok:true,estado:s,registro:r,executada:false};
}
