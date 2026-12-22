-- =====================================================================
-- 261 · Conciliação: três regras novas para as linhas do banco que ficavam paradas
--
-- 1. Entradas do grupo NOX ("NOX PEC…" / CNPJ da NOX 30 ou 37 nas contas correntes)
--    a) se já existe a entrada lançada (título a receber de transferência, ainda sem baixa no banco), liga;
--    b) se a saída na outra conta já foi conciliada como pagamento de "Transferência enviada para o grupo NOX"
--       ou "Transferência entre contas – saída" (lançadas pelo Tiny, sem o lado da entrada), cria o lado da
--       entrada (título a receber "Transferência recebida do grupo NOX" ou "Transferência entre contas – entrada",
--       já baixado) e registra a transferência ligando as duas linhas;
--    c) se a saída na outra conta também está pendente, marca as duas como transferência (mesma rotina do
--       botão "Transferência" da tela de Conciliação).
--    Mesmo valor, saída até 5 dias antes da entrada e só quando há UM par possível.
-- 2. Folha (SISPAG SALÁRIOS): liga a linha do Itaú aos pagamentos de folha já lançados e ainda sem baixa
--    (salário, adiantamento, 13º, férias, rescisão, folha): um pagamento do mesmo valor, ou todos os do mesmo dia
--    somando o valor, ou várias linhas do mesmo dia somando um pagamento. Até 10 dias de diferença e até R$ 0,10
--    de arredondamento. Não cria lançamento.
-- 3. Retiradas de sócio: Pix para os sócios (os mesmos favorecidos já usados em "Retirada de sócio", pelo CPF ou
--    pelo nome completo; pagamento de fatura de cartão fica de fora). Liga a retirada já lançada se houver; senão
--    lança "Retirada de sócio" pela própria linha (como o botão "Lançar título" faria).
--
-- Rodam junto com a conciliação das 9h (últimos 45 dias) e com o botão "Conciliar automático" (desde a data
-- escolhida). Nenhum dado pessoal neste arquivo: os sócios vêm do cadastro de fornecedores.
-- Para desfazer: "Desfazer conciliação" na linha devolve a linha para pendente; os títulos criados pelas regras ficam
-- marcados com origem_ref.regra e a regra não lança de novo para a mesma linha.
-- =====================================================================

create or replace function public.conciliar_regras_extras(p_conta bigint, p_desde date, p_criar boolean default true)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_emp bigint; v_tipo text; l record; x record; g record; v_n int;
  n_grupo int := 0; n_grupo_novo int := 0; n_grupo_transf int := 0; n_folha int := 0; n_socio int := 0; n_socio_novo int := 0;
  v_tp bigint; v_tr bigint; v_rec bigint; v_pg bigint; v_tx bigint; v_ce bigint; v_cli bigint; v_gid uuid; v_dia date; v_ids bigint[];
  v_cat_socio bigint := (select id from public.categorias_financeiras where codigo = '10.02.001');
begin
  select empresa_id, tipo into v_emp, v_tipo from public.contas_bancarias where id = p_conta;
  if v_tipo is distinct from 'corrente' then
    return jsonb_build_object('grupo_nox', 0, 'folha', 0, 'socios', 0);
  end if;

  ---------------------------------------------------------------- 1. entradas do grupo NOX
  for l in
    select e.* from public.extrato_lancamentos e
     where e.conta_bancaria_id = p_conta and e.conciliacao = 'pendente' and e.data >= p_desde and e.valor > 0
       and e.recebimento_id is null
       and not exists (select 1 from public.titulos_receber t where t.origem_ref->>'extrato_id' = e.id::text)
       and (e.descricao ilike '%NOX PEC%'
            or regexp_replace(coalesce(e.linha_original->'counterpart'->>'document', substring(e.descricao from '\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}'), ''), '\D', '', 'g')
               in (select regexp_replace(cnpj, '\D', '', 'g') from public.empresas))
     order by e.data, e.id
  loop
    if (select conciliacao from public.extrato_lancamentos where id = l.id) <> 'pendente' then continue; end if;
    -- a) entrada já lançada (título de transferência a receber, sem baixa conciliada), fora das transferências em andamento
    select count(*), min(r.id) into v_n, v_rec
      from public.recebimentos r join public.titulos_receber t on t.id = r.titulo_id
      join public.categorias_financeiras cf on cf.id = t.categoria_financeira_id and cf.codigo in ('10.01.002', '10.05.002')
     where t.empresa_id = v_emp and not r.conciliado and not r.estornado and abs(r.valor - l.valor) < 0.005
       and r.data_recebimento between l.data - 5 and l.data + 5
       and not exists (select 1 from public.transferencias_contas tc where tc.recebimento_id = r.id)
       and not exists (select 1 from public.extrato_lancamentos o where o.recebimento_id = r.id);
    if v_n = 1 and (select count(*) from public.extrato_lancamentos o
                     where o.conta_bancaria_id in (select id from public.contas_bancarias where empresa_id = v_emp and tipo = 'corrente')
                       and o.conciliacao = 'pendente' and o.valor > 0 and abs(o.valor - l.valor) < 0.005
                       and o.data between (select data_recebimento from public.recebimentos where id = v_rec) - 5
                                      and (select data_recebimento from public.recebimentos where id = v_rec) + 5) = 1 then
      update public.recebimentos set conciliado = true, conciliado_em = now(), conciliado_por = auth.uid(), conta_bancaria_id = p_conta, data_recebimento = l.data where id = v_rec;
      update public.extrato_lancamentos set conciliacao = 'conciliado', conciliado_por = auth.uid(), recebimento_id = v_rec,
             titulo_receber_id = (select titulo_id from public.recebimentos where id = v_rec),
             categoria_financeira_id = (select t.categoria_financeira_id from public.recebimentos r join public.titulos_receber t on t.id = r.titulo_id where r.id = v_rec),
             conciliado_em = now(), observacoes = concat_ws(' · ', observacoes, 'Conciliado automaticamente: entrada do grupo NOX já lançada (recebimento #' || v_rec || ')')
       where id = l.id;
      n_grupo := n_grupo + 1;
      continue;
    end if;
    -- já existe entrada de transferência lançada (com ou sem baixa) para esse valor e período: não cria outra, fica para a Danielle
    if v_n > 0 or exists (select 1 from public.titulos_receber t
                     join public.categorias_financeiras cf on cf.id = t.categoria_financeira_id and cf.codigo in ('10.01.002', '10.05.002')
                    where t.empresa_id = v_emp and t.situacao in ('aberto', 'parcial') and abs(t.valor - l.valor) < 0.005
                      and t.data_vencimento between l.data - 5 and l.data + 5) then
      continue;
    end if;

    -- b) saída já conciliada como pagamento de transferência, sem o lado da entrada
    select count(*), min(d.id) into v_n, v_tx
      from public.extrato_lancamentos d
      join public.contas_bancarias dc on dc.id = d.conta_bancaria_id
      join public.pagamentos p on p.id = d.pagamento_id
      join public.titulos_pagar tp on tp.id = p.titulo_id
      join public.categorias_financeiras cf on cf.id = tp.categoria_financeira_id and cf.codigo in ('10.01.001', '10.05.001')
     where d.conta_bancaria_id <> p_conta and d.conciliacao = 'conciliado' and abs(d.valor + l.valor) < 0.005
       and d.data between l.data - 5 and l.data
       and not exists (select 1 from public.transferencias_contas tc where tc.extrato_saida_id = d.id or tc.titulo_pagar_id = tp.id)
       and not exists (select 1 from public.titulos_receber tr where tr.origem_ref->>'extrato_saida_id' = d.id::text);
    if v_n = 1 and p_criar then
      select d.*, dc.empresa_id emp_origem, dc.descricao conta_origem, p.titulo_id tp_id into x
        from public.extrato_lancamentos d join public.contas_bancarias dc on dc.id = d.conta_bancaria_id
        join public.pagamentos p on p.id = d.pagamento_id where d.id = v_tx;
      -- a mesma saída não pode servir para outra entrada pendente
      if (select count(*) from public.extrato_lancamentos o
           where o.conciliacao = 'pendente' and o.valor > 0 and abs(o.valor + x.valor) < 0.005 and o.conta_bancaria_id <> x.conta_bancaria_id
             and o.data between x.data and x.data + 5
             and o.conta_bancaria_id in (select id from public.contas_bancarias where tipo = 'corrente')) = 1 then
        select id into v_ce from public.categorias_financeiras where codigo = case when x.emp_origem = v_emp then '10.05.002' else '10.01.002' end;
        select c.id into v_cli from public.clientes c join public.empresas e on c.cpf_cnpj = regexp_replace(e.cnpj, '\D', '', 'g') where e.id = x.emp_origem order by c.id limit 1;
        insert into public.transferencias_contas (data, valor, conta_origem_id, conta_destino_id, extrato_saida_id, extrato_entrada_id, titulo_pagar_id, situacao, automatica, observacao)
        values (x.data, l.valor, x.conta_bancaria_id, p_conta, x.id, l.id, x.tp_id, 'conciliada', true, 'Regra do grupo NOX (SQL 261): saída lançada pelo Tiny, entrada criada pelo sistema')
        returning id into v_tx;
        insert into public.titulos_receber (empresa_id, cliente_id, documento, descricao, categoria_financeira_id, valor, data_emissao, data_vencimento,
            conta_bancaria_id, origem, origem_ref, projecao, situacao, valor_recebido, saldo)
        values (v_emp, v_cli, 'TRANSF ' || v_tx, upper('Transferência ' || x.conta_origem || ' → ' || (select descricao from public.contas_bancarias where id = p_conta)),
            v_ce, l.valor, l.data, l.data, p_conta, 'manual',
            jsonb_build_object('transferencia_id', v_tx, 'extrato_saida_id', x.id, 'extrato_id', l.id, 'regra', 'grupo_nox'), false, 'aberto', 0, l.valor)
        returning id into v_tr;
        insert into public.recebimentos (titulo_id, data_recebimento, valor, conta_bancaria_id, identificador, conciliado, conciliado_em, conciliado_por, observacoes)
        values (v_tr, l.data, l.valor, p_conta, coalesce(l.id_operacao, 'transf:' || v_tx), true, now(), auth.uid(), 'Transferência #' || v_tx || ' (entrada) · regra do grupo NOX')
        returning id into v_rec;
        update public.transferencias_contas set titulo_receber_id = v_tr, recebimento_id = v_rec where id = v_tx;
        update public.extrato_lancamentos set conciliacao = 'conciliado', conciliado_por = auth.uid(), titulo_receber_id = v_tr, recebimento_id = v_rec, categoria_financeira_id = v_ce,
               conciliado_em = now(), observacoes = concat_ws(' · ', observacoes, 'Entrada da transferência #' || v_tx || ' vinda de ' || x.conta_origem)
         where id = l.id;
        n_grupo_novo := n_grupo_novo + 1;
        continue;
      end if;
    end if;

    -- c) saída pendente na outra conta da NOX: as duas viram transferência
    select count(*), min(d.id) into v_n, v_tx
      from public.extrato_lancamentos d join public.contas_bancarias dc on dc.id = d.conta_bancaria_id and dc.tipo in ('corrente', 'pagamentos')
     where d.conta_bancaria_id <> p_conta and d.conciliacao = 'pendente' and abs(d.valor + l.valor) < 0.005 and d.data between l.data - 5 and l.data
       and ((dc.tipo = 'pagamentos' and d.tipo = 'payout') or (dc.tipo = 'corrente' and d.descricao ilike '%NOX PEC%')
            or regexp_replace(coalesce(d.linha_original->'counterpart'->>'document', substring(d.descricao from '\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}'), ''), '\D', '', 'g')
               in (select regexp_replace(cnpj, '\D', '', 'g') from public.empresas));
    if v_n = 1 and p_criar
       and (select count(*) from public.extrato_lancamentos o
             where o.conciliacao = 'pendente' and o.valor > 0 and abs(o.valor - l.valor) < 0.005
               and o.data between (select data from public.extrato_lancamentos where id = v_tx) and (select data from public.extrato_lancamentos where id = v_tx) + 5
               and o.conta_bancaria_id in (select id from public.contas_bancarias where tipo = 'corrente')) = 1 then
      begin
        perform public.extrato_transferencia(array[v_tx], p_conta, false, true);
        if (select conciliacao from public.extrato_lancamentos where id = l.id) <> 'pendente' then n_grupo_transf := n_grupo_transf + 1; end if;
      exception when others then null;   -- regra de transferência recusou (ex.: sem permissão): fica para a Danielle
      end;
    end if;
  end loop;

  ---------------------------------------------------------------- 2. folha (SISPAG SALÁRIOS)
  create temporary table if not exists _folha_pag (id bigint primary key, dia date, v numeric) on commit drop;
  truncate _folha_pag;
  insert into _folha_pag
  select p.id, p.data_pagamento, round(p.valor + coalesce(p.juros, 0) + coalesce(p.multa, 0) - coalesce(p.desconto, 0), 2)
    from public.pagamentos p join public.titulos_pagar t on t.id = p.titulo_id
    join public.categorias_financeiras cf on cf.id = t.categoria_financeira_id
   where t.empresa_id = v_emp and not p.conciliado and not p.estornado
     and (cf.codigo like '5.01.%' or cf.codigo in ('5.04.003', '3.07.001', '99.023'))
     and (p.conta_bancaria_id is null or p.conta_bancaria_id = p_conta
          or p.conta_bancaria_id in (select id from public.contas_bancarias where descricao ilike 'Pagamentos Tiny a conferir%' and empresa_id = v_emp))
     and p.data_pagamento >= p_desde - 15
     and not exists (select 1 from public.extrato_lancamentos o where o.pagamento_id = p.id);

  -- 2a/2b: uma linha × um pagamento, ou uma linha × todos os pagamentos de folha de um mesmo dia
  for l in select e.* from public.extrato_lancamentos e
            where e.conta_bancaria_id = p_conta and e.conciliacao = 'pendente' and e.data >= p_desde and e.valor < 0
              and e.pagamento_id is null and e.descricao ilike 'SISPAG SALARIO%' order by e.data, e.id loop
    if (select conciliacao from public.extrato_lancamentos where id = l.id) <> 'pendente' then continue; end if;
    select count(*), min(id) into v_n, v_pg from _folha_pag where abs(v + l.valor) <= 0.10 and dia between l.data - 10 and l.data + 10;
    if v_n = 1 and (select count(*) from public.extrato_lancamentos o where o.conta_bancaria_id = p_conta and o.conciliacao = 'pendente'
                     and o.descricao ilike 'SISPAG SALARIO%' and abs(o.valor + (select v from _folha_pag where id = v_pg)) <= 0.10
                     and o.data between (select dia from _folha_pag where id = v_pg) - 10 and (select dia from _folha_pag where id = v_pg) + 10) = 1 then
      update public.pagamentos set conciliado = true, conciliado_em = now(), conciliado_por = auth.uid(), conta_bancaria_id = p_conta where id = v_pg;
      update public.extrato_lancamentos set conciliacao = 'conciliado', conciliado_por = auth.uid(), pagamento_id = v_pg,
             categoria_financeira_id = (select t.categoria_financeira_id from public.pagamentos p join public.titulos_pagar t on t.id = p.titulo_id where p.id = v_pg),
             conciliado_em = now(), observacoes = concat_ws(' · ', observacoes, 'Conciliado automaticamente: folha (pagamento #' || v_pg || ')')
       where id = l.id;
      delete from _folha_pag where id = v_pg;
      n_folha := n_folha + 1;
      continue;
    end if;
    select count(*), min(dia) into v_n, v_dia from (
      select dia from _folha_pag where dia between l.data - 10 and l.data + 10
       group by dia having count(*) > 1 and abs(sum(v) + l.valor) <= 0.10) z;
    if v_n = 1 then
      select array_agg(id order by v desc) into v_ids from _folha_pag where dia = v_dia;
      update public.pagamentos set conciliado = true, conciliado_em = now(), conciliado_por = auth.uid(), conta_bancaria_id = p_conta,
             observacoes = concat_ws(' · ', observacoes, 'Conciliado com a linha SISPAG #' || l.id || ' (' || to_char(l.data, 'DD/MM') || ')') where id = any(v_ids);
      update public.extrato_lancamentos set conciliacao = 'conciliado', conciliado_por = auth.uid(), pagamento_id = v_ids[1],
             categoria_financeira_id = (select t.categoria_financeira_id from public.pagamentos p join public.titulos_pagar t on t.id = p.titulo_id where p.id = v_ids[1]),
             conciliado_em = now(), observacoes = concat_ws(' · ', observacoes, 'Conciliado automaticamente: folha, ' || array_length(v_ids, 1)
               || ' pagamentos de ' || to_char(v_dia, 'DD/MM') || ' (#' || array_to_string(v_ids, ', #') || ')')
       where id = l.id;
      delete from _folha_pag where id = any(v_ids);
      n_folha := n_folha + 1;
    end if;
  end loop;

  -- 2c: várias linhas SISPAG do mesmo dia × um pagamento
  for g in select e.data, array_agg(e.id order by e.id) ids, -sum(e.valor) tot from public.extrato_lancamentos e
            where e.conta_bancaria_id = p_conta and e.conciliacao = 'pendente' and e.data >= p_desde and e.valor < 0 and e.descricao ilike 'SISPAG SALARIO%'
              and e.pagamento_id is null
            group by e.data having count(*) > 1 loop
    select count(*), min(id) into v_n, v_pg from _folha_pag where abs(v - g.tot) <= 0.10 and dia between g.data - 10 and g.data + 10;
    if v_n = 1 then
      v_gid := gen_random_uuid();
      update public.pagamentos set conciliado = true, conciliado_em = now(), conciliado_por = auth.uid(), conta_bancaria_id = p_conta,
             observacoes = concat_ws(' · ', observacoes, 'Conciliado com ' || array_length(g.ids, 1) || ' linhas SISPAG de ' || to_char(g.data, 'DD/MM')) where id = v_pg;
      update public.extrato_lancamentos set conciliacao = 'conciliado', conciliado_por = auth.uid(), pagamento_id = v_pg, grupo_compensacao = v_gid,
             categoria_financeira_id = (select t.categoria_financeira_id from public.pagamentos p join public.titulos_pagar t on t.id = p.titulo_id where p.id = v_pg),
             conciliado_em = now(), observacoes = concat_ws(' · ', observacoes, 'Conciliado automaticamente: folha, ' || array_length(g.ids, 1)
               || ' linhas de ' || to_char(g.data, 'DD/MM') || ' somam o pagamento #' || v_pg)
       where id = any(g.ids);
      delete from _folha_pag where id = v_pg;
      n_folha := n_folha + array_length(g.ids, 1);
    end if;
  end loop;

  ---------------------------------------------------------------- 3. retiradas de sócio
  if v_cat_socio is not null then
    for l in
      select e.*, s.id socio_id from public.extrato_lancamentos e
      join lateral (
        select f.id from public.fornecedores f
         where length(regexp_replace(coalesce(f.cnpj, ''), '\D', '', 'g')) = 11
           and exists (select 1 from public.titulos_pagar t where t.fornecedor_id = f.id and t.categoria_financeira_id = v_cat_socio)
           and (regexp_replace(coalesce(e.linha_original->'counterpart'->>'document', ''), '\D', '', 'g') = regexp_replace(f.cnpj, '\D', '', 'g')
                or regexp_replace(coalesce(substring(e.descricao from '\d{3}\.\d{3}\.\d{3}-\d{2}'), ''), '\D', '', 'g') = regexp_replace(f.cnpj, '\D', '', 'g')
                or upper(e.descricao) like '%' || upper(trim(f.nome)) || '%')
         order by f.id limit 1) s on true
      where e.conta_bancaria_id = p_conta and e.conciliacao = 'pendente' and e.data >= p_desde and e.valor < 0
        and e.descricao not ilike '%fatura%' and e.pagamento_id is null
        and not exists (select 1 from public.titulos_pagar t where t.origem_ref->>'extrato_id' = e.id::text)
      order by e.data, e.id
    loop
      if (select conciliacao from public.extrato_lancamentos where id = l.id) <> 'pendente' then continue; end if;
      -- já existe a retirada lançada e sem baixa?
      select count(*), min(p.id) into v_n, v_pg
        from public.pagamentos p join public.titulos_pagar t on t.id = p.titulo_id
       where t.empresa_id = v_emp and t.categoria_financeira_id = v_cat_socio and not p.conciliado and not p.estornado
         and abs(p.valor + coalesce(p.juros, 0) + coalesce(p.multa, 0) - coalesce(p.desconto, 0) + l.valor) < 0.005
         and p.data_pagamento between l.data - 5 and l.data + 5
         and (t.fornecedor_id is null or t.fornecedor_id = l.socio_id)
         and not exists (select 1 from public.extrato_lancamentos o where o.pagamento_id = p.id);
      if v_n = 1 then
        update public.pagamentos set conciliado = true, conciliado_em = now(), conciliado_por = auth.uid(), conta_bancaria_id = p_conta, data_pagamento = l.data where id = v_pg;
        update public.extrato_lancamentos set conciliacao = 'conciliado', conciliado_por = auth.uid(), pagamento_id = v_pg, categoria_financeira_id = v_cat_socio, conciliado_em = now(),
               observacoes = concat_ws(' · ', observacoes, 'Conciliado automaticamente: retirada de sócio já lançada (pagamento #' || v_pg || ')')
         where id = l.id;
        n_socio := n_socio + 1;
      elsif v_n = 0 and p_criar
        and not exists (select 1 from public.titulos_pagar t
                         where t.fornecedor_id = l.socio_id and t.situacao in ('aberto', 'parcial') and abs(t.saldo + l.valor) < 0.005
                           and coalesce(t.data_programada, t.data_vencimento) between l.data - 5 and l.data + 5)
        and not exists (select 1 from public.pagamentos p join public.titulos_pagar t on t.id = p.titulo_id
                         where t.fornecedor_id = l.socio_id and not p.conciliado and not p.estornado and abs(p.valor + l.valor) < 0.005
                           and p.data_pagamento between l.data - 5 and l.data + 5) then
        insert into public.titulos_pagar (empresa_id, fornecedor_id, documento, descricao, categoria_financeira_id, valor, data_emissao, data_vencimento, data_programada,
            conta_bancaria_id, origem, origem_ref, projecao, situacao, valor_pago, saldo)
        values (v_emp, l.socio_id, 'EXTRATO ' || coalesce(l.id_operacao, l.id::text), upper('Retirada de sócio · ' || coalesce(l.descricao, '')), v_cat_socio,
            -l.valor, l.data, l.data, l.data, p_conta, 'manual',
            jsonb_build_object('extrato_id', l.id, 'id_operacao', l.id_operacao, 'regra', 'retirada_socio'), false, 'aberto', 0, -l.valor)
        returning id into v_tp;
        insert into public.pagamentos (titulo_id, data_pagamento, valor, conta_bancaria_id, identificador, conciliado, conciliado_em, conciliado_por, observacoes)
        values (v_tp, l.data, -l.valor, p_conta, coalesce(l.id_operacao, 'extrato:' || l.id), true, now(), auth.uid(), 'Retirada de sócio lançada pela linha do extrato #' || l.id)
        returning id into v_pg;
        update public.extrato_lancamentos set conciliacao = 'conciliado', conciliado_por = auth.uid(), pagamento_id = v_pg, categoria_financeira_id = v_cat_socio, conciliado_em = now(),
               observacoes = concat_ws(' · ', observacoes, 'Retirada de sócio lançada automaticamente (título #' || v_tp || ')')
         where id = l.id;
        n_socio_novo := n_socio_novo + 1;
      end if;
    end loop;
  end if;

  return jsonb_build_object('grupo_nox', n_grupo + n_grupo_novo + n_grupo_transf, 'grupo_nox_ligadas', n_grupo,
                            'grupo_nox_entradas_criadas', n_grupo_novo, 'grupo_nox_transferencias', n_grupo_transf,
                            'folha', n_folha, 'socios', n_socio + n_socio_novo, 'socios_lancadas', n_socio_novo);
end $$;
revoke execute on function public.conciliar_regras_extras(bigint, date, boolean) from public, anon, authenticated;

-- Conciliação das 9h: roda as regras novas logo depois da conciliação normal de cada conta corrente
do $$
declare v text := pg_get_functiondef('public.conciliar_bancos_diario(date)'::regprocedure);
begin
  if position('conciliar_regras_extras' in v) > 0 then return; end if;
  if position('r := public.conciliar_banco_nucleo(c.id, v_desde, true, true, true);' in v) = 0 then
    raise exception 'conciliar_bancos_diario mudou: trecho não encontrado; nada foi aplicado';
  end if;
  v := replace(v, 'r := public.conciliar_banco_nucleo(c.id, v_desde, true, true, true);',
    'r := public.conciliar_banco_nucleo(c.id, v_desde, true, true, true);
    begin
      r := r || public.conciliar_regras_extras(c.id, v_desde, true);
    exception when others then
      r := r || jsonb_build_object(''regras_extras_erro'', sqlerrm);
    end;
    v_feitas := v_feitas + coalesce((r->>''grupo_nox'')::int, 0) + coalesce((r->>''folha'')::int, 0) + coalesce((r->>''socios'')::int, 0);');
  execute v;
end $$;
revoke execute on function public.conciliar_bancos_diario(date) from public, anon, authenticated;

-- Botão "Conciliar automático": as regras novas rodam para quem pode conciliar e lançar títulos a pagar e a receber
create or replace function public.conciliar_extrato_titulos(p_conta bigint, p_desde date default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_pag boolean := public.pode_acao('pagar.conciliar'); v_rec boolean := public.pode_acao('receber.conciliar'); r jsonb;
begin
  if auth.uid() is null or not (v_pag or v_rec) or not (select public.pode('conciliacao', 'alterar')) then raise exception 'Sem permissão para conciliar'; end if;
  r := public.conciliar_banco_nucleo(p_conta, coalesce(p_desde, current_date - 45), v_pag, v_rec, false);
  if v_pag and v_rec and (select public.pode('pagar', 'criar')) and (select public.pode('receber', 'criar')) then
    begin
      r := r || public.conciliar_regras_extras(p_conta, coalesce(p_desde, current_date - 45), true);
    exception when others then
      r := r || jsonb_build_object('regras_extras_erro', sqlerrm);
    end;
  end if;
  return r;
end $$;
revoke execute on function public.conciliar_extrato_titulos(bigint, date) from public, anon;
grant execute on function public.conciliar_extrato_titulos(bigint, date) to authenticated;
