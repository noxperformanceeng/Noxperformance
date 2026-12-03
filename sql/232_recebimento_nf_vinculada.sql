-- =====================================================================
-- 232 · Recebimento de compras com a NF vinculada pela OC (decisão do Paulo, 03/12/2026)
--  O que muda, em linguagem de negócio:
--  1. Glauvens confere o material pela OC SEM ver valores (só quantidade e onde guardou).
--     O material fica "Conferido · aguardando NF". O estoque só entra quando a NF é vinculada
--     (ou quando fica decidido que a compra não tem NF).
--  2. O sistema procura a NF sozinho entre as notas que chegam da SEFAZ (mesmo CNPJ do fornecedor;
--     no Mercado Livre, valor e data parecidos) e mostra "é esta?". Vinculou → entrada no estoque e
--     vai para a fila do financeiro lançar, com a NF (XML) ligada ao pedido. Também dá para anexar o
--     XML ou o PDF que veio na caixa.
--  3. "Sem NF" deixa de ser um botão livre na entrada:
--       · ou o comprador marca na OC "fornecedor não emite NF" (com motivo), e quem aprova vê isso;
--       · ou, 1 dia depois da conferência sem NF, o caso cai na fila "NF pendentes" da Danielle
--         (Contas a pagar) com recado. Ela cobra o fornecedor (ou pede ao comprador), registra a data
--         prometida, vincula a NF quando chegar, ou fecha "sem NF" com motivo. Só ela (financeiro) fecha.
--  4. Entrada de material pela tela antiga do pedido (com "sem NF" livre) fica bloqueada para quem não é
--     administrador; serviço (usinagem, pintura…) e compra sem almoxarifado (frete, software) seguem como hoje.
--  5. Pente-fino: NF que chega da SEFAZ e bate com uma entrada "SEM NF" vira recado para o Paulo.
--  6. Avisos de cancelamento da SEFAZ (que chegam como resumo de evento) marcam a NF como cancelada.
--  7. Dashboard: cartão "NF pendentes para cobrar" (financeiro) e "NF para vincular" (almoxarifado).
--  Para desfazer: as colunas e funções novas não mexem no que existe; o bloqueio da tela antiga sai
--  voltando o trecho de pedido_compra_receber (marcado com "SQL 232").
-- =====================================================================

-- ---------- 1. Colunas novas ----------
alter table public.pedidos_compra add column if not exists sem_nf_declarado boolean not null default false;
alter table public.pedidos_compra add column if not exists sem_nf_motivo text;
comment on column public.pedidos_compra.sem_nf_declarado is 'Comprador declarou na OC que o fornecedor não emite NF (quem aprova vê). Na conferência, a entrada sai SEM NF sozinha.';

alter table public.almox_chegadas add column if not exists conferencia_em timestamptz;
alter table public.almox_chegadas add column if not exists conferencia_por uuid references public.usuarios(id);
alter table public.almox_chegadas add column if not exists itens jsonb;      -- [{item_id, quantidade}] contados na conferência
alter table public.almox_chegadas add column if not exists destinos jsonb;   -- onde cada produto foi guardado (destino-estoque.js)
alter table public.almox_chegadas add column if not exists nfe_id bigint references public.nfe_entrada(id);
alter table public.almox_chegadas add column if not exists nf_cobrado_em timestamptz;
alter table public.almox_chegadas add column if not exists nf_cobrado_por uuid references public.usuarios(id);
alter table public.almox_chegadas add column if not exists nf_prometida_ate date;
alter table public.almox_chegadas add column if not exists nf_obs text;      -- histórico da cobrança
alter table public.almox_chegadas add column if not exists sem_nf_motivo text;
alter table public.almox_chegadas add column if not exists sem_nf_por uuid references public.usuarios(id);
alter table public.almox_chegadas add column if not exists sem_nf_em timestamptz;
comment on column public.almox_chegadas.conferencia_em is 'Material contado pelo almoxarifado (SQL 232). Com conferido_em vazio = aguardando a NF para dar entrada no estoque.';
create index if not exists almox_chegadas_aguardando_nf on public.almox_chegadas (pedido_id) where conferencia_em is not null and conferido_em is null;

alter table public.compras_config add column if not exists nf_pendente_resp uuid references public.usuarios(id);
alter table public.compras_config add column if not exists nf_pente_fino_para uuid references public.usuarios(id);
alter table public.compras_config add column if not exists nf_pendente_dias integer not null default 1;
update public.compras_config set
  nf_pendente_resp = coalesce(nf_pendente_resp, (select id from public.usuarios where ativo and perfil_id = 'financeiro' and upper(nome) like 'DANIELLE%' limit 1)),
  nf_pente_fino_para = coalesce(nf_pente_fino_para, (select id from public.usuarios where ativo and perfil_id = 'admin' and upper(nome) like 'PAULO%' limit 1))
 where id = 1;

-- "Fornecedor não emite NF" só muda enquanto a OC não foi aprovada (ou pelo administrador)
create or replace function public.pc_sem_nf_guarda()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.sem_nf_declarado then
    if coalesce(trim(new.sem_nf_motivo), '') = '' then raise exception 'Informe por que o fornecedor não emite NF'; end if;
    new.sem_nf_motivo := upper(trim(new.sem_nf_motivo));
  else
    new.sem_nf_motivo := null;
  end if;
  if tg_op = 'UPDATE' and (new.sem_nf_declarado is distinct from old.sem_nf_declarado or new.sem_nf_motivo is distinct from old.sem_nf_motivo)
     and old.situacao not in ('rascunho', 'recusado', 'em_aprovacao') and auth.uid() is not null and not (select public.eh_admin()) then
    raise exception '"Fornecedor não emite NF" só pode mudar antes da aprovação (use "Alterar" para voltar o pedido a rascunho)';
  end if;
  return new;
end $$;
revoke execute on function public.pc_sem_nf_guarda() from public, anon, authenticated;
create or replace trigger pc_sem_nf_guarda before insert or update of sem_nf_declarado, sem_nf_motivo on public.pedidos_compra
  for each row execute function public.pc_sem_nf_guarda();

-- ---------- 2. Apoio ----------
-- OC de compra no Mercado Livre (a NF vem do vendedor, não do "fornecedor" MERCADO LIVRE)
create or replace function public.pc_eh_ml(p_id bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select p.ml_link is not null or p.ml_item_id is not null
                       or upper(trim(coalesce(f.nome, ''))) = 'MERCADO LIVRE'
                       or exists (select 1 from public.ml_compras m where m.pedido_compra_id = p.id)
                     from public.pedidos_compra p left join public.fornecedores f on f.id = p.fornecedor_id where p.id = p_id), false);
$$;
revoke execute on function public.pc_eh_ml(bigint) from public, anon, authenticated;

-- Valor dos itens contados (com IPI e frete/despesas/desconto proporcionais), como a tela antiga sugeria
create or replace function public.pc_valor_itens(p_pedido bigint, p_itens jsonb)
returns numeric language sql stable security definer set search_path = public as $$
  select round(coalesce(sum(round((i.valor_total + coalesce(i.valor_ipi, 0)) * r.quantidade / nullif(i.quantidade, 0), 2)), 0)
         * (1 + case when (p.valor_produtos + coalesce(p.valor_ipi, 0)) > 0
                     then (coalesce(p.frete, 0) + coalesce(p.outras_despesas, 0) - coalesce(p.desconto, 0)) / (p.valor_produtos + coalesce(p.valor_ipi, 0))
                     else 0 end), 2)
    from public.pedidos_compra p
    join jsonb_to_recordset(coalesce(p_itens, '[]')) r(item_id bigint, quantidade numeric) on r.quantidade > 0
    join public.pedidos_compra_itens i on i.id = r.item_id and i.pedido_id = p.id
   where p.id = p_pedido
   group by p.valor_produtos, p.valor_ipi, p.frete, p.outras_despesas, p.desconto;
$$;
revoke execute on function public.pc_valor_itens(bigint, jsonb) from public, anon, authenticated;

-- A NF combina com o pedido? (mesma empresa e mesmo CNPJ do fornecedor; no ML qualquer vendedor)
create or replace function public.pc_nf_combina(p_pedido bigint, p_nfe bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select n.empresa_id = p.empresa_id and n.situacao_sefaz = 'autorizada'
      and (n.fornecedor_id = p.fornecedor_id
           or (regexp_replace(coalesce(f.cnpj, ''), '\D', '', 'g') <> '' and regexp_replace(coalesce(f.cnpj, ''), '\D', '', 'g') = n.emitente_cnpj)
           or public.pc_eh_ml(p.id))
    from public.pedidos_compra p join public.nfe_entrada n on n.id = p_nfe left join public.fornecedores f on f.id = p.fornecedor_id
   where p.id = p_pedido), false);
$$;
revoke execute on function public.pc_nf_combina(bigint, bigint) from public, anon, authenticated;

-- ---------- 3. NFs que podem ser deste pedido (o "é esta?") ----------
-- Quem não vê valores (almoxarifado) recebe a lista sem valor.
create or replace function public.almox_nf_candidatas(p_pedido bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare p public.pedidos_compra; v_ml boolean; v_aberto numeric; v_ve boolean; v_cnpj text; c public.almox_chegadas;
begin
  if auth.uid() is not null and not ((select public.pode('almoxarifado')) or (select public.pode('compras')) or (select public.pode('pagar'))) then
    return '[]';
  end if;
  select * into p from public.pedidos_compra where id = p_pedido;
  if p.id is null then return '[]'; end if;
  v_ml := public.pc_eh_ml(p.id);
  v_ve := auth.uid() is null or (select public.pode('pagar')) or (select public.pode('compras', 'alterar'));
  select regexp_replace(coalesce(cnpj, ''), '\D', '', 'g') into v_cnpj from public.fornecedores where id = p.fornecedor_id;
  select * into c from public.almox_chegadas where pedido_id = p.id and conferido_em is null order by id limit 1;
  v_aberto := coalesce(nullif(public.pc_valor_itens(p.id, c.itens), 0), p.valor_total - p.valor_recebido, p.valor_total);
  return coalesce((select jsonb_agg(x - 'ordem' order by (x->>'ordem')::numeric) from (
    select jsonb_build_object('id', n.id, 'numero', n.numero, 'serie', n.serie, 'chave', n.chave, 'emitente', n.emitente_nome,
             'emissao', (n.data_emissao at time zone 'America/Sao_Paulo')::date, 'documento', n.documento,
             'outro_pedido', n.pedido_compra_id is not null and n.pedido_compra_id <> p.id,
             'itens', (select coalesce(jsonb_agg(jsonb_build_object('descricao', it->>'descricao', 'quantidade', it->'quantidade', 'unidade', it->>'unidade')), '[]')
                         from jsonb_array_elements(coalesce(n.itens, '[]')) it),
             'valor', case when v_ve then n.valor_total end,
             'bate_valor', abs(n.valor_total - v_aberto) <= greatest(v_aberto * 0.03, 1),
             'ordem', abs(n.valor_total - v_aberto)) x
      from public.nfe_entrada n
     where n.empresa_id = p.empresa_id and n.situacao in ('nova', 'conferida') and n.situacao_sefaz = 'autorizada'
       and coalesce(n.tipo_nf, '1') = '1'
       and n.data_emissao >= (p.data_pedido - 10)::timestamptz
       and (n.pedido_compra_id is null or n.pedido_compra_id = p.id
            or exists (select 1 from public.pedidos_compra o where o.id = n.pedido_compra_id and o.fornecedor_id = p.fornecedor_id))
       and not exists (select 1 from public.pedidos_compra_recebimentos r where r.pedido_id = p.id and r.nf_chave = n.chave)
       and (case when v_ml then abs(n.valor_total - v_aberto) <= greatest(v_aberto * 0.02, 1)
                      and n.data_emissao <= (p.data_pedido + 20)::timestamptz
                 else n.fornecedor_id = p.fornecedor_id or (v_cnpj <> '' and n.emitente_cnpj = v_cnpj) end)
     order by abs(n.valor_total - v_aberto), n.data_emissao desc
     limit 6) z), '[]');
end $$;
revoke execute on function public.almox_nf_candidatas(bigint) from public, anon;

-- ---------- 4. Dar a entrada (interna): com NF vinculada, NF digitada (PDF) ou SEM NF decidido ----------
create or replace function public.almox_postar(p_chegada bigint, p_nfe bigint, p_sem_nf_motivo text, p_manual jsonb default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare c public.almox_chegadas; p public.pedidos_compra; n public.nfe_entrada; v_calc numeric; v_val numeric; v_nf jsonb; v_rec bigint;
        v_dia date;
begin
  select * into c from public.almox_chegadas where id = p_chegada for update;
  if c.id is null then raise exception 'Recebimento não encontrado'; end if;
  if c.conferido_em is not null then raise exception 'Este recebimento já deu entrada no estoque'; end if;
  if c.conferencia_em is null then raise exception 'Confira o material antes de vincular a NF'; end if;
  select * into p from public.pedidos_compra where id = c.pedido_id;
  v_calc := coalesce(public.pc_valor_itens(p.id, c.itens), 0);
  v_dia := (c.conferencia_em at time zone 'America/Sao_Paulo')::date;
  if p_nfe is not null then
    select * into n from public.nfe_entrada where id = p_nfe for update;
    if n.id is null then raise exception 'NF não encontrada'; end if;
    if n.situacao_sefaz <> 'autorizada' then raise exception 'A NF % está % na SEFAZ: não pode ser usada', n.numero, n.situacao_sefaz; end if;
    if n.empresa_id <> p.empresa_id then raise exception 'A NF % foi emitida para o outro CNPJ da NOX; o pedido % é da outra empresa', n.numero, p.numero; end if;
    if not public.pc_nf_combina(p.id, n.id) then raise exception 'A NF % é de % e o pedido % é de outro fornecedor', n.numero, n.emitente_nome, p.numero; end if;
    if n.situacao not in ('nova', 'conferida') then raise exception 'A NF % já está % em Notas fiscais', n.numero, n.situacao; end if;
    -- valor desta entrada: o da NF quando ela é só deste pedido e bate (até 10%); senão o dos itens contados
    v_val := case when v_calc > 0 and (n.pedido_compra_id is null or n.pedido_compra_id = p.id) and abs(n.valor_total - v_calc) <= v_calc * 0.10
                  then n.valor_total else coalesce(nullif(v_calc, 0), n.valor_total) end;
    update public.nfe_entrada set pedido_compra_id = coalesce(pedido_compra_id, p.id),
        fornecedor_id = coalesce(fornecedor_id, case when not public.pc_eh_ml(p.id) then p.fornecedor_id end),
        situacao = case when situacao = 'nova' then 'conferida' else situacao end,
        conferida_por = coalesce(conferida_por, auth.uid()), conferida_em = coalesce(conferida_em, now())
     where id = n.id;
    v_nf := jsonb_build_object('numero', n.numero, 'serie', n.serie, 'data_emissao', (n.data_emissao at time zone 'America/Sao_Paulo')::date,
                               'data_recebimento', v_dia, 'chave', n.chave, 'valor', v_val);
  elsif p_manual is not null then
    if coalesce(trim(p_manual->>'numero'), '') = '' then raise exception 'Informe o número da NF'; end if;
    if v_calc <= 0 then raise exception 'Não deu para calcular o valor dos itens conferidos'; end if;
    v_nf := jsonb_build_object('numero', upper(trim(p_manual->>'numero')), 'serie', nullif(trim(coalesce(p_manual->>'serie', '')), ''),
                               'data_emissao', coalesce(nullif(p_manual->>'data_emissao', '')::date, v_dia), 'data_recebimento', v_dia,
                               'chave', null, 'valor', v_calc, 'observacao', 'NF SEM XML (PDF ANEXADO NO PEDIDO)');
  else
    if coalesce(trim(p_sem_nf_motivo), '') = '' then raise exception 'Informe por que a compra fica sem NF'; end if;
    if v_calc <= 0 then raise exception 'Não deu para calcular o valor dos itens conferidos'; end if;
    v_nf := jsonb_build_object('numero', null, 'data_recebimento', v_dia, 'valor', v_calc, 'observacao', 'SEM NF: ' || upper(trim(p_sem_nf_motivo)));
  end if;
  perform set_config('nox.receb_interno', '1', true);
  v_rec := public.pedido_compra_receber_destinos(p.id, v_nf, c.itens, '[]'::jsonb, c.destinos);
  perform set_config('nox.receb_interno', '', true);
  update public.almox_chegadas set nfe_id = p_nfe,
      nf_numero = coalesce(n.numero, upper(trim(p_manual->>'numero')), nf_numero),
      sem_nf_motivo = case when p_nfe is null and p_manual is null then upper(trim(p_sem_nf_motivo)) end,
      sem_nf_por = case when p_nfe is null and p_manual is null then auth.uid() end,
      sem_nf_em = case when p_nfe is null and p_manual is null then now() end,
      conferido_em = coalesce(conferido_em, now()), conferido_por = conferencia_por, recebimento_id = coalesce(recebimento_id, v_rec)
   where id = c.id;
  -- recados de cobrança desta NF se fecham sozinhos
  update public.recados set feito_em = now() where feito_em is null and link = 'pages/financeiro/contas-pagar.html?nfpend=' || c.id;
  return v_rec;
end $$;
revoke execute on function public.almox_postar(bigint, bigint, text, jsonb) from public, anon, authenticated;

-- ---------- 5. Ações do almoxarifado ----------
create or replace function public.almox_pode_receber()
returns boolean language sql stable security definer set search_path = public as $$
  select (select public.pode('almoxarifado', 'criar')) or (select public.pode('estoque', 'alterar')) or (select public.pode('compras', 'alterar'));
$$;
revoke execute on function public.almox_pode_receber() from public, anon, authenticated;

-- Conferir (sem valores): guarda o que foi contado e onde ficou; com NF escolhida já dá a entrada
create or replace function public.almox_conferir(p_chegada bigint, p_itens jsonb, p_destinos jsonb, p_nfe bigint default null)
returns jsonb language plpgsql security definer set search_path = public as $$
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
  elsif p.sem_nf_declarado then
    v_rec := public.almox_postar(c.id, null, 'FORNECEDOR NÃO EMITE NF (DECLARADO NA OC)' || coalesce(': ' || p.sem_nf_motivo, ''));
    perform public.pc_evento(p.id, 'conferido', 'Material conferido · OC sem NF (fornecedor não emite) · estoque atualizado', jsonb_build_object('chegada_id', c.id));
    return jsonb_build_object('situacao', 'entrada_sem_nf', 'recebimento_id', v_rec);
  end if;
  perform public.pc_evento(p.id, 'conferido', 'Material conferido no almoxarifado · aguardando a NF para dar entrada no estoque', jsonb_build_object('chegada_id', c.id));
  return jsonb_build_object('situacao', 'aguardando_nf');
end $$;
revoke execute on function public.almox_conferir(bigint, jsonb, jsonb, bigint) from public, anon;

-- Contou errado (antes da NF): volta para "Para conferir"
create or replace function public.almox_desfazer_conferencia(p_chegada bigint)
returns void language plpgsql security definer set search_path = public as $$
declare c public.almox_chegadas;
begin
  if not public.almox_pode_receber() then raise exception 'Sem permissão'; end if;
  select * into c from public.almox_chegadas where id = p_chegada for update;
  if c.id is null then raise exception 'Chegada não encontrada'; end if;
  if c.conferido_em is not null then raise exception 'Já deu entrada no estoque: não dá para desfazer aqui'; end if;
  update public.almox_chegadas set conferencia_em = null, conferencia_por = null, itens = null, destinos = null where id = c.id;
  perform public.pc_evento(c.pedido_id, 'conferencia_desfeita', 'Conferência desfeita (vai ser contada de novo)');
end $$;
revoke execute on function public.almox_desfazer_conferencia(bigint) from public, anon;

-- Vincular uma NF que chegou da SEFAZ (almoxarifado, compras ou financeiro)
create or replace function public.almox_vincular_nf(p_chegada bigint, p_nfe bigint)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_rec bigint; v_ped bigint;
begin
  if not (public.almox_pode_receber() or (select public.pode('pagar', 'criar'))) then raise exception 'Sem permissão'; end if;
  select pedido_id into v_ped from public.almox_chegadas where id = p_chegada;
  v_rec := public.almox_postar(p_chegada, p_nfe, null);
  perform public.pc_evento(v_ped, 'nf_vinculada', 'NF ' || (select numero from public.nfe_entrada where id = p_nfe) || ' vinculada · estoque atualizado · foi para o financeiro lançar',
    jsonb_build_object('chegada_id', p_chegada, 'nfe_id', p_nfe, 'recebimento_id', v_rec));
  return v_rec;
end $$;
revoke execute on function public.almox_vincular_nf(bigint, bigint) from public, anon;

-- Anexar o XML que veio com a mercadoria (ou por e-mail): registra a NF e vincula
create or replace function public.almox_vincular_xml(p_chegada bigint, p_xml text)
returns bigint language plpgsql security definer set search_path = public as $$
declare ns text[] := array[array['n', 'http://www.portalfiscal.inf.br/nfe']]; x xml; v_dest text; v_emp int; v_id bigint; v_ped bigint;
begin
  if not (public.almox_pode_receber() or (select public.pode('pagar', 'criar'))) then raise exception 'Sem permissão'; end if;
  begin x := xmlparse(document regexp_replace(p_xml, '^\s*<\?xml[^>]*\?>', ''));
  exception when others then raise exception 'Arquivo não é um XML válido'; end;
  if not xpath_exists('//n:infNFe', x, ns) then raise exception 'Arquivo não é um XML de NF-e'; end if;
  v_dest := regexp_replace(coalesce((xpath('//n:dest/n:CNPJ/text()', x, ns))[1]::text, ''), '\D', '', 'g');
  select id into v_emp from public.empresas where regexp_replace(coalesce(cnpj, ''), '\D', '', 'g') = v_dest and v_dest <> '';
  if v_emp is null then raise exception 'O destinatário desta NF não é um CNPJ da NOX'; end if;
  v_id := public.nfe_registrar(v_emp, p_xml, null, 'xml');
  if v_id is null then select id into v_id from public.nfe_entrada where chave = substr((xpath('//n:infNFe/@Id', x, ns))[1]::text, 4); end if;
  select pedido_id into v_ped from public.almox_chegadas where id = p_chegada;
  perform public.almox_postar(p_chegada, v_id, null);
  perform public.pc_evento(v_ped, 'nf_vinculada', 'XML da NF ' || (select numero from public.nfe_entrada where id = v_id) || ' anexado e vinculado · estoque atualizado',
    jsonb_build_object('chegada_id', p_chegada, 'nfe_id', v_id));
  return v_id;
end $$;
revoke execute on function public.almox_vincular_xml(bigint, text) from public, anon;

-- Só o PDF/foto da NF (sem XML): número digitado + arquivo anexado ao pedido. Se a chave já estiver na SEFAZ, vincula a NF.
create or replace function public.almox_vincular_pdf(p_chegada bigint, p_numero text, p_chave text, p_caminho text, p_nome text, p_mime text, p_tamanho bigint)
returns bigint language plpgsql security definer set search_path = public as $$
declare c public.almox_chegadas; v_rec bigint; v_nfe bigint; v_chave text := regexp_replace(coalesce(p_chave, ''), '\D', '', 'g');
begin
  if not (public.almox_pode_receber() or (select public.pode('pagar', 'criar'))) then raise exception 'Sem permissão'; end if;
  select * into c from public.almox_chegadas where id = p_chegada;
  if c.id is null then raise exception 'Recebimento não encontrado'; end if;
  if coalesce(p_caminho, '') not like 'pedidos/' || c.pedido_id || '/nf-%' then raise exception 'Anexe o PDF ou a foto da NF'; end if;
  insert into public.pedidos_compra_anexos (pedido_id, tipo, nome, caminho, mime, tamanho, criado_por)
  values (c.pedido_id, 'nota_fiscal', coalesce(nullif(p_nome, ''), 'NF'), p_caminho, p_mime, p_tamanho, auth.uid());
  if length(v_chave) = 44 then select id into v_nfe from public.nfe_entrada where chave = v_chave; end if;
  if v_nfe is not null then
    v_rec := public.almox_postar(p_chegada, v_nfe, null);
  else
    v_rec := public.almox_postar(p_chegada, null, null, jsonb_build_object('numero', p_numero));
  end if;
  perform public.pc_evento(c.pedido_id, 'nf_vinculada', 'NF ' || upper(trim(coalesce(p_numero, ''))) || case when v_nfe is null then ' (PDF, sem XML)' else '' end
    || ' anexada · estoque atualizado · foi para o financeiro lançar', jsonb_build_object('chegada_id', p_chegada, 'recebimento_id', v_rec));
  return v_rec;
end $$;
revoke execute on function public.almox_vincular_pdf(bigint, text, text, text, text, text, bigint) from public, anon;

-- Arquivo da NF no bucket "compras": almoxarifado e financeiro sobem e leem só pedidos/<id>/nf-*
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'nf recebimento gravar') then
    create policy "nf recebimento gravar" on storage.objects for insert to authenticated
      with check (bucket_id = 'compras' and name like 'pedidos/%/nf-%'
                  and ((select public.pode('almoxarifado', 'criar')) or (select public.pode('estoque', 'alterar')) or (select public.pode('pagar', 'criar'))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'nf recebimento ler') then
    create policy "nf recebimento ler" on storage.objects for select to authenticated
      using (bucket_id = 'compras' and name like 'pedidos/%/nf-%' and ((select public.pode('almoxarifado')) or (select public.pode('estoque'))));
  end if;
end $$;

-- ---------- 6. Financeiro: fila "NF pendentes" e ações da Danielle ----------
create or replace function public.cp_fila_nf_pendentes()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by (x->>'vencida')::boolean desc, x->>'conferido_em'), '[]') from (
    select jsonb_build_object('id', c.id, 'pedido_id', p.id, 'pedido', p.numero, 'empresa_id', p.empresa_id,
      'fornecedor', coalesce(nullif(f.nome_fantasia, ''), f.nome), 'telefone', f.telefone, 'email', f.email,
      'contato', p.contato_fornecedor, 'whatsapp', p.whatsapp_fornecedor, 'ml', public.pc_eh_ml(p.id), 'ml_link', p.ml_link,
      'conferido_em', c.conferencia_em, 'conferido_por', u.nome, 'comprador', uc.nome, 'comprador_id', coalesce(p.comprador_id, p.criado_por),
      'valor', public.pc_valor_itens(p.id, c.itens), 'nf_chegada', c.nf_numero,
      'itens', (select coalesce(jsonb_agg(jsonb_build_object('descricao', i.descricao, 'unidade', i.unidade, 'quantidade', r.quantidade) order by i.id), '[]')
                  from jsonb_to_recordset(coalesce(c.itens, '[]')) r(item_id bigint, quantidade numeric) join public.pedidos_compra_itens i on i.id = r.item_id),
      'cobrado_em', c.nf_cobrado_em, 'prometida_ate', c.nf_prometida_ate, 'obs', c.nf_obs,
      'candidatas', jsonb_array_length(public.almox_nf_candidatas(p.id)),
      'vencida', c.conferencia_em < now() - make_interval(days => coalesce((select nf_pendente_dias from public.compras_config where id = 1), 1))
                 and (c.nf_prometida_ate is null or c.nf_prometida_ate < (now() at time zone 'America/Sao_Paulo')::date)) x
      from public.almox_chegadas c join public.pedidos_compra p on p.id = c.pedido_id
      left join public.fornecedores f on f.id = p.fornecedor_id left join public.usuarios u on u.id = c.conferencia_por
      left join public.usuarios uc on uc.id = coalesce(p.comprador_id, p.criado_por)
     where c.conferencia_em is not null and c.conferido_em is null
  ) z where (select public.pode('pagar'));
$$;
revoke execute on function public.cp_fila_nf_pendentes() from public, anon;

create or replace function public.almox_nf_cobranca(p_chegada bigint, p_acao text, p_data date default null, p_texto text default null)
returns void language plpgsql security definer set search_path = public as $$
declare c public.almox_chegadas; p public.pedidos_compra; v_txt text := upper(trim(coalesce(p_texto, ''))); v_quem text; v_para uuid; v_forn text;
        v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if not (select public.pode('pagar', 'criar')) then raise exception 'Só o financeiro registra a cobrança da NF'; end if;
  select * into c from public.almox_chegadas where id = p_chegada for update;
  if c.id is null then raise exception 'Recebimento não encontrado'; end if;
  if c.conferido_em is not null then raise exception 'Esta entrada já foi resolvida'; end if;
  if c.conferencia_em is null then raise exception 'O material ainda não foi conferido'; end if;
  select * into p from public.pedidos_compra where id = c.pedido_id;
  select coalesce(nullif(nome_fantasia, ''), nome) into v_forn from public.fornecedores where id = p.fornecedor_id;
  select nome into v_quem from public.usuarios where id = auth.uid();
  if p_acao = 'cobrado' then
    if v_txt = '' then raise exception 'Escreva com quem falou e o que o fornecedor disse'; end if;
    if p_data is null or p_data < v_hoje then raise exception 'Informe até quando o fornecedor prometeu mandar a NF (hoje ou depois)'; end if;
    update public.almox_chegadas set nf_cobrado_em = now(), nf_cobrado_por = auth.uid(), nf_prometida_ate = p_data,
        nf_obs = concat_ws(E'\n', nf_obs, to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') || ' · ' || coalesce(v_quem, '') || ': COBRADO · PROMETEU ATÉ ' || to_char(p_data, 'DD/MM') || ' · ' || v_txt)
     where id = c.id;
    update public.recados set feito_em = now() where feito_em is null and link = 'pages/financeiro/contas-pagar.html?nfpend=' || c.id;
    perform public.pc_evento(p.id, 'nf_cobrada', 'NF cobrada do fornecedor por ' || coalesce(v_quem, '') || ' · prometida até ' || to_char(p_data, 'DD/MM/YYYY') || ' · ' || v_txt);
  elsif p_acao = 'pedir_comprador' then
    if v_txt = '' then raise exception 'Escreva o que o comprador deve fazer'; end if;
    v_para := coalesce(p.comprador_id, p.criado_por);
    if v_para is null or v_para = auth.uid() then raise exception 'Este pedido não tem comprador para avisar'; end if;
    insert into public.recados (de_id, para_id, texto, link, prazo)
    values (auth.uid(), v_para, 'COBRAR NF · ' || p.numero || ' · ' || coalesce(v_forn, '') || ' · o material já foi conferido e a NF não veio. ' || v_txt,
            'pages/compras/pedidos.html?abrir=' || p.id, v_hoje + 1);
    update public.almox_chegadas set nf_obs = concat_ws(E'\n', nf_obs, to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') || ' · ' || coalesce(v_quem, '') || ': PEDIU AO COMPRADOR · ' || v_txt)
     where id = c.id;
    perform public.pc_evento(p.id, 'nf_cobrada', coalesce(v_quem, '') || ' pediu ao comprador para cobrar a NF · ' || v_txt);
  elsif p_acao = 'sem_nf' then
    if length(v_txt) < 10 then raise exception 'Explique por que fica sem NF (ex.: fornecedor confirmou que não emite, compra de pessoa física)'; end if;
    perform public.almox_postar(c.id, null, v_txt || ' (DECIDIDO POR ' || coalesce(v_quem, '') || ')');
    perform public.pc_evento(p.id, 'sem_nf', 'Fechado SEM NF por ' || coalesce(v_quem, '') || ': ' || v_txt || ' · estoque atualizado');
  else raise exception 'Ação desconhecida'; end if;
end $$;
revoke execute on function public.almox_nf_cobranca(bigint, text, date, text) from public, anon;

-- Recado de NF pendente só se fecha pela ação (cobrar, vincular ou fechar sem NF), não clicando "feito"
create or replace function public.nf_pendente_recado_protege()
returns trigger language plpgsql security definer set search_path = public as $$
declare c public.almox_chegadas;
begin
  if new.link is null or new.link not like 'pages/financeiro/contas-pagar.html?nfpend=%' or old.feito_em is not null or new.feito_em is null then return new; end if;
  if auth.uid() is null or (select public.eh_admin()) then return new; end if;
  select * into c from public.almox_chegadas where id = nullif(substring(new.link from 'nfpend=(\d+)'), '')::bigint;
  if c.id is not null and c.conferido_em is null and (c.nf_prometida_ate is null or c.nf_prometida_ate < (now() at time zone 'America/Sao_Paulo')::date) then
    raise exception 'Este recado se fecha sozinho: no Contas a pagar › NF pendentes, registre a cobrança, vincule a NF ou feche sem NF.';
  end if;
  return new;
end $$;
revoke execute on function public.nf_pendente_recado_protege() from public, anon, authenticated;
create or replace trigger nf_pendente_recado_protege before update of feito_em on public.recados
  for each row execute function public.nf_pendente_recado_protege();

-- Recado diário (dias úteis, 9h e 14h): 1 dia depois da conferência sem NF, ou passou a data prometida
create or replace function public.almox_nf_pendentes_avisar()
returns integer language plpgsql security definer set search_path = public as $$
declare v_para uuid; v_de uuid; v_dias int; v_n int := 0; r record; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  select nf_pendente_resp, nf_pendente_dias into v_para, v_dias from public.compras_config where id = 1;
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  if v_para is null or v_de is null then return 0; end if;
  for r in
    select c.id, c.conferencia_em, c.nf_prometida_ate, p.numero, coalesce(nullif(f.nome_fantasia, ''), f.nome) forn
      from public.almox_chegadas c join public.pedidos_compra p on p.id = c.pedido_id left join public.fornecedores f on f.id = p.fornecedor_id
     where c.conferencia_em is not null and c.conferido_em is null
       and c.conferencia_em < now() - make_interval(days => coalesce(v_dias, 1))
       and (c.nf_prometida_ate is null or c.nf_prometida_ate < v_hoje)
       and not exists (select 1 from public.recados x where x.feito_em is null and x.link = 'pages/financeiro/contas-pagar.html?nfpend=' || c.id)
  loop
    insert into public.recados (de_id, para_id, texto, link, prazo)
    values (v_de, v_para, 'NF PENDENTE · ' || r.numero || ' · ' || coalesce(r.forn, '') || ' · material conferido em '
              || to_char(r.conferencia_em at time zone 'America/Sao_Paulo', 'DD/MM') || ' e a NF não apareceu'
              || case when r.nf_prometida_ate is not null then ' (o fornecedor prometeu até ' || to_char(r.nf_prometida_ate, 'DD/MM') || ')' else '' end
              || '. Cobre o fornecedor (ou peça ao comprador) e registre em Contas a pagar › NF pendentes; se não tiver NF mesmo, feche sem NF com o motivo.',
            'pages/financeiro/contas-pagar.html?nfpend=' || r.id, v_hoje);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke execute on function public.almox_nf_pendentes_avisar() from public, anon, authenticated;
do $$ begin
  if not exists (select 1 from cron.job where jobname = 'nox-nf-pendentes') then
    perform cron.schedule('nox-nf-pendentes', '5 12,17 * * 1-5', 'select public.almox_nf_pendentes_avisar()');
  end if;
end $$;

-- ---------- 7. Pente-fino: NF da SEFAZ que bate com entrada "SEM NF" → recado para o Paulo ----------
create or replace function public.nfe_pente_fino()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_para uuid; v_de uuid; r record;
begin
  if new.situacao_sefaz <> 'autorizada' or coalesce(new.tipo_nf, '1') <> '1' then return new; end if;
  select nf_pente_fino_para into v_para from public.compras_config where id = 1;
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  if v_para is null or v_de is null then return new; end if;
  for r in
    select rc.id, rc.valor_nf, rc.data_recebimento, p.id pid, p.numero
      from public.pedidos_compra_recebimentos rc join public.pedidos_compra p on p.id = rc.pedido_id
      left join public.fornecedores f on f.id = p.fornecedor_id
     where rc.nf_numero = 'SEM NF' and p.empresa_id = new.empresa_id
       and rc.data_recebimento between (new.data_emissao at time zone 'America/Sao_Paulo')::date - 30 and (new.data_emissao at time zone 'America/Sao_Paulo')::date + 30
       and ((not public.pc_eh_ml(p.id) and (p.fornecedor_id = new.fornecedor_id or (regexp_replace(coalesce(f.cnpj, ''), '\D', '', 'g') <> '' and regexp_replace(coalesce(f.cnpj, ''), '\D', '', 'g') = new.emitente_cnpj))
             and abs(new.valor_total - rc.valor_nf) <= rc.valor_nf * 0.15)
         or (public.pc_eh_ml(p.id) and abs(new.valor_total - rc.valor_nf) <= greatest(rc.valor_nf * 0.01, 0.5)
             and (new.data_emissao at time zone 'America/Sao_Paulo')::date between p.data_pedido and p.data_pedido + 15))
       and not exists (select 1 from public.recados x where x.link = 'pages/compras/pedidos.html?abrir=' || p.id || '&nfsefaz=' || new.id)
  loop
    insert into public.recados (de_id, para_id, texto, link, prazo)
    values (v_de, v_para, 'PENTE-FINO NF · A NF ' || new.numero || ' de ' || coalesce(new.emitente_nome, '') || ' (R$ ' || to_char(new.valor_total, 'FM999G999G990D00')
              || ', emitida ' || to_char(new.data_emissao at time zone 'America/Sao_Paulo', 'DD/MM') || ') apareceu na SEFAZ e parece ser da ' || r.numero
              || ', que entrou como SEM NF em ' || to_char(r.data_recebimento, 'DD/MM') || ' (R$ ' || to_char(r.valor_nf, 'FM999G999G990D00') || '). Confira com o financeiro e o almoxarifado.',
            'pages/compras/pedidos.html?abrir=' || r.pid || '&nfsefaz=' || new.id, (now() at time zone 'America/Sao_Paulo')::date + 1);
  end loop;
  return new;
end $$;
revoke execute on function public.nfe_pente_fino() from public, anon, authenticated;
create or replace trigger nfe_pente_fino after insert on public.nfe_entrada for each row execute function public.nfe_pente_fino();

-- ---------- 8. Bloqueio do "sem NF" livre na tela antiga do pedido (SQL 232) ----------
do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('public.pedido_compra_receber(bigint, jsonb, jsonb, jsonb)'::regprocedure), E'\r\n', E'\n');
  if position('nox.receb_interno' in d) = 0 then
    n := replace(d, 'if not (public.pode(''compras'', ''alterar'') or public.pode(''estoque'', ''alterar'') or (public.pode(''pagar'', ''alterar'') and public.pc_sem_almoxarifado(p_id))) then',
                    'if not (coalesce(current_setting(''nox.receb_interno'', true), '''') = ''1'' or public.pode(''compras'', ''alterar'') or public.pode(''estoque'', ''alterar'') or (public.pode(''pagar'', ''alterar'') and public.pc_sem_almoxarifado(p_id))) then');
    n := replace(n, '  v_sem_nf := v_nf is null;
',
      '  v_sem_nf := v_nf is null;
  -- SQL 232: material que passa pelo almoxarifado só entra pela tela Recebimento (NF vinculada ou "sem NF" decidido pelo financeiro)
  if coalesce(current_setting(''nox.receb_interno'', true), '''') <> ''1'' and not coalesce(v_servico, false)
     and not public.pc_sem_almoxarifado(p_id) and not (select public.eh_admin()) then
    raise exception ''Entrada de material só pela tela Estoque › Recebimento: o almoxarifado confere e vincula a NF (sem NF, quem decide é o financeiro)'';
  end if;
');
    if n = d or position('SQL 232' in n) = 0 or position('nox.receb_interno'', true), '''') = ''1'' or public.pode' in n) = 0 then
      raise exception 'pedido_compra_receber: trecho não encontrado';
    end if;
    execute n;
  end if;
end $$;

-- ---------- 9. Resumo de evento da SEFAZ (cancelamento) não é mais "falha" ----------
do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('public.nfe_registrar(integer, text, bigint, text)'::regprocedure), E'\r\n', E'\n');
  if position('resEvento' in d) = 0 then
    n := replace(d, '  if xpath_exists(''//n:infEvento'', x, ns) then',
      '  -- SQL 232: resumo de evento (resEvento) da Distribuição DF-e: cancelamento marca a NF; os demais são ignorados
  if xpath_exists(''//n:resEvento'', x, ns) then
    if (xpath(''//n:resEvento/n:tpEvento/text()'', x, ns))[1]::text = ''110111'' then
      update public.nfe_entrada set situacao_sefaz = ''cancelada'' where chave = (xpath(''//n:resEvento/n:chNFe/text()'', x, ns))[1]::text returning id into v_id;
    end if;
    return v_id;
  end if;
  if xpath_exists(''//n:infEvento'', x, ns) then');
    if n = d then raise exception 'nfe_registrar: trecho não encontrado'; end if;
    execute n;
  end if;
end $$;

-- ---------- 10. Aprovação mostra "SEM NF" e Dashboard com os cartões novos ----------
do $$
declare d text; n text;
begin
  d := replace(pg_get_functiondef('public.minhas_aprovacoes()'::regprocedure), E'\r\n', E'\n');
  if position('fornecedor não emite' in d) = 0 then
    n := replace(d, '|| case when p.pagamento_antecipado then '' · pagto antecipado'' else '''' end',
                    '|| case when p.pagamento_antecipado then '' · pagto antecipado'' else '''' end || case when p.sem_nf_declarado then '' · ⚠ SEM NF (fornecedor não emite: '' || coalesce(p.sem_nf_motivo, '''') || '')'' else '''' end');
    if n = d then raise exception 'minhas_aprovacoes: trecho não encontrado'; end if;
    execute n;
  end if;

  d := replace(pg_get_functiondef('public.minha_mesa()'::regprocedure), E'\r\n', E'\n');
  if position('nfpend' in d) = 0 then
    n := replace(d, '  if (select public.pode(''conciliacao'', ''alterar'')) then',
'  -- SQL 232: NF pendentes (financeiro) e NF para vincular (almoxarifado)
  if (select public.pode(''pagar'', ''criar'')) then
    select count(*), min(c.conferencia_em) into n, t from public.almox_chegadas c
     where c.conferencia_em is not null and c.conferido_em is null and c.conferencia_em < now() - interval ''1 day''
       and (c.nf_prometida_ate is null or c.nf_prometida_ate < hoje);
    if n > 0 then
      cart := cart || jsonb_build_object(''k'',''nfpend'',''tit'',''NF pendentes para cobrar'',''n'',n,''sub'',''material conferido e a NF não veio'',''href'',''pages/financeiro/contas-pagar.html?nfpend=1'',''ic'',''alerta'',''cor'',''vermelho'',''urg'',true);
      atr := atr || jsonb_build_object(''tit'', n || '' NF pendente(s) de fornecedor'', ''sub'', ''Financeiro · cobrar a nota ou fechar sem NF'', ''tempo'', extract(epoch from now() - t)::bigint, ''href'', ''pages/financeiro/contas-pagar.html?nfpend=1'');
    end if;
  end if;
  if (select public.pode(''almoxarifado'', ''criar'')) or (select public.pode(''estoque'', ''alterar'')) then
    select count(*) into n from public.almox_chegadas c where c.conferencia_em is not null and c.conferido_em is null
       and jsonb_array_length(public.almox_nf_candidatas(c.pedido_id)) > 0;
    if n > 0 then cart := cart || jsonb_build_object(''k'',''nfvinc'',''tit'',''NF para vincular'',''n'',n,''sub'',''a nota do material conferido já chegou'',''href'',''pages/estoque/recebimento.html?aba=nf'',''ic'',''entrada'',''cor'',''laranja'',''urg'',true); end if;
  end if;
  if (select public.pode(''conciliacao'', ''alterar'')) then');
    if n = d then raise exception 'minha_mesa: trecho não encontrado'; end if;
    execute n;
  end if;
end $$;

grant execute on function public.almox_nf_candidatas(bigint), public.almox_conferir(bigint, jsonb, jsonb, bigint), public.almox_desfazer_conferencia(bigint),
  public.almox_vincular_nf(bigint, bigint), public.almox_vincular_xml(bigint, text), public.almox_vincular_pdf(bigint, text, text, text, text, text, bigint),
  public.cp_fila_nf_pendentes(), public.almox_nf_cobranca(bigint, text, date, text) to authenticated;

-- ---------- 11. Pedido de compra grava "fornecedor não emite NF" (pedido_compra_salvar) ----------
do $$
declare d text; n text;
begin
  d := pg_get_functiondef('public.pedido_compra_salvar(jsonb, jsonb)'::regprocedure);
  if position('sem_nf_declarado' in d) = 0 then
    n := replace(d, '  if p_itens is not null then',
'  -- SQL 232: "fornecedor não emite NF" (só antes da aprovação; o gatilho pc_sem_nf_guarda confere)
  if p_pedido ? ''sem_nf_declarado'' and (select situacao from public.pedidos_compra where id = v_id) in (''rascunho'', ''recusado'', ''em_aprovacao'') then
    update public.pedidos_compra set sem_nf_declarado = coalesce(d.sem_nf_declarado, false), sem_nf_motivo = nullif(trim(d.sem_nf_motivo), '''')
     where id = v_id and (sem_nf_declarado is distinct from coalesce(d.sem_nf_declarado, false) or sem_nf_motivo is distinct from nullif(upper(trim(d.sem_nf_motivo)), ''''));
  end if;
  if p_itens is not null then');
    if n = d then raise exception 'pedido_compra_salvar: trecho não encontrado'; end if;
    execute n;
  end if;
end $$;

-- ---------- 12. NF de vários pedidos e semáforo do financeiro ----------
do $$
declare d text; n text;
begin
  -- NF que cobre mais de um pedido do mesmo fornecedor: pode ser vinculada de novo (aparece marcada "já ligada a outro pedido")
  d := pg_get_functiondef('public.almox_nf_candidatas(bigint)'::regprocedure);
  if position('n.situacao = ''lancada''' in d) = 0 then
    n := replace(d, 'where n.empresa_id = p.empresa_id and n.situacao in (''nova'', ''conferida'') and n.situacao_sefaz = ''autorizada''',
                    'where n.empresa_id = p.empresa_id and n.situacao_sefaz = ''autorizada''
       and (n.situacao in (''nova'', ''conferida'') or (n.situacao = ''lancada'' and n.pedido_compra_id is not null and n.pedido_compra_id <> p.id))');
    if n = d then raise exception 'almox_nf_candidatas: trecho não encontrado'; end if;
    execute n;
  end if;
  d := pg_get_functiondef('public.almox_postar(bigint, bigint, text, jsonb)'::regprocedure);
  if position('n.situacao = ''lancada''' in d) = 0 then
    n := replace(d, 'if n.situacao not in (''nova'', ''conferida'') then',
                    'if n.situacao not in (''nova'', ''conferida'') and not (n.situacao = ''lancada'' and n.pedido_compra_id is not null and n.pedido_compra_id <> p.id
         and exists (select 1 from public.pedidos_compra o where o.id = n.pedido_compra_id and o.fornecedor_id = p.fornecedor_id)) then');
    if n = d then raise exception 'almox_postar: trecho não encontrado'; end if;
    execute n;
  end if;
  -- Fila do financeiro: valor da NF na SEFAZ e em quais outros pedidos ela foi usada (semáforo)
  d := pg_get_functiondef('public.cp_fila_nf_recebidas()'::regprocedure);
  if position('nfe_valor' in d) = 0 then
    n := replace(d, '''conta_bancaria_id'', p.conta_bancaria_id) x',
                    '''conta_bancaria_id'', p.conta_bancaria_id,
      ''nfe_valor'', (select ne.valor_total from public.nfe_entrada ne where ne.chave = r.nf_chave),
      ''nfe_pedidos'', (select string_agg(distinct po.numero, '', '') from public.pedidos_compra_recebimentos ro join public.pedidos_compra po on po.id = ro.pedido_id
                         where ro.nf_chave = r.nf_chave and ro.pedido_id <> r.pedido_id)) x');
    if n = d then raise exception 'cp_fila_nf_recebidas: trecho não encontrado'; end if;
    execute n;
  end if;
end $$;
