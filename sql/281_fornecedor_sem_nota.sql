-- =====================================================================
-- 281 · Fornecedor que não emite nota fiscal
--  · Cadastro de fornecedores ganha "Não emite nota fiscal". Ligado agora na SBM (2 cadastros), no Eduardo Miota e na Neo 3D.
--  · Pedido de compra desse fornecedor já nasce "sem NF". Quando o almoxarifado confere o material, o estoque entra e a
--    conta fica liberada para pagar na hora: não espera nota, não cobra o fornecedor e não passa pela fila do financeiro.
--  · Vencimento, categoria e observação corrigidos na previsão não se perdem mais na entrada do material (vale para todos os fornecedores): antes, o
--    sistema refazia a conta pelo pedido. Os anexos da previsão também passam para a conta de verdade.
--  · Entrada sem nota: o prazo conta da conferência do material (antes contava do dia em que alguém fechava a entrada, e o
--    vencimento ia para a frente).
--  · Continua valendo: se o pedido cita uma NF ou se aparece NF de serviço com o mesmo valor, não fecha sozinho.
--  Para voltar atrás: desmarque o fornecedor no cadastro.
-- =====================================================================

alter table public.fornecedores add column if not exists nao_emite_nf boolean not null default false;
comment on column public.fornecedores.nao_emite_nf is 'Fornecedor não emite nota fiscal: pedido nasce sem NF e a conta é liberada na conferência do material';
update public.fornecedores set nao_emite_nf = true where not nao_emite_nf and (nome ~* '^SBM (LASER|PINTURA)' or nome ~* '^EDUARDO MIOTA' or nome ~* '^NEO IMPRESS');

---------------------------------------------------------------- pedido já nasce sem NF (roda antes de pc_sem_nf_guarda, que exige o motivo)
create or replace function public.pc_fornecedor_sem_nf() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not coalesce(new.sem_nf_declarado, false) and exists (select 1 from public.fornecedores f where f.id = new.fornecedor_id and f.nao_emite_nf) then
    new.sem_nf_declarado := true; new.sem_nf_motivo := 'FORNECEDOR NÃO EMITE NOTA (CADASTRO)';
  end if;
  return new;
end $$;
revoke execute on function public.pc_fornecedor_sem_nf() from public, anon, authenticated;
create or replace trigger pc_fornecedor_sem_nf before insert or update of fornecedor_id, sem_nf_declarado on public.pedidos_compra
  for each row when (new.situacao in ('rascunho', 'em_aprovacao', 'recusado')) execute function public.pc_fornecedor_sem_nf();
update public.pedidos_compra p set sem_nf_declarado = true, sem_nf_motivo = 'FORNECEDOR NÃO EMITE NOTA (CADASTRO)'
 where not coalesce(p.sem_nf_declarado, false) and p.situacao in ('rascunho', 'em_aprovacao', 'recusado') and exists (select 1 from public.fornecedores f where f.id = p.fornecedor_id and f.nao_emite_nf);

---------------------------------------------------------------- vencimento que alguém corrigiu na previsão vale na entrada
create or replace function public.pc_previsao_corrigida(p_pedido bigint) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_agg(jsonb_build_object('id', t.id, 'valor', t.valor, 'vencimento', t.data_vencimento,
           'corrigido', exists (select 1 from public.auditoria a where a.tabela = 'titulos_pagar' and a.registro::text = t.id::text and a.acao <> 'incluiu'
                                  and a.antes->>'data_vencimento' is distinct from a.depois->>'data_vencimento'),
           'categoria', case when exists (select 1 from public.auditoria a where a.tabela = 'titulos_pagar' and a.registro::text = t.id::text and a.acao <> 'incluiu'
                                  and a.antes->>'categoria_financeira_id' is distinct from a.depois->>'categoria_financeira_id') then t.categoria_financeira_id end,
           'observacoes', case when t.observacoes !~* '^proje' then t.observacoes end) order by t.parcela, t.id)
    from public.titulos_pagar t where t.pedido_compra_id = p_pedido and t.origem = 'pedido_compra' and t.projecao and t.situacao in ('aberto', 'programado') and not t.origem_ref ? 'recebimento_id' $$;
revoke execute on function public.pc_previsao_corrigida(bigint) from public, anon, authenticated;

-- só quando a entrada tem as mesmas parcelas e valores da previsão (entrega completa)
create or replace function public.pc_entrada_manter_datas(p_rec bigint, p_prev jsonb) returns void language plpgsql security definer set search_path = public as $$
declare r public.pedidos_compra_recebimentos; v_novas jsonb;
begin
  select * into r from public.pedidos_compra_recebimentos where id = p_rec;
  if p_prev is null or r.id is null or r.situacao_financeiro = 'lancado' or jsonb_array_length(p_prev) <> jsonb_array_length(coalesce(r.parcelas, '[]')) then return; end if;
  if exists (select 1 from generate_series(0, jsonb_array_length(p_prev) - 1) i where abs((p_prev->i->>'valor')::numeric - (r.parcelas->i->>'valor')::numeric) > 0.02) then return; end if;
  select jsonb_agg((r.parcelas->i) || jsonb_strip_nulls(jsonb_build_object('categoria', p_prev->i->'categoria', 'observacoes', p_prev->i->'observacoes'))
                   || case when (p_prev->i->>'corrigido')::boolean then jsonb_build_object('vencimento', p_prev->i->>'vencimento', 'confirmado', true)
                           when r.nf_numero = 'SEM NF' then jsonb_build_object('vencimento', p_prev->i->>'vencimento')   -- sem nota, vale o combinado no pedido
                           else '{}' end order by i)
    into v_novas from generate_series(0, jsonb_array_length(p_prev) - 1) i;
  if v_novas is distinct from r.parcelas then
    update public.pedidos_compra_recebimentos set parcelas = v_novas where id = p_rec;
    perform public.pc_projetar_recebimento(p_rec);
  end if;
  update public.titulos_anexos a set titulo_id = t.id from public.titulos_pagar t, generate_series(0, jsonb_array_length(p_prev) - 1) i
   where a.tipo = 'pagar' and a.titulo_id = (p_prev->i->>'id')::bigint and t.projecao and t.origem_ref->>'recebimento_id' = p_rec::text and t.parcela = i + 1;
end $$;
revoke execute on function public.pc_entrada_manter_datas(bigint, jsonb) from public, anon, authenticated;

do $$
declare d text := pg_get_functiondef('public.almox_postar(bigint,bigint,text,jsonb)'::regprocedure);
begin
  if d not like '%pc_previsao_corrigida%' then
    d := replace(d, 'v_dia date;', 'v_dia date; v_prev jsonb;');
    d := replace(d, $x$  perform set_config('nox.receb_interno', '1', true);$x$, $x$  v_prev := public.pc_previsao_corrigida(p.id);   -- SQL 281
  perform set_config('nox.receb_interno', '1', true);$x$);
    d := replace(d, $x$  perform set_config('nox.receb_interno', '', true);$x$, $x$  perform set_config('nox.receb_interno', '', true);
  if p_nfe is null then perform public.pc_entrada_manter_datas(v_rec, v_prev); end if;$x$);
    -- sem nota, o prazo conta da conferência do material, e não do dia em que alguém fechou a entrada
    d := replace(d, $x$jsonb_build_object('numero', null, 'data_recebimento', v_dia,$x$, $x$jsonb_build_object('numero', null, 'data_emissao', v_dia, 'data_recebimento', v_dia,$x$);
    if d not like '%pc_entrada_manter_datas%' or d not like '%v_prev jsonb%' or d not like '%pc_previsao_corrigida%' or d not like '%''data_emissao'', v_dia,%' then raise exception 'almox_postar mudou: revisar'; end if;
    execute d;
  end if;
end $$;

---------------------------------------------------------------- lançar a entrada: o miolo fica interno; a função da tela confere a permissão e a duplicidade
CREATE OR REPLACE FUNCTION public.pc_recebimento_lancar_nucleo(p_rec bigint, p_parcelas jsonb DEFAULT NULL::jsonb, p_categoria bigint DEFAULT NULL::bigint)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
as $$
declare r public.pedidos_compra_recebimentos; p public.pedidos_compra; v_parc jsonb; v_soma numeric; v_n int; v_i int := 0; x jsonb; v_tid bigint;
        v_cats jsonb; v_ncat int; v_item_tot numeric; v_c record; v_acum numeric; v_parte numeric; v_k int; v_sem_nf boolean; v_doc text; v_boleto boolean; v_ant jsonb;
begin
  select * into r from public.pedidos_compra_recebimentos where id = p_rec for update;
  if r.id is null then raise exception 'Entrada não encontrada'; end if;
  if r.situacao_financeiro = 'lancado' then raise exception 'Esta NF já foi lançada no contas a pagar'; end if;
  if r.situacao_financeiro = 'devolvido' then raise exception 'Esta NF foi devolvida: espere compras/almoxarifado reenviar'; end if;
  select * into p from public.pedidos_compra where id = r.pedido_id;
  v_sem_nf := r.nf_numero = 'SEM NF';
  select coalesce(bool_or(f.exige_codigo), false) into v_boleto from public.formas_pagamento f where f.id = p.forma_pagamento_id;
  v_doc := case when v_sem_nf then 'Pedido ' || p.numero else 'NF ' || r.nf_numero end;
  v_parc := case when jsonb_array_length(coalesce(p_parcelas, '[]')) > 0 then p_parcelas else r.parcelas end;
  select coalesce(sum(round((y->>'valor')::numeric, 2)), 0), count(*) into v_soma, v_n from jsonb_array_elements(coalesce(v_parc, '[]')) y;
  if v_n = 0 then raise exception 'Informe as parcelas'; end if;
  if exists (select 1 from jsonb_array_elements(v_parc) y where nullif(y->>'vencimento', '') is null) then raise exception 'Parcela sem vencimento'; end if;
  if abs(v_soma - r.valor_nf) > 0.01 then raise exception 'Soma das parcelas (%) diferente do valor da NF (%)', v_soma, r.valor_nf; end if;
  -- os anexos (boleto, pedido do fornecedor) passam da previsão para a conta de verdade
  select jsonb_object_agg(t.parcela::text, t.id) into v_ant from public.titulos_pagar t where t.origem = 'pedido_compra' and t.projecao and t.origem_ref->>'recebimento_id' = p_rec::text;
  -- tira a previsão desta entrada
  delete from public.titulos_pagar where origem = 'pedido_compra' and projecao and coalesce(valor_pago, 0) = 0
     and origem_ref->>'recebimento_id' = p_rec::text;
  -- categorias dos itens recebidos (rateio quando houver mais de uma)
  select coalesce(jsonb_agg(jsonb_build_object('c', c, 'v', v)), '[]'), count(*) into v_cats, v_ncat from (
    select coalesce(i.categoria_financeira_id, pr.categoria_financeira_id) c, sum(round((i.valor_total + i.valor_ipi) * (q.quantidade / i.quantidade), 2)) v
    from jsonb_to_recordset(coalesce(r.itens, '[]')) q(item_id bigint, quantidade numeric)
    join public.pedidos_compra_itens i on i.id = q.item_id and i.pedido_id = r.pedido_id
    left join public.produtos pr on pr.id = i.produto_id
    where q.quantidade > 0 group by 1) s;
  select coalesce(sum((e->>'v')::numeric), 0) into v_item_tot from jsonb_array_elements(v_cats) e;
  for x in select * from jsonb_array_elements(v_parc) loop
    v_i := v_i + 1;
    insert into public.titulos_pagar (empresa_id, fornecedor_id, documento, descricao, categoria_financeira_id, valor, data_emissao, data_vencimento,
      data_programada, conta_bancaria_id, forma_pagamento_id, codigo_barras, parcela, parcelas, origem, origem_ref, projecao, pedido_compra_id, situacao, valor_pago, saldo, observacoes, vencimento_estimado)
    values (p.empresa_id, p.fornecedor_id, v_doc, case when v_sem_nf then v_doc || ' · sem NF' else v_doc || ' · ' || p.numero end,
      coalesce(p_categoria, (x->>'categoria')::bigint, case when v_ncat = 1 then ((v_cats->0)->>'c')::bigint end), round((x->>'valor')::numeric, 2),
      r.nf_data_emissao, (x->>'vencimento')::date, (x->>'vencimento')::date, p.conta_bancaria_id, p.forma_pagamento_id, nullif(x->>'codigo_barras', ''),
      v_i, v_n, 'pedido_compra', jsonb_build_object('pedido_compra', p.numero, 'recebimento_id', r.id, 'nf', r.nf_numero), false, p.id, 'aberto', 0, round((x->>'valor')::numeric, 2), x->>'observacoes',
      -- SQL 260: boleto sem nota eletrônica (XML) e com a data calculada pelo prazo = vencimento ainda não confirmado
      v_boleto and not coalesce((x->>'confirmado')::boolean, false) and r.nf_chave is null and nullif(x->>'codigo_barras', '') is null and (x->>'vencimento') is not distinct from (r.parcelas->(v_i - 1)->>'vencimento'))
    returning id into v_tid;
    update public.titulos_anexos set titulo_id = v_tid where tipo = 'pagar' and titulo_id = (v_ant->>(v_i::text))::bigint;
    if p_categoria is null and x->>'categoria' is null and v_ncat > 1 and v_item_tot > 0 and not exists (select 1 from jsonb_array_elements(v_cats) e where e->>'c' is null) then
      v_acum := 0; v_k := 0;
      for v_c in select (e->>'c')::bigint c, (e->>'v')::numeric v from jsonb_array_elements(v_cats) e order by (e->>'v')::numeric loop
        v_k := v_k + 1;
        v_parte := case when v_k = v_ncat then round((x->>'valor')::numeric, 2) - v_acum else round((x->>'valor')::numeric * v_c.v / v_item_tot, 2) end;
        v_acum := v_acum + v_parte;
        insert into public.titulos_pagar_rateio (titulo_id, categoria_financeira_id, valor, observacao) values (v_tid, v_c.c, v_parte, p.numero);
      end loop;
    end if;
  end loop;
  update public.pedidos_compra_recebimentos set situacao_financeiro = 'lancado', parcelas = v_parc, lancado_por = auth.uid(), lancado_em = now() where id = p_rec;
  perform public.pc_evento(r.pedido_id, 'lancado_cp', v_doc || ' lançada no contas a pagar pelo financeiro · ' || v_n || ' parcela(s)', jsonb_build_object('recebimento_id', p_rec));
  return v_n;
end $$;
revoke execute on function public.pc_recebimento_lancar_nucleo(bigint, jsonb, bigint) from public, anon, authenticated;

create or replace function public.pc_recebimento_lancar(p_rec bigint, p_parcelas jsonb default null::jsonb, p_categoria bigint default null::bigint) returns integer
language plpgsql security definer set search_path = public as $$
declare r public.pedidos_compra_recebimentos;
begin
  if not (select public.pode('pagar', 'criar')) then raise exception 'Sem permissão no contas a pagar'; end if;
  select * into r from public.pedidos_compra_recebimentos where id = p_rec for update;
  if r.id is null then raise exception 'Entrada não encontrada'; end if;
  if exists (select 1 from public.pc_recebimento_duplicados(p_rec) d where d.motivo = 'mesma_nf') then
    raise exception 'A NF % deste fornecedor já está no contas a pagar (títulos nº %). Lançar de novo duplica a cobrança. Se for regularização de NF já lançada, use "Já lançada no financeiro".',
      r.nf_numero, (select string_agg(d.titulo_id::text, ', ') from public.pc_recebimento_duplicados(p_rec) d where d.motivo = 'mesma_nf');
  end if;
  return public.pc_recebimento_lancar_nucleo(p_rec, p_parcelas, p_categoria);
end $$;
revoke execute on function public.pc_recebimento_lancar(bigint, jsonb, bigint) from public, anon;
grant execute on function public.pc_recebimento_lancar(bigint, jsonb, bigint) to authenticated;

---------------------------------------------------------------- conferência do material
CREATE OR REPLACE FUNCTION public.almox_conferir(p_chegada bigint, p_itens jsonb, p_destinos jsonb, p_nfe bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
as $$
declare c public.almox_chegadas; p public.pedidos_compra; v_itens jsonb; v_rec bigint;
begin
  if not public.almox_pode_receber() then raise exception 'Sem permissão para conferir'; end if;
  select * into c from public.almox_chegadas where id = p_chegada for update;
  if c.id is null then raise exception 'Chegada não encontrada'; end if;
  if c.conferido_em is not null or c.conferencia_em is not null then raise exception 'Este material já foi conferido'; end if;
  select * into p from public.pedidos_compra where id = c.pedido_id;
  if p.situacao not in ('aprovado', 'enviado', 'recebido_parcial') then raise exception 'O pedido % não está aguardando entrega', p.numero; end if;
  select coalesce(jsonb_agg(jsonb_build_object('item_id', r.item_id, 'quantidade', r.quantidade)), '[]') into v_itens
    from jsonb_to_recordset(coalesce(p_itens, '[]')) r(item_id bigint, quantidade numeric)
    join public.pedidos_compra_itens i on i.id = r.item_id and i.pedido_id = p.id
   where r.quantidade > 0;
  if jsonb_array_length(v_itens) = 0 then raise exception 'Informe a quantidade recebida de pelo menos um item'; end if;
  update public.almox_chegadas set conferencia_em = now(), conferencia_por = auth.uid(), itens = v_itens, destinos = coalesce(p_destinos, '[]')
   where id = c.id;
  if p_nfe is not null then
    v_rec := public.almox_postar(c.id, p_nfe, null);
    perform public.pc_evento(p.id, 'conferido', 'Material conferido e NF vinculada pelo almoxarifado · estoque atualizado', jsonb_build_object('chegada_id', c.id, 'nfe_id', p_nfe));
    return jsonb_build_object('situacao', 'entrada', 'recebimento_id', v_rec);
  -- SQL 260: "fornecedor não emite NF" na OC não vale se o pedido cita uma NF ou se há NF de serviço com este valor (vai para NF pendentes)
  elsif p.sem_nf_declarado and public.pc_nf_citada(p.id) is null and not exists (select 1 from public.nfse_do_pedido(p.id, v_itens)) then
    v_rec := public.almox_postar(c.id, null, 'FORNECEDOR NÃO EMITE NF (DECLARADO NA OC)' || coalesce(': ' || p.sem_nf_motivo, ''));
    perform public.pc_evento(p.id, 'conferido', 'Material conferido · OC sem NF (fornecedor não emite) · estoque atualizado', jsonb_build_object('chegada_id', c.id));
    -- SQL 281: fornecedor marcado "não emite nota" → a conta já sai pronta para pagar; se algo faltar, fica na fila do financeiro como antes
    if exists (select 1 from public.fornecedores f where f.id = p.fornecedor_id and f.nao_emite_nf)
       and exists (select 1 from public.pedidos_compra_recebimentos x where x.id = v_rec and x.situacao_financeiro = 'aguardando') then
      begin perform public.pc_recebimento_lancar_nucleo(v_rec, null, null);
      exception when others then perform public.pc_evento(p.id, 'conferido', 'A conta não foi liberada sozinha e ficou para o financeiro lançar: ' || sqlerrm, jsonb_build_object('chegada_id', c.id)); end;
    end if;
    return jsonb_build_object('situacao', 'entrada_sem_nf', 'recebimento_id', v_rec);
  end if;
  perform public.pc_evento(p.id, 'conferido', 'Material conferido no almoxarifado · aguardando a NF para dar entrada no estoque', jsonb_build_object('chegada_id', c.id));
  return jsonb_build_object('situacao', 'aguardando_nf');
end $$;
revoke execute on function public.almox_conferir(bigint, jsonb, jsonb, bigint) from public, anon;
grant execute on function public.almox_conferir(bigint, jsonb, jsonb, bigint) to authenticated;

---------------------------------------------------------------- material desses fornecedores já conferido e parado à espera de nota: libera agora
do $$
declare c record; v_rec bigint;
begin
  for c in select a.id, a.pedido_id from public.almox_chegadas a join public.pedidos_compra p on p.id = a.pedido_id join public.fornecedores f on f.id = p.fornecedor_id and f.nao_emite_nf
            where a.conferencia_em is not null and a.conferido_em is null and p.situacao in ('aprovado', 'enviado', 'recebido_parcial')
              and public.pc_nf_citada(p.id) is null and not exists (select 1 from public.nfse_do_pedido(p.id, a.itens)) order by a.id loop
    v_rec := public.almox_postar(c.id, null, 'FORNECEDOR NÃO EMITE NF (CADASTRO, CONFIRMADO PELO PAULO)');
    perform public.pc_evento(c.pedido_id, 'sem_nf', 'Fornecedor não emite nota: estoque atualizado e conta liberada para pagar', jsonb_build_object('chegada_id', c.id));
    if exists (select 1 from public.pedidos_compra_recebimentos x where x.id = v_rec and x.situacao_financeiro = 'aguardando') then perform public.pc_recebimento_lancar_nucleo(v_rec, null, null); end if;
  end loop;
end $$;
