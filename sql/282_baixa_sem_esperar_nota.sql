-- =====================================================================
-- 282 · Conta paga baixa na hora; material e nota são cobrados por fora
--  · Regra do Paulo (31/12/2026): se o pagamento saiu, a conta baixa. Não espera a nota nem a conferência do material.
--    Vale para conta de pedido de compra aprovado, na baixa pelo extrato e em "Registrar pagamento à mão".
--  · Quando o material e a nota chegam, eles se ligam à parcela já paga: não nasce outra conta igual. Se os valores não
--    baterem, o sistema não deixa lançar e explica o que ajustar (evita pagar em dobro).
--  · Nada fica esquecido: todo pedido pago sem material, sem conferência ou sem nota entra em "Compras pagas com pendência"
--    (Contas a pagar) e vira recado para o responsável, que só fecha quando a pendência acaba:
--      material não chegou até a data de entrega → compras;  chegou e não foi conferido em 1 dia → almoxarifado;
--      conferido e sem nota há 1 dia → financeiro (cobrança que já existia).  Com 3 dias de atraso, o Paulo é avisado.
--  · Conta ainda em aberto com material que não chegou ou não foi conferido leva um aviso, com o botão "Cobrar" que manda
--    recado na hora ao responsável, para decidir se paga ou se pede ao fornecedor para adiar (pedido do Paulo, 31/12).
--  · Parcelas iguais do mesmo pedido: o pagamento mais antigo baixa a parcela que vence primeiro. Contas iguais de
--    pedidos diferentes continuam pedindo que alguém escolha.
--  · Extrato: mais duas buscas por noite (22h25 e 0h25), porque boa parte dos pagamentos é feita depois das 20h25.
--  Para voltar atrás: reaplicar pagamento_projecao_pc e baixas_sugeridas dos SQL 271 e 278 e desligar 'nox-compras-pagas'.
-- =====================================================================

create or replace function public.titulo_previsao_compra(p_titulo bigint) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.titulos_pagar t join public.pedidos_compra p on p.id = t.pedido_compra_id
                  where t.id = p_titulo and t.origem = 'pedido_compra' and t.projecao and p.situacao in ('aprovado', 'enviado', 'recebido_parcial', 'recebido')) $$;
revoke execute on function public.titulo_previsao_compra(bigint) from public, anon, authenticated;

create or replace function public.pagamento_projecao_pc() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.titulos_pagar t where t.id = new.titulo_id and t.origem = 'pedido_compra' and t.projecao) then
    if new.estornado or not public.titulo_previsao_compra(new.titulo_id) then
      raise exception 'Esta conta é a previsão de um pedido de compra que não está aprovado: aprove o pedido antes de registrar o pagamento';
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

  -- baixa pelo extrato: aceita a conta de pedido aprovado que ainda espera material ou nota e casa parcelas iguais do mesmo pedido na ordem do vencimento
  d := pg_get_functiondef('public.baixas_sugeridas(date)'::regprocedure);
  if d not like '%titulo_previsao_compra%' then
    d := replace(d, 'and not coalesce(t.projecao, false)', 'and (not coalesce(t.projecao, false) or public.titulo_previsao_compra(t.id))');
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
    if d not like '%par2 par on%' or d not like '%titulo_previsao_compra%' or d not like '%rt.n = rl.n%' then raise exception 'baixas_sugeridas mudou: revisar'; end if;
    execute d;
  end if;
end $$;

---------------------------------------------------------------- compras pagas com pendência: quem cobra
alter table public.compras_config add column if not exists material_resp uuid references public.usuarios(id);
alter table public.compras_config add column if not exists conferencia_resp uuid references public.usuarios(id);
comment on column public.compras_config.material_resp is 'Quem cobra o material já pago que não chegou (SQL 282)';
comment on column public.compras_config.conferencia_resp is 'Quem confere o material já pago que chegou (SQL 282)';
update public.compras_config set
  material_resp = coalesce(material_resp, (select id from public.usuarios where ativo and perfil_id = 'rh' order by criado_em limit 1)),
  conferencia_resp = coalesce(conferencia_resp, (select id from public.usuarios where ativo and perfil_id = 'estoque' order by criado_em limit 1))
 where id = 1;

-- Uma linha por pedido aprovado, com conta paga ou em aberto, que ainda espera algo. Conta já ligada a uma entrada (recebimento) não conta.
-- pago = 0 quando nada foi pago: serve só para o aviso na conta; a cobrança automática é só do que já foi pago.
create or replace function public.compras_pendentes()
returns table (pedido_id bigint, numero text, empresa_id bigint, fornecedor text, pago numeric, pago_em date, etapa text, desde date, limite date, atrasada boolean, resp uuid)
language sql stable security definer set search_path = public as $$
  with hoje as (select (now() at time zone 'America/Sao_Paulo')::date d),
  pg as (select t.pedido_compra_id pid, sum(t.valor_pago) pago, min(t.data_pagamento) em, min(t.data_vencimento) venc from public.titulos_pagar t
          where t.origem = 'pedido_compra' and t.situacao <> 'cancelado' and not coalesce(t.origem_ref, '{}') ? 'recebimento_id' group by 1),
  b as (select p.id, p.numero, p.empresa_id, coalesce(nullif(f.nome_fantasia, ''), f.nome) forn, pg.pago, pg.em, c.conferencia_em, c.chegou_em, c.nf_prometida_ate, c.id ch,
               (select max((m.envio->'status_history'->>'date_delivered')::timestamptz) from public.ml_compras m where m.pedido_compra_id = p.id and m.envio->>'status' = 'delivered') ml_em,
               coalesce((select min(coalesce(i.data_entrega_prevista, p.data_entrega_prevista)) from public.pedidos_compra_itens i
                          where i.pedido_id = p.id and i.quantidade > coalesce(i.quantidade_recebida, 0) + coalesce(i.quantidade_cancelada, 0)), p.data_entrega_prevista, pg.em + 3, pg.venc) entrega
          from pg join public.pedidos_compra p on p.id = pg.pid left join public.fornecedores f on f.id = p.fornecedor_id
          left join lateral (select * from public.almox_chegadas a where a.pedido_id = p.id and a.conferido_em is null order by (a.conferencia_em is null) desc, a.id limit 1) c on true
         where p.situacao in ('aprovado', 'enviado', 'recebido_parcial') and coalesce(p.origem, '') <> 'tiny' and not public.pc_eh_transporte(p.id)),
  e as (select b.*, case when b.ch is not null and b.conferencia_em is not null then 'nota' when b.ch is not null or b.ml_em is not null then 'conferencia' else 'material' end et from b),
  l as (select e.*, case e.et when 'nota' then (e.conferencia_em at time zone 'America/Sao_Paulo')::date
                              when 'conferencia' then coalesce((e.chegou_em at time zone 'America/Sao_Paulo')::date, (e.ml_em at time zone 'America/Sao_Paulo')::date) else e.em end ini from e)
  select l.id, l.numero, l.empresa_id, l.forn, l.pago, l.em, l.et, l.ini,
         case l.et when 'material' then l.entrega when 'conferencia' then l.ini + 1 else coalesce(l.nf_prometida_ate, l.ini + coalesce(k.nf_pendente_dias, 1)) end,
         (select d from hoje) > case l.et when 'material' then l.entrega when 'conferencia' then l.ini + 1 else coalesce(l.nf_prometida_ate, l.ini + coalesce(k.nf_pendente_dias, 1)) end,
         case l.et when 'material' then k.material_resp when 'conferencia' then k.conferencia_resp else k.nf_pendente_resp end
    from l left join public.compras_config k on k.id = 1;
$$;
revoke execute on function public.compras_pendentes() from public, anon, authenticated;

create or replace function public.cp_compras_pendentes() returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(x) - 'resp' || jsonb_build_object('responsavel', u.nome, 'cobrado_em',
           (select max(r.criado_em) from public.recados r where r.feito_em is null and r.link = 'pages/compras/pedidos.html?abrir=' || x.pedido_id || '&cobrar=' || x.etapa)) order by x.atrasada desc, x.limite), '[]')
    from public.compras_pendentes() x left join public.usuarios u on u.id = x.resp where (select public.pode('pagar'));
$$;
revoke execute on function public.cp_compras_pendentes() from public, anon;
grant execute on function public.cp_compras_pendentes() to authenticated;

-- Recados: um por pedido e etapa. Sem valores, porque o almoxarifado não vê preço. Fecha sozinho quando a etapa anda.
create or replace function public.compras_pagas_avisar() returns integer language plpgsql security definer set search_path = public as $$
declare v_de uuid; r record; v_n int := 0; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  if v_de is null then return 0; end if;
  update public.recados x set feito_em = now(), resposta = coalesce(x.resposta, 'Resolvido no sistema.')
   where x.feito_em is null and x.link like 'pages/compras/pedidos.html?abrir=%&pago=%'
     and not exists (select 1 from public.compras_pendentes() c where c.atrasada and c.pago > 0 and x.link = 'pages/compras/pedidos.html?abrir=' || c.pedido_id || '&pago=' || c.etapa);
  update public.recados x set feito_em = now(), resposta = coalesce(x.resposta, 'Resolvido no sistema.')
   where x.feito_em is null and x.link like 'pages/compras/pedidos.html?abrir=%&cobrar=%'
     and not exists (select 1 from public.compras_pendentes() c where x.link = 'pages/compras/pedidos.html?abrir=' || c.pedido_id || '&cobrar=' || c.etapa);
  for r in select c.* from public.compras_pendentes() c where c.atrasada and c.pago > 0 and c.etapa <> 'nota' and c.resp is not null
              and not exists (select 1 from public.recados x where x.feito_em is null and x.link = 'pages/compras/pedidos.html?abrir=' || c.pedido_id || '&pago=' || c.etapa) loop
    insert into public.recados (de_id, para_id, texto, link, prazo) values (v_de, r.resp,
      case r.etapa when 'material' then 'JÁ PAGO E NÃO CHEGOU · ' || r.numero || ' · ' || coalesce(r.fornecedor, '') || ' · entrega prevista para ' || to_char(r.limite, 'DD/MM')
             || '. Cobre o fornecedor e coloque a nova data em "Entrega prevista" no pedido; se já chegou, peça ao almoxarifado para registrar a chegada. Este recado fecha sozinho.'
           else 'JÁ PAGO E SEM CONFERÊNCIA · ' || r.numero || ' · ' || coalesce(r.fornecedor, '') || ' · chegou em ' || to_char(r.desde, 'DD/MM')
             || '. Confira o material em Estoque › Recebimento. Este recado fecha sozinho quando a conferência for feita.' end,
      'pages/compras/pedidos.html?abrir=' || r.pedido_id || '&pago=' || r.etapa, v_hoje);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke execute on function public.compras_pagas_avisar() from public, anon, authenticated;

-- Botão "Cobrar" do aviso: recado na hora ao responsável, em nome de quem clicou. Fecha sozinho quando a etapa anda.
create or replace function public.compra_cobrar(p_pedido bigint) returns text language plpgsql security definer set search_path = public as $$
declare c record; v_link text; v_nome text; v_venc date;
begin
  if not (select public.pode('pagar', 'editar')) then raise exception 'Sem permissão no Contas a pagar'; end if;
  select * into c from public.compras_pendentes() where pedido_id = p_pedido;
  if c.pedido_id is null or c.etapa = 'nota' then raise exception 'O material deste pedido já foi conferido'; end if;
  select split_part(nome, ' ', 1) into v_nome from public.usuarios where id = c.resp and ativo;
  if v_nome is null then raise exception 'Não há responsável definido para cobrar'; end if;
  v_link := 'pages/compras/pedidos.html?abrir=' || p_pedido || '&cobrar=' || c.etapa;
  if exists (select 1 from public.recados where link = v_link and feito_em is null) then raise exception 'Já existe um recado aberto para % sobre este pedido', v_nome; end if;
  select min(data_vencimento) into v_venc from public.titulos_pagar where pedido_compra_id = p_pedido and situacao in ('aberto', 'programado', 'parcial');
  insert into public.recados (de_id, para_id, texto, link, prazo, etiquetas) values (auth.uid(), c.resp,
    'PRECISO SABER HOJE · ' || c.numero || ' · ' || coalesce(c.fornecedor, '')
      || case c.etapa when 'material' then ' · o material não chegou (entrega prevista para ' || to_char(c.limite, 'DD/MM') || ')' else ' · o material chegou em ' || to_char(c.desde, 'DD/MM') || ' e não foi conferido' end
      || coalesce('. A conta vence em ' || to_char(v_venc, 'DD/MM'), '')
      || case c.etapa when 'material' then '. Confirme a data com o fornecedor, atualize a entrega prevista no pedido e responda aqui, para o financeiro decidir se paga ou se pede para adiar.'
           else '. Confira o material em Estoque › Recebimento e responda aqui se está tudo certo, para o financeiro decidir se paga.' end,
    v_link, (now() at time zone 'America/Sao_Paulo')::date, array['urgente']);
  return v_nome;
end $$;
revoke execute on function public.compra_cobrar(bigint) from public, anon;
grant execute on function public.compra_cobrar(bigint) to authenticated;

create or replace function public.compra_paga_recado_protege() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.link is null or new.link not like 'pages/compras/pedidos.html?abrir=%&pago=%' or old.feito_em is not null or new.feito_em is null then return new; end if;
  if auth.uid() is null or (select public.eh_admin()) then return new; end if;
  if exists (select 1 from public.compras_pendentes() c where c.atrasada and c.pago > 0 and new.link = 'pages/compras/pedidos.html?abrir=' || c.pedido_id || '&pago=' || c.etapa) then
    raise exception 'Este recado se fecha sozinho: atualize a entrega prevista no pedido, registre a chegada ou confira o material.';
  end if;
  return new;
end $$;
revoke execute on function public.compra_paga_recado_protege() from public, anon, authenticated;
create or replace trigger compra_paga_recado_protege before update on public.recados for each row execute function public.compra_paga_recado_protege();

select cron.schedule('nox-compras-pagas', '10 11-21 * * 1-5', 'select public.compras_pagas_avisar()');
select cron.schedule('nox-itau-extrato', '25 1,3,11-23/2 * * *', $c$select public.integracao_disparar('itau-extrato', '{"acao":"buscar"}'::jsonb)$c$);
select cron.schedule('nox-inter-extrato', '35 1,3,11-23/2 * * *', $c$select public.integracao_disparar('inter-extrato', '{"acao":"buscar"}'::jsonb)$c$);
select cron.schedule('nox-baixa-extrato', '45 1,3,11-23/2 * * *', 'select public.baixa_extrato_automatica()');
