-- =====================================================================
-- 278 · Baixa automática do pagamento em cheque
--  · A conta a pagar ganha o campo "Número do cheque". No extrato o cheque vem só com o número, sem o nome de quem
--    recebeu; com o número anotado, a conta baixa sozinha quando o cheque cai (mesma empresa, mesmo número, valor exato).
--  · Trava: escolheu a forma "Cheque", o número é obrigatório para salvar a conta e para registrar o pagamento.
--    Conta que nasce de pedido de compra em cheque entra sem número e fica na pendência "Cheque sem número".
--  · Cheque pré-datado: aceita cair até 180 dias depois do vencimento ou 60 dias antes.
--  · Sem número anotado nada baixa sozinho: vira sugestão para o Paulo ou a Leila confirmar, ou aviso pedindo o número.
--  · Avisa quando o cheque saiu de uma empresa e a conta está na outra, ou quando o valor não é o mesmo.
--  · Não muda a baixa de Pix, boleto e transferência. Não altera nenhuma conta já lançada.
--  Para voltar atrás: a trava do pagamento sai com  alter table public.pagamentos disable trigger exige_cheque;
-- =====================================================================

alter table public.titulos_pagar add column if not exists cheque_numero text check (cheque_numero ~ '^[1-9][0-9]{0,9}$');
comment on column public.titulos_pagar.cheque_numero is 'Número do cheque dado em pagamento, sem zeros à esquerda (é por ele que a baixa acha a saída no extrato)';

-- "CH COMPENSADO 341 000043" → 43
create or replace function public.extrato_cheque_numero(p_desc text) returns text language sql immutable set search_path = public as $$
  select case when p_desc ~* '^CH(EQUE)?\.?\s+COMP' then nullif(ltrim(substring(p_desc from '(\d+)\s*$'), '0'), '') end $$;

---------------------------------------------------------------- da tela: grava também o número do cheque
CREATE OR REPLACE FUNCTION public.salvar_titulo_pagar(p_titulo jsonb, p_rateio jsonb DEFAULT NULL::jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'public'
as $$
declare v_id bigint := nullif(p_titulo->>'id', '')::bigint; v_dados jsonb := p_titulo - 'id';
begin
  if v_id is null then
    insert into public.titulos_pagar select * from jsonb_populate_record(null::public.titulos_pagar,
      v_dados || jsonb_build_object('id', nextval(pg_get_serial_sequence('public.titulos_pagar', 'id')),
        'criado_em', now(), 'atualizado_em', now(), 'valor_pago', 0, 'saldo', coalesce(v_dados->'valor', '0'::jsonb), 'situacao', coalesce(v_dados->>'situacao', 'aberto')))
    returning id into v_id;
  else
    update public.titulos_pagar t set (empresa_id, fornecedor_id, documento, descricao, categoria_financeira_id, valor, data_emissao,
        data_competencia, data_vencimento, data_programada, conta_bancaria_id, forma_pagamento_id, codigo_barras, parcela, parcelas,
        observacoes, situacao, motivo_cancelamento, projecao, pix, link_pagamento, urgente, vencimento_estimado, cheque_numero) =
      (select r.empresa_id, r.fornecedor_id, r.documento, r.descricao, r.categoria_financeira_id, r.valor, r.data_emissao,
        r.data_competencia, r.data_vencimento, r.data_programada, r.conta_bancaria_id, r.forma_pagamento_id, r.codigo_barras, r.parcela, r.parcelas,
        r.observacoes, coalesce(r.situacao, t.situacao), r.motivo_cancelamento, coalesce(r.projecao, t.projecao),
        r.pix, r.link_pagamento, coalesce(r.urgente, t.urgente), coalesce(r.vencimento_estimado, t.vencimento_estimado), r.cheque_numero
       from jsonb_populate_record(t, v_dados) r)
    where t.id = v_id;
    if not found then raise exception 'Título % não encontrado ou sem permissão', v_id; end if;
  end if;
  if exists (select 1 from public.titulos_pagar t join public.formas_pagamento f on f.id = t.forma_pagamento_id
              where t.id = v_id and upper(f.nome) = 'CHEQUE' and t.cheque_numero is null and t.situacao in ('aberto', 'programado', 'parcial')) then
    raise exception 'Pagamento em cheque: anote o número do cheque'; end if;
  if p_rateio is not null then
    delete from public.titulos_pagar_rateio where titulo_id = v_id;
    insert into public.titulos_pagar_rateio (titulo_id, categoria_financeira_id, valor, observacao)
    select v_id, (x->>'categoria_financeira_id')::bigint, (x->>'valor')::numeric, x->>'observacao'
    from jsonb_array_elements(p_rateio) x where coalesce((x->>'valor')::numeric, 0) > 0;
  end if;
  return v_id;
end $$;
revoke execute on function public.salvar_titulo_pagar(jsonb, jsonb) from public, anon;
grant execute on function public.salvar_titulo_pagar(jsonb, jsonb) to authenticated;

---------------------------------------------------------------- sugestões: cheque casa pelo número
CREATE OR REPLACE FUNCTION public.baixas_sugeridas(p_desde date DEFAULT NULL::date)
 RETURNS TABLE(linha_id bigint, data date, conta text, empresa_id integer, recebedor text, valor numeric, tipo text, recebedor_novo boolean, titulos bigint[], detalhe jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
as $$
begin
  if session_user = 'authenticator' and (auth.uid() is null or not (select public.pode('conciliacao')) or not (select public.pode('pagar'))) then
    raise exception 'Sem permissão para ver as baixas sugeridas'; end if;
  return query
  with l as materialized (
    select e.id, e.data, e.valor, e.descricao, c.descricao conta, c.empresa_id::int emp, public.extrato_recebedor_doc(e.descricao, e.linha_original) doc,
           public.extrato_recebedor_nome(e.descricao, e.linha_original) nome, public.extrato_cheque_numero(e.descricao) ch
      from public.extrato_lancamentos e join public.contas_bancarias c on c.id = e.conta_bancaria_id and c.tipo = 'corrente' and c.situacao = 'ativo'
     where e.conciliacao = 'pendente' and e.pagamento_id is null and e.valor < 0 and e.data >= coalesce(p_desde, current_date - 45)),
  k as materialized (
    select l.id, t.id tid, case when l.ch is null then public.fornecedor_eh_recebedor(t.fornecedor_id, l.doc, l.nome) else coalesce(t.cheque_numero = l.ch, false) end conhecido
      from l join public.titulos_pagar t on t.empresa_id = l.emp and t.situacao in ('aberto', 'programado', 'parcial') and not coalesce(t.projecao, false)
       and abs(t.saldo + l.valor) < 0.005
       -- cheque: vale o número anotado na conta (pré-datado pode cair bem depois); com outro número anotado, nunca é ele
       and (l.ch is null or t.cheque_numero is null or t.cheque_numero = l.ch)
       and (t.data_vencimento between l.data - 10 and l.data + 5 or (t.cheque_numero = l.ch and t.data_vencimento between l.data - 180 and l.data + 60))
     where coalesce(l.doc, '') <> all (select regexp_replace(e.cnpj, '\D', '', 'g') from public.empresas e) and l.descricao !~ '^PARCELA GIRO' and l.nome is not null
       -- já existe baixa feita à mão com o mesmo valor e data próxima: é caso de ligar, não de baixar outra vez
       and not exists (select 1 from public.pagamentos p join public.titulos_pagar tp on tp.id = p.titulo_id where tp.empresa_id = l.emp and not p.conciliado and not p.estornado
                        and abs(p.valor + coalesce(p.juros, 0) + coalesce(p.multa, 0) - coalesce(p.desconto, 0) + l.valor) < 0.005 and abs(p.data_pagamento - l.data) <= 5)),
  c as (select * from k where conhecido or not exists (select 1 from k k2 where k2.id = k.id and k2.conhecido)),
  par as (select c.id, c.tid, c.conhecido from c where (select count(*) from c a where a.id = c.id) = 1 and (select count(*) from c b where b.tid = c.tid) = 1),
  giro as (select l.id, g.principal_id, g.juros_ids[1] jid, -l.valor - g.principal juros from l cross join lateral public.giro_parcela(l.id) g
            where l.descricao ~ '^PARCELA GIRO' and array_length(g.juros_ids, 1) = 1 and -l.valor > g.principal
              and not exists (select 1 from public.titulos_pagar t where t.id in (g.principal_id, g.juros_ids[1]) and (t.valor_pago > 0 or t.situacao not in ('aberto', 'programado'))))
  select l.id, l.data, l.conta, l.emp, coalesce('CHEQUE Nº ' || l.ch, l.nome, l.descricao), -l.valor, case when gi.id is null then 'titulo' else 'giro' end,
         gi.id is null and not par.conhecido, case when gi.id is null then array[par.tid] else array[gi.principal_id, gi.jid] end,
         (select jsonb_agg(jsonb_build_object('id', t.id, 'fornecedor', f.nome, 'documento', t.documento, 'descricao', left(t.descricao, 90), 'vencimento', t.data_vencimento,
             'valor', case when t.id = gi.jid then gi.juros else t.saldo end) order by t.id = gi.jid)
            from public.titulos_pagar t left join public.fornecedores f on f.id = t.fornecedor_id where t.id in (par.tid, gi.principal_id, gi.jid))
    from l left join par on par.id = l.id left join giro gi on gi.id = l.id
   where par.id is not null or gi.id is not null order by l.data, l.id;
end $$;
revoke execute on function public.baixas_sugeridas(date) from public, anon;
grant execute on function public.baixas_sugeridas(date) to authenticated;

---------------------------------------------------------------- confirmação: forma de pagamento = cheque
CREATE OR REPLACE FUNCTION public.baixa_sugerida_confirmar(p_linha bigint, p_titulos bigint[], p_desde date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
as $$
declare s record; l record; t record; v_pg bigint; v_ids bigint[] := '{}'; v_doc text; v_nome text; v_juros numeric; v_ch text; v_forma_ch bigint;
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
  v_ch := public.extrato_cheque_numero(l.descricao);
  if v_ch is not null then
    select id into v_forma_ch from public.formas_pagamento where upper(nome) = 'CHEQUE' order by id limit 1;
    update public.titulos_pagar set cheque_numero = v_ch where id = any(s.titulos) and cheque_numero is null;
  end if;
  if s.tipo = 'giro' then
    v_juros := s.valor - (select saldo from public.titulos_pagar where id = s.titulos[1]);
    update public.titulos_pagar set valor = v_juros where id = s.titulos[2] and valor <> v_juros;
  end if;
  for t in select * from public.titulos_pagar where id = any(s.titulos) order by array_position(s.titulos, id) loop
    insert into public.pagamentos (titulo_id, data_pagamento, valor, conta_bancaria_id, forma_pagamento_id, identificador, conciliado, observacoes)
    values (t.id, l.data, t.saldo, l.conta_bancaria_id, coalesce(v_forma_ch, t.forma_pagamento_id), coalesce(l.id_operacao, 'extrato:' || l.id), true, 'Baixa pelo extrato, linha #' || l.id || ' · recebedor: ' || s.recebedor)
    returning id into v_pg;
    v_ids := v_ids || v_pg;
  end loop;
  update public.extrato_lancamentos set conciliacao = 'conciliado', pagamento_id = v_ids[1], conciliado_em = now(), conciliado_por = auth.uid(),
         categoria_financeira_id = (select categoria_financeira_id from public.titulos_pagar where id = s.titulos[1]),
         observacoes = concat_ws(' · ', observacoes, 'Baixa pelo extrato: pagamento(s) #' || array_to_string(v_ids, ', #')) where id = l.id;
  if s.tipo = 'giro' then perform public.giro_atualizar_previsao(l.id);
  elsif s.recebedor_novo and v_ch is null then   -- cheque não traz o nome de quem recebeu: não há o que aprender
    v_doc := public.extrato_recebedor_doc(l.descricao, l.linha_original); v_nome := public.extrato_recebedor_nome(l.descricao, l.linha_original);
    insert into public.fornecedores_apelidos (fornecedor_id, apelido, documento)
    select fornecedor_id, v_nome, v_doc from public.titulos_pagar where id = s.titulos[1] and fornecedor_id is not null and v_nome is not null
    on conflict (coalesce(fornecedor_id, 0::bigint), upper(coalesce(nome_esperado, '')), upper(apelido)) do update set documento = coalesce(fornecedores_apelidos.documento, excluded.documento);
  end if;
  if auth.uid() is null then perform set_config('nox.baixa_extrato', '', true); end if;
  return jsonb_build_object('pagamentos', v_ids, 'aprendido', s.recebedor_novo and v_ch is null);
end $$;
revoke execute on function public.baixa_sugerida_confirmar(bigint, bigint[], date) from public, anon;
grant execute on function public.baixa_sugerida_confirmar(bigint, bigint[], date) to authenticated;

---------------------------------------------------------------- avisos do que não fecha
CREATE OR REPLACE FUNCTION public.extrato_estranhos(p_desde date DEFAULT NULL::date)
 RETURNS TABLE(linha_id bigint, data date, conta text, empresa_id integer, recebedor text, valor numeric, motivo text, explicacao text, titulo_id bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
as $$
begin
  if session_user = 'authenticator' and (auth.uid() is null or not (select public.pode('conciliacao')) or not (select public.pode('pagar'))) then
    raise exception 'Sem permissão para ver os avisos do extrato'; end if;
  return query
  with sug as materialized (select b.linha_id, b.recebedor_novo, b.titulos, b.detalhe from public.baixas_sugeridas() b),
  l as materialized (
    select e.id, e.data, -e.valor v, e.descricao, c.descricao conta, c.empresa_id::int emp, public.extrato_recebedor_doc(e.descricao, e.linha_original) doc,
           coalesce('CHEQUE Nº ' || public.extrato_cheque_numero(e.descricao), public.extrato_recebedor_nome(e.descricao, e.linha_original), e.descricao) nome, e.sem_baixa_auto,
           public.extrato_cheque_numero(e.descricao) ch
      from public.extrato_lancamentos e join public.contas_bancarias c on c.id = e.conta_bancaria_id and c.tipo = 'corrente' and c.situacao = 'ativo'
     where e.conciliacao = 'pendente' and e.valor < 0 and e.descricao !~* '^(IOF|JUROS|TAR|REND|APL)' and e.descricao not ilike '%NOX PEC%' and not (c.banco ilike '%btg%' and e.descricao ~* 'fatura')
       and e.data >= coalesce(p_desde, (select g.valor::date from public.integracao_config g where g.chave = 'baixa_extrato_avisos_desde'))),
  t as materialized (
    select l.id, tp.id tid, tp.saldo, tp.data_vencimento venc, coalesce(tp.projecao, false) prev, abs(tp.saldo - l.v) < 0.005 exato
      from l join public.titulos_pagar tp on tp.empresa_id = l.emp and tp.situacao in ('aberto', 'programado', 'parcial') and tp.data_vencimento between l.data - 15 and l.data + 10
       and abs(tp.saldo - l.v) <= l.v * 0.15 and public.fornecedor_eh_recebedor(tp.fornecedor_id, l.doc, l.nome))
  select l.id, l.data, l.conta, l.emp, l.nome, l.v, x.m, x.txt, x.tid
    from l left join sug s on s.linha_id = l.id
    cross join lateral (
      select * from (
        select 1::numeric o, 'novo' m, case when l.ch is null then 'Recebedor novo: parece' else 'Cheque sem o número anotado: parece' end || ' ser a conta de ' || coalesce(s.detalhe->0->>'fornecedor', 'fornecedor sem nome') || case when l.ch is null then '. Paulo ou Leila confirmam a primeira vez.' else '. Paulo ou Leila confirmam.' end txt, s.titulos[1] tid where s.recebedor_novo
        union all select 2, 'estornada', 'O pagamento desta saída foi estornado: ligue à conta certa.', s.titulos[1] where l.sem_baixa_auto
        union all select 3, 'ligar', 'Já existe baixa feita à mão com este valor: falta só ligar ao extrato.', (select min(p.titulo_id) from public.pagamentos p join public.titulos_pagar tp on tp.id = p.titulo_id
            where tp.empresa_id = l.emp and not p.conciliado and not p.estornado and abs(p.valor + coalesce(p.juros, 0) + coalesce(p.multa, 0) - coalesce(p.desconto, 0) - l.v) < 0.005 and abs(p.data_pagamento - l.data) <= 5)
        union all (select 3.5, 'sem_conta', case when tp.empresa_id <> l.emp then 'O cheque saiu de uma empresa e a conta com este número está na outra: acerte a empresa da conta.'
              else 'A conta com este número de cheque é de ' || public.reais_txt(tp.saldo) || ': confira o valor ou o número.' end, tp.id
            from public.titulos_pagar tp where l.ch is not null and tp.cheque_numero = l.ch and tp.situacao in ('aberto', 'programado', 'parcial') and tp.data_vencimento between l.data - 180 and l.data + 60
             and (tp.empresa_id <> l.emp or abs(tp.saldo - l.v) >= 0.005) order by abs(tp.saldo - l.v), tp.id limit 1)
        union all select 4, 'duas', 'Há ' || count(*) || ' contas iguais deste fornecedor: escolha qual foi paga.', min(t.tid) from t where t.id = l.id and t.exato and not t.prev having count(*) > 0
        union all select 5, 'previsao', 'A conta ainda é previsão: falta lançar a nota ou a guia para dar baixa.', min(t.tid) from t where t.id = l.id and t.exato and t.prev having count(*) > 0
        union all select 6, 'dobro', 'Possível pagamento em dobro: já saiu ' || public.reais_txt(l.v) || ' para o mesmo recebedor em ' || to_char(max(e.data), 'DD/MM') || '.', null::bigint
            from public.extrato_lancamentos e join public.contas_bancarias c on c.id = e.conta_bancaria_id and c.tipo = 'corrente'
           where e.id <> l.id and abs(e.valor + l.v) < 0.005 and e.data between l.data - 10 and l.data and (e.data < l.data or e.id < l.id) and l.descricao !~* '^SISPAG SALARIO'
             and public.extrato_recebedor_nome(e.descricao, e.linha_original) = l.nome having count(*) > 0
        union all select 7, 'valor', 'Valor diferente: a conta é de ' || public.reais_txt((array_agg(t.saldo order by abs(t.saldo - l.v)))[1]) || ' (pode ser desconto, juros ou outra conta).',
            (array_agg(t.tid order by abs(t.saldo - l.v)))[1] from t where t.id = l.id and not t.exato having count(*) > 0
        union all select 8, 'sem_conta', case when l.descricao ~* '^SISPAG SALARIO' then 'Folha: não achei lançamento com este valor.'
            when l.ch is not null then 'Cheque compensado: anote o número ' || l.ch || ' na conta que ele pagou e o sistema baixa sozinho.' else 'Saiu do banco e não achei conta lançada.' end, null) z
       where z.m <> 'ligar' or z.tid is not null order by z.o limit 1) x
   where s.linha_id is null or s.recebedor_novo or l.sem_baixa_auto
   order by l.data desc, l.id;
end $$;
revoke execute on function public.extrato_estranhos(date) from public, anon;
grant execute on function public.extrato_estranhos(date) to authenticated;

---------------------------------------------------------------- trava: pagamento em cheque só com o número
-- Vale para o que é registrado à mão. O que vem do extrato (já conciliado) traz o número do próprio banco.
create or replace function public.pagamento_exige_cheque() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.formas_pagamento f where f.id = new.forma_pagamento_id and upper(f.nome) = 'CHEQUE')
     and exists (select 1 from public.titulos_pagar t where t.id = new.titulo_id and t.cheque_numero is null) then
    raise exception 'Pagamento em cheque: anote o número do cheque na conta'; end if;
  return new;
end $$;
revoke execute on function public.pagamento_exige_cheque() from public, anon, authenticated;
create or replace trigger exige_cheque before insert on public.pagamentos
  for each row when (new.forma_pagamento_id is not null and not new.conciliado and not new.estornado) execute function public.pagamento_exige_cheque();
