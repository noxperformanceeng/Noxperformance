-- =====================================================================
-- 227 · Pedido de venda: condição de pagamento "Múltiplas" (entrada + restante)  (pedido de melhoria #64, Kleyton)
--  · Caso: o cliente dá uma entrada para a NOX produzir e paga o restante na retirada.
--  · Nova condição "Múltiplas (entrada + restante)". Escolhida no pedido, aparece uma tabelinha de partes:
--    descrição (ENTRADA, RESTANTE NA RETIRADA…), valor, forma de pagamento e vencimento de cada parte.
--    A soma das partes tem que fechar o líquido do pedido.
--  · "Gerar títulos a receber" cria um título por parte, com o valor, a forma e o vencimento dela
--    (ex.: "Pedido 120 ENTRADA 1/2" e "Pedido 120 RESTANTE NA RETIRADA 2/2"). Dá para gerar logo que o
--    pedido é aberto, para o financeiro já ver a entrada.
--  · Pedidos com as condições de sempre não mudam nada.
--  · Muda: 1 coluna nova em condicoes_pagamento (multiplas), 1 coluna nova em pedidos_venda (pagamentos),
--    1 condição nova, e as funções salvar_pedido_venda e gerar_titulos_pedido.
--  · Para desfazer: inativar a condição "Múltiplas" (os pedidos que já usaram continuam com as partes guardadas).
-- =====================================================================

alter table public.condicoes_pagamento add column if not exists multiplas boolean not null default false;
alter table public.pedidos_venda add column if not exists pagamentos jsonb
  check (pagamentos is null or jsonb_typeof(pagamentos) = 'array');
comment on column public.pedidos_venda.pagamentos is
  'Condição Múltiplas: [{descricao, valor, forma_pagamento_id, vencimento}] — uma parte por título a receber';

insert into public.condicoes_pagamento (nome, dias, situacao, multiplas)
select 'Múltiplas (entrada + restante)', '{0}', 'ativo', true
where not exists (select 1 from public.condicoes_pagamento where multiplas);

-- ---------- Salvar pedido: grava as partes e confere a soma ----------
create or replace function public.salvar_pedido_venda(p_pedido jsonb, p_itens jsonb, p_encargos jsonb default null::jsonb)
returns bigint language plpgsql set search_path = public as $function$
declare v_id bigint := nullif(p_pedido->>'id', '')::bigint; v_dados jsonb := p_pedido - 'id'; v_tem_titulo boolean; v_preso text; v_pv record; v_soma numeric;
begin
  if v_id is null then
    insert into public.pedidos_venda select * from jsonb_populate_record(null::public.pedidos_venda,
      v_dados || jsonb_build_object('id', nextval(pg_get_serial_sequence('public.pedidos_venda', 'id')), 'criado_em', now(), 'atualizado_em', now(),
        'situacao', coalesce(nullif(v_dados->>'situacao', ''), 'aberto'), 'origem', coalesce(nullif(v_dados->>'origem', ''), 'manual'),
        'desconto', coalesce(v_dados->'desconto', '0'), 'frete_cliente', coalesce(v_dados->'frete_cliente', '0'), 'outras_receitas', coalesce(v_dados->'outras_receitas', '0'),
        'valor_produtos', 0, 'valor_total', 0, 'encargos', 0, 'valor_liquido', 0, 'entrega_parcial', coalesce(v_dados->'entrega_parcial', 'false')))
    returning id into v_id;
  else
    select exists (select 1 from public.titulos_receber where pedido_venda_id = v_id and situacao <> 'cancelado') into v_tem_titulo;
    if (v_tem_titulo or exists (select 1 from public.pedidos_venda where id = v_id and nf_numero is not null))
       and p_itens is not null and not public.pode_acao('pedidos.editar_faturado')
       and coalesce(current_setting('nox.pedido_rpc', true), '') <> '1' then
      raise exception 'Pedido já faturado/com título: alterar itens só com permissão do gestor';
    end if;
    update public.pedidos_venda p set (empresa_id, canal_id, tipo, numero_externo, pack_id, envio_id, codigo_rastreio, logistica, cliente_id, cliente_nome,
        representante_id, vendedor_id, data_pedido, data_envio, data_entrega, situacao, desconto, frete_cliente, outras_receitas, condicao_pagamento_id,
        forma_pagamento_id, data_prev_recebimento, nf_numero, nf_serie, nf_chave, nf_data, observacoes, observacoes_internas, entrega_parcial, pagamentos) =
      (select r.empresa_id, r.canal_id, r.tipo, r.numero_externo, r.pack_id, r.envio_id, r.codigo_rastreio, r.logistica, r.cliente_id, r.cliente_nome,
        r.representante_id, r.vendedor_id, r.data_pedido, r.data_envio, r.data_entrega, case when p.situacao = 'cancelado' then p.situacao else coalesce(r.situacao, p.situacao) end,
        coalesce(r.desconto, 0), coalesce(r.frete_cliente, 0), coalesce(r.outras_receitas, 0), r.condicao_pagamento_id,
        r.forma_pagamento_id, r.data_prev_recebimento, r.nf_numero, r.nf_serie, r.nf_chave, r.nf_data, r.observacoes, r.observacoes_internas, coalesce(r.entrega_parcial, false),
        case when v_dados ? 'pagamentos' then r.pagamentos else p.pagamentos end
       from jsonb_populate_record(p, v_dados) r)
    where p.id = v_id;
    if not found then raise exception 'Pedido % não encontrado ou sem permissão', v_id; end if;
  end if;

  if p_itens is not null then
    select string_agg(coalesce(pr.codigo, i.sku, i.descricao, '#' || i.id), ', ') into v_preso
    from public.pedidos_venda_itens i left join public.produtos pr on pr.id = i.produto_id
    where i.pedido_id = v_id
      and i.id not in (select (x->>'id')::bigint from jsonb_array_elements(p_itens) x where nullif(x->>'id', '') is not null and coalesce((x->>'quantidade')::numeric, 0) > 0)
      and exists (select 1 from public.pedidos_venda_entregas_itens e where e.pedido_item_id = i.id);
    if v_preso is not null then
      raise exception 'Item já tem entrega e não pode ser removido do pedido: %. Cancele a entrega antes.', v_preso;
    end if;
    delete from public.pedidos_venda_itens i
    where i.pedido_id = v_id
      and i.id not in (select (x->>'id')::bigint from jsonb_array_elements(p_itens) x where nullif(x->>'id', '') is not null and coalesce((x->>'quantidade')::numeric, 0) > 0);
    update public.pedidos_venda_itens i set produto_id = nullif(x->>'produto_id', '')::bigint, anuncio_ref = nullif(x->>'anuncio_ref', '')::bigint,
        anuncio_id = nullif(x->>'anuncio_id', ''), variacao_id = nullif(x->>'variacao_id', ''), sku = nullif(x->>'sku', ''), descricao = x->>'descricao',
        quantidade = (x->>'quantidade')::numeric, valor_unitario = coalesce((x->>'valor_unitario')::numeric, 0), desconto = coalesce((x->>'desconto')::numeric, 0)
    from jsonb_array_elements(p_itens) x
    where nullif(x->>'id', '') is not null and i.id = (x->>'id')::bigint and i.pedido_id = v_id and coalesce((x->>'quantidade')::numeric, 0) > 0
      and (i.produto_id, i.anuncio_ref, i.anuncio_id, i.variacao_id, i.sku, i.descricao, i.quantidade, i.valor_unitario, i.desconto)
          is distinct from (nullif(x->>'produto_id', '')::bigint, nullif(x->>'anuncio_ref', '')::bigint, nullif(x->>'anuncio_id', ''), nullif(x->>'variacao_id', ''),
            nullif(x->>'sku', ''), x->>'descricao', (x->>'quantidade')::numeric, coalesce((x->>'valor_unitario')::numeric, 0), coalesce((x->>'desconto')::numeric, 0));
    insert into public.pedidos_venda_itens (pedido_id, produto_id, anuncio_ref, anuncio_id, variacao_id, sku, descricao, quantidade, valor_unitario, desconto)
    select v_id, nullif(x->>'produto_id', '')::bigint, nullif(x->>'anuncio_ref', '')::bigint, nullif(x->>'anuncio_id', ''), nullif(x->>'variacao_id', ''),
           nullif(x->>'sku', ''), x->>'descricao', (x->>'quantidade')::numeric, coalesce((x->>'valor_unitario')::numeric, 0), coalesce((x->>'desconto')::numeric, 0)
    from jsonb_array_elements(p_itens) x
    where coalesce((x->>'quantidade')::numeric, 0) > 0
      and not exists (select 1 from public.pedidos_venda_itens i where nullif(x->>'id', '') is not null and i.id = (x->>'id')::bigint and i.pedido_id = v_id);
  end if;

  if p_encargos is not null then
    delete from public.pedidos_venda_encargos where pedido_id = v_id;
    insert into public.pedidos_venda_encargos (pedido_id, tipo_codigo, descricao, categoria_financeira_id, valor)
    select v_id, nullif(x->>'tipo_codigo', ''), x->>'descricao', nullif(x->>'categoria_financeira_id', '')::bigint, (x->>'valor')::numeric
    from jsonb_array_elements(p_encargos) x where coalesce((x->>'valor')::numeric, 0) <> 0;
  end if;
  perform public.pedido_venda_recalcular(v_id);

  -- Condição Múltiplas: cada parte com valor, forma e vencimento; a soma fecha o líquido
  select pv.*, coalesce(cp.multiplas, false) mult into v_pv from public.pedidos_venda pv left join public.condicoes_pagamento cp on cp.id = pv.condicao_pagamento_id where pv.id = v_id;
  if v_pv.mult and v_pv.situacao <> 'cancelado' then
    if jsonb_array_length(coalesce(v_pv.pagamentos, '[]')) < 2 then raise exception 'Condição Múltiplas: informe pelo menos 2 partes (ex.: entrada e restante)'; end if;
    if exists (select 1 from jsonb_array_elements(v_pv.pagamentos) x where coalesce((x->>'valor')::numeric, 0) <= 0
               or nullif(x->>'vencimento', '') is null or nullif(x->>'forma_pagamento_id', '') is null) then
      raise exception 'Condição Múltiplas: cada parte precisa de valor, forma de pagamento e vencimento';
    end if;
    select sum((x->>'valor')::numeric) into v_soma from jsonb_array_elements(v_pv.pagamentos) x;
    if abs(v_soma - v_pv.valor_liquido) >= 0.01 then
      raise exception 'A soma das partes (R$ %) precisa fechar o líquido do pedido (R$ %)',
        translate(to_char(v_soma, 'FM999,999,990.00'), ',.', '.,'), translate(to_char(v_pv.valor_liquido, 'FM999,999,990.00'), ',.', '.,');
    end if;
  elsif v_pv.pagamentos is not null then
    update public.pedidos_venda set pagamentos = null where id = v_id;  -- trocou para outra condição: some com as partes
  end if;
  return v_id;
end $function$;

-- ---------- Gerar títulos: um título por parte quando a condição é Múltiplas ----------
create or replace function public.gerar_titulos_pedido(p_pedido_id bigint)
returns integer language plpgsql set search_path = public as $function$
declare p record; c record; v_cat bigint; v_dias int[]; v_n int; i int; v_grupo uuid := gen_random_uuid();
        v_base numeric(14,2); v_parc numeric(14,2); v_acum numeric(14,2) := 0; v_tid bigint; v_receita numeric(14,2); e record; pg record; v_soma numeric;
begin
  if not public.pode('receber', 'editar') then raise exception 'Sem permissão no contas a receber'; end if;
  select * into p from public.pedidos_venda where id = p_pedido_id;
  if not found then raise exception 'Pedido não encontrado'; end if;
  if p.situacao in ('orcamento', 'cancelado') then raise exception 'Pedido em orçamento ou cancelado não gera título'; end if;
  if exists (select 1 from public.titulos_receber where pedido_venda_id = p.id and situacao <> 'cancelado') then
    raise exception 'Este pedido já tem títulos a receber';
  end if;
  if not exists (select 1 from public.pedidos_venda_itens where pedido_id = p.id) then raise exception 'Pedido sem itens'; end if;
  if exists (select 1 from public.pedidos_venda_entregas where pedido_id = p.id and situacao <> 'cancelada') then
    raise exception 'Este pedido tem entregas: fature por entrega (seção Entregas do pedido)';
  end if;
  select * into c from public.canais_venda where id = p.canal_id;
  v_cat := coalesce(c.categoria_receita_id, (select id from public.categorias_financeiras where codigo = case when p.tipo = 'marketplace' then '1.01.001' else '1.01.002' end));
  if v_cat is null then raise exception 'Canal sem categoria de receita'; end if;
  if exists (select 1 from public.pedidos_venda_encargos where pedido_id = p.id and categoria_financeira_id is null) then
    raise exception 'Há encargo sem categoria financeira no pedido';
  end if;
  if p.tipo = 'marketplace' then
    if p.valor_liquido <= 0 then raise exception 'Valor líquido do pedido zerado'; end if;
    insert into public.titulos_receber (empresa_id, cliente_id, canal_id, pedido_venda_id, numero_externo, documento, descricao, valor,
      data_emissao, data_vencimento, conta_bancaria_id, forma_pagamento_id, origem)
    values (p.empresa_id, p.cliente_id, p.canal_id, p.id, coalesce(p.pack_id, p.numero_externo), coalesce('NF ' || p.nf_numero, 'Venda ' || p.numero_externo),
      c.nome || ' · venda ' || coalesce(p.numero_externo, p.id::text), p.valor_liquido, coalesce(p.nf_data, p.data_pedido),
      coalesce(p.data_prev_recebimento, p.data_pedido + c.prazo_repasse_dias), c.conta_bancaria_id, p.forma_pagamento_id, 'marketplace')
    returning id into v_tid;
    v_receita := p.valor_produtos - p.desconto + p.outras_receitas;
    insert into public.titulos_receber_rateio (titulo_id, categoria_financeira_id, valor, tipo_codigo, observacao)
      values (v_tid, v_cat, v_receita, 'receita', 'Receita bruta dos produtos');
    if p.frete_cliente <> 0 then
      insert into public.titulos_receber_rateio (titulo_id, categoria_financeira_id, valor, tipo_codigo, observacao)
      values (v_tid, coalesce((select categoria_financeira_id from public.encargos_tipos where plataforma in (c.plataforma, 'geral') and codigo = 'frete_cliente' order by plataforma = 'geral' limit 1), v_cat),
              p.frete_cliente, 'frete_cliente', 'Frete pago pelo comprador');
    end if;
    for e in select categoria_financeira_id, tipo_codigo, string_agg(coalesce(descricao, tipo_codigo), ', ') d, sum(valor) v
             from public.pedidos_venda_encargos where pedido_id = p.id group by 1, 2 loop
      insert into public.titulos_receber_rateio (titulo_id, categoria_financeira_id, valor, tipo_codigo, observacao)
      values (v_tid, e.categoria_financeira_id, -e.v, e.tipo_codigo, e.d);
    end loop;
    return 1;
  end if;
  v_base := p.valor_liquido;
  if v_base <= 0 then raise exception 'Valor do pedido zerado'; end if;

  -- Múltiplas: um título por parte (valor, forma e vencimento da parte)
  if (select multiplas from public.condicoes_pagamento where id = p.condicao_pagamento_id) then
    v_n := jsonb_array_length(coalesce(p.pagamentos, '[]'));
    if v_n < 2 then raise exception 'Condição Múltiplas sem as partes: abra o pedido, preencha as partes e salve'; end if;
    select sum((x->>'valor')::numeric) into v_soma from jsonb_array_elements(p.pagamentos) x;
    if abs(v_soma - v_base) >= 0.01 then raise exception 'A soma das partes não fecha o líquido do pedido: abra o pedido, ajuste e salve'; end if;
    for pg in select x, k from jsonb_array_elements(p.pagamentos) with ordinality t(x, k) loop
      insert into public.titulos_receber (empresa_id, cliente_id, canal_id, pedido_venda_id, numero_externo, documento, descricao, categoria_financeira_id, valor,
        data_emissao, data_vencimento, conta_bancaria_id, forma_pagamento_id, parcela, parcelas, grupo_parcelas, origem)
      values (p.empresa_id, p.cliente_id, p.canal_id, p.id, p.numero_externo,
        coalesce('NF ' || p.nf_numero, 'Pedido ' || p.id) || coalesce(' ' || upper(nullif(btrim(pg.x->>'descricao'), '')), '') || ' ' || pg.k || '/' || v_n,
        'Pedido de venda ' || p.id || coalesce(' · ' || upper(nullif(btrim(pg.x->>'descricao'), '')), ''), v_cat, (pg.x->>'valor')::numeric,
        coalesce(p.nf_data, p.data_pedido), (pg.x->>'vencimento')::date,
        case when (select empresa_id from public.contas_bancarias where id = c.conta_bancaria_id) = p.empresa_id then c.conta_bancaria_id end,
        coalesce(nullif(pg.x->>'forma_pagamento_id', '')::bigint, p.forma_pagamento_id), pg.k, v_n, v_grupo, 'pedido_venda');
    end loop;
    return v_n;
  end if;

  select dias into v_dias from public.condicoes_pagamento where id = p.condicao_pagamento_id;
  v_dias := coalesce(v_dias, '{0}'); v_n := array_length(v_dias, 1);
  for i in 1..v_n loop
    v_parc := case when i = v_n then v_base - v_acum else round(v_base / v_n, 2) end;
    v_acum := v_acum + v_parc;
    insert into public.titulos_receber (empresa_id, cliente_id, canal_id, pedido_venda_id, numero_externo, documento, descricao, categoria_financeira_id, valor,
      data_emissao, data_vencimento, conta_bancaria_id, forma_pagamento_id, parcela, parcelas, grupo_parcelas, origem)
    values (p.empresa_id, p.cliente_id, p.canal_id, p.id, p.numero_externo, coalesce('NF ' || p.nf_numero, 'Pedido ' || p.id) || case when v_n > 1 then ' ' || i || '/' || v_n else '' end,
      'Pedido de venda ' || p.id, v_cat, v_parc, coalesce(p.nf_data, p.data_pedido), coalesce(p.nf_data, p.data_pedido) + v_dias[i],
      case when (select empresa_id from public.contas_bancarias where id = c.conta_bancaria_id) = p.empresa_id then c.conta_bancaria_id end,
      p.forma_pagamento_id, i, v_n, v_grupo, 'pedido_venda');
  end loop;
  return v_n;
end $function$;
