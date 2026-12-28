import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import * as helpers from './estoque-variacao.mjs';
const source=readFileSync(new URL('./index.ts',import.meta.url),'utf8');
const js=stripTypeScriptTypes(source.replace(/^import .*;\n/gm,''),{mode:'strip'});
function bancada(canal,opts={}){
 const seller=canal===1?94932308:392799893;
 const item={id:'MLB123456789',seller_id:seller,title:'Intake de bancada',status:'active',sub_status:[],tags:[],last_updated:'t',available_quantity:15,catalog_listing:false,variations:[],category_id:'MLB123',shipping:{logistic_type:'xd_drop_off',tags:[]},sale_terms:[{id:'MANUFACTURING_TIME',value_name:'22 dias'}]};
 const saldo={id:42,codigo:'DEF001',situacao:'ativo',fisico:0,reservado:0,fora_local:0,disponivel:0,almoxarifado:0,movimentos:8,...opts.saldo};
 const auditorias=[],chamadas=[],filtros=[],ocorrencias=[];
 const ativos=[{id:42,codigo:'DEF001',descricao:'Defletor Astra',unidade:'un.',situacao:'ativo',controla_estoque:true},{id:43,codigo:'DEF007',descricao:'Defletor Astra',unidade:'un.',situacao:'inativo',controla_estoque:true}];
 function from(tabela){
  const fs=[];let registro,acao;
  const q={select(){return q},eq(k,v){fs.push([k,v]);return q},or(){return q},ilike(k,v){fs.push([k,v]);return q},order(){return q},limit(){return q},
   insert(d){registro=d;acao='insert';return q},update(d){registro=d;acao='update';return q},
   maybeSingle(){return Promise.resolve(res())},single(){return Promise.resolve(res())},then(resolve,reject){return Promise.resolve(res()).then(resolve,reject)}};
  function res(){
   if(tabela==='usuarios')return {data:{id:'user',nome:'Operador',ativo:true,perfil_id:'admin'}};
   if(tabela==='ml_contas')return {data:{ml_user_id:seller,situacao:'ativo',escopos:'urn:ml:mktp:publish-sync:/read-write',expira_em:new Date(Date.now()+3600000).toISOString(),access_token:'token-ficticio'}};
   if(tabela==='ml_itens')return {data:{item_id:item.id}};
   if(tabela==='produtos'){filtros.push(fs);const data=ativos.filter(p=>fs.every(([k,v])=>p[k]===v)).map(({id,codigo,descricao,unidade})=>({id,codigo,descricao,unidade}));return {data,count:data.length};}
   if(tabela==='ml_ocorrencias_operacionais')return {data:[]};
   if(tabela==='auditoria'){
    if(opts.erroAuditoria)return {error:{code:'42501'}};
    auditorias.push({acao,registro});return {data:{id:12345}};
   }
   throw Error(tabela);
  }
  return q;
 }
 const db={from,async rpc(nome,args){
  if(nome==='ml_componentes_operacao')return opts.erroVinculo?{error:{code:'42501'}}:{data:{componentes:[],relacoes:opts.semVinculo?[]:[{variacao:'',componente_id:42}]}};
  if(nome==='ml_componente_saldo')return opts.erroSaldo?{error:{code:'42501'}}:{data:saldo};
  if(nome==='ml_abrir_ocorrencia'){ocorrencias.push(args);return opts.erroOcorrencia?{error:{code:'42501'}}:{data:77};}
  if(nome==='ml_consumir_ocorrencia')return {data:true};
  throw Error(nome);
 }};
 const userDb={auth:{getUser:async()=>({data:{user:{id:'user'}}})},rpc:async n=>({data:n==='pode'?true:{exigido:false}})};
 let handler;
 const ctx=vm.createContext({...helpers,Deno:{env:{get:()=> 'https://example.invalid'},serve:fn=>handler=fn},createClient:(_url,key)=>key==='public'?userDb:db,chaveServidor:()=> 'server',chavePublica:()=> 'public',Request,Response,AbortSignal,console:{error(){}},fetch:async(url,init)=>{
   chamadas.push({url,method:init?.method??'GET'});
   if(init?.method==='PUT'){item.sale_terms=[{id:'MANUFACTURING_TIME',value_name:'30 dias'}];return Response.json({});}
   if(url.includes('/categories/'))return Response.json([{id:'MANUFACTURING_TIME',allowed_units:[{id:'dias'}]}]);
   if(url.includes('/users/me'))return Response.json({id:seller,tags:[]});
   return Response.json(item);
 }});
 vm.runInContext(js,ctx);
 const enviar=async body=>{const r=await handler(new Request('https://example.invalid',{method:'POST',headers:{origin:'https://erp.noxperfeng.com.br',authorization:'Bearer ficticio'},body:JSON.stringify({canal_id:canal,...body})}));return {status:r.status,body:await r.json()};};
 const alterar=()=>enviar({acao:'alterar_prazo',item_id:item.id,ultima_alteracao:'t',confirmacao:'CONFIRMAR',prazo_anterior:22,dias:30,justificativa:{motivo:'falta_componente',observacao:'Falta defletor',componente_id:42}});
 return {alterar,enviar,auditorias,chamadas,filtros,ocorrencias};
}
test('falha de saldo, vínculo ou abertura de ocorrência registra tentativa sem PUT e sem saldo inventado',async()=>{
 for(const canal of [1,2])for(const [flag,codigo] of [['erroSaldo','saldo_indisponivel'],['erroVinculo','vinculos_indisponiveis'],['erroOcorrencia','ocorrencia_indisponivel']]){
  const h=bancada(canal,{[flag]:true});const r=await h.alterar();
  assert.equal(r.status,503);assert.equal(r.body.codigo,codigo);assert.equal(r.body.registro,12345);assert.equal(r.body.enviado,false);assert.equal(h.chamadas.some(c=>c.method==='PUT'),false);
  assert.equal(h.auditorias[0].registro.depois.resultado,'bloqueado');assert.equal(h.auditorias[0].registro.depois.pedido,30);assert.equal(h.auditorias[0].registro.depois.canal_id,canal);assert.equal(h.auditorias[0].registro.depois.justificativa.componente_id,42);
  if(flag==='erroSaldo')assert.equal('saldo' in h.auditorias[0].registro.depois.justificativa,false);
 }
});
test('produto inativado depois da busca bloqueia e registra, sem criar ocorrência falsa',async()=>{
 for(const canal of [1,2]){
  const h=bancada(canal,{saldo:{situacao:'inativo'}});const r=await h.alterar();
  assert.equal(r.body.codigo,'componente_inativo');assert.equal(r.body.enviado,false);assert.equal(h.ocorrencias.length,0);assert.equal(h.chamadas.some(c=>c.method==='PUT'),false);
 }
});
test('divergência factual abre ocorrência e bloqueia, preservando saldo e auditoria',async()=>{
 const h=bancada(2,{saldo:{fisico:5,disponivel:5,almoxarifado:5}});const r=await h.alterar();
 assert.equal(r.body.ocorrencia,77);assert.equal(r.body.registro,12345);assert.equal(h.ocorrencias[0].p_divergencia,true);assert.equal(h.ocorrencias[0].p_excecao,true);assert.equal(h.chamadas.some(c=>c.method==='PUT'),false);
});
test('auditoria indisponível devolve bloqueio explícito sem fingir registro',async()=>{
 const h=bancada(1,{erroSaldo:true,erroAuditoria:true});const r=await h.alterar();assert.equal(r.status,503);assert.equal(r.body.registro,null);assert.equal(r.body.enviado,false);assert.match(r.body.erro,/Não foi possível gravar a auditoria/);assert.equal(h.chamadas.some(c=>c.method==='PUT'),false);
});
test('filtro ativo é aplicado na busca por palavras e também no SKU exato',async()=>{
 for(const canal of [1,2]){
  const h=bancada(canal);
  const r=await h.enviar({acao:'buscar_componente',busca:'defletor astra'});assert.deepEqual(r.body.componentes.map(p=>p.codigo),['DEF001']);
  assert.ok(h.filtros.every(f=>f.some(([k,v])=>k==='situacao'&&v==='ativo')));
  await h.enviar({acao:'buscar_componente',busca:'DEF007'});assert.ok(h.filtros.every(f=>f.some(([k,v])=>k==='situacao'&&v==='ativo')));
  assert.equal(h.chamadas.length,0);
 }
});
test('prazo elegível e confirmado continua com um único PUT simulado, nenhuma escrita real',async()=>{
 for(const canal of [1,2]){
  const h=bancada(canal);const r=await h.alterar();assert.equal(r.status,200);assert.equal(r.body.resultado,'verificado_inicialmente');assert.equal(h.chamadas.filter(c=>c.method==='PUT').length,1);
 }
});

test('nas duas contas saldo zerado sem ficha permite envio simulado e mantém ocorrência cadastral aberta',async()=>{
 for(const canal of [1,2]){
  const h=bancada(canal,{semVinculo:true});const r=await h.alterar();
  assert.equal(r.status,200);assert.equal(r.body.ocorrencia,77);assert.match(r.body.aviso_componente,/sem saldo positivo/);
  assert.equal(h.ocorrencias[0].p_divergencia,false);assert.equal(h.ocorrencias[0].p_excecao,false);
  assert.equal(h.ocorrencias[0].p_justificativa.pendencia_cadastro,true);assert.equal(h.chamadas.filter(c=>c.method==='PUT').length,1);
 }
});
test('estoque positivo sem ficha continua bloqueado nas duas contas',async()=>{
 for(const canal of [1,2]){
  const h=bancada(canal,{semVinculo:true,saldo:{fisico:10,disponivel:10,almoxarifado:10}});const r=await h.alterar();
  assert.equal(r.status,409);assert.match(r.body.erro,/almoxarifado: 10.*Verifique com o responsável/);assert.equal(h.ocorrencias[0].p_divergencia,true);
  assert.equal(h.chamadas.some(c=>c.method==='PUT'),false);
 }
});
