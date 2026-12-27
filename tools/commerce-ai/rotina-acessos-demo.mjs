import {renderizarRotinaNativa} from './rotina-nativa-interface.mjs';
const $=id=>document.getElementById(id);
const niveis={ver:1,criar:2,alterar:3,editar:4};
const ficticio={perguntas_ml:'alterar',mensagens_ml:'alterar',chat_shopee:'editar',reclamacoes:'ver',devolucoes:'editar',marketplaces:'ver',reposicao_full:'editar',separacao:'ver'};
function atualizar(){
 const perfil=$('perfil').value;
 const ctx={usuario:{ativo:true},pode:(mod,nivel='ver')=>perfil!=='negado'&&!!ficticio[mod]&&(perfil==='leitura'?nivel==='ver':niveis[ficticio[mod]]>=niveis[nivel])};
 renderizarRotinaNativa({raiz:$('resultado'),ctx,canal:$('conta').value||null,acaoPosVenda:perfil==='operador',contagens:{'1:reclamacao':4,'1:pergunta':2,'3:chat':1},modo:'fictício'});
}
$('perfil').onchange=$('conta').onchange=atualizar;atualizar();
