import { DatabaseSync } from 'node:sqlite';
import { estadoVazio, prepararRegistro, reduzir } from './memoria.mjs';
export function abrirMemoria(caminho){
  const db=new DatabaseSync(caminho);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS diario (
      seq INTEGER PRIMARY KEY, tipo TEXT NOT NULL CHECK(tipo IN ('decisao','evento','revisao','resultado')),
      dado TEXT NOT NULL CHECK(json_valid(dado)), criado_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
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
  return {ler,registrar,fechar:()=>db.close()};
}
