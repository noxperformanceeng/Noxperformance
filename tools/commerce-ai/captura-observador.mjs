// Contrato para a futura captura server-side; aqui somente intenções do laboratório.
import {abrange} from './operacao.mjs';
import {TIPOS} from './decisoes.mjs';
import {cenarios} from './cenarios-observador.mjs';
import {recomendar,compararIntencao} from './observador.mjs';
const erro=m=>({ok:false,erros:[m]});
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
export function prepararObservacao(entrada,eventos,agora=Date.now()){
  if(!entrada||typeof entrada!=='object'||Object.keys(entrada).some(k=>!['id','canal','anuncio','variacao','sku','tipo','modo','valor','motivo','papel'].includes(k))||!uuid(entrada.id)||!['operador','diretor'].includes(entrada.papel)||!['observador','simulador','supervisionado'].includes(entrada.modo)||(!Object.hasOwn(TIPOS,entrada.tipo)&&entrada.tipo!=='manter')||typeof entrada.motivo!=='string'||entrada.motivo.length>1000||!(entrada.valor===null||typeof entrada.valor==='number'&&Number.isFinite(entrada.valor)))return erro('Intenção fictícia inválida.');
  const a=cenarios(agora).find(x=>x.canal===entrada.canal&&x.anuncio===entrada.anuncio&&x.variacao===entrada.variacao&&x.sku===entrada.sku);
  if(!a)return erro('Somente identidades fictícias são permitidas.');
  // A análise é gerada sem passar intenção humana ou histórico de aprovações.
  const analise=recomendar(a,{eventos,agora});
  const tentativa={tipo:entrada.tipo,valor:entrada.valor,motivo:entrada.motivo.trim(),papelFicticio:entrada.papel,modo:entrada.modo};
  return {ok:true,observacao:{id:entrada.id,origem:'intencao_simulada',em:new Date(agora).toISOString(),identidade:{canal:a.canal,anuncio:a.anuncio,variacao:a.variacao,sku:a.sku},snapshot:a,calendario:structuredClone(eventos.filter(e=>abrange(e,a))),analise,tentativa,comparacao:compararIntencao(analise,tentativa),resultado:null,executada:false}};
}
