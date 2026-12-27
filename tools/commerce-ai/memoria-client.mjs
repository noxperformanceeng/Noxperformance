// Apenas o servidor local de homologação; modo estático não confirma persistência.
const local=location.hostname==='127.0.0.1'&&location.protocol==='http:';
async function requisitar(opts,rota='/api/memoria'){
  if(!local)return {ok:false,erros:['Abra o laboratório pelo servidor local de memória (127.0.0.1).']};
  try{
    const r=await fetch(rota,{cache:'no-store',credentials:'omit',redirect:'error',...opts});
    const v=await r.json();
    if(!v||typeof v.ok!=='boolean')throw Error();
    return r.ok&&v.ok?v:{ok:false,conflito:r.status===409,erros:v.erros??['Memória local não confirmada.']};
  }catch{return {ok:false,erros:['Servidor local de memória indisponível. Nenhum registro foi confirmado.']};}
}
export const carregarMemoria=()=>requisitar({method:'GET'});
export const salvarMemoria=(comando,versao)=>requisitar({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({comando,versao})});

export const carregarObservacoes=()=>requisitar({method:'GET'},'/api/observador');
export const observarIntencao=(comando,versao)=>requisitar({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({comando,versao})},'/api/observador');
