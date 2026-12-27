-- =====================================================================
-- 266 · Baixa pelo extrato (modo sugestão), recebedores do fornecedor e parcelas do Pronampe
--  · "Outros nomes" do fornecedor passam a guardar também o CPF/CNPJ de quem recebe (sócio, factoring, intermediador),
--    lido do extrato do banco. Começa com os recebedores que já aparecem em 3 ou mais pagamentos conciliados.
--  · Baixas sugeridas: para cada saída do banco sem lançamento, procura a conta em aberto da mesma empresa, com o mesmo
--    valor, vencimento próximo e o mesmo fornecedor. Nada é baixado sem alguém confirmar na tela de Conciliação.
--  · Recebedor novo (nome que o sistema ainda não conhece): a 1ª vez só o master confirma; depois fica aprendido.
--  · Comprovante divergente some das Aprovações quando o banco já provou o pagamento (conciliado e recebedor conhecido).
--  · Pronampe (PARCELA GIRO nn/48): um débito = principal + juros. Os juros saem pela diferença e a previsão das
--    próximas parcelas acompanha o último valor cobrado.
--  · Acertos aprovados: juros de 10/2026 (complemento), categoria dos juros de 08/2026, data da parcela 13.
-- =====================================================================

alter table public.fornecedores_apelidos add column if not exists documento text;
comment on column public.fornecedores_apelidos.documento is 'CPF/CNPJ (só números) de quem recebe no lugar do fornecedor, como vem no extrato do banco';

---------------------------------------------------------------- quem recebeu, segundo o banco
create or replace function public.nome_norm(p text) returns text language sql immutable set search_path = public as $$
  select trim(regexp_replace(translate(upper(coalesce(p, '')), 'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ', 'AAAAAEEEEIIIIOOOOOUUUUCN'), '[^A-Z0-9]+', ' ', 'g')) $$;

create or replace function public.extrato_recebedor_doc(p_desc text, p_linha jsonb) returns text language sql immutable set search_path = public as $$
  select nullif(regexp_replace(coalesce(nullif(p_linha->'counterpart'->>'document', ''),
    substring(p_desc from '\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}'), substring(p_desc from '\d{3}\.\d{3}\.\d{3}-\d{2}'), ''), '\D', '', 'g'), '') $$;

create or replace function public.extrato_recebedor_nome(p_desc text, p_linha jsonb) returns text language sql immutable set search_path = public as $$
  select case when p_desc ~* '^SISPAG SALARIO' then 'SISPAG SALARIOS' else nullif(public.nome_norm(coalesce(nullif(p_linha->'counterpart'->>'name', ''),
    regexp_replace(regexp_replace(regexp_replace(coalesce(p_desc, ''), '\s*(·\s*)?(\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2})\s*$', ''), '^.* · ', ''),
      '^(PAGAMENTO DE BOLETO ENVIADO PARA|PAGAMENTOS PIX QR-CODE|SISPAG PIX QR-CODE|PIX ENVIADO PARA|PIX ENVIADO|BOLETO PAGO|PAGAMENTOS|SISPAG CONCESSIONARIA)\s+', '', 'i'))), '') end $$;

create or replace function public.fornecedor_eh_recebedor(p_forn bigint, p_doc text, p_nome text) returns boolean
language sql stable set search_path = public as $$
  select exists (
    select 1 from public.fornecedores f cross join lateral (select regexp_replace(coalesce(f.cnpj, ''), '\D', '', 'g') d) x
     where f.id = p_forn and (
       (length(p_doc) = 14 and length(x.d) = 14 and left(x.d, 8) = left(p_doc, 8)) or (length(p_doc) = 11 and x.d = p_doc)
       or (length(p_nome) >= 6 and p_nome in (public.nome_norm(f.nome), public.nome_norm(f.nome_fantasia)))))
  or exists (
    select 1 from public.fornecedores_apelidos a
     where a.fornecedor_id = p_forn and (a.documento = p_doc or (length(p_nome) >= 6 and public.nome_norm(a.apelido) = p_nome))) $$;

---------------------------------------------------------------- recebedores já usados (3+ pagamentos conciliados)
with x as (
  select t.fornecedor_id, public.extrato_recebedor_doc(e.descricao, e.linha_original) doc, public.extrato_recebedor_nome(e.descricao, e.linha_original) nome, e.data, p.id
    from public.extrato_lancamentos e join public.contas_bancarias c on c.id = e.conta_bancaria_id and c.tipo = 'corrente'
    join public.pagamentos p on p.id = e.pagamento_id and not p.estornado join public.titulos_pagar t on t.id = p.titulo_id
   where e.valor < 0 and t.fornecedor_id is not null),
g as (
  select fornecedor_id, doc, (array_agg(nome order by data desc))[1] nome, count(distinct id) n from x
   where doc is not null and nome is not null
     and doc not in (select regexp_replace(cnpj, '\D', '', 'g') from public.empresas)
     and not exists (select 1 from public.fornecedores f where f.id = x.fornecedor_id
                      and (left(regexp_replace(coalesce(f.cnpj, ''), '\D', '', 'g'), 8) = left(doc, 8)
                           or regexp_replace(coalesce(f.cnpj, ''), '\D', '', 'g') in (select regexp_replace(cnpj, '\D', '', 'g') from public.empresas)))
   group by 1, 2),
m as (select *, row_number() over (partition by doc order by n desc, fornecedor_id) ordem from g)
insert into public.fornecedores_apelidos (fornecedor_id, apelido, documento)
select fornecedor_id, nome, doc from m where n >= 3 and ordem = 1
on conflict (coalesce(fornecedor_id, 0::bigint), upper(coalesce(nome_esperado, '')), upper(apelido)) do update set documento = coalesce(fornecedores_apelidos.documento, excluded.documento);

---------------------------------------------------------------- Pronampe: principal + juros de cada parcela
create or replace function public.giro_parcela(p_linha bigint) returns table (principal_id bigint, juros_ids bigint[], principal numeric, vencimento date)
language sql stable set search_path = public as $$
  with l as (select e.*, c.empresa_id, regexp_match(e.descricao, '^PARCELA GIRO 0*(\d+)/0*(\d+)') m
               from public.extrato_lancamentos e join public.contas_bancarias c on c.id = e.conta_bancaria_id where e.id = p_linha and e.valor < 0),
  p as (select t.id, t.valor, t.data_vencimento, l.empresa_id from l join public.titulos_pagar t on t.empresa_id = l.empresa_id and t.situacao <> 'cancelado'
          and t.descricao ilike 'Giro Pronampe - Amortiza%Principal%' and t.descricao ~ ('Parcela \(0*' || l.m[1] || '/0*' || l.m[2] || '\)')
          and abs(t.data_vencimento - l.data) <= 10)
  select p.id, (select array_agg(j.id order by j.id) from public.titulos_pagar j where j.empresa_id = p.empresa_id and j.situacao <> 'cancelado'
                  and j.descricao ilike 'Giro Pronampe - juros%' and abs(j.data_vencimento - p.data_vencimento) <= 3), p.valor, p.data_vencimento
    from p where (select count(*) from p) = 1 $$;

-- Parcela já baixada nos dois títulos: liga as baixas ao débito do banco (e acerta a data pela do banco)
create or replace function public.giro_conciliar_pagas() returns integer language plpgsql security definer set search_path = public as $$
declare l record; g record; v_ids bigint[]; v_soma numeric; n int := 0;
begin
  for l in select e.* from public.extrato_lancamentos e where e.conciliacao = 'pendente' and e.valor < 0 and e.pagamento_id is null and e.descricao ~ '^PARCELA GIRO' order by e.data loop
    select * into g from public.giro_parcela(l.id);
    if g.principal_id is null or g.juros_ids is null then continue; end if;
    select array_agg(p.id order by p.valor desc), sum(p.valor + coalesce(p.juros, 0) + coalesce(p.multa, 0) - coalesce(p.desconto, 0)) into v_ids, v_soma
      from public.pagamentos p where p.titulo_id = any(g.juros_ids || g.principal_id) and not p.estornado and not p.conciliado;
    if v_ids is null or abs(v_soma + l.valor) >= 0.005 then continue; end if;
    update public.pagamentos set conciliado = true, conta_bancaria_id = l.conta_bancaria_id, data_pagamento = l.data,
           observacoes = concat_ws(' · ', observacoes, 'Conciliado com a linha #' || l.id || ' do extrato (parcela do empréstimo)') where id = any(v_ids);
    update public.extrato_lancamentos set conciliacao = 'conciliado', conciliado_em = now(), conciliado_por = auth.uid(), pagamento_id = v_ids[1],
           categoria_financeira_id = (select t.categoria_financeira_id from public.pagamentos p join public.titulos_pagar t on t.id = p.titulo_id where p.id = v_ids[1]),
           observacoes = concat_ws(' · ', observacoes, 'Conciliado automaticamente: principal + juros (pagamentos #' || array_to_string(v_ids, ', #') || ')') where id = l.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.giro_conciliar_pagas() from public, anon, authenticated;

-- Previsão dos juros das próximas parcelas = juros da última parcela debitada
create or replace function public.giro_atualizar_previsao(p_linha bigint) returns integer language plpgsql security definer set search_path = public as $$
declare g record; v_emp int; v_val numeric; v_data date; n int;
begin
  select * into g from public.giro_parcela(p_linha);
  select c.empresa_id, -e.valor - g.principal, e.data into v_emp, v_val, v_data from public.extrato_lancamentos e join public.contas_bancarias c on c.id = e.conta_bancaria_id where e.id = p_linha;
  if g.principal_id is null or coalesce(v_val, 0) <= 0 then return 0; end if;
  update public.titulos_pagar set valor = v_val where empresa_id = v_emp and descricao ilike 'Giro Pronampe - juros%' and situacao in ('aberto', 'programado')
     and valor_pago = 0 and data_vencimento > v_data + 10 and valor <> v_val;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.giro_atualizar_previsao(bigint) from public, anon, authenticated;

---------------------------------------------------------------- baixas sugeridas (não grava nada)
create or replace function public.baixas_sugeridas(p_desde date default null)
returns table (linha_id bigint, data date, conta text, empresa_id int, recebedor text, valor numeric, tipo text, recebedor_novo boolean, titulos bigint[], detalhe jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  if session_user = 'authenticator' and (auth.uid() is null or not (select public.pode('conciliacao')) or not (select public.pode('pagar'))) then
    raise exception 'Sem permissão para ver as baixas sugeridas'; end if;
  return query
  with l as materialized (
    select e.id, e.data, e.valor, e.descricao, c.descricao conta, c.empresa_id::int emp, public.extrato_recebedor_doc(e.descricao, e.linha_original) doc,
           public.extrato_recebedor_nome(e.descricao, e.linha_original) nome
      from public.extrato_lancamentos e join public.contas_bancarias c on c.id = e.conta_bancaria_id and c.tipo = 'corrente' and c.situacao = 'ativo'
     where e.conciliacao = 'pendente' and e.pagamento_id is null and e.valor < 0 and e.data >= coalesce(p_desde, current_date - 45)),
  k as materialized (
    select l.id, t.id tid, public.fornecedor_eh_recebedor(t.fornecedor_id, l.doc, l.nome) conhecido
      from l join public.titulos_pagar t on t.empresa_id = l.emp and t.situacao in ('aberto', 'programado', 'parcial') and not coalesce(t.projecao, false)
       and abs(t.saldo + l.valor) < 0.005 and t.data_vencimento between l.data - 10 and l.data + 5
     where coalesce(l.doc, '') <> all (select regexp_replace(e.cnpj, '\D', '', 'g') from public.empresas e) and l.descricao !~ '^PARCELA GIRO' and l.nome is not null
       -- já existe baixa feita à mão com o mesmo valor e data próxima: é caso de ligar, não de baixar outra vez
       and not exists (select 1 from public.pagamentos p join public.titulos_pagar tp on tp.id = p.titulo_id where tp.empresa_id = l.emp and not p.conciliado and not p.estornado
                        and abs(p.valor + coalesce(p.juros, 0) + coalesce(p.multa, 0) - coalesce(p.desconto, 0) + l.valor) < 0.005 and abs(p.data_pagamento - l.data) <= 5)),
  c as (select * from k where conhecido or not exists (select 1 from k k2 where k2.id = k.id and k2.conhecido)),
  par as (select c.id, c.tid, c.conhecido from c where (select count(*) from c a where a.id = c.id) = 1 and (select count(*) from c b where b.tid = c.tid) = 1),
  giro as (select l.id, g.principal_id, g.juros_ids[1] jid, -l.valor - g.principal juros from l cross join lateral public.giro_parcela(l.id) g
            where l.descricao ~ '^PARCELA GIRO' and array_length(g.juros_ids, 1) = 1 and -l.valor > g.principal
              and not exists (select 1 from public.titulos_pagar t where t.id in (g.principal_id, g.juros_ids[1]) and (t.valor_pago > 0 or t.situacao not in ('aberto', 'programado'))))
  select l.id, l.data, l.conta, l.emp, coalesce(l.nome, l.descricao), -l.valor, case when gi.id is null then 'titulo' else 'giro' end,
         gi.id is null and not par.conhecido, case when gi.id is null then array[par.tid] else array[gi.principal_id, gi.jid] end,
         (select jsonb_agg(jsonb_build_object('id', t.id, 'fornecedor', f.nome, 'documento', t.documento, 'descricao', left(t.descricao, 90), 'vencimento', t.data_vencimento,
             'valor', case when t.id = gi.jid then gi.juros else t.saldo end) order by t.id = gi.jid)
            from public.titulos_pagar t left join public.fornecedores f on f.id = t.fornecedor_id where t.id in (par.tid, gi.principal_id, gi.jid))
    from l left join par on par.id = l.id left join giro gi on gi.id = l.id
   where par.id is not null or gi.id is not null order by l.data, l.id;
end $$;
revoke execute on function public.baixas_sugeridas(date) from public, anon;
grant execute on function public.baixas_sugeridas(date) to authenticated;

-- Confirma uma sugestão: baixa os títulos, concilia a linha e aprende o recebedor
create or replace function public.baixa_sugerida_confirmar(p_linha bigint, p_titulos bigint[], p_desde date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s record; l record; t record; v_pg bigint; v_ids bigint[] := '{}'; v_doc text; v_nome text; v_juros numeric;
begin
  if session_user = 'authenticator' and (auth.uid() is null or not public.pode('conciliacao', 'alterar') or not public.pode('pagar', 'criar') or not public.pode_acao('pagar.conciliar')) then
    raise exception 'Sem permissão para dar baixa pelo extrato'; end if;
  select * into l from public.extrato_lancamentos where id = p_linha for update;
  perform 1 from public.titulos_pagar where id = any(p_titulos) order by id for update;
  select * into s from public.baixas_sugeridas(p_desde) b where b.linha_id = p_linha;
  if s.linha_id is null or not (s.titulos @> p_titulos and p_titulos @> s.titulos) then raise exception 'Esta sugestão mudou: atualize a lista'; end if;
  if s.recebedor_novo and session_user = 'authenticator' and not public.eh_admin() then
    raise exception 'Recebedor novo (%): a primeira baixa em nome dele só o Paulo ou a Leila confirmam', s.recebedor; end if;
  if auth.uid() is null then perform set_config('nox.baixa_extrato', 'sim', true); end if;
  if s.tipo = 'giro' then
    v_juros := s.valor - (select saldo from public.titulos_pagar where id = s.titulos[1]);
    update public.titulos_pagar set valor = v_juros where id = s.titulos[2] and valor <> v_juros;
  end if;
  for t in select * from public.titulos_pagar where id = any(s.titulos) order by array_position(s.titulos, id) loop
    insert into public.pagamentos (titulo_id, data_pagamento, valor, conta_bancaria_id, forma_pagamento_id, identificador, conciliado, observacoes)
    values (t.id, l.data, t.saldo, l.conta_bancaria_id, t.forma_pagamento_id, coalesce(l.id_operacao, 'extrato:' || l.id), true, 'Baixa pelo extrato, linha #' || l.id || ' · recebedor: ' || s.recebedor)
    returning id into v_pg;
    v_ids := v_ids || v_pg;
  end loop;
  update public.extrato_lancamentos set conciliacao = 'conciliado', pagamento_id = v_ids[1], conciliado_em = now(), conciliado_por = auth.uid(),
         categoria_financeira_id = (select categoria_financeira_id from public.titulos_pagar where id = s.titulos[1]),
         observacoes = concat_ws(' · ', observacoes, 'Baixa pelo extrato: pagamento(s) #' || array_to_string(v_ids, ', #')) where id = l.id;
  if s.tipo = 'giro' then perform public.giro_atualizar_previsao(l.id);
  elsif s.recebedor_novo then
    v_doc := public.extrato_recebedor_doc(l.descricao, l.linha_original); v_nome := public.extrato_recebedor_nome(l.descricao, l.linha_original);
    insert into public.fornecedores_apelidos (fornecedor_id, apelido, documento)
    select fornecedor_id, v_nome, v_doc from public.titulos_pagar where id = s.titulos[1] and fornecedor_id is not null and v_nome is not null
    on conflict (coalesce(fornecedor_id, 0::bigint), upper(coalesce(nome_esperado, '')), upper(apelido)) do update set documento = coalesce(fornecedores_apelidos.documento, excluded.documento);
  end if;
  if auth.uid() is null then perform set_config('nox.baixa_extrato', '', true); end if;
  return jsonb_build_object('pagamentos', v_ids, 'aprendido', s.recebedor_novo);
end $$;
revoke execute on function public.baixa_sugerida_confirmar(bigint, bigint[], date) from public, anon;
grant execute on function public.baixa_sugerida_confirmar(bigint, bigint[], date) to authenticated;

---------------------------------------------------------------- comprovante divergente que o banco já provou
create or replace function public.comprovante_provado_no_banco(p_anexo bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.titulos_anexos x join public.pagamentos p on p.id = x.pagamento_id and p.conciliado and not p.estornado
      join public.titulos_pagar t on t.id = p.titulo_id left join public.categorias_financeiras cf on cf.id = t.categoria_financeira_id
     where x.id = p_anexo and (
       exists (select 1 from jsonb_array_elements(x.conferencia->'itens') i where i->>'item' = 'Fornecedor' and (i->>'ok')::boolean)
       or cf.codigo like '5.01.%'
       or exists (select 1 from public.extrato_lancamentos e where e.pagamento_id = p.id
                   and (e.descricao ~* '^(IOF|JUROS|TAR|SISPAG SALARIO)' or public.fornecedor_eh_recebedor(t.fornecedor_id,
                        public.extrato_recebedor_doc(e.descricao, e.linha_original), public.extrato_recebedor_nome(e.descricao, e.linha_original)))))) $$;
revoke execute on function public.comprovante_provado_no_banco(bigint) from public, anon, authenticated;

do $$
declare v text := pg_get_functiondef('public.minhas_aprovacoes()'::regprocedure);
        a text := 'x.conferencia is not null and (x.conferencia->>''ok'')::boolean is false and x.ciente_em is null';
begin
  if position('comprovante_provado_no_banco' in v) = 0 then
    if position(a in v) = 0 then raise exception 'minhas_aprovacoes mudou: trecho não encontrado; nada foi aplicado'; end if;
    execute replace(v, a, a || ' and not public.comprovante_provado_no_banco(x.id)');
  end if;
  v := pg_get_functiondef('public.conciliar_bancos_diario(date)'::regprocedure);
  if position('giro_conciliar_pagas' in v) = 0 then
    if position('perform public.transferencias_confrontar(null);' in v) = 0 or position('|| ''marque como transferência ou classifique. ' in v) = 0 then
      raise exception 'conciliar_bancos_diario mudou: trecho não encontrado; nada foi aplicado'; end if;
    v := replace(v, 'perform public.transferencias_confrontar(null);', 'v_feitas := v_feitas + public.giro_conciliar_pagas();
  perform public.transferencias_confrontar(null);');
    v := replace(v, '|| ''marque como transferência ou classifique. ', '|| ''marque como transferência ou classifique. Comece pelo botão "Baixas sugeridas": '' || (select count(*) from public.baixas_sugeridas(v_desde)) || '' pagamento(s) com a conta já encontrada. ');
    execute v;
  end if;
end $$;
revoke execute on function public.conciliar_bancos_diario(date) from public, anon, authenticated;

---------------------------------------------------------------- acertos do Pronampe (aprovados pelo Paulo)
do $$
declare v_t bigint; v_linha bigint;
begin
  perform set_config('nox.baixa_extrato', 'sim', true);
  -- 08/2026: juros estavam na categoria de amortização
  perform set_config('nox.quarentena', 'sim', true);
  update public.titulos_pagar set categoria_financeira_id = (select id from public.categorias_financeiras where codigo = '7.02.003')
   where id = 1487 and valor = 1330.76 and descricao ilike 'Giro Pronampe - juros%' and categoria_financeira_id = (select id from public.categorias_financeiras where codigo = '10.03.002');
  perform set_config('nox.quarentena', '', true);
  -- 10/2026: banco cobrou 4.613,77 (juros 1.429,10); estavam lançados 979,10
  if exists (select 1 from public.titulos_pagar where id = 1774 and valor = 979.10) and not exists (select 1 from public.titulos_pagar where origem_ref->>'complemento_de' = '1774') then
    insert into public.titulos_pagar (empresa_id, fornecedor_id, documento, descricao, categoria_financeira_id, valor, data_emissao, data_competencia, data_vencimento, data_programada, conta_bancaria_id, origem, origem_ref, projecao, situacao, valor_pago, saldo)
    select empresa_id, coalesce(fornecedor_id, (select fornecedor_id from public.titulos_pagar where id = 1913)), documento, 'GIRO PRONAMPE - JUROS - COMPLEMENTO DA PARCELA 11 (LANÇADO 979,10; O BANCO COBROU 1.429,10)', categoria_financeira_id, 450.00, coalesce(data_emissao, data_vencimento), data_competencia,
           data_vencimento, data_vencimento, 8, 'manual', jsonb_build_object('complemento_de', '1774'), false, 'aberto', 0, 450.00 from public.titulos_pagar where id = 1774 returning id into v_t;
    insert into public.pagamentos (titulo_id, data_pagamento, valor, conta_bancaria_id, observacoes) values (v_t, date '2026-10-13', 450.00, 8, 'Complemento dos juros da parcela 11, conferido com o extrato');
  end if;
  perform public.giro_conciliar_pagas();
  select id into v_linha from public.extrato_lancamentos where descricao ~ '^PARCELA GIRO' and conciliacao = 'conciliado' order by data desc limit 1;
  if v_linha is not null then perform public.giro_atualizar_previsao(v_linha); end if;
  perform set_config('nox.baixa_extrato', '', true);
end $$;
