CREATE OR REPLACE FUNCTION public.ml_abrir_ocorrencia(p_canal bigint, p_item text, p_usuario uuid, p_pedido jsonb, p_justificativa jsonb, p_componente bigint, p_diagnostico jsonb, p_divergencia boolean, p_excecao boolean)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
 declare v_id bigint; v_link text;
 begin
 perform pg_advisory_xact_lock(hashtextextended(p_canal::text||':'||p_item,0));
 select id into v_id from ml_ocorrencias_operacionais where canal_id=p_canal and item_id=p_item and solicitante=p_usuario and pedido=p_pedido and componente_id=p_componente and estado='aberta' and usado_em is null and divergencia=p_divergencia and justificativa->>'motivo'=p_justificativa->>'motivo' and justificativa->>'observacao'=p_justificativa->>'observacao' order by id desc limit 1;
 if v_id is not null then return v_id; end if;
 insert into ml_ocorrencias_operacionais(canal_id,item_id,solicitante,pedido,justificativa,componente_id,diagnostico,divergencia,excecao)
 values(p_canal,p_item,p_usuario,p_pedido,p_justificativa,p_componente,p_diagnostico,p_divergencia,case when p_excecao then 'pendente' else 'nao_aplicavel' end)
 returning id into v_id;
 v_link:='pages/comercial/operacoes-ml2.html?canal='||p_canal||'&ocorrencia='||v_id;
 insert into recados(de_id,para_id,texto,link,prazo,automatico)
 select p_usuario,u.id,'Ocorrência ML #'||v_id||' · '||p_item||' · '||coalesce(p_diagnostico->>'descricao','Componente')||'. '||
 case when p_divergencia then 'Saldo incompatível com a falta relatada ou não confirmado: confira com o almoxarifado antes da alteração.' else 'Falta relatada compatível com o saldo registrado: investigar a causa e acompanhar a reposição.' end||
 case when p_justificativa->>'vinculado'='false' then ' Pendência cadastral: regularizar a ficha de componentes.' else '' end||
 ' Saldo registrado no almoxarifado: '||coalesce(p_diagnostico->>'almoxarifado','não confirmado')||'. Disponível ERP: '||coalesce(p_diagnostico->>'disponivel','não confirmado')||'. Observação: '||(p_justificativa->>'observacao')||
 '. A aprovação excepcional de prazo NÃO encerra esta ocorrência.',v_link,(now() at time zone 'America/Sao_Paulo')::date,true
 from usuarios u where u.ativo and (u.id=p_usuario or u.perfil_id in ('admin','estoque') or (u.perfil_id='comercial' and u.nome ilike 'CAIO%'));
 return v_id;
 end $function$
;
-- Reclassifica apenas bloqueios antigos exclusivamente cadastrais, sem decisão ou apuração.
-- O histórico original permanece no evento de auditoria; nenhuma ocorrência é encerrada.
with reclassificadas as (
 update public.ml_ocorrencias_operacionais
 set divergencia=false, excecao='nao_aplicavel',
 justificativa=justificativa||jsonb_build_object('divergencia',false,'pendencia_cadastro',true,'reclassificacao','Ficha incompleta não configura divergência de estoque; saldo será conferido novamente antes de qualquer envio.')
 where estado='aberta' and divergencia and excecao='pendente' and usado_em is null and apurado_em is null and aprovado_em is null
 and justificativa->>'vinculado'='false' and justificativa->>'motivo'='falta_componente'
 and diagnostico->>'situacao'='ativo'
 and diagnostico->'fisico'='0'::jsonb and diagnostico->'almoxarifado'='0'::jsonb and diagnostico->'disponivel'='0'::jsonb
 and diagnostico->'reservado'='0'::jsonb and diagnostico->'fora_local'='0'::jsonb
 and jsonb_typeof(diagnostico->'movimentos')='number' and (diagnostico->>'movimentos')::numeric>0
 returning id,canal_id
)
update public.recados r set texto=replace(r.texto,'Divergência/vínculo pendente: investigar antes da alteração.','Saldo registrado zerado: falta relatada compatível com o ERP. Conferir reposição e causa. Pendência cadastral: regularizar a ficha de componentes.')
from reclassificadas o where r.link='pages/comercial/operacoes-ml2.html?canal='||o.canal_id||'&ocorrencia='||o.id;
