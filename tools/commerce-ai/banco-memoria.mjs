import {estadoKits,evoluirKits} from './kits-fluxo.mjs';
import {estadoConector,evoluirConector} from './conector-seguro.mjs';
import {estadoCentral,evoluirCentral} from './central-marketplaces.mjs';
import {createHash} from 'node:crypto';
import {estadoAutonomia,evoluirAutonomia} from './autonomia.mjs';
import {coordenar,validarDiretriz} from './diretor.mjs';
import {estadoAuditoria,evoluirAuditoria} from './auditoria-fluxo.mjs';
import { prepararObservacao } from './captura-observador.mjs';
import { DatabaseSync } from 'node:sqlite';
import { estadoVazio, prepararRegistro, reduzir } from './memoria.mjs';
export function abrirMemoria(caminho){
  const db=new DatabaseSync(caminho);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS kits_diario (seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,entrada TEXT NOT NULL CHECK(json_valid(entrada)),estado TEXT NOT NULL CHECK(json_valid(estado)));
    CREATE TRIGGER IF NOT EXISTS kits_sem_edicao BEFORE UPDATE ON kits_diario BEGIN SELECT RAISE(ABORT,'Kits somente append'); END;
    CREATE TRIGGER IF NOT EXISTS kits_sem_exclusao BEFORE DELETE ON kits_diario BEGIN SELECT RAISE(ABORT,'Kits somente append'); END;
    CREATE TABLE IF NOT EXISTS diario (
      seq INTEGER PRIMARY KEY, tipo TEXT NOT NULL CHECK(tipo IN ('decisao','evento','revisao','resultado')),
      dado TEXT NOT NULL CHECK(json_valid(dado)), criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS observacoes (
      id TEXT PRIMARY KEY, dado TEXT NOT NULL CHECK(json_valid(dado)), entrada TEXT NOT NULL CHECK(json_valid(entrada)));
    CREATE TABLE IF NOT EXISTS conector_diario (seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,entrada TEXT NOT NULL CHECK(json_valid(entrada)),estado TEXT NOT NULL CHECK(json_valid(estado)));
    CREATE TRIGGER IF NOT EXISTS conector_sem_edicao BEFORE UPDATE ON conector_diario BEGIN SELECT RAISE(ABORT,'Conector somente append'); END;
    CREATE TRIGGER IF NOT EXISTS conector_sem_exclusao BEFORE DELETE ON conector_diario BEGIN SELECT RAISE(ABORT,'Conector somente append'); END;
    CREATE TABLE IF NOT EXISTS central_diario (seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,entrada TEXT NOT NULL CHECK(json_valid(entrada)),estado TEXT NOT NULL CHECK(json_valid(estado)));
    CREATE TRIGGER IF NOT EXISTS central_sem_edicao BEFORE UPDATE ON central_diario BEGIN SELECT RAISE(ABORT,'Central somente append'); END;
    CREATE TRIGGER IF NOT EXISTS central_sem_exclusao BEFORE DELETE ON central_diario BEGIN SELECT RAISE(ABORT,'Central somente append'); END;
    CREATE TABLE IF NOT EXISTS autonomia_diario (seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,entrada TEXT NOT NULL CHECK(json_valid(entrada)),estado TEXT NOT NULL CHECK(json_valid(estado)));
    CREATE TABLE IF NOT EXISTS autonomia_recusas (id TEXT PRIMARY KEY,hash TEXT NOT NULL,erros TEXT NOT NULL CHECK(json_valid(erros)),em TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS autonomia_recusa_sem_edicao BEFORE UPDATE ON autonomia_recusas BEGIN SELECT RAISE(ABORT,'Recusa somente append'); END;
    CREATE TRIGGER IF NOT EXISTS autonomia_recusa_sem_exclusao BEFORE DELETE ON autonomia_recusas BEGIN SELECT RAISE(ABORT,'Recusa somente append'); END;
    CREATE TRIGGER IF NOT EXISTS autonomia_sem_edicao BEFORE UPDATE ON autonomia_diario BEGIN SELECT RAISE(ABORT,'Autonomia somente append'); END;
    CREATE TRIGGER IF NOT EXISTS autonomia_sem_exclusao BEFORE DELETE ON autonomia_diario BEGIN SELECT RAISE(ABORT,'Autonomia somente append'); END;
    CREATE TABLE IF NOT EXISTS diretor_diario (id TEXT PRIMARY KEY, entrada TEXT NOT NULL CHECK(json_valid(entrada)), dado TEXT NOT NULL CHECK(json_valid(dado)));
    CREATE TRIGGER IF NOT EXISTS diretor_sem_edicao BEFORE UPDATE ON diretor_diario BEGIN SELECT RAISE(ABORT,'Diretor somente append'); END;
    CREATE TRIGGER IF NOT EXISTS diretor_sem_exclusao BEFORE DELETE ON diretor_diario BEGIN SELECT RAISE(ABORT,'Diretor somente append'); END;
    CREATE TABLE IF NOT EXISTS auditoria_diario (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, entrada TEXT NOT NULL CHECK(json_valid(entrada)), estado TEXT NOT NULL CHECK(json_valid(estado)));
    CREATE TRIGGER IF NOT EXISTS aud_sem_edicao BEFORE UPDATE ON auditoria_diario BEGIN SELECT RAISE(ABORT,'Auditoria somente append'); END;
    CREATE TRIGGER IF NOT EXISTS aud_sem_exclusao BEFORE DELETE ON auditoria_diario BEGIN SELECT RAISE(ABORT,'Auditoria somente append'); END;
    CREATE TRIGGER IF NOT EXISTS obs_sem_edicao BEFORE UPDATE ON observacoes BEGIN SELECT RAISE(ABORT,'Observação somente append'); END;
    CREATE TRIGGER IF NOT EXISTS obs_sem_exclusao BEFORE DELETE ON observacoes BEGIN SELECT RAISE(ABORT,'Observação somente append'); END;
    CREATE TRIGGER IF NOT EXISTS diario_sem_edicao BEFORE UPDATE ON diario BEGIN SELECT RAISE(ABORT,'Histórico somente append'); END;
    CREATE TRIGGER IF NOT EXISTS diario_sem_exclusao BEFORE DELETE ON diario BEGIN SELECT RAISE(ABORT,'Histórico somente append'); END;`);
  function ler(){return db.prepare('SELECT tipo,dado FROM diario ORDER BY seq').all().reduce((s,r)=>reduzir(s,{tipo:r.tipo,dado:JSON.parse(r.dado)}),estadoVazio());}
  function registrar(comando,versao,agora=Date.now()){
    db.exec('BEGIN IMMEDIATE');
    try{
      const s=ler();
      if(!Number.isInteger(versao)||versao!==s.versao){db.exec('ROLLBACK');return {ok:false,conflito:true,erros:['Memória atualizada em outra sessão. Recarregue antes de continuar.']};}
      const r=prepararRegistro(s,comando,agora);
      if(!r.ok){db.exec('ROLLBACK');return r;}
      db.prepare('INSERT INTO diario(tipo,dado) VALUES(?,?)').run(r.registro.tipo,JSON.stringify(r.registro.dado));
      db.exec('COMMIT');return {ok:true,estado:reduzir(s,r.registro)};
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  function observacoes(){return db.prepare('SELECT dado FROM observacoes ORDER BY rowid DESC LIMIT 100').all().map(r=>JSON.parse(r.dado));}
  function observar(entrada,versao,agora=Date.now()){
    db.exec('BEGIN IMMEDIATE');
    try{
      const s=ler();
      const anterior=typeof entrada?.id==='string'?db.prepare('SELECT dado,entrada FROM observacoes WHERE id=?').get(entrada.id):null;
      const canon=x=>JSON.stringify(x,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
      if(anterior){db.exec('ROLLBACK');return anterior.entrada===canon(entrada)?{ok:true,observacao:JSON.parse(anterior.dado),repetida:true}:{ok:false,conflito:true,erros:['Identificador já utilizado para outra intenção.']};}
      if(!Number.isInteger(versao)||versao!==s.versao){db.exec('ROLLBACK');return {ok:false,conflito:true,erros:['Calendário ou memória mudou; atualize antes de observar.']};}
      const r=prepararObservacao(entrada,s.eventos,agora);
      if(!r.ok){db.exec('ROLLBACK');return r;}
      db.prepare('INSERT INTO observacoes(id,dado,entrada) VALUES(?,?,?)').run(r.observacao.id,JSON.stringify(r.observacao),canon(entrada));
      db.exec('COMMIT');return r;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  function lerAuditoria(){const r=db.prepare('SELECT estado FROM auditoria_diario ORDER BY seq DESC LIMIT 1').get();return r?JSON.parse(r.estado):estadoAuditoria();}
  function registrarAuditoria(entrada,versao,agora=Date.now()){
    if(!entrada||typeof entrada.id!=='string'||!/^[0-9a-f-]{36}$/i.test(entrada.id)||!entrada.comando)return {ok:false,erros:['Identificador de auditoria inválido.']};
    db.exec('BEGIN IMMEDIATE');
    try{
      const s=lerAuditoria(),anterior=db.prepare('SELECT entrada FROM auditoria_diario WHERE id=?').get(entrada.id),canon=JSON.stringify(entrada.comando);
      if(anterior){db.exec('ROLLBACK');return anterior.entrada===canon?{ok:true,estado:s,repetida:true}:{ok:false,conflito:true,erros:['Identificador já utilizado.']};}
      if(versao!==s.versao){db.exec('ROLLBACK');return {ok:false,conflito:true,erros:['Auditoria atualizada; recarregue antes de continuar.']};}
      const r=evoluirAuditoria(s,entrada.comando,agora);
      if(!r.ok){db.exec('ROLLBACK');return r;}
      db.prepare('INSERT INTO auditoria_diario(id,entrada,estado) VALUES(?,?,?)').run(entrada.id,canon,JSON.stringify(r.estado));
      db.exec('COMMIT');return r;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  function diretrizes(){return db.prepare('SELECT dado FROM diretor_diario ORDER BY rowid').all().map(r=>JSON.parse(r.dado));}
  function lerDiretor(agora=Date.now()){const ds=diretrizes();return {relatorio:coordenar({modo:'laboratorio',memoria:ler(),observacoes:observacoes(),estadoAuditoria:lerAuditoria(),diretrizes:ds,agora}),historico:ds.slice(-30).reverse()};}
  function registrarDiretor(entrada,agora=Date.now()){
    if(!entrada||typeof entrada.id!=='string')return {ok:false,erros:['Identificador inválido.']};
    const canon=JSON.stringify(entrada,Object.keys(entrada).sort());
    db.exec('BEGIN IMMEDIATE');
    try{
      const ant=db.prepare('SELECT entrada FROM diretor_diario WHERE id=?').get(entrada.id);
      if(ant){db.exec('ROLLBACK');return ant.entrada===canon?{ok:true,repetida:true,estado:lerDiretor(agora)}:{ok:false,conflito:true,erros:['Identificador reutilizado.']};}
      const r=validarDiretriz(lerDiretor(agora).relatorio,entrada,agora);
      if(!r.ok){db.exec('ROLLBACK');return r;}
      db.prepare('INSERT INTO diretor_diario(id,entrada,dado) VALUES(?,?,?)').run(entrada.id,canon,JSON.stringify(r.diretriz));
      db.exec('COMMIT');return {ok:true,estado:lerDiretor(agora)};
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  function lerAutonomia(){const r=db.prepare('SELECT estado FROM autonomia_diario ORDER BY seq DESC LIMIT 1').get();return r?JSON.parse(r.estado):estadoAutonomia();}
  function recusasAutonomia(){return db.prepare('SELECT id,erros,em FROM autonomia_recusas ORDER BY rowid DESC LIMIT 30').all().map(r=>({...r,erros:JSON.parse(r.erros)}));}
  function registrarAutonomia(entrada,versao,agora=Date.now()){
    if(!entrada||Object.keys(entrada).some(k=>!['id','comando'].includes(k))||typeof entrada.id!=='string'||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(entrada.id)||!entrada.comando)return {ok:false,erros:['Identificador inválido.']};
    const canon=JSON.stringify(entrada.comando,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
    db.exec('BEGIN IMMEDIATE');
    try{
      const s=lerAutonomia(),ant=db.prepare('SELECT entrada FROM autonomia_diario WHERE id=?').get(entrada.id),hash=createHash('sha256').update(canon).digest('hex'),recusa=db.prepare('SELECT hash,erros FROM autonomia_recusas WHERE id=?').get(entrada.id);
      if(recusa){db.exec('ROLLBACK');return recusa.hash===hash?{ok:false,erros:JSON.parse(recusa.erros),repetida:true}:{ok:false,conflito:true,erros:['Requisição de recusa já utilizada.']};}
      if(ant){db.exec('ROLLBACK');return ant.entrada===canon?{ok:true,estado:s,repetida:true}:{ok:false,conflito:true,erros:['Requisição já utilizada.']};}
      if(versao!==s.versao){db.exec('ROLLBACK');return {ok:false,conflito:true,erros:['Estado modificado; recarregue.']};}
      const r=evoluirAutonomia(s,entrada.comando,{eventos:ler().eventos,tarefas:lerAuditoria().tarefas},agora);
      if(!r.ok){db.prepare('INSERT INTO autonomia_recusas(id,hash,erros,em) VALUES(?,?,?,?)').run(entrada.id,hash,JSON.stringify(r.erros),new Date(agora).toISOString());db.exec('COMMIT');return r;}
      db.prepare('INSERT INTO autonomia_diario(id,entrada,estado) VALUES(?,?,?)').run(entrada.id,canon,JSON.stringify(r.estado));
      db.exec('COMMIT');return r;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  function lerCentral(){const r=db.prepare('SELECT estado FROM central_diario ORDER BY seq DESC LIMIT 1').get();return r?JSON.parse(r.estado):estadoCentral();}
  function registrarCentral(cmd,versao,agora=Date.now()){
    db.exec('BEGIN IMMEDIATE');
    try{
      const s=lerCentral(),canon=JSON.stringify(cmd,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
      const ant=typeof cmd?.id==='string'?db.prepare('SELECT entrada FROM central_diario WHERE id=?').get(cmd.id):null;
      if(ant){db.exec('ROLLBACK');return ant.entrada===canon?{ok:true,estado:s,repetida:true,executada:false}:{ok:false,conflito:true,erros:['Identificador reutilizado.']};}
      if(versao!==s.versao){db.exec('ROLLBACK');return {ok:false,conflito:true,erros:['Central atualizada; recarregue.']};}
      const r=evoluirCentral(s,cmd,agora);if(!r.ok){db.exec('ROLLBACK');return r;}
      db.prepare('INSERT INTO central_diario(id,entrada,estado) VALUES(?,?,?)').run(cmd.id,canon,JSON.stringify(r.estado));db.exec('COMMIT');return r;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  function lerKits(){const r=db.prepare('SELECT estado FROM kits_diario ORDER BY seq DESC LIMIT 1').get();return r?JSON.parse(r.estado):estadoKits();}
  function registrarKits(cmd,versao,agora=Date.now()){
    db.exec('BEGIN IMMEDIATE');
    try{
      const s=lerKits(),canon=JSON.stringify(cmd,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
      const ant=typeof cmd?.id==='string'?db.prepare('SELECT entrada FROM kits_diario WHERE id=?').get(cmd.id):null;
      if(ant){db.exec('ROLLBACK');return ant.entrada===canon?{ok:true,estado:s,repetida:true,executada:false}:{ok:false,conflito:true,erros:['Identificador reutilizado.']};}
      if(versao!==s.versao){db.exec('ROLLBACK');return {ok:false,conflito:true,erros:['Kits atualizada; recarregue.']};}
      const r=evoluirKits(s,cmd,agora);if(!r.ok){db.exec('ROLLBACK');return r;}
      db.prepare('INSERT INTO kits_diario(id,entrada,estado) VALUES(?,?,?)').run(cmd.id,canon,JSON.stringify(r.estado));db.exec('COMMIT');return r;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  function lerConector(){const r=db.prepare('SELECT estado FROM conector_diario ORDER BY seq DESC LIMIT 1').get();return r?JSON.parse(r.estado):estadoConector();}
  function registrarConector(cmd,versao,agora=Date.now()){
    db.exec('BEGIN IMMEDIATE');
    try{
      const s=lerConector(),canon=JSON.stringify(cmd,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
      const ant=typeof cmd?.id==='string'?db.prepare('SELECT entrada FROM conector_diario WHERE id=?').get(cmd.id):null;
      if(ant){db.exec('ROLLBACK');return ant.entrada===canon?{ok:true,estado:s,repetida:true,executada:false}:{ok:false,conflito:true,erros:['Identificador reutilizado.']};}
      if(versao!==s.versao){db.exec('ROLLBACK');return {ok:false,conflito:true,erros:['Histórico do conector mudou; recarregue.']};}
      const r=evoluirConector(s,cmd,lerAutonomia(),agora,{eventos:ler().eventos,tarefas:lerAuditoria().tarefas});if(!r.ok){db.exec('ROLLBACK');return r;}
      db.prepare('INSERT INTO conector_diario(id,entrada,estado) VALUES(?,?,?)').run(cmd.id,canon,JSON.stringify(r.estado));db.exec('COMMIT');return r;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  return {lerKits,registrarKits,lerConector,registrarConector,lerCentral,registrarCentral,ler,registrar,observacoes,observar,lerAuditoria,registrarAuditoria,lerDiretor,registrarDiretor,lerAutonomia,registrarAutonomia,recusasAutonomia,fechar:()=>db.close()};
}
