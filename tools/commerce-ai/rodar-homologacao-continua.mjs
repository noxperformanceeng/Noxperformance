// CLI local, sem servidor externo, sem deploy, sem captura de senha ou refresh token.
import {mkdirSync,lstatSync,openSync,fstatSync,closeSync,readFileSync,writeFileSync,constants,existsSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {setTimeout as esperar} from 'node:timers/promises';
import {abrirHistoricoContinuo} from './continua-historico.mjs';
import {executarRodada,resumoContinuo,horarioDeColeta} from './homologacao-continua.mjs';
import {diaOperacional} from './operacao.mjs';

// Diretório fixo fora do checkout; somente proprietário. A chave fica em arquivo separado.
const pasta=join(homedir(),'.nox-homologacao-continua'),uid=process.getuid?.();
function checar(st,tipo){if(!(tipo==='dir'?st.isDirectory():st.isFile())||(st.mode&0o077)!==0||uid===undefined||st.uid!==uid)throw Error('Arquivo ou diretório privado inseguro.');}
function seguro(nome,max){
  const path=join(pasta,nome),fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const st=fstatSync(fd);checar(st,'file');if(st.size>max)throw Error('Arquivo excede limite.');return readFileSync(fd);}finally{closeSync(fd);}
}
function inicializar(){
  process.umask(0o077);mkdirSync(pasta,{mode:0o700,recursive:true});checar(lstatSync(pasta),'dir');
  const path=join(pasta,'historico.key');
  if(!existsSync(path)&&existsSync(join(pasta,'historico.sqlite')))throw Error('Não gere outra chave para histórico existente.');
  if(!existsSync(path))writeFileSync(path,randomBytes(32),{flag:'wx',mode:0o600});
  const chave=seguro('historico.key',32);if(chave.length!==32)throw Error('Chave inválida.');
  chave.fill(0);
  console.log('Diretório privado preparado. Nenhuma conexão externa realizada.');
}
function banco(){
  process.umask(0o077);checar(lstatSync(pasta),'dir');
  for(const n of ['historico.sqlite','historico.sqlite-journal','historico.sqlite-wal','historico.sqlite-shm']){try{checar(lstatSync(join(pasta,n)),'file');}catch(e){if(e.code!=='ENOENT')throw e;}}
  const k=seguro('historico.key',32);try{return abrirHistoricoContinuo(join(pasta,'historico.sqlite'),Buffer.from(k));}finally{k.fill(0);}
}
const manifesto=()=>JSON.parse(seguro('manifesto.json',12000).toString('utf8'));
const lerToken=()=>seguro('sessao.jwt',12000).toString('utf8').trim();
async function stdinJSON(){let texto='';for await(const c of process.stdin){texto+=c;if(texto.length>4096)throw Error('Parecer excede limite.');}return JSON.parse(texto);}
async function main(){
  const [cmd,slot]=process.argv.slice(2);
  if(cmd==='init'){inicializar();return;}
  if(!['once','daemon','report','findings','review','purge'].includes(cmd)){console.log('Comandos: init | once | daemon | report | findings DATA | review DATA (JSON via stdin) | purge');return;}
  const h=banco();
  if(cmd!=='purge')h.limpar();
  const ctrl=new AbortController();for(const s of ['SIGINT','SIGTERM'])process.once(s,()=>ctrl.abort());
  async function coleta(){const r=await executarRodada({manifesto:manifesto(),lerToken,historico:h,sinal:ctrl.signal});const resumo=resumoContinuo(h);console.log(JSON.stringify({rodada:r,resumo:{janelaDias:resumo.janelaDias,observadas:resumo.observadas,bloqueadas:resumo.bloqueadas,falhas:resumo.falhas,interrompidas:resumo.interrompidas,pareceres:resumo.pareceres,autonomiaLiberada:false}}));}
  try{
    if(cmd==='once')await coleta();
    if(cmd==='report')console.log(JSON.stringify(resumoContinuo(h),null,2));
    if(cmd==='findings'){const r=h.lerRodada(slot);if(!r)throw Error('Rodada ausente.');console.log(JSON.stringify({slot,estado:r.estado,achados:r.relatorio?.achados??[]},null,2));}
    if(cmd==='review'){const r=h.avaliar(slot,await stdinJSON());console.log(JSON.stringify(r));if(!r.ok)process.exitCode=1;}
    if(cmd==='purge')console.log(JSON.stringify({rodadasRemovidas:h.limpar()}));
    if(cmd==='daemon'){
      let ultimaTentativa=null;
      while(!ctrl.signal.aborted){
        const agora=Date.now(),dia=diaOperacional(agora);
        if(horarioDeColeta(agora)&&ultimaTentativa!==dia&&!h.lerRodada(dia)){
          ultimaTentativa=dia;
          try{await coleta();}catch{console.log(JSON.stringify({slot:dia,estado:'bloqueada_precondicao',executavel:false}));}
        }
        try{await esperar(60000,undefined,{signal:ctrl.signal});}catch{break;}
      }
    }
  }finally{h.fechar();}
}
main().catch(()=>{console.error('Operação local não confirmada. Verifique arquivos privados, identidade, escopo e histórico. Nenhuma credencial é exibida.');process.exitCode=1;});
