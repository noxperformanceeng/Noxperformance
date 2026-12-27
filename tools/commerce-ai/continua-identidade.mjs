// Contrato futuro de identidade dedicada. Não cria role, usuário, política ou JWT no Supabase.
// Atestado do administrador é pré-requisito manual, não uma prova criptográfica de grants.
import {PAPEL_OBSERVADOR} from './leitura.mjs';
export const PROJETO_OBSERVADOR='https://qijeqdfhwwruhoruvvgb.supabase.co';
const dia=86400000;
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const num=x=>typeof x==='string'&&/^\d{1,20}$/.test(x);
export function validarManifesto(m,agora=Date.now()){
  const erro=()=>{throw Error('Manifesto de identidade leitora ausente, inválido ou vencido.');};
  if(!m||!Number.isFinite(agora)||m.projeto!==PROJETO_OBSERVADOR||m.papel!==PAPEL_OBSERVADOR||!uuid(m.sub)||!/^sb_publishable_[A-Za-z0-9_-]+$/.test(m.chavePublica??'')||!Array.isArray(m.escopo)||m.escopo.length!==3||!m.escopo.every(e=>num(e.canal)&&num(e.empresa)&&['mercado_livre','shopee'].includes(e.plataforma))||new Set(m.escopo.map(e=>e.canal)).size!==3||new Set(m.escopo.map(e=>e.empresa)).size!==2||m.escopo.filter(e=>e.plataforma==='mercado_livre').length!==2)erro();
  const a=m.atestado,verificado=Date.parse(a?.verificadoEm),vence=Date.parse(a?.validoAte);
  if(!a||!Number.isFinite(verificado)||!Number.isFinite(vence)||verificado>agora||vence<=agora||vence-verificado>7*dia||typeof a.referencia!=='string'||a.referencia.trim().length<10||a.referencia.length>200||!['somenteSelect','rlsPorEscopo','semRolesPrivilegiados','semRpcDeEscrita','semAcessoSegredos','revogacaoEExpiracao'].every(k=>a[k]===true))erro();
  return {sub:m.sub,escopo:m.escopo.map(e=>({canal:e.canal,empresa:e.empresa,plataforma:e.plataforma})),chavePublica:m.chavePublica,contas:m.escopo.map(e=>e.canal),validoAte:vence};
}
export function validarTokenDedicado(token,identidade,agora=Date.now()){
  try{
    if(typeof token!=='string'||token.length>12000)throw Error();
    const p=token.split('.');if(p.length!==3||!p.every(x=>/^[A-Za-z0-9_-]+$/.test(x)))throw Error();
    const c=JSON.parse(Buffer.from(p[1],'base64url').toString('utf8'));
    if(c.iss!==PROJETO_OBSERVADOR+'/auth/v1'||c.role!==PAPEL_OBSERVADOR||c.sub!==identidade.sub||c.is_anonymous===true||!Number.isFinite(c.exp)||c.exp*1000<=agora+180000||c.exp*1000>agora+3600000||c.nbf!==undefined&&(!Number.isFinite(c.nbf)||c.nbf*1000>agora)||identidade.validoAte<=agora+180000)throw Error();
    return token;
  }catch{throw Error('Token dedicado ausente, inválido, vencido ou fora do manifesto; nenhum acesso realizado.');}
}
