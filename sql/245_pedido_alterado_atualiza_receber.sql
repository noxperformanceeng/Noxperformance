-- =====================================================================
-- 245 · Pedido de venda alterado depois de faturado: conta a receber acompanha
--  · Caso que motivou: pedido 10243 (Insul Black) faturado por R$ 2.249,48 e depois alterado para
--    R$ 2.294,00; o título a receber ficou com o valor antigo e a Danielle não conseguiu dar a baixa.
--  · Agora, quando o valor de um pedido do sistema muda e a entrega já foi faturada:
--      - se a conta a receber dessa entrega ainda não tem nada recebido, o valor dela é atualizado
--        sozinho (parcelas recalculadas, a última fica com a diferença de centavos);
--      - se já tem recebimento, o valor NÃO muda (só o gestor pode mexer) e o financeiro recebe um
--        recado com o valor antigo, o novo e o link do título para pedir o ajuste.
--  · Vale só para pedidos lançados no sistema (faturados por entrega). Pedidos do Tiny e de
--    marketplace não mudam.
--  · Desfazer: desligar o gatilho pv_valor_atualiza_receber.
-- =====================================================================

-- Valor em reais no formato brasileiro (1.234,56) para textos de recado
create or replace function public.brl(v numeric)
returns text language sql immutable set search_path = public
as $$ select translate(to_char(coalesce(v, 0), 'FM999,999,999,990.00'), ',.', '.,') $$;

create or replace function public.pv_valor_atualiza_receber()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare g record; v_esperado numeric; v_atual numeric; v_receb numeric; v_n int; v_i int; v_acum numeric; tr record; v_parc numeric;
        v_de uuid; v_link text;
begin
  if new.valor_liquido is not distinct from old.valor_liquido and new.valor_produtos is not distinct from old.valor_produtos then return new; end if;
  if coalesce(new.origem, 'sistema') = 'tiny' or new.tipo = 'marketplace' then return new; end if;

  -- cada faturamento (grupo de parcelas) com entrega deste pedido
  for g in
    select t.grupo_parcelas, min(t.id) primeiro, min(t.documento) doc,
           (select jsonb_agg(distinct e) from public.titulos_receber t2, jsonb_array_elements(t2.origem_ref->'entregas') e
             where t2.grupo_parcelas = t.grupo_parcelas) entregas
      from public.titulos_receber t
     where t.origem = 'pedido_venda' and t.situacao <> 'cancelado' and t.grupo_parcelas is not null
       and t.origem_ref ? 'entregas' and t.origem_ref->'pedidos' @> to_jsonb(new.id)
     group by t.grupo_parcelas
  loop
    -- valor que o faturamento teria hoje (mesma conta do entregas_faturar)
    select coalesce(sum(x.v), 0) into v_esperado from (
      select round(sum(ei.quantidade * (it.valor_total / nullif(it.quantidade, 0))) *
             case when coalesce(pv.valor_produtos, 0) > 0 then pv.valor_liquido / pv.valor_produtos else 1 end, 2) v
        from public.pedidos_venda_entregas e
        join public.pedidos_venda pv on pv.id = e.pedido_id
        join public.pedidos_venda_entregas_itens ei on ei.entrega_id = e.id
        join public.pedidos_venda_itens it on it.id = ei.pedido_item_id
       where e.id in (select (x #>> '{}')::bigint from jsonb_array_elements(g.entregas) x)
       group by e.id, pv.valor_liquido, pv.valor_produtos) x;
    select coalesce(sum(valor), 0), coalesce(sum(valor_recebido), 0), count(*) into v_atual, v_receb, v_n
      from public.titulos_receber where grupo_parcelas = g.grupo_parcelas and situacao <> 'cancelado';
    if v_esperado <= 0 or abs(v_esperado - v_atual) < 0.01 then continue; end if;

    if v_receb = 0 then
      -- sem recebimento: atualiza as parcelas
      v_i := 0; v_acum := 0;
      for tr in select id from public.titulos_receber where grupo_parcelas = g.grupo_parcelas and situacao <> 'cancelado' order by parcela, id loop
        v_i := v_i + 1;
        v_parc := case when v_i = v_n then v_esperado - v_acum else round(v_esperado / v_n, 2) end; v_acum := v_acum + v_parc;
        update public.titulos_receber
           set valor = v_parc,
               observacoes = concat_ws(' · ', nullif(observacoes, ''), 'Valor atualizado em ' || to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM/YYYY')
                 || ': pedido alterado depois do faturamento')
         where id = tr.id;
      end loop;
    else
      -- com recebimento: não mexe; avisa o financeiro
      v_link := 'pages/financeiro/contas-receber.html?abrir=' || g.primeiro;
      v_de := coalesce(auth.uid(), (select id from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1));
      insert into public.recados (de_id, para_id, texto, link, prazo)
      select v_de, u.id,
             'Pedido ' || coalesce(new.numero_externo, new.id::text) || coalesce(' (' || nullif((select nome from public.clientes where id = new.cliente_id), '') || ')', '')
             || ' foi alterado depois de faturado: de R$ ' || public.brl(old.valor_liquido) || ' para R$ ' || public.brl(new.valor_liquido) || '.' || E'\n\n'
             || 'A conta a receber "' || coalesce(g.doc, 'título') || '" já tem recebimento e ficou com R$ ' || public.brl(v_atual)
             || '. O valor certo agora é R$ ' || public.brl(v_esperado) || '.' || E'\n'
             || 'Como já tem recebimento, só o gestor (Paulo ou Leila) pode mudar o valor do título. Peça o ajuste antes de dar a próxima baixa.',
             v_link, current_date
        from public.usuarios u
       where u.ativo and u.perfil_id = 'financeiro'
         and not exists (select 1 from public.recados r where r.para_id = u.id and r.link = v_link and r.feito_em is null);
    end if;
  end loop;
  return new;
end $$;
revoke execute on function public.pv_valor_atualiza_receber() from public, anon, authenticated;

create or replace trigger pv_valor_atualiza_receber after update of valor_liquido, valor_produtos on public.pedidos_venda
  for each row execute function public.pv_valor_atualiza_receber();

-- Resultado esperado: mudar o preço de um item de pedido já faturado por entrega
--  · sem recebimento → a conta a receber passa a ter o novo valor;
--  · com recebimento → recado para o financeiro, valor do título não muda.
