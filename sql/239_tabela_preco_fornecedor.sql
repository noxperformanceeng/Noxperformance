-- =====================================================================
-- 239 · Tabela de preço aprovada por fornecedor (pedido do Paulo, 03/12/2026)
--  O que muda, em linguagem de negócio:
--  1. Cada fornecedor validado (ex.: Retitec) pode ter uma TABELA DE PREÇO: SKU, preço e validade
--     (padrão 6 meses). Só a diretoria (administradores: Paulo e Leila) aprova ou muda a tabela.
--     O comprador pode PROPOR um preço novo; a proposta cai na tela Aprovações e só vale depois do ok.
--  2. Pedido pela tabela: na fila "Aguardando compra", o comprador marca os itens da solicitação e o
--     sistema gera o pedido (um por fornecedor) já com o preço da tabela — sem digitar preço.
--  3. Pedido com TODOS os itens no preço da tabela (ou abaixo), tabela dentro da validade: a cotação é
--     dispensada sozinha, mesmo acima de R$ 500. Item fora da tabela, acima do preço ou tabela vencida:
--     volta a regra de hoje (cotação ou "Pedir dispensa à diretoria"). A aprovação do pedido continua
--     obrigatória como sempre.
--  4. Na tela Aprovações: etiqueta verde "Preço da tabela aprovada", vermelha "acima da tabela",
--     laranja "tabela vencida" e laranja "cotação com 1 fornecedor só" (não houve comparação de preço).
--     Item no preço da tabela não recebe mais o aviso de "mais caro que a última compra".
--  5. Carga inicial: os preços de serviço da ficha de usinagem (Retitec), que são os mesmos da tabela de
--     usinagem do Drive, entram como tabela aprovada da Retitec, válida por 6 meses. Itens sem preço
--     (NX57, NX48…) ficam de fora e continuam exigindo cotação.
--  Para desfazer: as colunas novas não mexem no que existe; tirar o trecho 'tabela' de
--  pc_dispensa_cotacao (marcado "SQL 239") volta a regra de cotação de antes.
-- =====================================================================

-- ---------- 1. Colunas da tabela de preço no vínculo produto × fornecedor ----------
alter table public.produto_fornecedores add column if not exists preco_tabela numeric(14,4);
alter table public.produto_fornecedores add column if not exists tabela_valida_ate date;
alter table public.produto_fornecedores add column if not exists tabela_aprovada_em timestamptz;
alter table public.produto_fornecedores add column if not exists tabela_aprovada_por uuid;
alter table public.produto_fornecedores add column if not exists tabela_proposta numeric(14,4);
alter table public.produto_fornecedores add column if not exists tabela_proposta_validade date;
alter table public.produto_fornecedores add column if not exists tabela_proposta_por uuid;
alter table public.produto_fornecedores add column if not exists tabela_proposta_em timestamptz;
alter table public.produto_fornecedores add column if not exists tabela_proposta_motivo text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'prodforn_tabela_chk') then
    alter table public.produto_fornecedores add constraint prodforn_tabela_chk
      check ((preco_tabela is null or preco_tabela >= 0) and (tabela_proposta is null or tabela_proposta >= 0));
  end if;
end $$;
create index if not exists produto_fornecedores_tabela on public.produto_fornecedores (fornecedor_id) where preco_tabela is not null;
comment on column public.produto_fornecedores.preco_tabela is 'Preço da tabela aprovada pela diretoria (dispensa cotação dentro da validade). Diferente de "preco", que é a última cotação.';

-- ---------- 2. Trava: só administrador mexe no preço de tabela ----------
create or replace function public.pf_tabela_guarda()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.eh_admin() then return coalesce(new, old); end if;   -- carga/rotina do sistema ou diretoria
  if tg_op = 'DELETE' then
    if old.preco_tabela is not null then raise exception 'Este item está na tabela de preço aprovada: só a diretoria pode tirá-lo'; end if;
    return old;
  end if;
  if (tg_op = 'INSERT' and (new.preco_tabela, new.tabela_valida_ate, new.tabela_aprovada_em, new.tabela_aprovada_por) is distinct from (null::numeric, null::date, null::timestamptz, null::uuid))
     or (tg_op = 'UPDATE' and (new.preco_tabela, new.tabela_valida_ate, new.tabela_aprovada_em, new.tabela_aprovada_por)
                              is distinct from (old.preco_tabela, old.tabela_valida_ate, old.tabela_aprovada_em, old.tabela_aprovada_por)) then
    raise exception 'Preço de tabela só a diretoria aprova. Use "Propor preço" na tela Tabelas de preço';
  end if;
  return new;
end $$;
revoke execute on function public.pf_tabela_guarda() from public, anon, authenticated;
create or replace trigger pf_tabela_guarda before insert or update or delete on public.produto_fornecedores
  for each row execute function public.pf_tabela_guarda();

-- ---------- 3. Preço de tabela vigente (uso interno) ----------
create or replace function public.pf_tabela_vigente(p_produto bigint, p_fornecedor bigint)
returns numeric language sql stable security definer set search_path = public as $$
  select preco_tabela from public.produto_fornecedores
   where produto_id = p_produto and fornecedor_id = p_fornecedor and preco_tabela is not null
     and tabela_aprovada_em is not null and tabela_valida_ate >= current_date
$$;
revoke execute on function public.pf_tabela_vigente(bigint, bigint) from public, anon, authenticated;

-- todos os itens do pedido no preço da tabela vigente do fornecedor do pedido
create or replace function public.pc_na_tabela(p_id bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.pedidos_compra_itens where pedido_id = p_id)
     and not exists (select 1 from public.pedidos_compra_itens i join public.pedidos_compra p on p.id = i.pedido_id
                      where i.pedido_id = p_id
                        and (i.produto_id is null
                             or public.pf_tabela_vigente(i.produto_id, p.fornecedor_id) is null
                             or i.valor_unitario > public.pf_tabela_vigente(i.produto_id, p.fornecedor_id) + 0.005))
$$;
revoke execute on function public.pc_na_tabela(bigint) from public, anon, authenticated;

-- ---------- 4. Definir / propor / decidir ----------
-- Diretoria grava direto. p_itens: [{produto_id, fornecedor_id, preco (null = tirar da tabela), valido_ate}]
create or replace function public.tabela_preco_definir(p_itens jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare x jsonb; n int := 0; v_preco numeric; v_val date;
begin
  if not public.eh_admin() then raise exception 'Só a diretoria aprova a tabela de preço'; end if;
  for x in select * from jsonb_array_elements(coalesce(p_itens, '[]')) loop
    v_preco := nullif(x->>'preco', '')::numeric;
    if v_preco is not null and v_preco < 0 then raise exception 'Preço inválido'; end if;
    v_val := coalesce(nullif(x->>'valido_ate', '')::date, (current_date + interval '6 months')::date);
    if v_preco is not null and v_val < current_date then raise exception 'A validade não pode ser no passado'; end if;
    insert into public.produto_fornecedores (produto_id, fornecedor_id, preco_tabela, tabela_valida_ate, tabela_aprovada_em, tabela_aprovada_por)
    values ((x->>'produto_id')::bigint, (x->>'fornecedor_id')::bigint, v_preco, case when v_preco is not null then v_val end,
            case when v_preco is not null then now() end, case when v_preco is not null then auth.uid() end)
    on conflict (produto_id, fornecedor_id) do update set
      preco_tabela = excluded.preco_tabela, tabela_valida_ate = excluded.tabela_valida_ate,
      tabela_aprovada_em = excluded.tabela_aprovada_em, tabela_aprovada_por = excluded.tabela_aprovada_por,
      tabela_proposta = null, tabela_proposta_validade = null, tabela_proposta_por = null, tabela_proposta_em = null, tabela_proposta_motivo = null;
    -- ficha de usinagem do mesmo fornecedor acompanha o preço aprovado
    if v_preco is not null then
      update public.produto_usinagem set preco_servico = v_preco
       where produto_id = (x->>'produto_id')::bigint and fornecedor_id = (x->>'fornecedor_id')::bigint and preco_servico is distinct from v_preco;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.tabela_preco_definir(jsonb) from public, anon;

-- Comprador propõe (diretoria: grava direto)
create or replace function public.tabela_preco_propor(p_produto bigint, p_fornecedor bigint, p_preco numeric, p_validade date, p_motivo text)
returns text language plpgsql security definer set search_path = public as $$
begin
  if not (public.pode('compras', 'criar') or public.eh_admin()) then raise exception 'Sem permissão'; end if;
  if p_produto is null or p_fornecedor is null then raise exception 'Escolha o produto e o fornecedor'; end if;
  if p_preco is null or p_preco < 0 then raise exception 'Informe o preço'; end if;
  if public.eh_admin() then
    perform public.tabela_preco_definir(jsonb_build_array(jsonb_build_object('produto_id', p_produto, 'fornecedor_id', p_fornecedor, 'preco', p_preco, 'valido_ate', p_validade)));
    return 'aprovado';
  end if;
  if coalesce(trim(p_motivo), '') = '' then raise exception 'Informe o motivo (ex.: reajuste combinado com o fornecedor em 03/12)'; end if;
  insert into public.produto_fornecedores (produto_id, fornecedor_id, tabela_proposta, tabela_proposta_validade, tabela_proposta_por, tabela_proposta_em, tabela_proposta_motivo)
  values (p_produto, p_fornecedor, p_preco, p_validade, auth.uid(), now(), upper(trim(p_motivo)))
  on conflict (produto_id, fornecedor_id) do update set tabela_proposta = excluded.tabela_proposta, tabela_proposta_validade = excluded.tabela_proposta_validade,
    tabela_proposta_por = excluded.tabela_proposta_por, tabela_proposta_em = excluded.tabela_proposta_em, tabela_proposta_motivo = excluded.tabela_proposta_motivo;
  return 'proposto';
end $$;
revoke execute on function public.tabela_preco_propor(bigint, bigint, numeric, date, text) from public, anon;

-- Diretoria aprova/recusa propostas (ids de produto_fornecedores)
create or replace function public.tabela_preco_decidir(p_ids bigint[], p_aprovar boolean, p_motivo text default null)
returns int language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; v_txt text;
begin
  if not public.eh_admin() then raise exception 'Só a diretoria aprova a tabela de preço'; end if;
  if not p_aprovar and coalesce(trim(p_motivo), '') = '' then raise exception 'Informe o motivo da recusa'; end if;
  for r in select pf.*, pr.codigo, pr.descricao, coalesce(nullif(f.nome_fantasia, ''), f.nome) forn
             from public.produto_fornecedores pf join public.produtos pr on pr.id = pf.produto_id join public.fornecedores f on f.id = pf.fornecedor_id
            where pf.id = any(p_ids) and pf.tabela_proposta is not null for update of pf loop
    v_txt := r.forn || ' · ' || coalesce(r.codigo || ' ', '') || r.descricao || ' · ' || coalesce('tabela ' || public.fmt_brl(r.preco_tabela) || ' → ', '')
             || 'proposto ' || public.fmt_brl(r.tabela_proposta) || coalesce(' · ' || r.tabela_proposta_motivo, '');
    if p_aprovar then
      perform public.tabela_preco_definir(jsonb_build_array(jsonb_build_object('produto_id', r.produto_id, 'fornecedor_id', r.fornecedor_id,
               'preco', r.tabela_proposta, 'valido_ate', greatest(coalesce(r.tabela_proposta_validade, (current_date + interval '6 months')::date), current_date))));
    else
      update public.produto_fornecedores set tabela_proposta = null, tabela_proposta_validade = null, tabela_proposta_por = null,
             tabela_proposta_em = null, tabela_proposta_motivo = null where id = r.id;
      if r.tabela_proposta_por is not null then
        insert into public.recados (de_id, para_id, texto, link)
        values (auth.uid(), r.tabela_proposta_por, left('PROPOSTA DE PREÇO RECUSADA · ' || v_txt || ' · MOTIVO: ' || upper(trim(p_motivo)), 2000), 'pages/compras/tabelas-preco.html');
      end if;
    end if;
    insert into public.aprovacoes_historico (tipo, registro_id, texto, valor, decisao, motivo, criado_por_registro, em, por)
    values ('tabela_preco', r.id, v_txt, r.tabela_proposta, case when p_aprovar then 'aprovado' else 'recusado' end,
            nullif(upper(trim(coalesce(p_motivo, ''))), ''), r.tabela_proposta_por, now(), auth.uid());
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.tabela_preco_decidir(bigint[], boolean, text) from public, anon;

-- ---------- 5. Pedido pela tabela, direto da fila de solicitações ----------
create or replace function public.pc_gerar_pela_tabela(p_itens bigint[], p_empresa integer)
returns bigint[] language plpgsql security definer set search_path = public as $$
declare n int; v_falta text; f record; v_ped bigint; v_peds bigint[] := '{}'; v_scs text; v_its jsonb;
begin
  if not public.pode('compras', 'criar') then raise exception 'Sem permissão para incluir pedidos de compra'; end if;
  if p_empresa is null then raise exception 'Escolha a empresa do pedido'; end if;
  if coalesce(array_length(p_itens, 1), 0) = 0 then raise exception 'Marque pelo menos um item'; end if;
  perform 1 from public.solicitacoes_compra_itens where id = any(p_itens) for update;
  select count(*) into n from public.solicitacoes_compra_itens i join public.solicitacoes_compra s on s.id = i.solicitacao_id
    left join public.pedidos_compra p on p.id = i.pedido_id left join public.cotacoes_compra c on c.id = i.cotacao_id
   where i.id = any(p_itens) and s.situacao = 'aprovado' and (i.pedido_id is null or p.situacao = 'cancelado') and coalesce(c.situacao, '') <> 'aberta';
  if n <> (select count(distinct x) from unnest(p_itens) x) then
    raise exception 'Algum item não está mais disponível (solicitação não aprovada, já virou pedido ou está em cotação). Atualize a tela.';
  end if;
  -- cada item vai para o fornecedor de menor preço de tabela vigente
  create temp table if not exists _tab (item_id bigint, fornecedor_id bigint, preco numeric) on commit drop;
  delete from _tab;
  insert into _tab
  select i.id, t.fornecedor_id, t.preco_tabela
    from public.solicitacoes_compra_itens i
    left join lateral (select pf.fornecedor_id, pf.preco_tabela from public.produto_fornecedores pf join public.fornecedores fo on fo.id = pf.fornecedor_id
                        where pf.produto_id = coalesce(i.produto_id, i.peca_id) and pf.preco_tabela is not null and pf.tabela_aprovada_em is not null
                          and pf.tabela_valida_ate >= current_date and fo.situacao = 'ativo'
                        order by pf.preco_tabela, pf.fornecedor_id limit 1) t on true
   where i.id = any(p_itens);
  select string_agg(coalesce(pr.codigo, i.descricao, 'item'), ', ') into v_falta
    from _tab t join public.solicitacoes_compra_itens i on i.id = t.item_id left join public.produtos pr on pr.id = coalesce(i.produto_id, i.peca_id)
   where t.fornecedor_id is null;
  if v_falta is not null then
    raise exception 'Sem tabela de preço aprovada e vigente: % — desmarque esses itens e faça cotação (ou peça o preço à diretoria em Tabelas de preço)', v_falta;
  end if;
  for f in select distinct t.fornecedor_id, fo.contato, fo.email, fo.telefone from _tab t join public.fornecedores fo on fo.id = t.fornecedor_id order by 1 loop
    select string_agg(distinct s.numero, ', '),
           jsonb_agg((case when i.peca_id is not null then '{"tipo_item":"servico_usinagem"}'::jsonb else '{}'::jsonb end) || jsonb_build_object(
             'produto_id', coalesce(i.produto_id, i.peca_id), 'servico_id', i.servico_id, 'unidade', i.unidade, 'quantidade', i.quantidade,
             'valor_unitario', t.preco, 'codigo_fornecedor', pf.codigo_fornecedor,
             'observacao', s.numero || ' · PREÇO DA TABELA' || case when i.urgencia in ('alta', 'urgente') then ' · ' || upper(i.urgencia) else '' end || coalesce(' · ' || i.observacao, ''))
             order by s.id, i.id)
      into v_scs, v_its
      from _tab t join public.solicitacoes_compra_itens i on i.id = t.item_id join public.solicitacoes_compra s on s.id = i.solicitacao_id
      left join public.produto_fornecedores pf on pf.produto_id = coalesce(i.produto_id, i.peca_id) and pf.fornecedor_id = t.fornecedor_id
     where t.fornecedor_id = f.fornecedor_id;
    v_ped := public.pedido_compra_salvar(jsonb_build_object('empresa_id', p_empresa, 'fornecedor_id', f.fornecedor_id,
               'contato_fornecedor', f.contato, 'email_fornecedor', f.email, 'whatsapp_fornecedor', f.telefone,
               'observacoes_internas', 'GERADO PELA TABELA DE PREÇO APROVADA · SOLICITAÇÕES ' || v_scs), v_its);
    update public.solicitacoes_compra_itens set pedido_id = v_ped where id in (select item_id from _tab where fornecedor_id = f.fornecedor_id);
    perform public.pc_evento(v_ped, 'tabela', 'Gerado pela tabela de preço aprovada (solicitações ' || v_scs || ')', jsonb_build_object('itens_solicitacao', p_itens));
    v_peds := v_peds || v_ped;
  end loop;
  return v_peds;
end $$;
revoke execute on function public.pc_gerar_pela_tabela(bigint[], integer) from public, anon;

-- ---------- 6. Regra da cotação: tabela aprovada dispensa (SQL 239) ----------
do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('public.pc_dispensa_cotacao(bigint)'::regprocedure), E'\r\n', E'\n');
  if position('pc_na_tabela' in d) = 0 then
    n := replace(d, '    when exists (select 1 from public.cotacoes_compra_fornecedores cf where cf.pedido_id = p.id) then ''cotacao''',
                    '    when not public.pc_eh_ml(p.id) and public.pc_na_tabela(p.id) then ''tabela''   /* SQL 239 */
    when exists (select 1 from public.cotacoes_compra_fornecedores cf where cf.pedido_id = p.id) then ''cotacao''');
    if n = d then raise exception 'pc_dispensa_cotacao: trecho não encontrado'; end if;
    execute n;
  end if;
  d := replace(pg_get_functiondef('public.pc_pendencias(bigint)'::regprocedure), E'\r\n', E'\n');
  if position('preço da tabela aprovada' in d) = 0 then
    n := replace(d, 'Dispensa: recompra sem aumento de preço', 'Dispensa: preço da tabela aprovada, recompra sem aumento de preço');
    if n = d then raise exception 'pc_pendencias: trecho não encontrado'; end if;
    execute n;
  end if;
end $$;

-- ---------- 7. Avisos da aprovação com a tabela de preço (refaz a função do SQL 234) ----------
create or replace function public.pc_alertas_aprovacao(p_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  c jsonb; r jsonb := '[]'; n int; m numeric; det jsonb; v_comp int; v_sem int; v_subiu boolean := false;
  v_forn bigint; v_tab int := 0; v_tab_tot int; v_na_tab bigint[] := '{}'; v_cot text; v_nforn int;
begin
  if not (select public.pode('compras')) then return '[]'; end if;
  select fornecedor_id into v_forn from public.pedidos_compra where id = p_id;

  -- 7.1 tabela de preço aprovada do fornecedor
  select count(*) filter (where vig is not null and i.valor_unitario <= vig + 0.005), count(*),
         coalesce(array_agg(i.id) filter (where vig is not null and i.valor_unitario <= vig + 0.005), '{}')
    into v_tab, v_tab_tot, v_na_tab
    from public.pedidos_compra_itens i cross join lateral (select public.pf_tabela_vigente(i.produto_id, v_forn) vig) t
   where i.pedido_id = p_id and i.valor_unitario > 0;
  select count(*), jsonb_agg(coalesce(pr.codigo || ' · ', '') || pr.descricao || ': tabela ' || public.fmt_brl(pf.preco_tabela) || ', na OC ' || public.fmt_brl(i.valor_unitario)
                             || ' (+' || replace(round((i.valor_unitario / nullif(pf.preco_tabela, 0) - 1) * 100, 1)::text, '.', ',') || '%)')
    into n, det
    from public.pedidos_compra_itens i join public.produto_fornecedores pf on pf.produto_id = i.produto_id and pf.fornecedor_id = v_forn
    join public.produtos pr on pr.id = i.produto_id
   where i.pedido_id = p_id and pf.preco_tabela is not null and pf.tabela_aprovada_em is not null and pf.tabela_valida_ate >= current_date
     and i.valor_unitario > pf.preco_tabela + 0.005;
  if n > 0 then
    r := r || jsonb_build_object('nivel', 'erro', 'texto', n || ' item(ns) acima da tabela de preço aprovada', 'detalhes', det);
  end if;
  if v_tab > 0 then
    r := r || jsonb_build_object('nivel', 'ok', 'texto', case when v_tab = v_tab_tot then 'Preço da tabela aprovada' || case when v_tab > 1 then ' (todos os ' || v_tab || ' itens)' else '' end
                                                             else v_tab || ' de ' || v_tab_tot || ' itens no preço da tabela aprovada' end);
  end if;
  select count(*), jsonb_agg(coalesce(pr.codigo || ' · ', '') || pr.descricao || ': tabela venceu em ' || to_char(pf.tabela_valida_ate, 'DD/MM/YYYY'))
    into n, det
    from public.pedidos_compra_itens i join public.produto_fornecedores pf on pf.produto_id = i.produto_id and pf.fornecedor_id = v_forn
    join public.produtos pr on pr.id = i.produto_id
   where i.pedido_id = p_id and pf.preco_tabela is not null and pf.tabela_valida_ate < current_date;
  if n > 0 then
    r := r || jsonb_build_object('nivel', 'alerta', 'texto', 'Tabela de preço vencida em ' || n || ' item(ns) — renovar em Tabelas de preço', 'detalhes', det);
  end if;

  -- 7.2 última compra (sistema + Tiny) — itens no preço da tabela ficam de fora
  c := coalesce((select jsonb_agg(x) from jsonb_array_elements(public.pc_comparar_precos(p_id)) x
                  where not ((x->>'item_id')::bigint = any(v_na_tab))), '[]');
  select count(*), max((x->>'pct')::numeric),
         jsonb_agg((x->>'descricao') || ': ' || public.fmt_brl((x->>'ref')::numeric) || ' → ' || public.fmt_brl((x->>'atual')::numeric)
                   || ' (+' || replace((x->>'pct'), '.', ',') || '%) · última: ' || coalesce(x->>'ref_fornecedor', '') || ', '
                   || to_char((x->>'ref_data')::date, 'DD/MM/YYYY') || ' (' || (x->>'ref_origem') || ')' order by (x->>'pct')::numeric desc)
    into n, m, det
    from jsonb_array_elements(c) x where x->>'ref' is not null and (x->>'atual')::numeric > (x->>'ref')::numeric + 0.005;
  if n > 0 then
    v_subiu := true;
    r := r || jsonb_build_object('nivel', case when m >= 10 then 'erro' else 'alerta' end,
      'texto', n || case when n = 1 then ' item mais caro' else ' itens mais caros' end || ' que a última compra (até +' || replace(m::text, '.', ',') || '%)',
      'detalhes', det);
  end if;
  select count(*), min((x->>'pct')::numeric),
         jsonb_agg((x->>'descricao') || ': ' || public.fmt_brl((x->>'ref')::numeric) || ' → ' || public.fmt_brl((x->>'atual')::numeric)
                   || ' (' || replace((x->>'pct'), '.', ',') || '%) · última: ' || coalesce(x->>'ref_fornecedor', '') || ', '
                   || to_char((x->>'ref_data')::date, 'DD/MM/YYYY') || ' (' || (x->>'ref_origem') || ')')
    into n, m, det
    from jsonb_array_elements(c) x where x->>'ref' is not null and (x->>'atual')::numeric <= (x->>'ref')::numeric * 0.7;
  if n > 0 then
    r := r || jsonb_build_object('nivel', 'alerta',
      'texto', n || ' item(ns) bem abaixo da última compra (até ' || replace(m::text, '.', ',') || '%) — conferir se é o mesmo item', 'detalhes', det);
  end if;
  select count(*) filter (where x->>'ref' is not null), count(*) filter (where x->>'ref' is null),
         jsonb_agg(x->>'descricao') filter (where x->>'ref' is null)
    into v_comp, v_sem, det from jsonb_array_elements(c) x;
  if v_comp > 0 and not v_subiu then
    r := r || jsonb_build_object('nivel', 'ok', 'texto', 'Preço igual ou menor que a última compra'
      || case when v_comp > 1 then ' (' || v_comp || ' itens)' else '' end);
  end if;
  if v_sem > 0 then
    r := r || jsonb_build_object('nivel', 'info', 'texto', v_sem || ' item(ns) sem compra anterior para comparar', 'detalhes', det);
  end if;

  -- 7.3 cotação
  select max(cc.numero), max((select count(*) from public.cotacoes_compra_fornecedores x where x.cotacao_id = cf.cotacao_id))
    into v_cot, v_nforn
    from public.cotacoes_compra_fornecedores cf join public.cotacoes_compra cc on cc.id = cf.cotacao_id where cf.pedido_id = p_id;
  if v_cot is not null and v_nforn = 1 and not public.pc_na_tabela(p_id) then
    r := r || jsonb_build_object('nivel', 'alerta', 'texto', 'Cotação ' || v_cot || ' com 1 fornecedor só — não houve comparação de preço');
  end if;
  select count(*), jsonb_agg(coalesce(pr.codigo || ' · ', '') || i.descricao || ': cotado ' || public.fmt_brl(cp.valor_unitario) || ', na OC ' || public.fmt_brl(i.valor_unitario))
    into n, det
    from public.cotacoes_compra_fornecedores cf
    join public.cotacoes_compra_itens ci on ci.cotacao_id = cf.cotacao_id
    join public.cotacoes_compra_precos cp on cp.cotacao_forn_id = cf.id and cp.cotacao_item_id = ci.id and cp.valor_unitario > 0
    join public.pedidos_compra_itens i on i.pedido_id = p_id and i.produto_id is not distinct from ci.produto_id and i.servico_id is not distinct from ci.servico_id
     and (ci.produto_id is not null or ci.servico_id is not null or public.pc_chave_item(ci.descricao) = public.pc_chave_item(i.descricao))
    left join public.produtos pr on pr.id = i.produto_id
   where cf.pedido_id = p_id and i.valor_unitario > cp.valor_unitario + 0.005;
  if n > 0 then
    r := r || jsonb_build_object('nivel', 'erro', 'texto', n || ' item(ns) com preço acima do que o fornecedor cotou', 'detalhes', det);
  end if;
  select count(*), jsonb_agg(coalesce(pr.codigo || ' · ', '') || i.descricao || ': na OC ' || public.fmt_brl(i.valor_unitario) || ' · '
                   || coalesce(nullif(fo.nome_fantasia, ''), fo.nome) || ' cotou ' || public.fmt_brl(o.valor_unitario)
                   || coalesce(' · motivo da escolha: ' || nullif(ci.motivo_escolha, ''), ''))
    into n, det
    from public.cotacoes_compra_fornecedores cf
    join public.cotacoes_compra_itens ci on ci.cotacao_id = cf.cotacao_id
    join public.pedidos_compra_itens i on i.pedido_id = p_id and i.produto_id is not distinct from ci.produto_id and i.servico_id is not distinct from ci.servico_id
     and (ci.produto_id is not null or ci.servico_id is not null or public.pc_chave_item(ci.descricao) = public.pc_chave_item(i.descricao))
    left join public.produtos pr on pr.id = i.produto_id
    cross join lateral (select cp2.valor_unitario, cf2.fornecedor_id from public.cotacoes_compra_precos cp2
                          join public.cotacoes_compra_fornecedores cf2 on cf2.id = cp2.cotacao_forn_id
                         where cp2.cotacao_item_id = ci.id and cf2.id <> cf.id and cp2.valor_unitario > 0
                         order by cp2.valor_unitario limit 1) o
    join public.fornecedores fo on fo.id = o.fornecedor_id
   where cf.pedido_id = p_id and o.valor_unitario < i.valor_unitario - 0.005;
  if n > 0 then
    r := r || jsonb_build_object('nivel', 'alerta', 'texto', 'Outro fornecedor cotou mais barato em ' || n || ' item(ns)', 'detalhes', det);
  end if;

  -- 7.4 quantidade maior que a solicitada
  select count(*), jsonb_agg(z.nome || ': solicitado ' || trim(to_char(z.sol, 'FM999999990.###'), '.') || ', na OC ' || trim(to_char(z.oc, 'FM999999990.###'), '.'))
    into n, det
    from (select coalesce(pr.codigo || ' · ', '') || min(i.descricao) nome, sum(i.quantidade) oc,
                 (select sum(s.quantidade) from public.solicitacoes_compra_itens s
                   where s.pedido_id = p_id and coalesce(s.produto_id, s.peca_id) is not distinct from i.produto_id and s.servico_id is not distinct from i.servico_id
                     and (s.unidade is null or min(i.unidade) is null or upper(trim(s.unidade)) = upper(trim(min(i.unidade))))) sol
            from public.pedidos_compra_itens i left join public.produtos pr on pr.id = i.produto_id
           where i.pedido_id = p_id and (i.produto_id is not null or i.servico_id is not null)
           group by i.produto_id, i.servico_id, pr.codigo) z
   where z.sol > 0 and z.oc > z.sol + 0.0001;
  if n > 0 then
    r := r || jsonb_build_object('nivel', 'alerta', 'texto', 'Quantidade maior que a solicitada em ' || n || ' item(ns)', 'detalhes', det);
  end if;

  -- 7.5 demais pendências do pedido
  r := r || coalesce((select jsonb_agg(jsonb_build_object('nivel', case when (y->>'bloqueia')::boolean then 'erro' else 'alerta' end, 'texto', y->>'texto'))
                        from jsonb_array_elements(public.pc_pendencias(p_id)) y where y->>'id' <> 'aumento_preco'), '[]');
  return r;
end $$;
revoke execute on function public.pc_alertas_aprovacao(bigint) from public, anon;

-- ---------- 8. Central de aprovações: propostas de preço de tabela (diretoria) ----------
do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('public.minhas_aprovacoes()'::regprocedure), E'\r\n', E'\n');
  if position('tabela_preco' in d) = 0 then
    n := replace(d, '  if v_admin then
    select coalesce(jsonb_agg(jsonb_build_object(''id'', n.id,',
'  if v_admin then   /* SQL 239: propostas de preço de tabela */
    select coalesce(jsonb_agg(jsonb_build_object(''id'', pf.id, ''texto'', coalesce(nullif(fo.nome_fantasia, ''''), fo.nome) || '' · '' || coalesce(pr.codigo || '' '', '''') || pr.descricao
             || '' · '' || coalesce(''tabela '' || public.fmt_brl(pf.preco_tabela) || '' → '', ''sem preço na tabela → '') || ''proposto '' || public.fmt_brl(pf.tabela_proposta)
             || coalesce('' · válido até '' || to_char(pf.tabela_proposta_validade, ''DD/MM/YYYY''), '''') || coalesce('' · '' || pf.tabela_proposta_motivo, ''''),
             ''data'', pf.tabela_proposta_em, ''quem'', u.nome, ''link'', ''pages/compras/tabelas-preco.html'') order by pf.tabela_proposta_em), ''[]'') into v_itens
      from public.produto_fornecedores pf join public.produtos pr on pr.id = pf.produto_id join public.fornecedores fo on fo.id = pf.fornecedor_id
      left join public.usuarios u on u.id = pf.tabela_proposta_por where pf.tabela_proposta is not null;
    v := v || jsonb_build_object(''tipo'', ''tabela_preco'', ''area'', ''Compras'', ''titulo'', ''Tabela de preço: propostas do comprador'', ''itens'', v_itens, ''aprovar_aqui'', true);
  end if;
  if v_admin then
    select coalesce(jsonb_agg(jsonb_build_object(''id'', n.id,');
    if n = d then raise exception 'minhas_aprovacoes: trecho não encontrado'; end if;
    execute n;
  end if;
end $$;

-- ---------- 9. Carga inicial: preços da ficha de usinagem viram a tabela aprovada do fornecedor dela ----------
--  (mesmos valores da tabela de usinagem do Drive; validade de 6 meses; só itens ativos e com preço)
insert into public.produto_fornecedores (produto_id, fornecedor_id, preco_tabela, tabela_valida_ate, tabela_aprovada_em)
select u.produto_id, u.fornecedor_id, u.preco_servico, (current_date + interval '6 months')::date, now()
  from public.produto_usinagem u join public.produtos pr on pr.id = u.produto_id
 where u.fornecedor_id is not null and u.preco_servico > 0 and pr.situacao = 'ativo'
on conflict (produto_id, fornecedor_id) do update set preco_tabela = excluded.preco_tabela, tabela_valida_ate = excluded.tabela_valida_ate,
  tabela_aprovada_em = excluded.tabela_aprovada_em
 where public.produto_fornecedores.preco_tabela is null;
