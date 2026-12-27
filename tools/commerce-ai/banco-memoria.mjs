import { prepararObservacao } from './captura-observador.mjs';
import { DatabaseSync } from 'node:sqlite';
import { estadoVazio, prepararRegistro, reduzir } from './memoria.mjs';
export function abrirMemoria(caminho){
  const db=new DatabaseSync(caminho);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS diario (
      seq INTEGER PRIMARY KEY, tipo TEXT NOT NULL CHECK(tipo IN ('decisao','evento','revisao','resultado')),
      dado TEXT NOT NULL CHECK(json_valid(dado)), criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS observacoes (
      id TEXT PRIMARY KEY, dado TEXT NOT NULL CHECK(json_valid(dado)), entrada TEXT NOT NULL CHECK(json_valid(entrada)));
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
  return {ler,registrar,observacoes,observar,fechar:()=>db.close()};
}
