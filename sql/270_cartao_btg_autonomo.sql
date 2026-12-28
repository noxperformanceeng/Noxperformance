-- =====================================================================
-- 270 · Cartão BTG sem conferência manual: parcelada, estorno, centavos e assinatura
--  · Compra parcelada: liga pela soma das parcelas ou pela 1ª parcela, do jeito que o BTG escrever. Se o BTG repetir a mesma
--    compra todo mês, as repetições são reconhecidas e não viram compra nova.
--  · Estorno: vira um abatimento na fatura em que cair. Na baixa, entra como desconto nas contas (primeiro na compra estornada).
--    Compra estornada que nem chegou a ser lançada: as duas linhas se anulam.
--  · Duas compras iguais: cada uma se liga à conta mais próxima (mesma loja, depois data). Não pergunta mais.
--  · Compra no exterior: se o valor em reais cobrado diferir até 3% do lançado, na mesma loja, a conta é acertada pelo valor cobrado.
--  · Vencimento de compra à vista é acertado pela fatura certa (fecha dia 16, vence dia 19).
--  · Fatura com diferença de até R$ 0,50 (arredondamento de parcela): acerta a parcela do mês e compensa na última, sem mudar o total.
--  · Assinatura que se repete: 12 horas sem conta lançada, até R$ 500, mesma loja paga neste cartão entre 20 e 100 dias antes e
--    valor até 30% diferente → a conta é lançada sozinha, copiando fornecedor e categoria da anterior.
--  · A trava continua: a fatura só é baixada quando o total bate com o débito do banco.
--  · Continua avisando: loja nova sem conta lançada, valor diferente em compra nacional, valor em reais não informado e fatura que não fecha.
-- =====================================================================

alter table public.btg_cartao_planilha add column if not exists dia_fecha int not null default 16;
alter table public.btg_cartao_planilha add column if not exists dia_vence int not null default 19;
alter table public.cartao_lancamentos add column if not exists credito numeric(14,2);     -- estorno: quanto abate na fatura
alter table public.cartao_lancamentos add column if not exists vence date;                -- estorno: vencimento da fatura em que abate
alter table public.cartao_lancamentos add column if not exists usado_linha bigint;        -- estorno: linha do extrato em que foi abatido

-- Vencimento da fatura em que cai uma compra feita no dia
create or replace function public.cartao_vencimento(p_conta bigint, p_data date) returns date language sql stable security definer set search_path = public as $$
  select (date_trunc('month', p_data) + case when extract(day from p_data) >= c.f then interval '1 month' else interval '0' end)::date + (c.v - 1)
    from (select coalesce(max(dia_fecha), 16) f, coalesce(max(dia_vence), 19) v from public.btg_cartao_planilha where conta_bancaria_id = p_conta) c $$;
revoke execute on function public.cartao_vencimento(bigint, date) from public, anon, authenticated;

-- A loja do cartão é este fornecedor? (alguma palavra própria do nome em comum)
create or replace function public.cartao_mesma_loja(p_loja text, p_nome text, p_fantasia text) returns boolean language sql immutable set search_path = public as $$
  select exists (select 1 from regexp_split_to_table(public.nome_norm(p_loja), ' ') w
                  where length(w) >= 4 and w not in ('LTDA', 'COMERCIO', 'COMERCIAL', 'INDUSTRIA', 'SHOP', 'STORE', 'LOJA', 'LOJAS', 'MERCADO', 'PAGO', 'PAYPAL', 'PAGSEGURO', 'BRASIL', 'ONLINE', 'SERVICOS', 'AUTO', 'PECAS', 'PARTS')
                    and w = any (string_to_array(public.nome_norm(coalesce(p_nome, '') || ' ' || coalesce(p_fantasia, '')), ' '))) $$;
revoke execute on function public.cartao_mesma_loja(text, text, text) from public, anon, authenticated;

-- Estornos que abatem até a fatura deste vencimento e ainda não foram usados (estorno de baixa devolve o abatimento)
create or replace function public.cartao_creditos(p_conta bigint, p_vence date, p_linha bigint) returns table (id bigint, credito numeric, titulo_ids bigint[])
language sql stable security definer set search_path = public as $$
  select l.id, l.credito, l.titulo_ids from public.cartao_lancamentos l
   where l.conta_bancaria_id = p_conta and l.credito > 0 and l.situacao = 'ligada' and l.vence <= p_vence
     and (l.usado_linha is null or l.usado_linha = p_linha or exists (select 1 from public.extrato_lancamentos e where e.id = l.usado_linha and e.conciliacao = 'pendente')) $$;
revoke execute on function public.cartao_creditos(bigint, date, bigint) from public, anon, authenticated;

---------------------------------------------------------------- compra do cartão × conta a pagar
create or replace function public.cartao_conferir() returns integer language plpgsql security definer set search_path = public as $$
declare r record; o record; c record; m record; v_exp text; v_mot text; v_id bigint; v_venc date; n int := 0;
begin
  -- conta cancelada ou tirada do cartão depois de ligada: a compra volta para conferir
  update public.cartao_lancamentos l set situacao = 'pendente', titulo_ids = null, motivo = null, explicacao = null, atualizado_em = now()
   where l.situacao = 'ligada' and l.credito is null
     and (select count(*) from public.titulos_pagar t where t.id = any(l.titulo_ids) and t.situacao <> 'cancelado' and (t.conta_bancaria_id = l.conta_bancaria_id or t.situacao = 'pago')) < cardinality(l.titulo_ids);
  update public.cartao_lancamentos set situacao = 'ignorada', motivo = null, explicacao = 'Valor zero: a loja só validou o cartão', atualizado_em = now()
   where situacao = 'pendente' and coalesce(valor_moeda, 0) = 0 and coalesce(valor, 0) = 0;

  for v_id in select l.id from public.cartao_lancamentos l where l.situacao = 'pendente' order by l.data, l.id loop
    select * into r from public.cartao_lancamentos where id = v_id;
    if r.situacao <> 'pendente' then continue; end if;          -- anulada por um estorno nesta mesma rodada
    v_exp := null; v_mot := null; v_venc := public.cartao_vencimento(r.conta_bancaria_id, r.data);
    if r.valor is null then
      v_mot := 'sem_valor'; v_exp := 'O BTG ainda não informou o valor em reais desta compra.';
    else
      -- estorno: valor negativo, palavra na descrição ou sinal da parcela trocado em relação a uma compra igual da mesma loja
      select x.* into o from public.cartao_lancamentos x
       where x.conta_bancaria_id = r.conta_bancaria_id and x.id <> r.id and x.credito is null and x.situacao in ('ligada', 'pendente') and x.valor > 0
         and public.nome_norm(x.estabelecimento) = public.nome_norm(r.estabelecimento) and x.data between r.data - 180 and r.data and x.valor >= abs(r.valor) - 0.05
         and not (coalesce(x.valor_parcela, 0) > 0 and coalesce(r.valor_parcela, 0) > 0)
       order by abs(x.valor - abs(r.valor)) < 0.05 desc, x.data desc, x.id desc limit 1;
      if r.valor < 0 or r.valor_moeda < 0 or r.descricao ~* 'estorno|cancel|devolu|reembolso' or (r.valor_parcela > 0 and o.id is not null and abs(o.valor - r.valor) < 0.05) then
        if o.id is not null and o.situacao = 'pendente' and abs(o.valor - abs(r.valor)) < 0.05 then
          update public.cartao_lancamentos set situacao = 'ignorada', motivo = null, explicacao = 'Compra estornada antes de virar conta: as duas linhas se anulam', atualizado_em = now() where id in (r.id, o.id);
        else
          update public.cartao_lancamentos set situacao = 'ligada', credito = abs(r.valor), vence = v_venc, titulo_ids = o.titulo_ids, motivo = null,
                 explicacao = 'Estorno: abate na fatura de ' || to_char(v_venc, 'DD/MM/YYYY'), atualizado_em = now() where id = r.id;
        end if;
        n := n + 1; continue;
      end if;

      -- cada compra do contas a pagar = todas as parcelas do mesmo pedido (ou do mesmo lançamento)
      with g as (
        select array_agg(t.id order by t.data_vencimento, t.id) ids, sum(t.valor) total, count(*) qtd, (array_agg(t.valor order by t.data_vencimento, t.id))[1] primeira,
               min(coalesce(p.data_pedido, t.data_emissao)) dia, min(f.nome) nome, bool_or(public.cartao_mesma_loja(r.estabelecimento, f.nome, f.nome_fantasia)) loja
          from public.titulos_pagar t left join public.pedidos_compra p on p.id = t.pedido_compra_id left join public.fornecedores f on f.id = t.fornecedor_id
         where t.conta_bancaria_id = r.conta_bancaria_id and t.situacao in ('aberto', 'programado')
         group by coalesce('p' || t.pedido_compra_id, 'g' || t.grupo_parcelas, 't' || t.id)),
      k as (
        select g.*, case when abs(g.total - r.valor) < case when g.qtd > 1 then 0.055 else 0.005 end then 1
                         when g.qtd > 1 and abs(g.primeira - r.valor) < 0.055 then 2
                         when abs(g.total - r.valor) <= r.valor * 0.03 then 3 end tipo
          from g where g.dia between r.data - 7 and r.data + 7
           and not exists (select 1 from public.cartao_lancamentos x where x.situacao = 'ligada' and x.credito is null and x.titulo_ids && g.ids))
      select k.* into c from (select 1) z left join k on k.tipo is not null order by k.tipo, k.loja desc, abs(k.dia - r.data), k.ids[1] limit 1;

      if c.tipo in (1, 2) or (c.tipo = 3 and c.loja and c.qtd = 1 and coalesce(r.moeda, 'BRL') <> 'BRL') then
        if c.qtd = 1 then
          update public.titulos_pagar t set valor = r.valor, data_vencimento = v_venc, data_programada = case when t.data_programada is null then null else v_venc end,
                 observacoes = concat_ws(' · ', t.observacoes, 'Acertado pelo cartão BTG (era ' || public.reais_txt(t.valor) || ', vencimento ' || to_char(t.data_vencimento, 'DD/MM/YYYY') || ')')
           where t.id = c.ids[1] and (t.valor <> r.valor or t.data_vencimento <> v_venc) and t.valor_pago = 0;
          if found then v_exp := 'Valor ou vencimento da conta acertado pelo que o BTG cobrou'; end if;
        end if;
        update public.cartao_lancamentos set situacao = 'ligada', titulo_ids = c.ids, motivo = null, explicacao = v_exp, atualizado_em = now() where id = r.id;
        n := n + 1; continue;
      end if;

      -- parcela do mês seguinte de uma compra parcelada já ligada
      select x.* into o from public.cartao_lancamentos x
       where x.conta_bancaria_id = r.conta_bancaria_id and x.situacao = 'ligada' and x.credito is null and cardinality(x.titulo_ids) > 1
         and public.nome_norm(x.estabelecimento) = public.nome_norm(r.estabelecimento) and r.data between x.data + 20 and x.data + 750
         and (abs(x.valor - r.valor) < 0.055 or exists (select 1 from public.titulos_pagar t where t.id = any(x.titulo_ids) and abs(t.valor - r.valor) < 0.055))
       order by x.data desc limit 1;
      if o.id is not null then
        update public.cartao_lancamentos set situacao = 'ignorada', titulo_ids = o.titulo_ids, motivo = null, explicacao = 'Parcela da compra de ' || to_char(o.data, 'DD/MM/YYYY') || ', já ligada', atualizado_em = now() where id = r.id;
        n := n + 1; continue;
      end if;

      if c.tipo = 3 then
        v_mot := 'valor'; v_exp := 'Valor diferente: a conta de ' || coalesce(c.nome, 'fornecedor sem nome') || ' está com ' || public.reais_txt(c.total) || '.';
      else
        v_mot := 'sem_conta'; v_exp := 'Não achei conta a pagar lançada neste cartão com este valor.';
        -- assinatura que se repete na mesma loja: lança sozinho
        if r.valor <= 500 and r.criado_em < now() - interval '12 hours' and (r.valor_parcela is null or abs(r.valor_parcela) >= abs(r.valor_moeda) - 0.01) then
          select t.* into m from public.titulos_pagar t left join public.pedidos_compra p on p.id = t.pedido_compra_id join public.fornecedores f on f.id = t.fornecedor_id
           where t.conta_bancaria_id = r.conta_bancaria_id and t.situacao <> 'cancelado' and coalesce(t.parcelas, 1) = 1 and t.categoria_financeira_id is not null
             and coalesce(p.data_pedido, t.data_emissao) between r.data - 100 and r.data - 20 and t.valor between r.valor * 0.7 and r.valor * 1.3
             and public.cartao_mesma_loja(r.estabelecimento, f.nome, f.nome_fantasia)
           order by coalesce(p.data_pedido, t.data_emissao) desc, t.id desc limit 1;
          if m.id is not null then
            insert into public.titulos_pagar (empresa_id, fornecedor_id, descricao, categoria_financeira_id, valor, data_emissao, data_vencimento, data_programada, conta_bancaria_id, forma_pagamento_id, parcela, parcelas, origem, origem_ref, observacoes)
            values (m.empresa_id, m.fornecedor_id, upper(coalesce(r.estabelecimento, 'COMPRA')) || ' · CARTÃO BTG · ' || to_char(r.data, 'DD/MM/YYYY'), m.categoria_financeira_id, r.valor, r.data, v_venc, v_venc, r.conta_bancaria_id, m.forma_pagamento_id, 1, 1,
                    'recorrente', jsonb_build_object('cartao_lancamento_id', r.id, 'modelo', m.id), 'Lançada sozinha pelo cartão BTG, igual à conta #' || m.id || '. É paga na fatura: não pagar por Pix ou boleto.')
            returning id into v_id;
            update public.cartao_lancamentos set situacao = 'ligada', titulo_ids = array[v_id], motivo = null, explicacao = 'Assinatura repetida: conta lançada sozinha', atualizado_em = now() where id = r.id;
            n := n + 1; continue;
          end if;
        end if;
      end if;
    end if;
    if r.motivo is distinct from v_mot or r.explicacao is distinct from v_exp then
      update public.cartao_lancamentos set motivo = v_mot, explicacao = v_exp, atualizado_em = now() where id = r.id;
    end if;
  end loop;
  return n;
end $$;
revoke execute on function public.cartao_conferir() from public, anon, authenticated;

---------------------------------------------------------------- fatura debitada × contas do cartão (soma já com os estornos abatidos, quando for o caso)
create or replace function public.cartao_faturas_pendentes()
returns table (linha_id bigint, data date, conta text, empresa_id int, valor numeric, vencimento date, soma numeric, titulos bigint[], sem_auto boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if session_user = 'authenticator' and (auth.uid() is null or not (select public.pode('conciliacao')) or not (select public.pode('pagar'))) then
    raise exception 'Sem permissão para ver as faturas do cartão'; end if;
  return query
  select e.id, e.data, c.descricao, c.empresa_id::int, -e.valor, v.venc, coalesce(s.bruto, 0) - case when abs(coalesce(s.bruto, 0) + e.valor) < 0.005 then 0 else coalesce(cr.tot, 0) end, s.ids, e.sem_baixa_auto
    from public.extrato_lancamentos e join public.contas_bancarias c on c.id = e.conta_bancaria_id and c.tipo = 'corrente' and c.banco ilike '%btg%'
    join public.contas_bancarias k on k.empresa_id = c.empresa_id and k.tipo = 'cartao' and k.banco ilike '%btg%' and k.situacao = 'ativo'
    left join lateral (select max(t.data_vencimento) venc from public.titulos_pagar t where t.conta_bancaria_id = k.id and t.situacao in ('aberto', 'programado') and t.data_vencimento between e.data - 6 and e.data) v on true
    left join lateral (select sum(t.saldo) bruto, array_agg(t.id order by t.valor desc, t.id) ids from public.titulos_pagar t
                        where t.conta_bancaria_id = k.id and t.situacao in ('aberto', 'programado') and not coalesce(t.projecao, false) and t.data_vencimento = v.venc) s on true
    left join lateral (select sum(x.credito) tot from public.cartao_creditos(k.id, v.venc, e.id) x) cr on true
   where e.conciliacao = 'pendente' and e.pagamento_id is null and e.valor < 0 and e.descricao ~* 'fatura' and e.data >= date '2026-12-15'
   order by e.data;
end $$;
revoke execute on function public.cartao_faturas_pendentes() from public, anon;
grant execute on function public.cartao_faturas_pendentes() to authenticated;

create or replace function public.cartao_faturas_baixar() returns integer language plpgsql security definer set search_path = public as $$
declare s record; l record; t record; v_ids bigint[]; v_pg bigint; v_bruto numeric; v_dif numeric; v_desc numeric; v_d numeric; v_conta bigint; v_a bigint; v_b bigint; v_est bigint[]; v_nota text; n int := 0;
begin
  if coalesce((select valor from public.integracao_config where chave = 'baixa_extrato_auto'), 'nao') <> 'sim' then return 0; end if;
  for s in select * from public.cartao_faturas_pendentes() f where not f.sem_auto and f.titulos is not null and abs(f.soma - f.valor) <= 0.50 loop
    select * into l from public.extrato_lancamentos where id = s.linha_id for update;
    perform 1 from public.titulos_pagar where id = any(s.titulos) order by id for update;
    select sum(saldo), min(conta_bancaria_id) into v_bruto, v_conta from public.titulos_pagar where id = any(s.titulos) and situacao in ('aberto', 'programado');
    v_desc := v_bruto - s.soma; v_dif := s.valor - s.soma; v_nota := '';
    if l.conciliacao <> 'pendente' or v_bruto is null or v_desc < 0 then continue; end if;   -- alguém mexeu no meio do caminho
    -- centavos de arredondamento: acerta a parcela deste mês e compensa na última da mesma compra
    if v_dif <> 0 then
      select a.id, b.id into v_a, v_b from public.titulos_pagar a
        join lateral (select x.id from public.titulos_pagar x where x.id <> a.id and x.situacao in ('aberto', 'programado') and x.valor_pago = 0 and x.data_vencimento > a.data_vencimento and x.valor > 1
                        and x.conta_bancaria_id = a.conta_bancaria_id and (x.pedido_compra_id = a.pedido_compra_id or x.grupo_parcelas = a.grupo_parcelas) order by x.data_vencimento desc limit 1) b on true
       where a.id = any(s.titulos) and a.parcelas > 1 and a.valor > 1 and a.valor_pago = 0 order by a.parcela, a.valor desc limit 1;
      if v_a is null then continue; end if;                                                    -- sem parcela para acertar: fica no aviso
      update public.titulos_pagar set valor = valor + v_dif, observacoes = concat_ws(' · ', observacoes, 'Centavos acertados pela fatura do cartão (era ' || public.reais_txt(valor) || ')') where id = v_a;
      update public.titulos_pagar set valor = valor - v_dif, observacoes = concat_ws(' · ', observacoes, 'Centavos compensados da parcela #' || v_a || ' (era ' || public.reais_txt(valor) || ')') where id = v_b;
    end if;
    if v_desc > 0 then
      select array_agg(x) into v_est from (select unnest(c.titulo_ids) x from public.cartao_creditos(v_conta, s.vencimento, l.id) c) y;
      v_nota := ' · estornos de ' || public.reais_txt(v_desc) || ' abatidos';
    end if;
    v_ids := '{}';
    perform set_config('nox.baixa_extrato', 'sim', true);
    for t in select * from public.titulos_pagar where id = any(s.titulos) order by coalesce(id = any(v_est), false) desc, valor desc, id loop
      v_d := least(v_desc, t.saldo); v_desc := v_desc - v_d;
      insert into public.pagamentos (titulo_id, data_pagamento, valor, desconto, conta_bancaria_id, forma_pagamento_id, identificador, conciliado, observacoes)
      values (t.id, l.data, t.saldo, v_d, l.conta_bancaria_id, t.forma_pagamento_id, coalesce(l.id_operacao, 'extrato:' || l.id), true,
              'Baixa automática pelo extrato, linha #' || l.id || ' · fatura do cartão com vencimento em ' || to_char(s.vencimento, 'DD/MM/YYYY') || ' (' || public.reais_txt(s.valor) || ')' || v_nota)
      returning id into v_pg;
      v_ids := v_ids || v_pg;
    end loop;
    if v_nota <> '' then update public.cartao_lancamentos set usado_linha = l.id, atualizado_em = now() where id in (select c.id from public.cartao_creditos(v_conta, s.vencimento, l.id) c); end if;
    update public.extrato_lancamentos set conciliacao = 'conciliado', pagamento_id = v_ids[1], conciliado_em = now(),
           categoria_financeira_id = (select categoria_financeira_id from public.titulos_pagar where id = s.titulos[1]),
           observacoes = concat_ws(' · ', observacoes, 'Fatura do cartão: pagamento(s) #' || array_to_string(v_ids, ', #') || v_nota) where id = l.id;
    perform set_config('nox.baixa_extrato', '', true);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.cartao_faturas_baixar() from public, anon, authenticated;
