-- =====================================================================
-- 196 · Compra do comprador no Mercado Livre se liga sozinha à OC aprovada
--  · Fluxo: solicitação → cotação → OC aprovada (Paulo ou Leila) → o Elvis compra na conta NOXPEÇAS (ML1).
--  · O sistema passa a buscar as compras do ML a cada 30 minutos (e uma varredura de 45 dias por dia).
--  · Compra feita pelo usuário operador do Elvis no ML é ligada sozinha à OC do fornecedor MERCADO LIVRE
--    já aprovada e com o mesmo valor dos produtos (aceita até 5% ou R$ 2 de diferença; com mais de uma
--    OC possível, só liga se uma tiver o valor exato). Ao ligar:
--      - a OC passa para "Aguardando entrega", com nº do pedido ML, vendedor, valor pago, forma de
--        pagamento, parcelas e rastreio (ninguém digita nada);
--      - a linha do tempo da OC registra a compra;
--      - avisos na própria OC: valor diferente da OC, compra feita ANTES da aprovação, CNPJ diferente
--        da conta do ML, compra cancelada no ML.
--  · Compra do Elvis no ML sem OC aprovada que bata fica numa lista "compras no ML sem OC" (aviso no topo
--    da tela de pedidos). Dali: ligar à OC certa (comprador) ou ignorar com motivo (só diretoria).
--  · Compras do Paulo e da Leila (sem operador) não mudam: continuam sendo lançadas como hoje.
--  · Sem drop. Para desfazer: apagar os 2 agendamentos (nox-ml-compras*) e a chave ml_operadores.
-- =====================================================================

-- ---------- Colunas novas em ml_compras ----------
alter table public.ml_compras add column if not exists operador_id bigint;   -- usuário operador do ML que fez a compra (vazio = titular da conta)
alter table public.ml_compras add column if not exists vinculo text;         -- automatico / manual / claude
alter table public.ml_compras add column if not exists alerta text;          -- o que conferir (valor diferente, comprou antes da aprovação…)
create index if not exists ml_compras_pedido_idx on public.ml_compras (pedido_compra_id);
update public.ml_compras set operador_id = nullif(ordem->'buyer'->'operator'->>'id', '')::bigint
 where operador_id is null and ordem->'buyer'->'operator'->>'id' is not null;

-- ---------- Quem é quem: operador do ML → usuário do sistema (Elvis) ----------
insert into public.integracao_config (chave, valor)
values ('ml_operadores', '{"3574087444": "c56f9710-bda3-4fb4-9a84-0c4a3facb018"}'),
       ('ml_compras_inicio', '2026-11-01')
on conflict (chave) do nothing;

create or replace function public.ml_operador_usuario(p_operador bigint) returns uuid
language sql stable security definer set search_path = public as $$
  select nullif((select valor from integracao_config where chave = 'ml_operadores')::jsonb ->> p_operador::text, '')::uuid
$$;
revoke execute on function public.ml_operador_usuario(bigint) from public, anon, authenticated;

create or replace function public.ml_reais(v numeric) returns text language sql immutable as $$
  select 'R$ ' || replace(replace(replace(to_char(coalesce(v, 0), 'FM999,999,990.00'), ',', '#'), '.', ','), '#', '.')
$$;

-- ---------- Liga uma compra do ML a uma OC (interna) ----------
create or replace function public.ml_compra_ligar(p_ml bigint, p_pedido bigint, p_vinculo text) returns void
language plpgsql security definer set search_path = public as $$
declare c record; p record; v_emp bigint; v_aprov timestamptz; v_alertas text[] := '{}'; v_usu uuid; v_itens text;
begin
  select * into c from ml_compras where ml_order_id = p_ml for update;
  select * into p from pedidos_compra where id = p_pedido for update;
  if c is null or p is null then raise exception 'Compra ou pedido não encontrado'; end if;
  v_usu := ml_operador_usuario(c.operador_id);
  select cv.empresa_id into v_emp from ml_contas mc join canais_venda cv on cv.id = mc.canal_id where mc.id = c.conta_id;
  select max(em) into v_aprov from pedidos_compra_eventos where pedido_id = p_pedido and acao = 'aprovado';
  if abs(coalesce(c.valor_total, 0) - coalesce(p.valor_total, 0)) >= 0.01 then
    v_alertas := v_alertas || ('Valor pago no ML ' || ml_reais(c.valor_total) || coalesce(' (frete ' || ml_reais(nullif(c.frete, 0)) || ')', '') || ' diferente da OC ' || ml_reais(p.valor_total)); end if;
  if v_aprov is not null and c.data_compra < v_aprov then v_alertas := v_alertas || 'Compra feita no ML antes da aprovação da OC'::text; end if;
  if v_emp is not null and v_emp <> p.empresa_id then v_alertas := v_alertas || 'A compra saiu pela conta do ML de outro CNPJ'::text; end if;
  select string_agg(coalesce((i->>'quantidade') || '× ', '') || (i->>'titulo'), '; ') into v_itens from jsonb_array_elements(coalesce(c.itens, '[]')) i;

  update ml_compras set situacao_oc = 'lancada', pedido_compra_id = p_pedido, decidido_em = now(), vinculo = p_vinculo,
         alerta = nullif(array_to_string(v_alertas, ' · '), '') where ml_order_id = p_ml;
  update pedidos_compra set situacao = case when situacao = 'aprovado' then 'enviado' else situacao end,
         enviado_em = coalesce(enviado_em, c.data_compra), enviado_via = 'mercado_livre', enviado_para = 'PEDIDO ML ' || p_ml,
         enviado_por = coalesce(enviado_por, v_usu, auth.uid())
   where id = p_pedido;
  perform pc_evento(p_pedido, 'comprado_ml', 'Comprado no Mercado Livre (' || coalesce(c.conta_nome, 'conta ML') || ') · pedido ML ' || p_ml
    || coalesce(' · vendedor ' || c.vendedor_nome, '') || ' · ' || ml_reais(c.valor_total)
    || coalesce(' · ' || c.forma_pagamento, '') || coalesce(' ' || nullif(c.parcelas, 1) || 'x', '')
    || case p_vinculo when 'automatico' then ' · ligado sozinho pelo sistema' when 'manual' then ' · ligado à mão' else '' end
    || coalesce(' · itens: ' || left(v_itens, 300), ''),
    jsonb_build_object('ml_order_id', p_ml, 'vinculo', p_vinculo));
  if array_length(v_alertas, 1) > 0 then
    perform pc_evento(p_pedido, 'alerta_ml', '⚠ Conferir: ' || array_to_string(v_alertas, ' · '), jsonb_build_object('ml_order_id', p_ml)); end if;
end $$;
revoke execute on function public.ml_compra_ligar(bigint, bigint, text) from public, anon, authenticated;

-- ---------- Procura a OC aprovada que bate com a compra (interna) ----------
create or replace function public.ml_compra_vincular(p_ml bigint) returns bigint
language plpgsql security definer set search_path = public as $$
declare c record; v_forn bigint; v_dia date; v_ids bigint[]; v_difs numeric[]; v_ped bigint;
begin
  select * into c from ml_compras where ml_order_id = p_ml;
  if c is null or c.situacao_oc <> 'pendente' or c.pedido_compra_id is not null or c.status = 'cancelled' then return null; end if;
  if ml_operador_usuario(c.operador_id) is null then return null; end if;   -- só compras do comprador (operador cadastrado)
  select id into v_forn from fornecedores where upper(trim(nome)) = 'MERCADO LIVRE' order by id limit 1;
  v_dia := (c.data_compra at time zone 'America/Sao_Paulo')::date;
  select array_agg(id order by dif), array_agg(dif order by dif) into v_ids, v_difs from (
    select p.id, abs(coalesce(p.valor_produtos, 0) - coalesce(c.valor_produtos, 0)) dif
      from pedidos_compra p
     where p.fornecedor_id = v_forn and p.situacao in ('aprovado', 'enviado', 'recebido_parcial', 'recebido')
       and coalesce(p.origem, 'sistema') <> 'tiny'
       and p.data_pedido between v_dia - 45 and v_dia
       and not exists (select 1 from ml_compras m where m.pedido_compra_id = p.id)
       and abs(coalesce(p.valor_produtos, 0) - coalesce(c.valor_produtos, 0)) <= greatest(2, 0.05 * coalesce(c.valor_produtos, 0))) x;
  if v_ids is null then return null; end if;
  if array_length(v_ids, 1) = 1 then v_ped := v_ids[1];
  elsif v_difs[1] < 0.01 and v_difs[2] >= 0.01 then v_ped := v_ids[1];   -- várias possíveis: só a de valor exato
  else return null; end if;
  perform ml_compra_ligar(p_ml, v_ped, 'automatico');
  return v_ped;
end $$;
revoke execute on function public.ml_compra_vincular(bigint) from public, anon, authenticated;

-- ---------- Gatilhos em ml_compras ----------
create or replace function public.ml_compras_operador() returns trigger
language plpgsql set search_path = public as $$
begin
  new.operador_id := nullif(new.ordem->'buyer'->'operator'->>'id', '')::bigint;
  return new;
end $$;
create or replace trigger ml_compras_operador before insert or update of ordem on public.ml_compras
  for each row execute function public.ml_compras_operador();

create or replace function public.ml_compras_ligar_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.situacao_oc = 'pendente' and new.pedido_compra_id is null and coalesce(new.status, '') <> 'cancelled' then
    perform ml_compra_vincular(new.ml_order_id);
  elsif new.pedido_compra_id is not null and new.status = 'cancelled' and (tg_op = 'INSERT' or old.status is distinct from 'cancelled') then
    update ml_compras set alerta = concat_ws(' · ', nullif(alerta, ''), 'Compra cancelada no ML') where ml_order_id = new.ml_order_id;
    perform pc_evento(new.pedido_compra_id, 'alerta_ml', '⚠ A compra ' || new.ml_order_id || ' foi CANCELADA no Mercado Livre · confira a OC (cancelar ou comprar de novo)');
  end if;
  return null;
end $$;
create or replace trigger ml_compras_ligar after insert or update of status, situacao_oc, ordem on public.ml_compras
  for each row execute function public.ml_compras_ligar_trg();

-- OC do Mercado Livre acabou de ser aprovada: tenta ligar na hora as compras que estão esperando
create or replace function public.pc_ml_tentar_ligar() returns trigger
language plpgsql security definer set search_path = public as $$
declare x record;
begin
  if new.situacao = 'aprovado' and old.situacao is distinct from 'aprovado'
     and exists (select 1 from fornecedores f where f.id = new.fornecedor_id and upper(trim(f.nome)) = 'MERCADO LIVRE') then
    for x in select ml_order_id from ml_compras where situacao_oc = 'pendente' and pedido_compra_id is null
              and coalesce(status, '') <> 'cancelled' and operador_id is not null order by data_compra loop
      perform ml_compra_vincular(x.ml_order_id);
    end loop;
  end if;
  return null;
end $$;
create or replace trigger pc_ml_tentar_ligar after update of situacao on public.pedidos_compra
  for each row execute function public.pc_ml_tentar_ligar();

-- ---------- Para a tela: dados do ML das OCs ligadas ----------
create or replace function public.pc_ml_compras(p_pedidos bigint[])
returns table (pedido_id bigint, ml_order_id bigint, conta text, data_compra timestamptz, vendedor text, valor_total numeric, frete numeric,
               forma_pagamento text, parcelas integer, status text, envio_status text, envio_substatus text, rastreio text,
               previsao text, vinculo text, alerta text)
language sql stable security definer set search_path = public as $$
  select m.pedido_compra_id, m.ml_order_id, m.conta_nome, m.data_compra, m.vendedor_nome, m.valor_total, m.frete, m.forma_pagamento, m.parcelas,
         m.status, m.envio->>'status', m.envio->>'substatus', m.envio->>'tracking_number',
         m.envio->'shipping_option'->'estimated_delivery_time'->>'date', m.vinculo, m.alerta
    from ml_compras m
   where m.pedido_compra_id = any(p_pedidos) and (select public.pode('compras'))
$$;
revoke execute on function public.pc_ml_compras(bigint[]) from public, anon;
grant execute on function public.pc_ml_compras(bigint[]) to authenticated;

-- Compras do comprador no ML ainda sem OC
create or replace function public.ml_compras_sem_oc()
returns table (ml_order_id bigint, conta text, data_compra timestamptz, vendedor text, itens text, valor_total numeric, status text, comprador text)
language sql stable security definer set search_path = public as $$
  select m.ml_order_id, m.conta_nome, m.data_compra, m.vendedor_nome,
         (select string_agg(coalesce((i->>'quantidade') || '× ', '') || (i->>'titulo'), '; ') from jsonb_array_elements(coalesce(m.itens, '[]')) i),
         m.valor_total, m.status, (select u.nome from usuarios u where u.id = public.ml_operador_usuario(m.operador_id))
    from ml_compras m
   where m.situacao_oc = 'pendente' and m.pedido_compra_id is null and coalesce(m.status, '') <> 'cancelled'
     and public.ml_operador_usuario(m.operador_id) is not null
     and m.data_compra >= coalesce((select valor from integracao_config where chave = 'ml_compras_inicio'), '2026-11-01')::date
     and ((select public.pode('compras', 'criar')) or (select public.eh_admin()))
   order by m.data_compra desc
$$;
revoke execute on function public.ml_compras_sem_oc() from public, anon;
grant execute on function public.ml_compras_sem_oc() to authenticated;

-- Resolver uma compra sem OC: ligar à OC certa (comprador) ou ignorar com motivo (diretoria)
create or replace function public.ml_compra_resolver(p_ml bigint, p_acao text, p_pedido bigint default null, p_motivo text default null)
returns text language plpgsql security definer set search_path = public as $$
declare c record; p record;
begin
  select * into c from ml_compras where ml_order_id = p_ml;
  if c is null or c.situacao_oc <> 'pendente' or c.pedido_compra_id is not null then raise exception 'Esta compra já foi resolvida'; end if;
  if p_acao = 'ligar' then
    if not (public.pode('compras', 'alterar') or public.eh_admin()) then raise exception 'Sem permissão'; end if;
    select * into p from pedidos_compra where id = p_pedido;
    if p is null then raise exception 'Escolha a OC'; end if;
    if p.situacao not in ('aprovado', 'enviado', 'recebido_parcial', 'recebido') then raise exception 'A OC % ainda não está aprovada', p.numero; end if;
    if exists (select 1 from ml_compras m where m.pedido_compra_id = p_pedido) then raise exception 'A OC % já tem compra do ML ligada', p.numero; end if;
    perform ml_compra_ligar(p_ml, p_pedido, 'manual');
    return 'ligada';
  elsif p_acao = 'ignorar' then
    if not (public.eh_admin() or public.pode_acao('compras.aprovar')) then raise exception 'Só a diretoria pode ignorar uma compra'; end if;
    if coalesce(trim(p_motivo), '') = '' then raise exception 'Informe o motivo'; end if;
    update ml_compras set situacao_oc = 'ignorada_outro', decidido_em = now(), observacao = upper(trim(p_motivo)) where ml_order_id = p_ml;
    return 'ignorada';
  end if;
  raise exception 'Ação inválida';
end $$;
revoke execute on function public.ml_compra_resolver(bigint, text, bigint, text) from public, anon;
grant execute on function public.ml_compra_resolver(bigint, text, bigint, text) to authenticated;

-- ---------- Busca automática das compras no ML ----------
select cron.schedule('nox-ml-compras', '12,42 * * * *', $$select public.integracao_disparar('ml-compras', '{"dias":5}'::jsonb)$$);
select cron.schedule('nox-ml-compras-mes', '25 6 * * *', $$select public.integracao_disparar('ml-compras', '{"dias":45}'::jsonb)$$);

-- ---------- Liga agora o que já dá ----------
select public.ml_compra_vincular(ml_order_id) from public.ml_compras where situacao_oc = 'pendente' order by data_compra;

select public.ligar_tempo_real('ml_compras');
