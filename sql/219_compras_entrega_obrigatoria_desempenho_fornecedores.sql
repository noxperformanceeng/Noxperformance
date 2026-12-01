-- =====================================================================
-- 219 · Compras: data prevista de entrega obrigatória + desempenho de fornecedores
--
-- O que muda (linguagem de negócio):
-- 1) Nenhuma OC vai para aprovação sem DATA PREVISTA DE ENTREGA — em todas, inclusive
--    frete, coleta e serviço. E a data precisa dizer DE ONDE VEIO: orçamento do fornecedor,
--    cotação (prazo informado pelo fornecedor), anúncio do Mercado Livre ou "combinado com
--    <nome>" (WhatsApp/telefone). OC gerada da cotação com prazo já entra como "cotação".
--    Mercado Livre é exceção: quem informa a data é o sistema — quando a compra se liga à OC,
--    a previsão de entrega do ML vira a data prevista e a data prometida.
-- 2) Na aprovação, a data vira a DATA PROMETIDA e fica congelada. Se o fornecedor remarcar,
--    a nova data é registrada no histórico da OC, mas o atraso conta da data prometida.
-- 3) Tela nova "Desempenho de fornecedores" (Compras): por fornecedor, entregas no prazo,
--    dias de atraso, entregas completas, devoluções e preço da NF × OC, com nota de 0 a 100
--    e o histórico de cada OC. A chegada é a data registrada pelo almoxarifado (chegada ou
--    entrada da NF); no Mercado Livre, a data de entrega informada pelo ML.
-- OCs importadas do Tiny ficam de fora das travas e da nota.
-- Idempotente, sem drop. Para desfazer: reaplicar pc_pendencias e pc_exige_categoria do 202/214.
-- =====================================================================

alter table public.pedidos_compra add column if not exists data_entrega_origem text;    -- orcamento | cotacao | anuncio_ml | combinado
alter table public.pedidos_compra add column if not exists data_entrega_contato text;   -- com quem foi combinado (quando 'combinado')
alter table public.pedidos_compra add column if not exists data_entrega_prometida date; -- congelada na aprovação
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'pedidos_compra_entrega_origem_ck') then
    alter table public.pedidos_compra add constraint pedidos_compra_entrega_origem_ck
      check (data_entrega_origem is null or data_entrega_origem in ('orcamento', 'cotacao', 'anuncio_ml', 'combinado'));
  end if;
end $$;

-- ---------- 1) pendências da OC: data prevista e origem passam a travar ----------
create or replace function public.pc_pendencias(p_id bigint)
 returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x), '[]') from (
    select jsonb_build_object('id', 'sem_categoria', 'bloqueia', true, 'texto', count(*) || ' item(ns) sem categoria financeira válida (vazia, de grupo ou inativa): ' || string_agg(i.descricao, ', ')) x
      from public.pedidos_compra_itens i where i.pedido_id = p_id
       and (i.categoria_financeira_id is null or not exists (select 1 from public.categorias_financeiras c
             where c.id = i.categoria_financeira_id and c.aceita_lancamento and c.situacao = 'ativo')) having count(*) > 0
    union all
    select jsonb_build_object('id', 'avulso', 'bloqueia', true, 'texto', 'Item sem cadastro aguardando liberação: ' || array_to_string(public.pc_avulsos_pendentes(p_id), ', '))
     where cardinality(public.pc_avulsos_pendentes(p_id)) > 0
    union all
    select jsonb_build_object('id', 'antecipado_incompleto', 'bloqueia', true, 'texto', 'Pagamento antecipado: informe "Pagar até" (ou a data em que já pagou)')
      from public.pedidos_compra p where p.id = p_id and p.pagamento_antecipado and p.pagamento_data is null and not public.pc_eh_ml(p_id)
    union all
    select jsonb_build_object('id', 'sem_forma', 'bloqueia', true, 'texto', 'Sem forma de pagamento (Pix, boleto, cartão…)')
      from public.pedidos_compra p where p.id = p_id and p.forma_pagamento_id is null
    union all
    select jsonb_build_object('id', 'ml_sem_link', 'bloqueia', true, 'texto', 'Cole o link do anúncio do Mercado Livre')
      from public.pedidos_compra p where p.id = p_id and public.pc_eh_ml(p_id) and coalesce(p.origem, 'sistema') <> 'tiny'
       and coalesce(trim(p.ml_link), '') = '' and p.situacao in ('rascunho', 'recusado')
    union all
    select jsonb_build_object('id', 'orcamento_divergente', 'bloqueia', false, 'texto', 'Preço diferente do orçamento do fornecedor' ||
           coalesce(' nº ' || max(a.leitura->>'numero_orcamento'), '') || ': ' ||
           string_agg(i.descricao || ' R$ ' || replace(to_char(i.valor_unitario, 'FM999999990.00'), '.', ',') || ' na OC × R$ '
                      || replace(to_char((l->>'valor_unitario')::numeric, 'FM999999990.00'), '.', ',') || ' no orçamento', '; '))
      from (select * from public.pedidos_compra_anexos where pedido_id = p_id and leitura is not null order by lido_em desc limit 1) a
      cross join lateral jsonb_array_elements(coalesce(a.leitura->'itens', '[]')) l
      join public.pedidos_compra_itens i on i.pedido_id = p_id and i.id = (l->>'item_id')::bigint
     where abs(i.valor_unitario - (l->>'valor_unitario')::numeric) > greatest(0.01, 0.005 * (l->>'valor_unitario')::numeric)
    having count(*) > 0
    union all
    select jsonb_build_object('id', 'produto_sem_categoria', 'bloqueia', false, 'texto', 'Produto sem categoria no cadastro: ' || string_agg(distinct coalesce(pr.codigo, pr.descricao), ', '))
      from public.pedidos_compra_itens i join public.produtos pr on pr.id = i.produto_id
     where i.pedido_id = p_id and pr.categoria_financeira_id is null and not i.uso_consumo and i.servico_id is null having count(*) > 0
    union all
    select jsonb_build_object('id', 'aumento_preco', 'bloqueia', false, 'texto', 'Preço acima da última compra: ' ||
           string_agg((a->>'descricao') || ' R$ ' || replace(to_char((a->>'ultimo')::numeric, 'FM999999990.00'), '.', ',') || ' → R$ ' || replace(to_char((a->>'atual')::numeric, 'FM999999990.00'), '.', ',')
                      || ' (+' || replace(a->>'pct', '.', ',') || '%)', '; '))
      from jsonb_array_elements(public.pc_aumentos(p_id)) a having count(*) > 0
    union all
    select jsonb_build_object('id', 'sem_condicao', 'bloqueia', false, 'texto', 'Sem condição de pagamento')
      from public.pedidos_compra p where p.id = p_id and p.condicao_pagamento_id is null and coalesce(cardinality(p.prazo_livre_dias), 0) = 0 and not public.pc_eh_ml(p_id)
    union all
    select jsonb_build_object('id', 'sem_entrega', 'bloqueia', true, 'texto', 'Informe a data prevista de entrega (obrigatória, também em frete, coleta e serviço)')
      from public.pedidos_compra p where p.id = p_id and p.data_entrega_prevista is null and coalesce(p.origem, 'sistema') <> 'tiny'
       and not public.pc_eh_ml(p_id)
    union all
    select jsonb_build_object('id', 'entrega_sem_origem', 'bloqueia', true, 'texto', 'Informe de onde veio a data de entrega (orçamento, cotação, anúncio do ML ou combinado com quem)')
      from public.pedidos_compra p where p.id = p_id and p.data_entrega_prevista is not null and coalesce(p.origem, 'sistema') <> 'tiny'
       and p.situacao in ('rascunho', 'recusado')
       and (p.data_entrega_origem is null or (p.data_entrega_origem = 'combinado' and coalesce(trim(p.data_entrega_contato), '') = ''))
       and not exists (select 1 from public.cotacoes_compra_fornecedores cf where cf.pedido_id = p.id and cf.prazo_entrega_dias is not null)
       and not public.pc_eh_ml(p_id)
    union all
    select jsonb_build_object('id', 'cotacao_obrigatoria', 'bloqueia', not public.eh_admin() and p.cotacao_dispensa_pedido is null, 'texto',
           case when p.cotacao_dispensa_pedido is not null
                then 'SEM COTAÇÃO · dispensa pedida pelo comprador: ' || coalesce(p.cotacao_dispensa_pedido->>'motivo', '')
                     || ' · aprovar este pedido = dispensar a cotação (fica registrado em nome de quem aprovar)'
                else 'Compra de R$' || replace(replace(replace(to_char(p.valor_total, 'FM999,999,990.00'), ',', '#'), '.', ','), '#', '.')
           || ' (a partir de R$' || replace(replace(replace(to_char(cfg.minimo, 'FM999,999,990.00'), ',', '#'), '.', ','), '#', '.')
           || case when public.pc_eh_ml(p_id) then '): no Mercado Livre, informe ou anexe no pedido os outros orçamentos (outras lojas e preços)'
                   else ') precisa passar pela COTAÇÃO. Dispensa: recompra sem aumento de preço, pagamento antecipado/urgente, liberação da diretoria ou "Pedir dispensa à diretoria"' end end)
      from public.pedidos_compra p
      cross join lateral (select coalesce(max(cotacao_valor_minimo), 500) minimo from public.compras_config) cfg
     where p.id = p_id and public.pc_dispensa_cotacao(p_id) is null
  ) z where (select public.pode('compras'))
$$;

-- ---------- 2) trava no banco + data prometida congelada na aprovação ----------
create or replace function public.pc_exige_categoria()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_itens text;
begin
  if new.situacao in ('em_aprovacao', 'aprovado') and old.situacao in ('rascunho', 'recusado', 'em_aprovacao')
     and coalesce(new.origem, '') <> 'tiny' then
    select string_agg(descricao, ', ') into v_itens from public.pedidos_compra_itens where pedido_id = new.id and categoria_financeira_id is null;
    if v_itens is not null then
      raise exception 'Item sem categoria financeira: %. Escolha a categoria antes de mandar para aprovação.', v_itens;
    end if;
    if not public.pc_eh_ml(new.id) and new.data_entrega_prevista is null then
      raise exception 'Informe a data prevista de entrega antes de mandar para aprovação (obrigatória em todas as OCs).';
    end if;
    if new.data_entrega_origem is null and exists (select 1 from public.cotacoes_compra_fornecedores cf where cf.pedido_id = new.id and cf.prazo_entrega_dias is not null) then
      new.data_entrega_origem := 'cotacao';
    end if;
    if not public.pc_eh_ml(new.id) and (new.data_entrega_origem is null or (new.data_entrega_origem = 'combinado' and coalesce(trim(new.data_entrega_contato), '') = '')) then
      raise exception 'Informe de onde veio a data de entrega (orçamento, cotação, anúncio do ML ou combinado com quem).';
    end if;
  end if;
  -- aprovada: a data prevista vira a data prometida (não muda mais)
  if new.situacao = 'aprovado' and old.situacao is distinct from 'aprovado' and new.data_entrega_prometida is null then
    new.data_entrega_prometida := new.data_entrega_prevista;
  end if;
  return new;
end $$;
revoke execute on function public.pc_exige_categoria() from public, anon, authenticated;

-- Remarcação depois da aprovação fica no histórico da OC (o atraso conta da data prometida)
create or replace function public.pc_entrega_remarcada()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.data_entrega_prometida is not null and new.data_entrega_prevista is distinct from old.data_entrega_prevista then
    perform public.pc_evento(new.id, 'entrega_remarcada', 'Previsão de entrega mudou de ' || coalesce(to_char(old.data_entrega_prevista, 'DD/MM/YYYY'), '—')
      || ' para ' || coalesce(to_char(new.data_entrega_prevista, 'DD/MM/YYYY'), '—') || ' · a data prometida continua ' || to_char(new.data_entrega_prometida, 'DD/MM/YYYY'));
  end if;
  return new;
end $$;
revoke execute on function public.pc_entrega_remarcada() from public, anon, authenticated;

-- Mercado Livre: a primeira previsão de entrega que o ML informa (compra ligada à OC) vira a data prometida
create or replace function public.pc_ml_prometida()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.data_entrega_prometida is null and new.data_entrega_prevista is not null
     and new.situacao in ('aprovado', 'enviado', 'recebido_parcial', 'recebido') and public.pc_eh_ml(new.id) then
    new.data_entrega_prometida := new.data_entrega_prevista;
    new.data_entrega_origem := coalesce(new.data_entrega_origem, 'anuncio_ml');
  end if;
  return new;
end $$;
revoke execute on function public.pc_ml_prometida() from public, anon, authenticated;

create or replace trigger pc_ml_prometida before update of data_entrega_prevista on public.pedidos_compra
  for each row execute function public.pc_ml_prometida();

create or replace trigger pc_entrega_remarcada after update of data_entrega_prevista on public.pedidos_compra
  for each row execute function public.pc_entrega_remarcada();

-- OCs já aprovadas: a data prevista de hoje vira a prometida (ponto de partida)
update public.pedidos_compra set data_entrega_prometida = data_entrega_prevista
 where data_entrega_prometida is null and data_entrega_prevista is not null
   and situacao in ('aprovado', 'enviado', 'recebido_parcial') and coalesce(origem, 'sistema') <> 'tiny';

-- ---------- 3) desempenho de fornecedores ----------
insert into public.modulos (id, grupo, nome, ordem) values ('desempenho_fornecedores', 'compras', 'Desempenho de fornecedores', 45)
on conflict (id) do nothing;
insert into public.permissoes (perfil_id, modulo_id, nivel) values ('compras', 'desempenho_fornecedores', 'ver')
on conflict do nothing;

-- Uma linha por OC (sem Tiny, sem canceladas) com a data prometida, a chegada real e os pontos avaliados
create or replace function public.fornecedor_entregas(p_de date, p_ate date, p_fornecedor bigint default null)
returns table (pedido_id bigint, numero text, fornecedor_id bigint, data_pedido date, prometida date, chegada date,
               situacao text, atraso_dias integer, no_prazo boolean, completa boolean, devolvida boolean, preco_ok boolean,
               valor_total numeric, valor_nf numeric, origem_data text)
language sql
stable
security definer
set search_path = public
as $$
  with base as (
    select p.*, coalesce(p.data_entrega_prometida, p.data_entrega_prevista) prom,
           least((select min((c.chegou_em at time zone 'America/Sao_Paulo')::date) from public.almox_chegadas c where c.pedido_id = p.id),
                 (select min(r.data_recebimento) from public.pedidos_compra_recebimentos r where r.pedido_id = p.id and r.devolvido_em is null),
                 (select min(((m.envio->'status_history'->>'date_delivered')::timestamptz at time zone 'America/Sao_Paulo')::date)
                    from public.ml_compras m where m.pedido_compra_id = p.id and m.envio->>'status' = 'delivered')) cheg,
           (select sum(r.valor_nf) from public.pedidos_compra_recebimentos r where r.pedido_id = p.id and r.devolvido_em is null) vnf,
           exists (select 1 from public.pedidos_compra_recebimentos r where r.pedido_id = p.id and r.devolvido_em is not null) dev
      from public.pedidos_compra p
     where (select public.pode('desempenho_fornecedores'))
       and coalesce(p.origem, 'sistema') <> 'tiny' and p.situacao not in ('rascunho', 'recusado', 'em_aprovacao', 'cancelado')
       and p.data_pedido between p_de and p_ate and (p_fornecedor is null or p.fornecedor_id = p_fornecedor))
  select b.id, b.numero, b.fornecedor_id, b.data_pedido, b.prom, b.cheg, b.situacao,
         case when b.prom is null then null
              when b.cheg is not null then greatest(b.cheg - b.prom, 0)
              when current_date > b.prom then current_date - b.prom else 0 end,
         case when b.prom is null then null when b.cheg is not null then b.cheg <= b.prom when current_date > b.prom then false end,
         case when b.situacao = 'recebido' then true when b.situacao = 'recebido_parcial' or b.saldo_encerrado_em is not null then false end,
         b.dev,
         case when b.vnf is null or b.valor_total <= 0 then null else abs(b.vnf - b.valor_total) <= greatest(1, 0.02 * b.valor_total) end,
         b.valor_total, b.vnf, b.data_entrega_origem
    from base b
$$;
revoke execute on function public.fornecedor_entregas(date, date, bigint) from public, anon;
grant execute on function public.fornecedor_entregas(date, date, bigint) to authenticated;

-- Nota por fornecedor (0–100): 50% pontualidade, 20% entrega completa, 15% sem devolução, 15% preço da NF = OC
create or replace function public.fornecedores_desempenho(p_de date, p_ate date)
returns table (fornecedor_id bigint, fornecedor text, ocs integer, avaliadas integer, no_prazo integer, atrasadas integer,
               atraso_medio numeric, abertas_atrasadas integer, completas integer, devolvidas integer, preco_divergente integer,
               valor numeric, nota integer, ultima_compra date)
language sql
stable
security definer
set search_path = public
as $$
  select e.fornecedor_id, coalesce(nullif(f.nome_fantasia, ''), f.nome), count(*)::int,
         count(*) filter (where e.no_prazo is not null)::int,
         count(*) filter (where e.no_prazo)::int,
         count(*) filter (where e.no_prazo = false)::int,
         round(avg(e.atraso_dias) filter (where e.no_prazo = false), 1),
         count(*) filter (where e.no_prazo = false and e.chegada is null)::int,
         count(*) filter (where e.completa)::int,
         count(*) filter (where e.devolvida)::int,
         count(*) filter (where e.preco_ok = false)::int,
         sum(e.valor_total),
         case when count(*) filter (where e.no_prazo is not null) = 0 then null else round(100 * (
             0.50 * avg(case when e.no_prazo then 1 when e.atraso_dias <= 2 then 0.7 when e.atraso_dias <= 7 then 0.4 else 0 end) filter (where e.no_prazo is not null)
           + 0.20 * coalesce(avg(case when e.completa then 1 else 0 end) filter (where e.completa is not null), 1)
           + 0.15 * (1 - avg(case when e.devolvida then 1 else 0 end))
           + 0.15 * coalesce(avg(case when e.preco_ok then 1 else 0 end) filter (where e.preco_ok is not null), 1)))::int end,
         max(e.data_pedido)
    from public.fornecedor_entregas(p_de, p_ate) e
    join public.fornecedores f on f.id = e.fornecedor_id
   group by e.fornecedor_id, f.nome, f.nome_fantasia
$$;
revoke execute on function public.fornecedores_desempenho(date, date) from public, anon;
grant execute on function public.fornecedores_desempenho(date, date) to authenticated;

-- De onde veio a data de entrega (gravado pela tela; fora do pedido_compra_salvar)
create or replace function public.pc_entrega_origem(p_id bigint, p_origem text, p_contato text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare v_sit text;
begin
  if not public.pode('compras', 'criar') then raise exception 'Sem permissão'; end if;
  select situacao into v_sit from public.pedidos_compra where id = p_id for update;
  if v_sit is null then raise exception 'Pedido não encontrado'; end if;
  if v_sit not in ('rascunho', 'recusado', 'em_aprovacao') then raise exception 'A origem da data só muda antes da aprovação'; end if;
  if nullif(p_origem, '') is not null and p_origem not in ('orcamento', 'cotacao', 'anuncio_ml', 'combinado') then raise exception 'Origem inválida'; end if;
  update public.pedidos_compra set data_entrega_origem = nullif(p_origem, ''),
         data_entrega_contato = case when p_origem = 'combinado' then nullif(upper(trim(p_contato)), '') end
   where id = p_id;
end $$;
revoke execute on function public.pc_entrega_origem(bigint, text, text) from public, anon;
grant execute on function public.pc_entrega_origem(bigint, text, text) to authenticated;
