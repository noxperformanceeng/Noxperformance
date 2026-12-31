-- =====================================================================
-- 285 · Preço de PINTURA na tabela de preço do fornecedor (pedido do Paulo, 31/12/2026)
--  O que muda, em linguagem de negócio:
--  1. Na tabela de preço de cada fornecedor (tela Compras › Tabelas de preço), cada peça passa a ter,
--     além do preço de corte e dobra, o PREÇO DA PINTURA ELETROSTÁTICA daquela peça. Só a diretoria
--     aprova ou muda, igual ao preço da peça.
--  2. Linha de pintura no pedido de compra (serviço "PINTURA ELETROSTÁTICA" com o código da peça na
--     descrição) fica ligada à peça. O sistema compara com o preço de pintura da tabela: no preço ou
--     abaixo conta como "preço da tabela" (dispensa cotação, como já acontece com as peças); acima,
--     mostra o aviso vermelho "acima da tabela".
--  3. Carga: os 84 preços de pintura do pedido de venda SBM 5478 (28/12/2026, revisado) e o último
--     preço pago de pintura das outras peças da tabela da SBM, válidos até 04/06/2027 (mesma validade
--     da tabela da SBM), aprovados pelo Paulo.
--  Nada existente é apagado. Para desfazer: zerar as colunas pintura_* em produto_fornecedores e
--  voltar a função pc_na_tabela ao texto do SQL 239.
-- =====================================================================

-- ---------- 1. Colunas do preço de pintura no vínculo peça × fornecedor ----------
alter table public.produto_fornecedores add column if not exists pintura_tabela numeric(14,4);
alter table public.produto_fornecedores add column if not exists pintura_valida_ate date;
alter table public.produto_fornecedores add column if not exists pintura_aprovada_em timestamptz;
alter table public.produto_fornecedores add column if not exists pintura_aprovada_por uuid;
alter table public.produto_fornecedores add column if not exists pintura_origem text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'prodforn_pintura_chk') then
    alter table public.produto_fornecedores add constraint prodforn_pintura_chk check (pintura_tabela is null or pintura_tabela >= 0);
  end if;
end $$;
comment on column public.produto_fornecedores.pintura_tabela is 'Preço da pintura eletrostática desta peça neste fornecedor, aprovado pela diretoria (SQL 285).';

-- ---------- 2. Trava: só a diretoria mexe no preço de tabela (peça e pintura) ----------
create or replace function public.pf_tabela_guarda()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.eh_admin() then return coalesce(new, old); end if;   -- carga/rotina do sistema ou diretoria
  if tg_op = 'DELETE' then
    if old.preco_tabela is not null or old.pintura_tabela is not null then raise exception 'Este item está na tabela de preço aprovada: só a diretoria pode tirá-lo'; end if;
    return old;
  end if;
  if (tg_op = 'INSERT' and (new.preco_tabela, new.tabela_valida_ate, new.tabela_aprovada_em, new.tabela_aprovada_por,
                            new.pintura_tabela, new.pintura_valida_ate, new.pintura_aprovada_em, new.pintura_aprovada_por)
                           is distinct from (null::numeric, null::date, null::timestamptz, null::uuid, null::numeric, null::date, null::timestamptz, null::uuid))
     or (tg_op = 'UPDATE' and (new.preco_tabela, new.tabela_valida_ate, new.tabela_aprovada_em, new.tabela_aprovada_por,
                               new.pintura_tabela, new.pintura_valida_ate, new.pintura_aprovada_em, new.pintura_aprovada_por)
                              is distinct from (old.preco_tabela, old.tabela_valida_ate, old.tabela_aprovada_em, old.tabela_aprovada_por,
                               old.pintura_tabela, old.pintura_valida_ate, old.pintura_aprovada_em, old.pintura_aprovada_por)) then
    raise exception 'Preço de tabela só a diretoria aprova. Use "Propor preço" na tela Tabelas de preço';
  end if;
  return new;
end $$;
revoke execute on function public.pf_tabela_guarda() from public, anon, authenticated;

-- ---------- 3. Linha de serviço ligada à peça (qual peça recebe a pintura) ----------
alter table public.pedidos_compra_itens add column if not exists peca_id bigint references public.produtos(id);
create index if not exists pedidos_compra_itens_peca on public.pedidos_compra_itens (peca_id) where peca_id is not null;
comment on column public.pedidos_compra_itens.peca_id is 'Linha de serviço (ex.: pintura): a peça que recebe o serviço, achada pelo código na descrição (SQL 285).';

create or replace function public.pci_peca_do_servico()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_cod text;
begin
  if new.servico_id is null then new.peca_id := null; return new; end if;
  if tg_op = 'UPDATE' and new.peca_id is not null and new.descricao is not distinct from old.descricao then return new; end if;
  v_cod := substring(upper(coalesce(new.descricao, '')) from '(?:^|[^0-9A-Z-])((?:DF-[0-9]{3})|[0-9]{7})(?![0-9])');
  new.peca_id := case when v_cod is null then null else (select id from public.produtos where upper(codigo) = v_cod order by id limit 1) end;
  return new;
end $$;
revoke execute on function public.pci_peca_do_servico() from public, anon, authenticated;
create or replace trigger pci_peca_do_servico before insert or update of descricao, servico_id, peca_id on public.pedidos_compra_itens
  for each row execute function public.pci_peca_do_servico();

-- liga as linhas de serviço que já existem
update public.pedidos_compra_itens i set peca_id = p.id
  from public.produtos p
 where i.servico_id is not null and i.peca_id is null
   and upper(p.codigo) = substring(upper(coalesce(i.descricao, '')) from '(?:^|[^0-9A-Z-])((?:DF-[0-9]{3})|[0-9]{7})(?![0-9])');

-- ---------- 4. Preço de pintura vigente e "pedido no preço da tabela" ----------
create or replace function public.pf_pintura_vigente(p_peca bigint, p_fornecedor bigint)
returns numeric language sql stable security definer set search_path = public as $$
  select pintura_tabela from public.produto_fornecedores
   where produto_id = p_peca and fornecedor_id = p_fornecedor and pintura_tabela is not null
     and pintura_aprovada_em is not null and pintura_valida_ate >= current_date
$$;
revoke execute on function public.pf_pintura_vigente(bigint, bigint) from public, anon, authenticated;

create or replace function public.pc_na_tabela(p_id bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.pedidos_compra_itens where pedido_id = p_id)
     and not exists (select 1 from public.pedidos_compra_itens i join public.pedidos_compra p on p.id = i.pedido_id
                      left join public.servicos s on s.id = i.servico_id
                      where i.pedido_id = p_id
                        and not (
                          -- peça: preço da tabela da peça
                          (i.produto_id is not null and i.servico_id is null
                             and public.pf_tabela_vigente(i.produto_id, p.fornecedor_id) is not null
                             and i.valor_unitario <= public.pf_tabela_vigente(i.produto_id, p.fornecedor_id) + 0.005)
                          -- pintura de uma peça: preço de pintura da tabela (SQL 285)
                          or (i.servico_id is not null and i.peca_id is not null and upper(coalesce(s.nome, '')) like '%PINTURA%'
                             and public.pf_pintura_vigente(i.peca_id, p.fornecedor_id) is not null
                             and i.valor_unitario <= public.pf_pintura_vigente(i.peca_id, p.fornecedor_id) + 0.005)))
$$;
revoke execute on function public.pc_na_tabela(bigint) from public, anon, authenticated;

-- ---------- 5. Diretoria grava o preço de pintura ----------
-- p_itens: [{produto_id (a peça), fornecedor_id, preco (null = tirar), valido_ate, origem}]
create or replace function public.tabela_pintura_definir(p_itens jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare x jsonb; n int := 0; v_preco numeric; v_val date;
begin
  if not public.eh_admin() then raise exception 'Só a diretoria aprova a tabela de preço'; end if;
  for x in select * from jsonb_array_elements(coalesce(p_itens, '[]')) loop
    v_preco := nullif(x->>'preco', '')::numeric;
    if v_preco is not null and v_preco < 0 then raise exception 'Preço inválido'; end if;
    v_val := coalesce(nullif(x->>'valido_ate', '')::date, (current_date + interval '6 months')::date);
    if v_preco is not null and v_val < current_date then raise exception 'A validade não pode ser no passado'; end if;
    insert into public.produto_fornecedores (produto_id, fornecedor_id, pintura_tabela, pintura_valida_ate, pintura_aprovada_em, pintura_aprovada_por, pintura_origem)
    values ((x->>'produto_id')::bigint, (x->>'fornecedor_id')::bigint, v_preco, case when v_preco is not null then v_val end,
            case when v_preco is not null then now() end, case when v_preco is not null then auth.uid() end, nullif(trim(x->>'origem'), ''))
    on conflict (produto_id, fornecedor_id) do update set
      pintura_tabela = excluded.pintura_tabela, pintura_valida_ate = excluded.pintura_valida_ate,
      pintura_aprovada_em = excluded.pintura_aprovada_em, pintura_aprovada_por = excluded.pintura_aprovada_por,
      pintura_origem = coalesce(excluded.pintura_origem, public.produto_fornecedores.pintura_origem);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.tabela_pintura_definir(jsonb) from public, anon;

-- ---------- 6. Carga: pintura da SBM (fornecedor 26 · SBM LASER CORTE E DOBRA) ----------
-- 6a. Pedido de venda SBM 5478 revisado (28/12/2026)
with v(c, u) as (values ('2000001',6.67),('2000002',8.64),('2000003',9.61),('2000004',5.66),('2000006',4.76),('2000007',5.52),('2000011',1.50),('2000012',4.12),
  ('2000014',6.85),('2000018',8.06),('2000019',7.51),('2000021',6.95),('2000022',10.39),('2000046',1.00),('2000047',1.00),('2000048',1.00),('2000059',1.00),
  ('2000066',1.00),('2000067',1.00),('2000073',11.51),('2000074',6.10),('2000079',4.61),('2000092',1.00),('2000095',10.51),('2000096',1.00),('2000098',5.40),
  ('2000099',9.26),('2000100',8.27),('2000116',2.26),('2000146',8.42),('2000147',2.77),('2000148',1.00),('2000150',1.00),('2000152',2.39),('2000164',1.00),
  ('2000165',1.00),('2000166',9.35),('2000167',2.68),('2000173',1.00),('2000201',6.93),('2000202',2.14),('2000203',1.00),('2000210',3.51),('2000211',11.14),
  ('2000228',12.33),('2000233',1.00),('2000252',1.00),('2000262',6.65),('2000263',4.60),('2000264',1.00),('2000265',9.41),('2000270',3.34),('2000271',9.16),
  ('2000289',6.85),('2000301',11.92),('2000315',1.00),('2000316',1.00),('2000322',10.00),('2000325',13.89),('2000326',3.54),('2000327',3.51),('2000328',4.03),
  ('2000333',6.76),('2000334',4.05),('2000335',10.43),('2000349',9.56),('2000350',4.14),('2000351',8.46),('2000352',1.75),('2000355',7.60),('2000356',3.12),
  ('2000357',1.00),('2000367',5.95),('2000387',2.84),('2000388',9.98),('2000392',1.00),('2000403',4.88),('2000404',8.34),('2000405',1.00),('2000406',16.40),
  ('2000415',8.32),('2000416',5.76),('2000417',10.29),('2000430',10.81))
update public.produto_fornecedores pf
   set pintura_tabela = v.u, pintura_valida_ate = '2027-06-04', pintura_aprovada_em = now(),
       pintura_aprovada_por = 'f4b027eb-fd32-4007-900d-701c92a3ecd1', pintura_origem = 'SBM 5478 (28/12/2026)'
  from v join public.produtos p on p.codigo = v.c
 where pf.produto_id = p.id and pf.fornecedor_id = 26 and pf.pintura_tabela is null;

-- 6b. Outras peças da tabela da SBM: último preço de pintura pago (pedido não cancelado)
with ult as (
  select distinct on (i.peca_id) i.peca_id, i.valor_unitario, pc.numero, pc.data_pedido
    from public.pedidos_compra_itens i join public.pedidos_compra pc on pc.id = i.pedido_id
    join public.servicos s on s.id = i.servico_id
   where i.peca_id is not null and upper(s.nome) like '%PINTURA%' and pc.fornecedor_id in (26, 61)
     and pc.situacao <> 'cancelado' and i.valor_unitario > 0
   order by i.peca_id, pc.data_pedido desc, pc.id desc)
update public.produto_fornecedores pf
   set pintura_tabela = ult.valor_unitario, pintura_valida_ate = '2027-06-04', pintura_aprovada_em = now(),
       pintura_aprovada_por = 'f4b027eb-fd32-4007-900d-701c92a3ecd1',
       pintura_origem = 'último pago · ' || ult.numero || ' (' || to_char(ult.data_pedido, 'DD/MM/YYYY') || ')'
  from ult
 where pf.produto_id = ult.peca_id and pf.fornecedor_id = 26 and pf.preco_tabela is not null and pf.pintura_tabela is null;
