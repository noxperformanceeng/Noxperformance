-- =====================================================================
-- 282 · Conta paga baixa sem esperar a nota fiscal
--  · Regra do Paulo (31/12/2026): a baixa não depende da nota. Material conferido + saída no banco = conta baixada.
--    Também libera "Registrar pagamento" à mão nesses casos.
--  · A nota continua sendo cobrada à parte (NF pendentes) e o estoque continua entrando só com a nota.
--  · Quando a nota chega, ela se liga à parcela já paga: não nasce outra conta igual. Se os valores não baterem, o sistema
--    não deixa lançar e explica o que ajustar (evita pagar em dobro).
--  · Pedido com material ainda não conferido continua como previsão.
--  · Parcelas iguais do mesmo pedido: o pagamento mais antigo baixa a parcela que vence primeiro. Contas iguais de
--    pedidos diferentes continuam pedindo que alguém escolha.
--  Para voltar atrás: reaplicar pagamento_projecao_pc e baixas_sugeridas dos SQL 271 e 278.
-- =====================================================================

create or replace function public.titulo_falta_so_nota(p_titulo bigint) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.titulos_pagar t where t.id = p_titulo and t.origem = 'pedido_compra' and t.projecao and (t.origem_ref ? 'recebimento_id'
     or exists (select 1 from public.almox_chegadas c where c.pedido_id = t.pedido_compra_id and c.conferencia_em is not null and c.conferido_em is null))) $$;
revoke execute on function public.titulo_falta_so_nota(bigint) from public, anon, authenticated;

create or replace function public.pagamento_projecao_pc() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.titulos_pagar t where t.id = new.titulo_id and t.origem = 'pedido_compra' and t.projecao) then
    if new.estornado or not public.titulo_falta_so_nota(new.titulo_id) then
      raise exception 'Esta conta ainda é previsão: o material do pedido não foi conferido pelo almoxarifado. Assim que conferir, ela é liberada, mesmo sem a nota';
    end if;
    update public.titulos_pagar set projecao = false, origem_ref = coalesce(origem_ref, '{}') || jsonb_build_object('pago_antes_nf', true) where id = new.titulo_id;
  end if;
  if not new.estornado and exists (select 1 from public.titulos_pagar t where t.id = new.titulo_id and t.projecao and t.origem_ref ? 'conta_variavel') then
    raise exception 'Este valor é só a previsão pela média. Troque pelo valor da conta que chegou e salve; depois registre o pagamento';
  end if;
  return new;
end $$;
revoke execute on function public.pagamento_projecao_pc() from public, anon, authenticated;

---------------------------------------------------------------- a nota chegou: usa a parcela que já foi paga, em vez de criar outra
create or replace function public.titulo_usa_pago_antes() returns trigger language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  select t.id into v_id from public.titulos_pagar t where t.pedido_compra_id = new.pedido_compra_id and t.origem = 'pedido_compra' and t.origem_ref ? 'pago_antes_nf' and not t.origem_ref ? 'lancado_rec'
     and not t.projecao and t.situacao <> 'cancelado' and t.parcela is not distinct from new.parcela and abs(t.valor - new.valor) <= 0.02 order by t.id limit 1;
  if v_id is null then return new; end if;
  if not coalesce(new.projecao, false) then
    update public.titulos_pagar set descricao = new.descricao, origem_ref = origem_ref || coalesce(new.origem_ref, '{}') || jsonb_build_object('lancado_rec', true) where id = v_id;
  end if;
  return null;
end $$;
revoke execute on function public.titulo_usa_pago_antes() from public, anon, authenticated;
create or replace trigger a_usa_pago_antes before insert on public.titulos_pagar
  for each row when (new.origem = 'pedido_compra' and new.pedido_compra_id is not null) execute function public.titulo_usa_pago_antes();

do $$
declare d text;
begin
  -- lançamento da nota: pula a parcela já paga e não deixa sobrar parcela paga fora da nota
  d := pg_get_functiondef('public.pc_recebimento_lancar_nucleo(bigint,jsonb,bigint)'::regprocedure);
  if d not like '%pago_antes_nf%' then
    d := replace(d, E'    returning id into v_tid;\n', E'    returning id into v_tid;\n    continue when v_tid is null;   -- SQL 282: esta parcela já estava paga e foi ligada à nota\n');
    d := replace(d, E'  update public.pedidos_compra_recebimentos set situacao_financeiro = ''lancado''', $x$  if exists (select 1 from public.titulos_pagar t where t.pedido_compra_id = p.id and t.origem_ref ? 'pago_antes_nf' and not t.origem_ref ? 'lancado_rec' and t.situacao <> 'cancelado') then
    raise exception 'Este pedido já tem parcela paga antes da nota: %. Ajuste as parcelas para que a paga fique com o mesmo número e valor.',
      (select string_agg('parcela ' || t.parcela || ' de ' || public.reais_txt(t.valor), ', ' order by t.parcela) from public.titulos_pagar t where t.pedido_compra_id = p.id and t.origem_ref ? 'pago_antes_nf' and not t.origem_ref ? 'lancado_rec' and t.situacao <> 'cancelado');
  end if;
  update public.pedidos_compra_recebimentos set situacao_financeiro = 'lancado'$x$);
    if d not like '%continue when v_tid is null%' or d not like '%pago_antes_nf%' then raise exception 'pc_recebimento_lancar_nucleo mudou: revisar'; end if;
    execute d;
  end if;

  -- baixa pelo extrato: aceita a conta que só espera a nota e casa parcelas iguais do mesmo pedido na ordem do vencimento
  d := pg_get_functiondef('public.baixas_sugeridas(date)'::regprocedure);
  if d not like '%titulo_falta_so_nota%' then
    d := replace(d, 'and not coalesce(t.projecao, false)', 'and (not coalesce(t.projecao, false) or public.titulo_falta_so_nota(t.id))');
    d := replace(d, E'  giro as (select l.id,', $x$  -- parcelas iguais do mesmo pedido: o pagamento mais antigo é da parcela que vence primeiro (SQL 282)
  cp as (select c.id, c.tid, t.pedido_compra_id pc, t.saldo, t.data_vencimento venc from c join public.titulos_pagar t on t.id = c.tid where c.conhecido),
  gl as (select cp.id, min(cp.pc) pc, min(cp.saldo) saldo from cp where not exists (select 1 from par where par.id = cp.id) group by cp.id having bool_and(cp.pc is not null) and count(distinct cp.pc) = 1),
  rl as (select gl.*, row_number() over (partition by gl.pc, gl.saldo order by l.data, l.id) n from gl join l on l.id = gl.id),
  rt as (select x.*, row_number() over (partition by x.pc, x.saldo order by x.venc, x.tid) n
           from (select distinct cp.tid, cp.pc, cp.saldo, cp.venc from cp where cp.id in (select gl.id from gl) and not exists (select 1 from c o where o.tid = cp.tid and o.id not in (select gl.id from gl))) x),
  par2 as (select par.id, par.tid, par.conhecido from par union all
           select rl.id, rt.tid, true from rl join rt on rt.pc = rl.pc and rt.saldo = rl.saldo and rt.n = rl.n where exists (select 1 from cp where cp.id = rl.id and cp.tid = rt.tid)),
  giro as (select l.id,$x$);
    d := replace(d, 'left join par on par.id = l.id', 'left join par2 par on par.id = l.id');
    if d not like '%par2 par on%' or d not like '%titulo_falta_so_nota%' or d not like '%rt.n = rl.n%' then raise exception 'baixas_sugeridas mudou: revisar'; end if;
    execute d;
  end if;

  d := pg_get_functiondef('public.extrato_estranhos(date)'::regprocedure);
  if d not like '%ainda não foi conferido%' then
    d := replace(d, $x$'A conta ainda é previsão: falta lançar a nota ou a guia para dar baixa.'$x$, $x$case when bool_or(exists (select 1 from public.titulos_pagar q where q.id = t.tid and q.origem = 'pedido_compra')) then 'O material deste pedido ainda não foi conferido no almoxarifado. Quando conferir, a conta baixa sozinha.' else 'A conta ainda é previsão: falta lançar a guia ou a conta para dar baixa.' end$x$);
    if d not like '%ainda não foi conferido%' then raise exception 'extrato_estranhos mudou: revisar'; end if;
    execute d;
  end if;
end $$;
