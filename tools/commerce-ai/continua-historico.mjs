// Banco local independente. Payloads cifrados com AES-256-GCM; metadados de agendamento não são dados de negócio.
import {DatabaseSync} from 'node:sqlite';
import {createCipheriv,createDecipheriv,createHmac,randomBytes} from 'node:crypto';
export const RETENCAO_DIAS=90;
const dia=86400000;
const estados=new Set(['observada','bloqueada','falha']);
const slotValido=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T12:00:00Z'))&&new Date(x+'T12:00:00Z').toISOString().slice(0,10)===x;
const curta=(x,max)=>typeof x==='string'?x.slice(0,max):'';
export function abrirHistoricoContinuo(caminho,chave){
  if(!Buffer.isBuffer(chave)||chave.length!==32)throw Error('Chave de histórico deve ter 32 bytes.');
  const db=new DatabaseSync(caminho);
  db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY,v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS rodadas (slot TEXT PRIMARY KEY,iniciada INTEGER NOT NULL,estado TEXT NOT NULL CHECK(estado IN ('iniciada','observada','bloqueada','falha')),finalizada INTEGER,dado TEXT);
    CREATE TABLE IF NOT EXISTS pareceres (slot TEXT NOT NULL,achado TEXT NOT NULL,em INTEGER NOT NULL,dado TEXT NOT NULL,PRIMARY KEY(slot,achado),FOREIGN KEY(slot) REFERENCES rodadas(slot) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS parecer_sem_edicao BEFORE UPDATE ON pareceres BEGIN SELECT RAISE(ABORT,'Parecer somente append'); END;
    CREATE TRIGGER IF NOT EXISTS rodada_sem_edicao BEFORE UPDATE ON rodadas WHEN OLD.estado!='iniciada' BEGIN SELECT RAISE(ABORT,'Rodada encerrada'); END;`);
  const hmac=(tipo,x)=>createHmac('sha256',chave).update(tipo+'\0'+x).digest('hex');
  function caixa(tipo,id,valor){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',chave,iv);c.setAAD(Buffer.from(tipo+':'+id));const body=Buffer.concat([c.update(JSON.stringify(valor),'utf8'),c.final()]);return JSON.stringify({v:1,iv:iv.toString('base64'),tag:c.getAuthTag().toString('base64'),body:body.toString('base64')});}
  function abrir(tipo,id,valor){try{const x=JSON.parse(valor);if(x.v!==1)throw Error();const d=createDecipheriv('aes-256-gcm',chave,Buffer.from(x.iv,'base64'));d.setAAD(Buffer.from(tipo+':'+id));d.setAuthTag(Buffer.from(x.tag,'base64'));return JSON.parse(Buffer.concat([d.update(Buffer.from(x.body,'base64')),d.final()]).toString('utf8'));}catch{throw Error('Histórico inacessível: chave incorreta ou integridade comprometida.');}}
  try{
    db.prepare('INSERT OR IGNORE INTO meta(k,v) VALUES(?,?)').run('verificador',caixa('meta','verificador','nox-historico-v1'));
    if(abrir('meta','verificador',db.prepare("SELECT v FROM meta WHERE k='verificador'").get().v)!=='nox-historico-v1')throw Error('Histórico inválido.');
  }catch(e){db.close();throw e;}
  function vincular(identidade){
    const valor=hmac('escopo',JSON.stringify([identidade.sub,identidade.escopo.map(e=>[e.canal,e.empresa,e.plataforma]).sort((a,b)=>a[0].localeCompare(b[0]))]));
    db.prepare('INSERT OR IGNORE INTO meta(k,v) VALUES(?,?)').run('escopo',valor);
    if(db.prepare("SELECT v FROM meta WHERE k='escopo'").get().v!==valor)throw Error('Identidade ou escopo diferente do histórico. Use ambiente separado.');
  }
  function reservar(slot,agora){
    if(!slotValido(slot)||!Number.isFinite(agora))throw Error('Rodada inválida.');
    db.exec('BEGIN IMMEDIATE');
    try{const ativa=db.prepare("SELECT 1 FROM rodadas WHERE estado='iniciada' AND iniciada>=? LIMIT 1").get(agora-180000);const ok=!ativa&&db.prepare("INSERT OR IGNORE INTO rodadas(slot,iniciada,estado) VALUES(?,?,'iniciada')").run(slot,agora).changes===1;db.exec('COMMIT');return ok;}catch(e){db.exec('ROLLBACK');throw e;}
  }
  function finalizar(slot,estado,valor,agora){
    if(!slotValido(slot)||!estados.has(estado)||!Number.isFinite(agora))throw Error('Finalização inválida.');
    if(db.prepare("UPDATE rodadas SET estado=?,finalizada=?,dado=? WHERE slot=? AND estado='iniciada'").run(estado,agora,caixa('rodada',slot,valor),slot).changes!==1)throw Error('Rodada inexistente ou já encerrada.');
  }
  function lerRodada(slot){const r=db.prepare('SELECT * FROM rodadas WHERE slot=?').get(slot);return r?{slot:r.slot,estado:r.estado,iniciada:r.iniciada,finalizada:r.finalizada,relatorio:r.dado?abrir('rodada',r.slot,r.dado):null}:null;}
  function listar(){return db.prepare('SELECT slot FROM rodadas ORDER BY slot DESC').all().map(r=>lerRodada(r.slot));}
  function pareceres(){return db.prepare('SELECT * FROM pareceres ORDER BY em DESC').all().map(r=>({slot:r.slot,achado:r.achado,em:r.em,...abrir('parecer',r.slot+':'+r.achado,r.dado)}));}
  function avaliar(slot,entrada,agora=Date.now()){
    if(!slotValido(slot)||!Number.isFinite(agora)||!entrada||Object.keys(entrada).some(k=>!['achado','resultado','referencia','justificativa'].includes(k))||!['procedente','improcedente','inconclusiva'].includes(entrada.resultado)||typeof entrada.justificativa!=='string'||entrada.justificativa.trim().length<10||entrada.justificativa.length>500||typeof entrada.referencia!=='string'||entrada.referencia.trim().length<5||entrada.referencia.length>200)return {ok:false,erro:'Parecer inválido.'};
    const r=lerRodada(slot),a=r?.relatorio?.achados?.find(x=>x.id===entrada.achado);
    if(r?.estado!=='observada'||!a||agora<r.finalizada||agora-r.finalizada>RETENCAO_DIAS*dia)return {ok:false,erro:'Achado não disponível para revisão.'};
    const v={resultado:entrada.resultado,referencia:entrada.referencia.trim(),justificativa:entrada.justificativa.trim(),tipo:a.tipo,canal:a.canal,empresaId:a.empresaId,origem:'parecer_local_manual_nao_autenticado',executavel:false};
    try{const ok=db.prepare('INSERT OR IGNORE INTO pareceres(slot,achado,em,dado) VALUES(?,?,?,?)').run(slot,a.id,agora,caixa('parecer',slot+':'+a.id,v)).changes===1;return ok?{ok:true}:{ok:false,erro:'Achado já revisado.'};}catch{ return {ok:false,erro:'Parecer não registrado; verifique o histórico.'};}
  }
  function limpar(agora=Date.now()){if(!Number.isFinite(agora))throw Error('Data inválida.');return db.prepare('DELETE FROM rodadas WHERE iniciada<?').run(agora-RETENCAO_DIAS*dia).changes;}
  function resumir(r){
    if(r?.origem!=='rest_autenticada'||r.executavel!==false||r.estado!=='observado_com_restricoes')throw Error('Relatório não elegível para histórico contínuo.');
    // Seleção de até 300 achados por rodada, sem dados brutos e sem identidade remota em claro.
    // Cotas por tipo preservam oportunidade de revisar comercial e auditoria.
    const candidatas=r.candidatas??[],tipos=['auditoria','comercial'],selecionadas=[];
    for(const tipo of tipos)selecionadas.push(...candidatas.filter(a=>a.tipo===tipo).slice(0,150));
    const achados=selecionadas.map(a=>({id:hmac('achado',a.chave),tipo:a.tipo,prioridade:a.prioridade,canal:a.canal??null,empresaId:a.empresaId??null,titulo:curta(a.titulo,200),evidencia:curta(a.evidencia,500),area:curta(a.area,80)}));
    return {versao:r.versao,em:r.em,indicadores:{linhas:r.indicadores.linhas,pendencias:r.indicadores.pendencias,inconclusivas:r.indicadores.inconclusivas,sinaisComerciais:r.indicadores.sinaisComerciais,precosLiberados:0},fontes:r.fontes.map(f=>({fonte:curta(f.fonte,120),situacao:f.situacao,linhas:f.linhas??null})),contas:r.contas.map(c=>({id:c.id,empresaId:c.empresaId,plataforma:c.plataforma,linhas:c.linhas})),bloqueios:r.bloqueios.map(b=>curta(b,350)),chamadasGET:r.chamadasGET,achados,totalAchados:candidatas.length,amostraLimitada:achados.length<candidatas.length,executavel:false};
  }
  return {vincular,reservar,finalizar,lerRodada,listar,pareceres,avaliar,limpar,resumir,fechar:()=>db.close()};
}
