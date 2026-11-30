-- =====================================================================
-- 198 · Compra do comprador no Mercado Livre se liga sozinha à OC aprovada
--  · Fluxo: solicitação (qualquer pessoa) → o Elvis faz o PEDIDO DE APROVAÇÃO do Mercado Livre (produto do cadastro,
--    categoria, link do anúncio, quantidade e preço; acima de R$ 500, os outros orçamentos no mesmo pedido) → Paulo ou
--    Leila aprovam → o Elvis compra na conta NOXPEÇAS (ML1) → daí em diante é tudo automático.
--    O pedido de aprovação é a própria OC, montada pelo sistema (fornecedor MERCADO LIVRE, Pix, pagamento antecipado);
--    o Elvis não preenche OC. Todo item precisa estar no cadastro: se não existir, o Elvis pede o cadastro ao
--    almoxarifado (recado no Dashboard) e o pedido só sai depois do produto cadastrado (e aprovado pelo master).
--  · O sistema passa a buscar as compras do ML a cada 30 minutos (e uma varredura de 45 dias por dia).
--  · Compra feita pelo usuário operador do Elvis no ML é ligada sozinha à OC do fornecedor MERCADO LIVRE
--    já aprovada: primeiro pelo número do anúncio (link colado no pedido); se não der, pelo mesmo valor dos produtos
--    (aceita até 5% ou R$ 2 de diferença; com mais de uma OC possível, só liga se uma tiver o valor exato). Ao ligar:
--      - a OC passa para "Aguardando entrega", com nº do pedido ML, vendedor, valor pago, forma de
--        pagamento, parcelas e rastreio (ninguém digita nada);
--      - a linha do tempo da OC registra a compra;
--      - avisos na própria OC: valor diferente da OC, compra feita ANTES da aprovação, CNPJ diferente
--        da conta do ML, compra cancelada no ML.
--  · Compra do Elvis no ML sem OC aprovada que bata fica numa lista "compras no ML sem OC" (aviso no topo
--    da tela de pedidos). Dali: ligar à OC certa (comprador) ou ignorar com motivo (só diretoria).
--  · Pagamento (Pix do ML): o código Pix copia e cola e a hora em que ele vence (24 h) vão sozinhos para a OC e
--    para a conta no Contas a pagar (urgente, vencimento = dia do Pix). Pix venceu sem pagar → aviso para gerar
--    outro; o ML confirmou o pagamento → aparece na OC (o Elvis vê se foi pago) e no Contas a pagar (dar baixa).
--  · Entrega: o sistema acompanha o envio do ML (separando, enviado com rastreio, entregue) na linha do tempo da OC,
--    atualiza a previsão de entrega (atraso aparece sozinho) e, quando o ML entrega, avisa o almoxarifado.
--    A OC fica "em andamento" até o Glauvens dar entrada; aí vira "concluída" (como já é hoje).
--  · Regra de aprovação: toda compra no ML precisa de OC aprovada (Paulo ou Leila), mesmo abaixo de R$ 500.
--    Acima de R$ 500 o ML volta a exigir cotação (antes passava direto por ser "loja" / pagamento antecipado).
--    Na OC do ML não se exige mais "pagar até" na aprovação: a data vem do Pix depois da compra.
--  · Na dúvida, o sistema pergunta ao Elvis (recado no Dashboard, a resposta volta para o Paulo): compra no ML sem OC
--    aprovada ou item do ML que não parece com o item da OC. O sistema NÃO cria produto nem escolhe categoria:
--    o item e a categoria são os da OC que o Elvis montou e a diretoria aprovou (evita cadastro duplicado).
--  · No Contas a pagar aparece também o nome do item comprado no ML.
--  · Compras do Paulo e da Leila (sem operador) não mudam: continuam sendo lançadas como hoje.
--  · Sem drop. Para desfazer: apagar os 2 agendamentos (nox-ml-compras*) e a chave ml_operadores.
-- =====================================================================

-- ---------- Colunas novas em ml_compras ----------
alter table public.ml_compras add column if not exists operador_id bigint;   -- usuário operador do ML que fez a compra (vazio = titular da conta)
alter table public.ml_compras add column if not exists vinculo text;         -- automatico / manual / claude
alter table public.ml_compras add column if not exists alerta text;          -- o que conferir (valor diferente, comprou antes da aprovação…)
alter table public.ml_compras add column if not exists perguntado_em timestamptz;   -- quando o sistema perguntou ao comprador (sem OC / item diferente)
alter table public.titulos_pagar add column if not exists ml_itens text;            -- o que foi comprado no ML (aparece no Contas a pagar)

-- Texto para comparar nomes de itens (sem acento, minúsculo)
create or replace function public.ml_texto_simples(t text) returns text language sql immutable as $$
  select lower(translate(coalesce(t, ''), 'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç', 'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc'))
$$;

-- Pergunta ao comprador pelo recado do Dashboard (a resposta volta para quem está em recados_sistema_de)
create or replace function public.ml_perguntar(p_para uuid, p_texto text, p_link text) returns void
language plpgsql security definer set search_path = public as $$
declare v_de uuid := nullif((select valor from integracao_config where chave = 'recados_sistema_de'), '')::uuid;
begin
  if p_para is null or v_de is null or p_para = v_de then return; end if;
  insert into recados (de_id, para_id, texto, link, prazo) values (v_de, p_para, left(p_texto, 2000), p_link, (now() at time zone 'America/Sao_Paulo')::date);
end $$;
revoke execute on function public.ml_perguntar(uuid, text, text) from public, anon, authenticated;
create index if not exists ml_compras_pedido_idx on public.ml_compras (pedido_compra_id);
update public.ml_compras set operador_id = nullif(ordem->'buyer'->'operator'->>'id', '')::bigint
 where operador_id is null and ordem->'buyer'->'operator'->>'id' is not null;

-- ---------- Quem é quem: operador do ML → usuário do sistema (Elvis) ----------
insert into public.integracao_config (chave, valor)
values ('ml_operadores', '{"3574087444": "c56f9710-bda3-4fb4-9a84-0c4a3facb018"}'),
       ('ml_compras_inicio', '2026-11-01'),
       ('recados_sistema_de', 'f4b027eb-fd32-4007-900d-701c92a3ecd1')   -- perguntas do sistema saem em nome do Paulo (a resposta volta para ele)
on conflict (chave) do nothing;

create or replace function public.ml_operador_usuario(p_operador bigint) returns uuid
language sql stable security definer set search_path = public as $$
  select nullif((select valor from integracao_config where chave = 'ml_operadores')::jsonb ->> p_operador::text, '')::uuid
$$;
revoke execute on function public.ml_operador_usuario(bigint) from public, anon, authenticated;

create or replace function public.ml_reais(v numeric) returns text language sql immutable as $$
  select 'R$ ' || replace(replace(replace(to_char(coalesce(v, 0), 'FM999,999,990.00'), ',', '#'), '.', ','), '#', '.')
$$;

-- ---------- Liga uma compra do ML a uma OC (interna) ----------
create or replace function public.ml_compra_ligar(p_ml bigint, p_pedido bigint, p_vinculo text) returns void
language plpgsql security definer set search_path = public as $$
declare c record; p record; v_emp bigint; v_aprov timestamptz; v_alertas text[] := '{}'; v_usu uuid; v_itens text; v_itens_oc text; v_sim numeric;
begin
  select * into c from ml_compras where ml_order_id = p_ml for update;
  select * into p from pedidos_compra where id = p_pedido for update;
  if c is null or p is null then raise exception 'Compra ou pedido não encontrado'; end if;
  v_usu := ml_operador_usuario(c.operador_id);
  select cv.empresa_id into v_emp from ml_contas mc join canais_venda cv on cv.id = mc.canal_id where mc.id = c.conta_id;
  select max(em) into v_aprov from pedidos_compra_eventos where pedido_id = p_pedido and acao = 'aprovado';
  if abs(coalesce(c.valor_total, 0) - coalesce(p.valor_total, 0)) >= 0.01 then
    v_alertas := v_alertas || ('Valor pago no ML ' || ml_reais(c.valor_total) || coalesce(' (frete ' || ml_reais(nullif(c.frete, 0)) || ')', '') || ' diferente da OC ' || ml_reais(p.valor_total)); end if;
  if v_aprov is not null and c.data_compra < v_aprov then v_alertas := v_alertas || 'Compra feita no ML antes da aprovação da OC'::text; end if;
  if v_emp is not null and v_emp <> p.empresa_id then v_alertas := v_alertas || 'A compra saiu pela conta do ML de outro CNPJ'::text; end if;
  select string_agg(coalesce((i->>'quantidade') || '× ', '') || (i->>'titulo'), '; ') into v_itens from jsonb_array_elements(coalesce(c.itens, '[]')) i;
  -- o item do ML parece com o item da OC? (nome da OC e do cadastro × título do anúncio)
  select string_agg(coalesce(pr.descricao, i.descricao), '; '),
         max(greatest(extensions.word_similarity(ml_texto_simples(coalesce(pr.descricao, i.descricao)), ml_texto_simples(v_itens)),
                      extensions.word_similarity(ml_texto_simples(v_itens), ml_texto_simples(coalesce(pr.descricao, i.descricao))),
                      extensions.word_similarity(ml_texto_simples(i.descricao), ml_texto_simples(v_itens))))
    into v_itens_oc, v_sim
    from pedidos_compra_itens i left join produtos pr on pr.id = i.produto_id where i.pedido_id = p_pedido;
  if coalesce(v_sim, 0) < 0.3 then v_alertas := v_alertas || 'O item comprado no ML não parece com o item da OC'::text; end if;

  update ml_compras set situacao_oc = 'lancada', pedido_compra_id = p_pedido, decidido_em = now(), vinculo = p_vinculo,
         alerta = nullif(array_to_string(v_alertas, ' · '), '') where ml_order_id = p_ml;
  update pedidos_compra set situacao = case when situacao = 'aprovado' then 'enviado' else situacao end,
         enviado_em = coalesce(enviado_em, c.data_compra), enviado_via = 'mercado_livre', enviado_para = 'PEDIDO ML ' || p_ml,
         enviado_por = coalesce(enviado_por, v_usu, auth.uid())
   where id = p_pedido;
  perform pc_evento(p_pedido, 'comprado_ml', 'Comprado no Mercado Livre (' || coalesce(c.conta_nome, 'conta ML') || ') · pedido ML ' || p_ml
    || coalesce(' · vendedor ' || c.vendedor_nome, '') || ' · ' || ml_reais(c.valor_total)
    || coalesce(' · ' || c.forma_pagamento, '') || coalesce(' ' || nullif(c.parcelas, 1) || 'x', '')
    || case p_vinculo when 'automatico' then ' · ligado sozinho pelo sistema' when 'manual' then ' · ligado à mão' else '' end
    || coalesce(' · itens: ' || left(v_itens, 300), ''),
    jsonb_build_object('ml_order_id', p_ml, 'vinculo', p_vinculo));
  if array_length(v_alertas, 1) > 0 then
    perform pc_evento(p_pedido, 'alerta_ml', '⚠ Conferir: ' || array_to_string(v_alertas, ' · '), jsonb_build_object('ml_order_id', p_ml)); end if;
  -- na dúvida sobre o item, pergunta ao comprador
  if coalesce(v_sim, 0) < 0.3 and v_usu is not null and p_vinculo = 'automatico' then
    perform ml_perguntar(v_usu, 'Confere? A compra do Mercado Livre "' || left(v_itens, 300) || '" (' || ml_reais(c.valor_total) || ') foi ligada à '
      || p.numero || ' (' || left(coalesce(v_itens_oc, ''), 300) || '). É o mesmo item? Responda aqui. Se não for, avise para desligar e ligar na OC certa.',
      'pages/compras/pedidos.html?abrir=' || p_pedido);
    update ml_compras set perguntado_em = now() where ml_order_id = p_ml;
  end if;
  perform ml_compra_sincronizar(p_ml);
end $$;
revoke execute on function public.ml_compra_ligar(bigint, bigint, text) from public, anon, authenticated;

-- ---------- Procura a OC aprovada que bate com a compra (interna) ----------
create or replace function public.ml_compra_vincular(p_ml bigint) returns bigint
language plpgsql security definer set search_path = public as $$
declare c record; v_forn bigint; v_dia date; v_ids bigint[]; v_difs numeric[]; v_ped bigint;
begin
  select * into c from ml_compras where ml_order_id = p_ml;
  if c is null or c.situacao_oc <> 'pendente' or c.pedido_compra_id is not null or c.status = 'cancelled' then return null; end if;
  if ml_operador_usuario(c.operador_id) is null then return null; end if;   -- só compras do comprador (operador cadastrado)
  select id into v_forn from fornecedores where upper(trim(nome)) = 'MERCADO LIVRE' order by id limit 1;
  v_dia := (c.data_compra at time zone 'America/Sao_Paulo')::date;
  -- 1º: pelo número do anúncio colado no pedido de aprovação
  select array_agg(p.id order by p.id) into v_ids from pedidos_compra p
   where p.fornecedor_id = v_forn and p.situacao in ('aprovado', 'enviado', 'recebido_parcial', 'recebido') and p.ml_item_id is not null
     and not exists (select 1 from ml_compras m where m.pedido_compra_id = p.id)
     and p.ml_item_id in (select upper(i->>'item_id') from jsonb_array_elements(coalesce(c.itens, '[]')) i);
  if array_length(v_ids, 1) = 1 then perform ml_compra_ligar(p_ml, v_ids[1], 'automatico'); return v_ids[1]; end if;
  v_ids := null;
  -- 2º: pelo valor
  select array_agg(id order by dif), array_agg(dif order by dif) into v_ids, v_difs from (
    select p.id, abs(coalesce(p.valor_produtos, 0) - coalesce(c.valor_produtos, 0)) dif
      from pedidos_compra p
     where p.fornecedor_id = v_forn and p.situacao in ('aprovado', 'enviado', 'recebido_parcial', 'recebido')
       and coalesce(p.origem, 'sistema') <> 'tiny'
       and p.data_pedido between v_dia - 45 and v_dia
       and not exists (select 1 from ml_compras m where m.pedido_compra_id = p.id)
       and abs(coalesce(p.valor_produtos, 0) - coalesce(c.valor_produtos, 0)) <= greatest(2, 0.05 * coalesce(c.valor_produtos, 0))) x;
  if v_ids is null then return null; end if;
  if array_length(v_ids, 1) = 1 then v_ped := v_ids[1];
  elsif v_difs[1] < 0.01 and v_difs[2] >= 0.01 then v_ped := v_ids[1];   -- várias possíveis: só a de valor exato
  else return null; end if;
  perform ml_compra_ligar(p_ml, v_ped, 'automatico');
  return v_ped;
end $$;
revoke execute on function public.ml_compra_vincular(bigint) from public, anon, authenticated;


-- =====================================================================
-- Pagamento e entrega do ML acompanhados pela OC e pelo Contas a pagar
-- =====================================================================
alter table public.ml_compras add column if not exists pag_situacao text;   -- aguardando / pago / vencido / recusado / cancelado
alter table public.ml_compras add column if not exists pix_codigo text;     -- Pix copia e cola do pagamento em aberto
alter table public.ml_compras add column if not exists pix_expira timestamptz;
alter table public.ml_compras add column if not exists pix_link text;
alter table public.ml_compras add column if not exists pago_em timestamptz;
alter table public.ml_compras add column if not exists pag_visto text;      -- último estado já registrado na linha do tempo
alter table public.ml_compras add column if not exists envio_visto text;
alter table public.titulos_pagar add column if not exists pix_expira timestamptz;   -- até quando o Pix vale (Pix do ML vence em 24 h)
alter table public.titulos_pagar add column if not exists ml_pagamento text;        -- aguardando / pago / vencido (compra do ML)
alter table public.titulos_pagar add column if not exists ml_pago_em timestamptz;   -- quando o ML confirmou o pagamento

create or replace function public.ml_compra_sincronizar(p_ml bigint) returns void
language plpgsql security definer set search_path = public as $$
declare c record; p record; v_pg jsonb; v_sit text; v_qr text; v_exp timestamptz; v_link text; v_pago timestamptz;
  v_env text; v_prev date; v_txt text; v_de uuid; v_hora text;
begin
  select * into c from ml_compras where ml_order_id = p_ml;
  if c.pedido_compra_id is null then return; end if;
  select * into p from pedidos_compra where id = c.pedido_compra_id;
  if p.situacao = 'cancelado' then return; end if;
  -- comprada no ML: a OC aprovada passa para "em andamento" (aguardando entrega)
  if p.situacao = 'aprovado' then
    update pedidos_compra set situacao = 'enviado', enviado_em = coalesce(enviado_em, c.data_compra), enviado_via = 'mercado_livre',
           enviado_para = 'PEDIDO ML ' || p_ml where id = p.id;
    select * into p from pedidos_compra where id = c.pedido_compra_id;
  end if;

  -- ---- Pagamento ----
  select x into v_pg from jsonb_array_elements(coalesce(c.pagamentos, '[]')) x order by x->>'date_created' desc nulls last limit 1;
  select min((x->>'date_approved')::timestamptz) into v_pago from jsonb_array_elements(coalesce(c.pagamentos, '[]')) x where x->>'status' = 'approved';
  v_sit := case when c.status = 'cancelled' then 'cancelado'
                when v_pago is not null or c.status in ('paid', 'confirmed') then 'pago'
                when v_pg->>'status' in ('pending', 'in_process', 'authorized', 'in_mediation') then 'aguardando'
                when v_pg->>'status' = 'rejected' then 'recusado'
                when v_pg->>'status' = 'cancelled' then 'vencido'
                else 'aguardando' end;
  if v_sit = 'aguardando' then
    v_qr := v_pg->'point_of_interaction'->'transaction_data'->>'qr_code';
    v_link := v_pg->'point_of_interaction'->'transaction_data'->>'ticket_url';
    v_exp := (v_pg->>'date_of_expiration')::timestamptz;
  end if;
  v_hora := to_char(v_exp at time zone 'America/Sao_Paulo', 'DD/MM "às" HH24:MI');

  if v_sit is distinct from c.pag_visto or v_qr is distinct from c.pix_codigo then
    v_txt := case v_sit
      when 'aguardando' then case when v_qr is not null then 'Pix gerado no ML · ' || ml_reais(c.valor_total) || ' · vence ' || v_hora || ' · já está no Contas a pagar (urgente)'
                                  else 'Compra no ML aguardando pagamento' end
      when 'pago' then 'Pagamento confirmado pelo Mercado Livre em ' || to_char(v_pago at time zone 'America/Sao_Paulo', 'DD/MM "às" HH24:MI')
      when 'vencido' then '⚠ O Pix venceu sem pagamento · gere um novo Pix no ML (a compra continua aberta lá) ou cancele a OC'
      when 'recusado' then '⚠ Pagamento recusado no ML · pague de novo ou cancele a OC'
      else null end;
    if v_txt is not null then perform pc_evento(p.id, case when v_sit in ('vencido', 'recusado') then 'alerta_ml' else 'pagamento_ml' end, v_txt, jsonb_build_object('ml_order_id', p_ml)); end if;
  end if;
  update ml_compras set pag_situacao = v_sit, pix_codigo = v_qr, pix_expira = v_exp, pix_link = v_link, pago_em = v_pago, pag_visto = v_sit
   where ml_order_id = p_ml;

  -- Pix na OC (o comprador vê) e na conta do Contas a pagar (o financeiro paga antes de vencer)
  if v_qr is not null and p.pagamento_pix is distinct from v_qr then
    update pedidos_compra set pagamento_pix = v_qr, pagamento_link = v_link, pagamento_data = (v_exp at time zone 'America/Sao_Paulo')::date,
           pagamento_antecipado = true, pagamento_urgente = true where id = p.id;
  end if;
  update titulos_pagar t set
         pix = case when v_sit = 'aguardando' and v_qr is not null then v_qr when v_sit = 'vencido' then null else t.pix end,
         link_pagamento = case when v_sit = 'aguardando' and v_link is not null then v_link else t.link_pagamento end,
         pix_expira = case when v_sit = 'aguardando' then coalesce(v_exp, t.pix_expira) else t.pix_expira end,
         data_vencimento = case when v_sit = 'aguardando' and v_exp is not null then (v_exp at time zone 'America/Sao_Paulo')::date else t.data_vencimento end,
         data_programada = case when v_sit = 'aguardando' and v_exp is not null then (v_exp at time zone 'America/Sao_Paulo')::date else t.data_programada end,
         urgente = case when v_sit = 'aguardando' then true else t.urgente end,
         valor = case when v_sit = 'aguardando' and t.parcelas = 1 and abs(t.valor - c.valor_total) >= 0.01 then c.valor_total else t.valor end,
         saldo = case when v_sit = 'aguardando' and t.parcelas = 1 and abs(t.valor - c.valor_total) >= 0.01 then c.valor_total else t.saldo end,
         ml_pagamento = v_sit, ml_pago_em = v_pago,
         ml_itens = (select string_agg(coalesce((i->>'quantidade') || '× ', '') || (i->>'titulo'), '; ') from jsonb_array_elements(coalesce(c.itens, '[]')) i)
   where t.pedido_compra_id = p.id and t.origem = 'pedido_compra' and t.origem_ref->>'antecipado' = 'true'
     and t.situacao <> 'cancelado' and (coalesce(t.valor_pago, 0) = 0 or v_sit = 'pago')
     and (t.ml_pagamento is distinct from v_sit or t.pix is distinct from v_qr or t.ml_pago_em is distinct from v_pago or t.ml_itens is null);

  -- ---- Entrega ----
  v_env := c.envio->>'status';
  v_prev := left(c.envio->'shipping_option'->'estimated_delivery_time'->>'date', 10)::date;
  if v_prev is not null and p.situacao in ('aprovado', 'enviado', 'recebido_parcial') and p.data_entrega_prevista is distinct from v_prev then
    update pedidos_compra set data_entrega_prevista = v_prev where id = p.id;
  end if;
  if v_env is not null and v_env is distinct from c.envio_visto then
    v_txt := case v_env
      when 'handling' then 'Vendedor preparando o envio' || coalesce(' · previsão ' || to_char(v_prev, 'DD/MM'), '')
      when 'ready_to_ship' then 'Vendedor separou e etiquetou' || coalesce(' · previsão ' || to_char(v_prev, 'DD/MM'), '')
      when 'shipped' then 'Vendedor enviou' || coalesce(' · rastreio ' || (c.envio->>'tracking_number'), '') || coalesce(' · previsão ' || to_char(v_prev, 'DD/MM'), '')
      when 'delivered' then 'Entregue pelo Mercado Livre' || coalesce(' em ' || to_char(((c.envio->'status_history'->>'date_delivered')::timestamptz) at time zone 'America/Sao_Paulo', 'DD/MM "às" HH24:MI'), '')
                            || ' · falta o almoxarifado conferir e dar entrada'
      when 'not_delivered' then '⚠ O Mercado Livre informa que NÃO foi entregue · acompanhe no ML'
      when 'cancelled' then '⚠ Envio cancelado no Mercado Livre'
      else null end;
    if v_txt is not null then perform pc_evento(p.id, case when v_env in ('not_delivered', 'cancelled') then 'alerta_ml' else 'envio_ml' end, v_txt, jsonb_build_object('ml_order_id', p_ml, 'envio', v_env)); end if;
    -- chegou: avisa o almoxarifado no Dashboard (se ainda não deu entrada; na primeira leitura não, para não repetir aviso antigo)
    if v_env = 'delivered' and c.envio_visto is not null and p.situacao in ('aprovado', 'enviado', 'recebido_parcial') then
      v_de := coalesce(p.comprador_id, p.criado_por);
      if v_de is not null then
        insert into recados (de_id, para_id, texto, link)
        select v_de, u.id, 'Chegou pelo Mercado Livre: ordem de compra ' || p.numero || coalesce(' · ' || c.vendedor_nome, '')
               || '. Confira o material e dê entrada no pedido.', 'pages/compras/pedidos.html?abrir=' || p.id
          from usuarios u where u.ativo and u.perfil_id = 'estoque' and u.id <> v_de;
      end if;
    end if;
    update ml_compras set envio_visto = v_env where ml_order_id = p_ml;
  end if;
end $$;
revoke execute on function public.ml_compra_sincronizar(bigint) from public, anon, authenticated;

-- ---------- Gatilhos em ml_compras ----------
create or replace function public.ml_compras_operador() returns trigger
language plpgsql set search_path = public as $$
begin
  new.operador_id := nullif(new.ordem->'buyer'->'operator'->>'id', '')::bigint;
  return new;
end $$;
create or replace trigger ml_compras_operador before insert or update of ordem on public.ml_compras
  for each row execute function public.ml_compras_operador();

create or replace function public.ml_compras_ligar_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.situacao_oc = 'pendente' and new.pedido_compra_id is null and coalesce(new.status, '') <> 'cancelled' then
    -- compra nova do comprador que não achou OC aprovada: pergunta a ele qual é a OC (uma vez)
    if ml_compra_vincular(new.ml_order_id) is null and tg_op = 'INSERT' and ml_operador_usuario(new.operador_id) is not null then
      perform ml_perguntar(ml_operador_usuario(new.operador_id), 'Compra no Mercado Livre sem OC aprovada: "'
        || left((select string_agg(coalesce((i->>'quantidade') || '× ', '') || (i->>'titulo'), '; ') from jsonb_array_elements(coalesce(new.itens, '[]')) i), 300)
        || '" · ' || ml_reais(new.valor_total) || ' · ' || coalesce(new.vendedor_nome, '') || '. Qual é a OC dessa compra? Ligue na tela Pedidos de compra'
        || ' (aviso vermelho no topo) ou responda aqui. Lembrete: toda compra no ML precisa de OC aprovada antes.', 'pages/compras/pedidos.html');
      update ml_compras set perguntado_em = now() where ml_order_id = new.ml_order_id;
    end if;
  elsif new.pedido_compra_id is not null and new.status = 'cancelled' and (tg_op = 'INSERT' or old.status is distinct from 'cancelled') then
    update ml_compras set alerta = concat_ws(' · ', nullif(alerta, ''), 'Compra cancelada no ML') where ml_order_id = new.ml_order_id;
    perform pc_evento(new.pedido_compra_id, 'alerta_ml', '⚠ A compra ' || new.ml_order_id || ' foi CANCELADA no Mercado Livre · confira a OC (cancelar ou comprar de novo)');
  end if;
  -- já ligada: acompanha pagamento e entrega a cada busca (na hora de ligar, quem sincroniza é o ml_compra_ligar)
  if new.pedido_compra_id is not null and (tg_op = 'INSERT' or old.pedido_compra_id is not distinct from new.pedido_compra_id) then
    perform ml_compra_sincronizar(new.ml_order_id); end if;
  return null;
end $$;
create or replace trigger ml_compras_ligar after insert or update of status, situacao_oc, ordem, pagamentos, envio on public.ml_compras
  for each row execute function public.ml_compras_ligar_trg();

-- OC do Mercado Livre acabou de ser aprovada: tenta ligar na hora as compras que estão esperando
create or replace function public.pc_ml_tentar_ligar() returns trigger
language plpgsql security definer set search_path = public as $$
declare x record;
begin
  if new.situacao = 'aprovado' and old.situacao is distinct from 'aprovado'
     and exists (select 1 from fornecedores f where f.id = new.fornecedor_id and upper(trim(f.nome)) = 'MERCADO LIVRE') then
    for x in select ml_order_id from ml_compras where situacao_oc = 'pendente' and pedido_compra_id is null
              and coalesce(status, '') <> 'cancelled' and operador_id is not null order by data_compra loop
      perform ml_compra_vincular(x.ml_order_id);
    end loop;
  end if;
  return null;
end $$;
create or replace trigger pc_ml_tentar_ligar after update of situacao on public.pedidos_compra
  for each row execute function public.pc_ml_tentar_ligar();

-- ---------- Para a tela: dados do ML das OCs ligadas ----------
create or replace function public.pc_ml_compras(p_pedidos bigint[])
returns table (pedido_id bigint, ml_order_id bigint, conta text, data_compra timestamptz, vendedor text, valor_total numeric, frete numeric,
               forma_pagamento text, parcelas integer, status text, envio_status text, envio_substatus text, rastreio text,
               previsao text, vinculo text, alerta text, pag_situacao text, pix_expira timestamptz, pago_em timestamptz, itens text)
language sql stable security definer set search_path = public as $$
  select m.pedido_compra_id, m.ml_order_id, m.conta_nome, m.data_compra, m.vendedor_nome, m.valor_total, m.frete, m.forma_pagamento, m.parcelas,
         m.status, m.envio->>'status', m.envio->>'substatus', m.envio->>'tracking_number',
         m.envio->'shipping_option'->'estimated_delivery_time'->>'date', m.vinculo, m.alerta, m.pag_situacao, m.pix_expira, m.pago_em,
         (select string_agg(coalesce((i->>'quantidade') || '× ', '') || (i->>'titulo'), '; ') from jsonb_array_elements(coalesce(m.itens, '[]')) i)
    from ml_compras m
   where m.pedido_compra_id = any(p_pedidos) and (select public.pode('compras'))
$$;
revoke execute on function public.pc_ml_compras(bigint[]) from public, anon;
grant execute on function public.pc_ml_compras(bigint[]) to authenticated;

-- Compras do comprador no ML ainda sem OC
create or replace function public.ml_compras_sem_oc()
returns table (ml_order_id bigint, conta text, data_compra timestamptz, vendedor text, itens text, valor_total numeric, status text, comprador text)
language sql stable security definer set search_path = public as $$
  select m.ml_order_id, m.conta_nome, m.data_compra, m.vendedor_nome,
         (select string_agg(coalesce((i->>'quantidade') || '× ', '') || (i->>'titulo'), '; ') from jsonb_array_elements(coalesce(m.itens, '[]')) i),
         m.valor_total, m.status, (select u.nome from usuarios u where u.id = public.ml_operador_usuario(m.operador_id))
    from ml_compras m
   where m.situacao_oc = 'pendente' and m.pedido_compra_id is null and coalesce(m.status, '') <> 'cancelled'
     and public.ml_operador_usuario(m.operador_id) is not null
     and m.data_compra >= coalesce((select valor from integracao_config where chave = 'ml_compras_inicio'), '2026-11-01')::date
     and ((select public.pode('compras', 'criar')) or (select public.eh_admin()))
   order by m.data_compra desc
$$;
revoke execute on function public.ml_compras_sem_oc() from public, anon;
grant execute on function public.ml_compras_sem_oc() to authenticated;

-- Resolver uma compra sem OC: ligar à OC certa (comprador) ou ignorar com motivo (diretoria)
create or replace function public.ml_compra_resolver(p_ml bigint, p_acao text, p_pedido bigint default null, p_motivo text default null)
returns text language plpgsql security definer set search_path = public as $$
declare c record; p record;
begin
  select * into c from ml_compras where ml_order_id = p_ml;
  if c is null or c.situacao_oc <> 'pendente' or c.pedido_compra_id is not null then raise exception 'Esta compra já foi resolvida'; end if;
  if p_acao = 'ligar' then
    if not (public.pode('compras', 'alterar') or public.eh_admin()) then raise exception 'Sem permissão'; end if;
    select * into p from pedidos_compra where id = p_pedido;
    if p is null then raise exception 'Escolha a OC'; end if;
    if p.situacao not in ('aprovado', 'enviado', 'recebido_parcial', 'recebido') then raise exception 'A OC % ainda não está aprovada', p.numero; end if;
    if exists (select 1 from ml_compras m where m.pedido_compra_id = p_pedido) then raise exception 'A OC % já tem compra do ML ligada', p.numero; end if;
    perform ml_compra_ligar(p_ml, p_pedido, 'manual');
    return 'ligada';
  elsif p_acao = 'ignorar' then
    if not (public.eh_admin() or public.pode_acao('compras.aprovar')) then raise exception 'Só a diretoria pode ignorar uma compra'; end if;
    if coalesce(trim(p_motivo), '') = '' then raise exception 'Informe o motivo'; end if;
    update ml_compras set situacao_oc = 'ignorada_outro', decidido_em = now(), observacao = upper(trim(p_motivo)) where ml_order_id = p_ml;
    return 'ignorada';
  end if;
  raise exception 'Ação inválida';
end $$;
revoke execute on function public.ml_compra_resolver(bigint, text, bigint, text) from public, anon;
grant execute on function public.ml_compra_resolver(bigint, text, bigint, text) to authenticated;


-- =====================================================================
-- Regras de aprovação da OC do Mercado Livre
-- =====================================================================
create or replace function public.pc_eh_ml(p_id bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from pedidos_compra p join fornecedores f on f.id = p.fornecedor_id where p.id = p_id and upper(trim(f.nome)) = 'MERCADO LIVRE')
$$;
revoke execute on function public.pc_eh_ml(bigint) from public, anon, authenticated;

-- =====================================================================
-- Pedido de aprovação do Mercado Livre (o link do anúncio fica na OC)
-- =====================================================================
alter table public.pedidos_compra add column if not exists ml_link text;               -- link do anúncio colado pelo comprador
alter table public.pedidos_compra add column if not exists ml_item_id text;            -- número do anúncio (MLB…), tirado do link
alter table public.pedidos_compra add column if not exists ml_outros_orcamentos text;  -- acima de R$ 500: outras lojas e preços
create index if not exists pedidos_compra_ml_item_idx on public.pedidos_compra (ml_item_id) where ml_item_id is not null;

create or replace function public.pc_ml_item_do_link() returns trigger
language plpgsql set search_path = public as $$
begin
  new.ml_item_id := upper(coalesce(
    substring(new.ml_link from '(?i)item_id[:=](MLB[0-9]+)'),
    substring(new.ml_link from '(?i)wid=(MLB[0-9]+)'),
    case when new.ml_link !~* '/p/MLB' then replace(substring(new.ml_link from '(?i)(MLB-?[0-9]+)'), '-', '') end));
  return new;
end $$;
create or replace trigger pc_ml_item_do_link before insert or update of ml_link on public.pedidos_compra
  for each row execute function public.pc_ml_item_do_link();

-- Grava o link e os outros orçamentos no pedido (só enquanto é rascunho/recusado, só fornecedor Mercado Livre)
create or replace function public.pc_ml_dados(p_id bigint, p_link text, p_outros text) returns void
language plpgsql security definer set search_path = public as $$
declare p record;
begin
  if not public.pode('compras', 'criar') then raise exception 'Sem permissão'; end if;
  select * into p from pedidos_compra where id = p_id;
  if p.id is null then raise exception 'Pedido não encontrado'; end if;
  if p.situacao not in ('rascunho', 'recusado') then raise exception 'O pedido já foi enviado para aprovação'; end if;
  if not public.pc_eh_ml(p_id) then raise exception 'Só para pedido do Mercado Livre'; end if;
  update pedidos_compra set ml_link = nullif(trim(p_link), ''), ml_outros_orcamentos = nullif(trim(p_outros), '') where id = p_id;
end $$;
revoke execute on function public.pc_ml_dados(bigint, text, text) from public, anon;
grant execute on function public.pc_ml_dados(bigint, text, text) to authenticated;

-- Comprador pede ao almoxarifado o cadastro de um produto que não existe (recado para quem é do Estoque)
create or replace function public.pc_pedir_cadastro(p_texto text) returns integer
language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  if not public.pode('compras', 'criar') then raise exception 'Sem permissão'; end if;
  if coalesce(trim(p_texto), '') = '' then raise exception 'Descreva o produto'; end if;
  insert into recados (de_id, para_id, texto, link, prazo)
  select auth.uid(), u.id, left('Cadastrar produto para compra no Mercado Livre: ' || upper(trim(p_texto))
         || '. Antes de cadastrar, confira se já não existe com outro nome. Depois responda aqui para o comprador.', 2000),
         'pages/cadastros/produtos.html?novo=1', (now() at time zone 'America/Sao_Paulo')::date
    from usuarios u where u.ativo and u.perfil_id = 'estoque' and u.id <> auth.uid();
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke execute on function public.pc_pedir_cadastro(text) from public, anon;
grant execute on function public.pc_pedir_cadastro(text) to authenticated;

-- Cotação: ML acima do mínimo (R$ 500) não passa mais direto por ser "loja" nem por ter pagamento antecipado
create or replace function public.pc_dispensa_cotacao(p_id bigint)
 returns text language sql stable security definer set search_path = public as $$
  select case
    when p.id is null then null
    when p.origem = 'tiny' then 'tiny'
    when p.valor_total < cfg.minimo then 'abaixo_limite'
    when not public.pc_eh_ml(p.id) and exists (select 1 from public.fornecedores f where f.id = p.fornecedor_id and f.compra_sem_cotacao) then 'loja'
    when exists (select 1 from public.cotacoes_compra_fornecedores cf where cf.pedido_id = p.id) then 'cotacao'
    when public.pc_eh_ml(p.id) and (coalesce(trim(p.ml_outros_orcamentos), '') <> '' or exists (select 1 from public.pedidos_compra_anexos a where a.pedido_id = p.id)) then 'orcamentos_no_pedido'
    when p.cotacao_dispensa is not null then 'dispensa_diretoria'
    when not public.pc_eh_ml(p.id) and (coalesce(p.pagamento_antecipado, false) or coalesce(p.pagamento_urgente, false)) then 'urgente'
    when exists (select 1 from public.pedidos_compra_itens i where i.pedido_id = p.id)
     and not exists (
       select 1 from public.pedidos_compra_itens i
        where i.pedido_id = p.id
          and not coalesce((
            select i.valor_unitario <= u.valor_unitario * (1 + cfg.tol / 100)
              from public.pedidos_compra_itens u join public.pedidos_compra q on q.id = u.pedido_id
             where q.id <> p.id and q.fornecedor_id = p.fornecedor_id
               and q.situacao in ('aprovado','enviado','recebido_parcial','recebido')
               and (i.produto_id is not null or i.servico_id is not null)
               and u.produto_id is not distinct from i.produto_id and u.servico_id is not distinct from i.servico_id
               and u.valor_unitario > 0
             order by q.data_pedido desc, u.id desc limit 1), false))
    then 'recompra'
  end
  from (select 1) d
  left join public.pedidos_compra p on p.id = p_id
  cross join lateral (select coalesce(max(cotacao_valor_minimo), 500) minimo, coalesce(max(recompra_tolerancia_pct), 5) tol from public.compras_config) cfg
  where (select public.pode('compras'))
$$;

-- Pendências: na OC do ML o "pagar até" não é exigido na aprovação (o Pix e o vencimento vêm do ML depois da compra)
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
    select jsonb_build_object('id', 'sem_entrega', 'bloqueia', false, 'texto', 'Sem previsão de entrega')
      from public.pedidos_compra p where p.id = p_id and p.data_entrega_prevista is null and not public.pc_eh_ml(p_id)
    union all
    select jsonb_build_object('id', 'cotacao_obrigatoria', 'bloqueia', not public.eh_admin(), 'texto',
           'Compra de R$' || replace(replace(replace(to_char(p.valor_total, 'FM999,999,990.00'), ',', '#'), '.', ','), '#', '.')
           || ' (a partir de R$' || replace(replace(replace(to_char(cfg.minimo, 'FM999,999,990.00'), ',', '#'), '.', ','), '#', '.')
           || case when public.pc_eh_ml(p_id) then '): no Mercado Livre, informe ou anexe no pedido os outros orçamentos (outras lojas e preços)'
                   else ') precisa passar pela COTAÇÃO. Dispensa: recompra sem aumento de preço, pagamento antecipado/urgente ou liberação da diretoria' end)
      from public.pedidos_compra p
      cross join lateral (select coalesce(max(cotacao_valor_minimo), 500) minimo from public.compras_config) cfg
     where p.id = p_id and public.pc_dispensa_cotacao(p_id) is null
  ) z where (select public.pode('compras'))
$$;

-- ---------- Busca automática das compras no ML ----------
select cron.schedule('nox-ml-compras', '12,42 * * * *', $$select public.integracao_disparar('ml-compras', '{"dias":5}'::jsonb)$$);
select cron.schedule('nox-ml-compras-mes', '25 6 * * *', $$select public.integracao_disparar('ml-compras', '{"dias":45}'::jsonb)$$);

-- ---------- Liga agora o que já dá ----------
select public.ml_compra_vincular(ml_order_id) from public.ml_compras where situacao_oc = 'pendente' order by data_compra;

select public.ligar_tempo_real('ml_compras');
