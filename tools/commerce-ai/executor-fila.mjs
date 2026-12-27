// Executor durável de homologação: SQLite local e emulador, nenhuma rede/API real.
// Uma tentativa é registrada antes de tocar o emulador; recuperação nunca reenvia.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {catalogoBancada,validarIntencao} from './operacoes-bancada.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const key=x=>JSON.stringify([x.empresa,x.canal,x.plataforma,x.vendedor,x.anuncio,x.variacao]);
const identidade=x=>Object.fromEntries(['empresa','canal','plataforma','vendedor','anuncio','variacao'].map(k=>[k,x[k]]));
const erro=motivo=>({ok:false,motivo,executavel:false});
const campos=['situacao','motivoPausa','estoque','prazo'];
const igual=(a,b)=>a&&b&&campos.every(k=>a[k]===b[k]);
const idOK=x=>typeof x==='string'&&/^DEMO-[A-Z0-9-]{1,65}$/.test(x);
const decode=x=>x?JSON.parse(x.dado):null;
export function abrirExecutor(caminho=':memory:',{relogio=Date.now}={}){
 const db=new DatabaseSync(caminho);
 db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS executor_flag(id INTEGER PRIMARY KEY CHECK(id=1),parada INTEGER NOT NULL CHECK(parada IN(0,1)));
 INSERT OR IGNORE INTO executor_flag VALUES(1,0);
 CREATE TABLE IF NOT EXISTS executor_remoto(alvo TEXT PRIMARY KEY,dado TEXT NOT NULL CHECK(json_valid(dado)));
 CREATE TABLE IF NOT EXISTS executor_fila(id TEXT PRIMARY KEY,alvo TEXT NOT NULL,estado TEXT NOT NULL,dado TEXT NOT NULL CHECK(json_valid(dado)));
 CREATE UNIQUE INDEX IF NOT EXISTS executor_um_pendente ON executor_fila(alvo) WHERE estado IN ('rascunho','aprovado','em_envio','incerto','divergente');
 CREATE TABLE IF NOT EXISTS executor_evento(seq INTEGER PRIMARY KEY,id TEXT NOT NULL,tipo TEXT NOT NULL,dado TEXT NOT NULL CHECK(json_valid(dado)));
 CREATE TRIGGER IF NOT EXISTS executor_evento_sem_update BEFORE UPDATE ON executor_evento BEGIN SELECT RAISE(ABORT,'audit append only'); END;
 CREATE TRIGGER IF NOT EXISTS executor_evento_sem_delete BEFORE DELETE ON executor_evento BEGIN SELECT RAISE(ABORT,'audit append only'); END;`);
 const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}};
 tx(()=>{for(const r of catalogoBancada())db.prepare('INSERT OR IGNORE INTO executor_remoto VALUES(?,?)').run(key(r),JSON.stringify(r));});
 const parada=()=>db.prepare('SELECT parada FROM executor_flag WHERE id=1').get().parada===1;
 const buscar=id=>decode(db.prepare('SELECT dado FROM executor_fila WHERE id=?').get(id));
 const remoto=a=>decode(db.prepare('SELECT dado FROM executor_remoto WHERE alvo=?').get(key(a)));
 const salvar=o=>db.prepare('UPDATE executor_fila SET estado=?,dado=? WHERE id=?').run(o.estado,JSON.stringify(o),o.id);
 const evento=(o,t)=>db.prepare('INSERT INTO executor_evento(id,tipo,dado) VALUES(?,?,?)').run(o.id,t,JSON.stringify({estado:o.estado,em:relogio(),versao:o.versao,tentativas:o.tentativas,executavel:false}));
 const resposta=o=>({ok:true,operacao:structuredClone(o),executavel:false});
 const mudar=(o,estado,t)=>{o.estado=estado;o.versao++;salvar(o);evento(o,t);return resposta(o);};
 function criar({id,alvo,acao,valor,motivo}={}){
  return tx(()=>{
   if(parada()||!idOK(id)||!alvo||typeof motivo!=='string'||motivo.trim().length<10||motivo.length>300)return erro('comando_invalido_ou_parada');
   const r=remoto(alvo);if(!r||key(r)!==key(alvo))return erro('alvo_ficticio_invalido');
   const entrada={alvo:identidade(r),acao,valor,motivo:motivo.trim()},impressao=hash(entrada),anterior=buscar(id);
   if(anterior)return anterior.impressao===impressao?{...resposta(anterior),repetida:true}:erro('id_reutilizado_com_outro_conteudo');
   if(db.prepare("SELECT id FROM executor_fila WHERE alvo=? AND estado IN ('rascunho','aprovado','em_envio','incerto','divergente')").get(key(r)))return erro('alvo_com_pendencia');
   const p=validarIntencao(r,acao,valor);if(!p.ok)return p;
   const o={id,...entrada,impressao,antes:p.antes,esperado:p.esperado,estado:'rascunho',versao:1,criadoEm:relogio(),solicitante:'DEMO-OPERADOR',tentativas:0,executavel:false};
   db.prepare('INSERT INTO executor_fila VALUES(?,?,?,?)').run(id,key(r),o.estado,JSON.stringify(o));evento(o,'criado');return resposta(o);
  });
 }
 function aprovar(id,versao){
  return tx(()=>{const o=buscar(id);
   if(parada()||!o||o.estado!=='rascunho'||o.versao!==versao||relogio()-o.criadoEm>300000||relogio()<o.criadoEm)return erro('rascunho_invalido_ou_expirado');
   const r=remoto(o.alvo);if(!r||!igual(r.estado,o.antes)||r.estado.versao!==o.antes.versao||!validarIntencao(r,o.acao,o.valor).ok)return mudar(o,'obsoleto','aprovacao_bloqueada');
   o.aprovacao={ator:'DEMO-APROVADOR',hash:o.impressao,em:relogio(),expira:relogio()+300000};
   return mudar(o,'aprovado','aprovacao_ficticia');
  });
 }
 function reservar(id,versao){
  return tx(()=>{const o=buscar(id);
   if(parada()||!o||o.estado!=='aprovado'||o.versao!==versao||o.tentativas!==0||o.aprovacao?.hash!==o.impressao||relogio()>=o.aprovacao.expira||relogio()<o.aprovacao.em)return erro('envio_nao_autorizado');
   const r=remoto(o.alvo);if(!r||!igual(r.estado,o.antes)||r.estado.versao!==o.antes.versao||!validarIntencao(r,o.acao,o.valor).ok)return mudar(o,'obsoleto','preleitura_bloqueada');
   o.tentativas=1;o.reserva=randomUUID();return mudar(o,'em_envio','tentativa_reservada');
  });
 }
 function reconciliar(id){
  return tx(()=>{const o=buscar(id);if(!o||!['em_envio','incerto','divergente'].includes(o.estado)||o.tentativas!==1)return erro('nao_reconciliavel');
   const r=remoto(o.alvo);o.observado=r?.estado??null;
   const estado=!r||r.estado.versao<=o.antes.versao?'incerto':igual(r.estado,o.esperado)?'confirmado_ficticio':'divergente';
   return mudar(o,estado,'releitura_sem_reenvio');
  });
 }
 function executar(id,versao,cenario='normal'){
  if(!['normal','rejeitado','crash_antes','crash_depois','efeito_colateral'].includes(cenario))return erro('cenario_invalido');
  const q=reservar(id,versao);if(!q.ok||q.operacao.estado!=='em_envio')return q;
  if(cenario==='crash_antes')return q;
  // Emulador externo à transação de reserva. Uma falha após aplicação pode deixar
  // a fila em em_envio; o worker reiniciado só pode reconciliar.
  const aplicado=tx(()=>{
   const o=buscar(id);if(parada()||o?.estado!=='em_envio'||o.reserva!==q.operacao.reserva)return erro('bloqueado_apos_reserva');
   if(cenario==='rejeitado')return mudar(o,'rejeitado','rejeicao_ficticia');
   const r=remoto(o.alvo);if(!r||r.estado.versao!==o.antes.versao||!igual(r.estado,o.antes))return mudar(o,'incerto','mudanca_apos_reserva');
   // Emulador aplica a operação, não copia esperado.
   if(o.acao==='pausar'){r.estado.situacao='pausado';r.estado.motivoPausa='manual';}
   else if(o.acao==='reativar'){r.estado.situacao='ativo';r.estado.motivoPausa='nenhum';}
   else if(o.acao==='estoque')r.estado.estoque=o.valor;
   else if(o.acao==='prazo')r.estado.prazo=o.valor;
   if(cenario==='efeito_colateral')r.estado[o.acao==='estoque'?'prazo':'estoque']++;
   r.estado.versao++;db.prepare('UPDATE executor_remoto SET dado=? WHERE alvo=?').run(JSON.stringify(r),key(r));return resposta(o);
  });
  if(!aplicado.ok||aplicado.operacao.estado!=='em_envio'||cenario==='crash_depois')return aplicado;
  return reconciliar(id);
 }
 function descartar(id,versao){return tx(()=>{const o=buscar(id);if(!o||o.versao!==versao||!['rascunho','aprovado'].includes(o.estado))return erro('descarte_nao_permitido');return mudar(o,'descartado','descarte');});}
 function parar(){return tx(()=>{db.prepare('UPDATE executor_flag SET parada=1 WHERE id=1').run();for(const x of db.prepare("SELECT dado FROM executor_fila WHERE estado IN ('rascunho','aprovado')").all())mudar(decode(x),'descartado','parada');return {ok:true,executavel:false};});}
 const listar=()=>db.prepare('SELECT dado FROM executor_fila ORDER BY rowid').all().map(decode);
 const catalogo=()=>db.prepare('SELECT dado FROM executor_remoto ORDER BY alvo').all().map(decode);
 return Object.freeze({criar,aprovar,executar,reconciliar,descartar,parar,listar,catalogo,parada,historico:()=>db.prepare('SELECT seq,id,tipo,dado FROM executor_evento ORDER BY seq').all().map(x=>({...x,dado:JSON.parse(x.dado)})),fechar:()=>db.close()});
}
