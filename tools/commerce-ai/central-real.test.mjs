import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {formarCatalogo,carregarCatalogoReal,preverOperacao,ESCOPO_NOX} from './central-real.mjs';
import {iniciarHomologacao} from './servidor-homologacao.mjs';
import {iniciarServidor} from './servidor-memoria.mjs';
import {estadoAutonomia,evoluirAutonomia} from './autonomia.mjs';
import {estadoConector,evoluirConector} from './conector-seguro.mjs';
const agora=Date.parse('2026-12-27T12:00:00Z'),em=new Date(agora).toISOString();
const canais=ESCOPO_NOX.map(c=>({id:Number(c.canal),empresa_id:Number(c.empresa),plataforma:c.plataforma,nome:'Conta '+c.canal,situacao:'ativo'}));
const a=(canal,item,variacao='')=>({id:canal*100+Number(variacao||0),canal_id:canal,anuncio_id:item,variacao_id:variacao,sku:'SKU'+canal,titulo:'Anúncio teste '+canal,produto_id:canal,situacao:'ativo',revisado_em:em,atualizado_em:em});
const ads=[a(1,'MLB123'),a(2,'MLB456','10'),a(3,'333')];
const dados={canais,anuncios:ads,produtos:[1,2,3].map(i=>({id:i,codigo:'SKU'+i,descricao:'Produto '+i,situacao:'ativo'})),ml:[{canal_id:1,item_id:'MLB123',situacao:'active',atualizado_em:em},{canal_id:2,item_id:'MLB456',situacao:'active',atualizado_em:em}],mlSemana:[],full:[],shopee:[{canal_id:3,item_id:'333',dia:'2026-12-27',situacao:'NORMAL',preco:500,atualizado_em:em,visitas_total:1}]};
const coleta=()=>({dados:structuredClone(dados),fontes:Object.fromEntries(Object.entries(dados).map(([k,v])=>[k,{situacao:v.length?'lida':'vazia',linhas:v.length}])),consultadoEm:em});
test('catálogo real preserva empresa, conta e variação; não confunde anúncio pai',()=>{
 const c=formarCatalogo(coleta(),agora);assert.ok(c.ok);assert.equal(c.linhas.length,3);assert.equal(c.linhas.find(x=>x.canal==='2').empresaId,'2');
 const p=preverOperacao(c,c.linhas.find(x=>x.canal==='1').chave,'pausar',null,agora);assert.equal(p.contrato.corpo.status,'paused');assert.equal(p.executavel,false);assert.equal(p.contrato.enviado,false);
 const estoque=preverOperacao(c,c.linhas.find(x=>x.canal==='1').chave,'estoque',2,agora);assert.equal(estoque.contrato.corpo.available_quantity,2);assert.equal(estoque.contrato.condicional,true);assert.equal(estoque.executavel,false);
 const prazo=preverOperacao(c,c.linhas.find(x=>x.canal==='1').chave,'prazo',4,agora);assert.equal(prazo.contrato.corpo.sale_terms[0].id,'MANUFACTURING_TIME');assert.equal(prazo.executavel,false);
 assert.equal(preverOperacao(c,c.linhas.find(x=>x.canal==='1').chave,'prazo',46,agora).contrato,null);

 const v=preverOperacao(c,c.linhas.find(x=>x.canal==='2').chave,'pausar',null,agora);assert.equal(v.contrato,null);assert.ok(v.bloqueios.some(x=>x.includes('variações')));
 const sh=preverOperacao(c,c.linhas.find(x=>x.canal==='3').chave,'pausar',null,agora);assert.equal(sh.contrato,null);assert.equal(sh.candidato.contrato,'nao_confirmado_no_portal_oficial');assert.ok(sh.bloqueios.some(x=>x.includes('férias')));
 assert.equal(preverOperacao(c,c.linhas[0].chave,'preco',100.123,agora).ok,false);
 assert.ok(preverOperacao(c,c.linhas[0].chave,'preco',100,agora+301000).bloqueios.some(x=>x.includes('expirado')));
});
test('falha fechado se conta trocada, duplicata, fonte fora de escopo ou catálogo incompleto',()=>{
 let c=coleta();c.dados.canais[1].empresa_id=1;assert.equal(formarCatalogo(c,agora).ok,false);
 c=coleta();c.dados.anuncios.push(c.dados.anuncios[0]);assert.equal(formarCatalogo(c,agora).ok,false);
 c=coleta();c.dados.ml.push({canal_id:3,item_id:'MLB99'});assert.equal(formarCatalogo(c,agora).ok,false);
 c=coleta();c.fontes.anuncios.situacao='incompleta';assert.equal(formarCatalogo(c,agora).ok,false);
 c=coleta();c.dados.produtos.push({id:999});assert.equal(formarCatalogo(c,agora).ok,false);
 c=coleta();c.fontes.full.situacao='indisponivel';assert.equal(formarCatalogo(c,agora).parcial,true);
});
test('integração usa somente GET, fontes permitidas e filtro real de três contas',async()=>{
 const calls=[];const token='a.'+Buffer.from(JSON.stringify({role:'authenticated',iss:'https://qijeqdfhwwruhoruvvgb.supabase.co/auth/v1',exp:agora/1000+3600})).toString('base64url')+'.b';
 const tabelas={canais_venda:'canais',anuncios:'anuncios',produtos:'produtos',ml_itens:'ml',ml_anuncio_semana:'mlSemana',ml_full_estoque:'full',shopee_item_dia:'shopee'};
 const r=await carregarCatalogoReal({token,chavePublica:'sb_publishable_test',agora,fetchFn:async(u,opt)=>{const url=new URL(u);calls.push({url,opt});return {ok:true,json:async()=>structuredClone(dados[tabelas[url.pathname.split('/').at(-1)]])};}});
 assert.ok(r.ok);assert.equal(r.linhas.length,3);assert.ok(calls.every(x=>x.opt.method==='GET'&&x.url.hostname==='qijeqdfhwwruhoruvvgb.supabase.co'&&x.opt.redirect==='error'&&x.opt.credentials==='omit'));
 assert.equal(calls[0].url.searchParams.get('id'),'in.(1,2,3)');assert.equal(calls[1].url.searchParams.get('canal_id'),'in.(1,2,3)');
});
test('origem catálogo real exclusivamente GET e sem rota de execução',async()=>{
 const s=await iniciarHomologacao({porta:0});try{for(const nome of ['central-real.html','central-real.mjs','central-real-interface.mjs','contratos-operacionais.mjs','leitura.mjs','comercial.mjs'])assert.equal((await fetch(s.url+nome)).status,200);
 assert.equal((await fetch(s.url+'api/conector',{method:'POST'})).status,405);assert.equal((await fetch(s.url+'api/conector')).status,404);
 const r=await fetch(s.url+'central-real.html');assert.match(r.headers.get('content-security-policy'),/connect-src 'self' https:\/\/qijeqdfhwwruhoruvvgb.supabase.co/);
 }finally{await s.fechar();}
});
const id=randomUUID(),motivo='Validação segura fictícia';
const externo={eventos:[],tarefas:[]};
function aut(canal='ML-DEMO-A',empresa='EMP-DEMO-A',anuncio='DEMO-001'){
 let s=estadoAutonomia();const apply=c=>{const r=evoluirAutonomia(s,c,externo,agora);assert.ok(r.ok,JSON.stringify(r));s=r.estado;};
 apply({tipo:'cenario',papel:'diretor',motivo,empresa,canal,caso:'homologacao_ativo'});
 apply({tipo:'conceder',papel:'diretor',motivo,empresa,canal,acao:'pausar',agente:'operacao',nivel:3});
 apply({tipo:'solicitar',papel:'agente',motivo,empresa,canal,acao:'pausar',agente:'operacao',valor:null,id});
 apply({tipo:'aprovar',papel:'operador',motivo,id});apply({tipo:'simular',papel:'agente',motivo,id});return s;
}
const cmd=(cenario,tipo='testar')=>({id:randomUUID(),solicitacao:id,tipo,cenario});
test('conector simulado ML e Shopee: timeout não reenvia, releitura confirma, sem execução real',()=>{
 for(const scope of [[],['SHOPEE-DEMO','EMP-DEMO-B','DEMO-003']]){
 const a=aut(...scope);let r=evoluirConector(estadoConector(),cmd('timeout'),a,agora,externo);assert.ok(r.ok);assert.equal(r.registro.estado,'incerto');assert.equal(r.registro.executada,false);assert.equal(r.registro.tentativas,1);
 assert.equal(evoluirConector(r.estado,cmd('confirmar'),a,agora,externo).ok,false);
 r=evoluirConector(r.estado,cmd('confirmar','reconciliar'),a,agora,externo);assert.equal(r.registro.estado,'confirmado_por_releitura_ficticia');assert.equal(r.registro.tentativas,1);assert.equal(r.registro.contratoOficial,scope.length?'pendente':'status_documentado_sem_homologacao_conta');
 }
});
test('conector recusa alvo real, aprovação vencida, parada, mudança de política e contrato não coberto',()=>{
 let a=aut();a.pausaGlobal=true;assert.equal(evoluirConector(estadoConector(),cmd('confirmar'),a,agora,externo).ok,false);
 a=aut();assert.equal(evoluirConector(estadoConector(),cmd('confirmar'),a,agora+1800001,externo).ok,false);
 a=aut();a.historico.push({tipo:'cenario'});assert.equal(evoluirConector(estadoConector(),cmd('confirmar'),a,agora,externo).ok,false);
 a=aut();a.solicitacoes[0].anuncio='MLB123';assert.equal(evoluirConector(estadoConector(),cmd('confirmar'),a,agora,externo).ok,false);
 a=aut();a.solicitacoes[0].acao='preco';assert.equal(evoluirConector(estadoConector(),cmd('confirmar'),a,agora,externo).ok,false);
});
test('conector local usa autorização persistida, idempotência e reconciliação sem rede externa',async()=>{
 const s=await iniciarServidor({porta:0,caminho:':memory:'});try{
 const origin=new URL(s.url).origin;
 const post=async(path,comando,versao=0)=>{const r=await fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({comando,versao})});return {status:r.status,...await r.json()};};
 const scope={empresa:'EMP-DEMO-A',canal:'ML-DEMO-A',anuncio:'DEMO-001'},base={empresa:scope.empresa,canal:scope.canal};
 const autcmd=(c,v)=>post('/api/autonomia',{id:randomUUID(),comando:c},v);
 const sid=randomUUID(),cx={id:randomUUID(),solicitacao:sid,tipo:'testar',cenario:'timeout'};
 assert.equal((await post('/api/conector',cx)).status,400);
 assert.equal((await autcmd({tipo:'conceder',papel:'diretor',motivo,...base,acao:'pausar',agente:'operacao',nivel:3},0)).status,200);
 assert.equal((await post('/api/central-operacao',{...scope,id:sid,acao:'pausar',valor:null,motivo},1)).status,200);
 assert.equal((await autcmd({tipo:'aprovar',id:sid,papel:'operador',motivo},2)).status,200);
 assert.equal((await autcmd({tipo:'simular',id:sid,papel:'agente',motivo},3)).status,200);
 const r=await post('/api/conector',cx);assert.equal(r.status,200,JSON.stringify(r));assert.equal(r.registro.estado,'incerto');
 assert.equal((await post('/api/conector',cx)).repetida,true);
 assert.equal((await post('/api/conector',{...cx,id:randomUUID()},1)).status,400);
 const re=await post('/api/conector',{id:randomUUID(),solicitacao:sid,tipo:'reconciliar',cenario:'confirmar'},1);assert.equal(re.registro.tentativas,1);assert.equal(re.registro.executada,false);
 }finally{await s.fechar();}
});
test('prévia real alerta sobre efeito automático de estoque, substatus e prazo zero',()=>{
 const c=formarCatalogo(coleta(),agora),r=c.linhas.find(x=>x.plataforma==='mercado_livre');
 assert.ok(preverOperacao(c,r.chave,'estoque',0,agora).bloqueios.some(x=>x.includes('alteração automática de status')));
 assert.ok(preverOperacao(c,r.chave,'reativar',null,agora).bloqueios.some(x=>x.includes('pausa manual')));
 assert.ok(preverOperacao(c,r.chave,'prazo',0,agora).bloqueios.some(x=>x.includes('Prazo zero')));
 assert.equal(preverOperacao(c,r.chave,'estoque',0,agora).executavel,false);
});
