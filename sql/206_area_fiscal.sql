-- =====================================================================
-- 206 · Área Fiscal: guias, parcelamentos e documentos da contabilidade num lugar só
--  · Nova área "Fiscal" no menu, só para Paulo e Leila (administradores; nenhum perfil recebe acesso), com:
--      - Guias e vencimentos: toda guia de imposto do contas a pagar (DAS, DARF de PIS/COFINS/IRPJ/CSLL,
--        DARE de ICMS, GNRE, parcelas de parcelamento, cotas trimestrais), com a situação (paga, em aberto,
--        vencida) e o PDF da guia no Drive quando a contabilidade já mandou. A guia continua no contas a
--        pagar normalmente: a tela Fiscal só mostra (não lança nem altera nada).
--      - Guias que a contabilidade mandou e que NÃO estão no contas a pagar (para ninguém esquecer de lançar).
--      - Parcelamentos: cadastro de cada parcelamento (órgão, nº do termo, nº de parcelas, valor, contrato no
--        Drive) e, pelo contas a pagar, quantas parcelas já foram pagas, quantas faltam e o saldo.
--      - Documentos da contabilidade: tudo que chegou do Onvio e dos e-mails, com link para o Drive.
--      - Impostos do mês (a tela Impostos, que sai do Financeiro e vai para a área Fiscal).
--  · Tabela nova: fiscal_parcelamentos. Funções novas de leitura: fiscal_guias, fiscal_guias_sem_titulo,
--    fiscal_parcelamentos_resumo. O módulo "impostos" muda de grupo (financeiro → fiscal); a lista de
--    documentos da contabilidade passa a ser vista também por quem tem a área Fiscal.
--  · Nada existente é apagado nem alterado no contas a pagar. Para desfazer: tirar a área do menu.
-- =====================================================================

insert into public.modulos (id, grupo, nome, ordem) values ('fiscal', 'fiscal', 'Fiscal (guias, parcelamentos e documentos)', 67)
on conflict (id) do nothing;
update public.modulos set grupo = 'fiscal' where id = 'impostos' and grupo is distinct from 'fiscal';

-- ---------- Parcelamentos ----------
create table if not exists public.fiscal_parcelamentos (
  id              bigint generated always as identity primary key,
  empresa_id      integer not null references public.empresas(id),
  orgao           text not null,                    -- Receita Federal, PGFN, SEFAZ-SP, PGE-SP, Prefeitura
  tributo         text not null,                    -- Simples Nacional, ICMS, IRPJ/CSLL...
  numero          text,                             -- nº do termo / processo / pedido
  descricao       text,
  data_adesao     date,
  parcelas        integer,                          -- quantidade total de parcelas (sem a entrada)
  valor_entrada   numeric(14,2),
  valor_parcela   numeric(14,2),
  valor_total     numeric(14,2),                    -- valor consolidado da dívida na adesão
  identificador   text,                             -- texto que aparece na descrição dos títulos do contas a pagar (variações com |)
  situacao        text not null default 'ativo' check (situacao in ('ativo', 'quitado', 'rescindido')),
  link_contrato   text,                             -- termo / contrato / comprovante de adesão no Drive
  observacoes     text,
  criado_em timestamptz not null default now(), criado_por uuid references public.usuarios(id),
  atualizado_em timestamptz not null default now(), atualizado_por uuid references public.usuarios(id)
);
comment on table public.fiscal_parcelamentos is 'Fiscal: parcelamentos de impostos (cada um liga às parcelas do contas a pagar pelo identificador)';
create or replace trigger carimbo before insert or update on public.fiscal_parcelamentos for each row execute function public.carimbo_cadastro();

alter table public.fiscal_parcelamentos enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fiscal_parcelamentos' and policyname = 'ver fiscal_parcelamentos') then
    create policy "ver fiscal_parcelamentos" on public.fiscal_parcelamentos for select to authenticated using ((select public.pode('fiscal')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fiscal_parcelamentos' and policyname = 'incluir fiscal_parcelamentos') then
    create policy "incluir fiscal_parcelamentos" on public.fiscal_parcelamentos for insert to authenticated with check ((select public.pode('fiscal', 'editar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fiscal_parcelamentos' and policyname = 'alterar fiscal_parcelamentos') then
    create policy "alterar fiscal_parcelamentos" on public.fiscal_parcelamentos for update to authenticated
      using ((select public.pode('fiscal', 'editar'))) with check ((select public.pode('fiscal', 'editar')));
  end if;
end $$;
revoke delete on public.fiscal_parcelamentos from anon, authenticated;
grant select, insert, update on public.fiscal_parcelamentos to authenticated;

-- documentos da contabilidade: quem tem a área Fiscal também vê
alter policy "ver documentos contabeis" on public.documentos_contabeis
  using ((select public.pode('impostos')) or (select public.pode('fiscal')));

-- ---------- Categorias de imposto (Impostos sobre vendas, Impostos sobre o lucro, Parcelamento de impostos) ----------
create or replace function public.fiscal_categorias()
returns table (id bigint, nome text, parcelamento boolean)
language sql stable security definer set search_path = public as $$
  with recursive c as (
    select f.id, f.nome, f.nome = 'Parcelamento de impostos' parc from public.categorias_financeiras f
     where f.nome in ('Impostos sobre vendas', 'Impostos sobre o lucro', 'Parcelamento de impostos')
    union
    select f.id, f.nome, c.parc from public.categorias_financeiras f join c on f.pai_id = c.id
  )
  select c.id, c.nome, bool_or(c.parc) from c group by 1, 2
$$;
revoke execute on function public.fiscal_categorias() from public, anon, authenticated;

-- ---------- Guias (títulos de imposto do contas a pagar) ----------
create or replace function public.fiscal_guias(p_desde date default (date_trunc('year', current_date))::date,
                                               p_ate date default (current_date + interval '1 year')::date)
returns table (titulo_id bigint, empresa_id integer, vencimento date, tributo text, tipo text, parcela text,
               competencia date, descricao text, valor numeric, valor_pago numeric, situacao text, data_pagamento date,
               categoria text, categoria_ok boolean, parcelamento_id bigint, parcelamento text, documentos jsonb)
language sql stable security definer set search_path = public as $$
  with cat as (select * from public.fiscal_categorias()),
  p as (select * from public.fiscal_parcelamentos where identificador is not null and identificador <> ''),
  t as (
    select t.*, cf.nome cat_real, c.nome cat_nome, coalesce(c.parcelamento, false) cat_parc,
           (select p.id from p where p.empresa_id = t.empresa_id and t.descricao ~* p.identificador order by p.id limit 1) parc_id
      from public.titulos_pagar t
      left join public.categorias_financeiras cf on cf.id = t.categoria_financeira_id
      left join cat c on c.id = t.categoria_financeira_id
     where (select public.pode('fiscal'))
       and t.data_vencimento between p_desde and p_ate
       and t.situacao <> 'cancelado'
       and (c.id is not null or exists (select 1 from p where p.empresa_id = t.empresa_id and t.descricao ~* p.identificador))
  ),
  x as (
    select t.*, pp.tributo parc_tributo, pp.orgao parc_orgao, pp.numero parc_numero,
           case when t.parc_id is not null or t.cat_parc or t.descricao ~* '(parcelamento|termo de aceite|pgfn|sispar)' then 'Parcelamento'
                when t.cat_nome in ('IRPJ', 'CSLL') and t.descricao ~* '(parcela|quota|cota|[123]\s*[/-]\s*3)' then 'Cota trimestral'
                else 'Guia do mês' end tp
      from t left join public.fiscal_parcelamentos pp on pp.id = t.parc_id
  )
  select x.id, x.empresa_id, x.data_vencimento,
         coalesce(case when x.tp = 'Parcelamento' then x.parc_tributo end,
                  case x.cat_nome when 'DAS mensal' then 'DAS' when 'DAS parcelado' then 'Simples Nacional' else x.cat_nome end, 'Sem categoria'),
         x.tp,
         coalesce(substring(x.descricao from '(?i)parcela\s*\((\d+\s*/\s*\d+)\)'),
                  case when x.parcelas > 1 then x.parcela || '/' || x.parcelas end),
         x.data_competencia, x.descricao, x.valor, x.valor_pago,
         case when x.situacao = 'pago' then 'pago'
              when x.data_vencimento < current_date then 'vencido' else 'aberto' end,
         x.data_pagamento, x.cat_real,
         -- parcela de parcelamento lançada em categoria de imposto do mês (ex.: DAS mensal) = categoria a revisar
         case when x.tp = 'Parcelamento' then x.cat_parc else x.cat_nome is not null end,
         x.parc_id,
         case when x.parc_id is not null then concat_ws(' · ', x.parc_tributo, x.parc_orgao, x.parc_numero) end,
         (select jsonb_agg(jsonb_build_object('id', d.id, 'nome', coalesce(d.nome_padrao, d.nome_original), 'drive_id', d.drive_id) order by d.id)
            from public.documentos_contabeis d
           where d.empresa_id = x.empresa_id and d.drive_id is not null
             and d.nome_padrao ~ ('VENC-' || to_char(x.data_vencimento, 'DD-MM'))
             and (coalesce(x.cat_real, '') || ' ' || coalesce(x.descricao, '') || ' ' || x.tp) ~* (case
                   when split_part(d.nome_padrao, '_', 3) ~ 'PARCELAMENTO|PARC' then 'parcel'
                   when split_part(d.nome_padrao, '_', 3) ~ '^DAS' then 'DAS|simples'
                   when split_part(d.nome_padrao, '_', 3) ~ 'COFINS' then 'COFINS'
                   when split_part(d.nome_padrao, '_', 3) ~ 'PIS' then 'PIS'
                   when split_part(d.nome_padrao, '_', 3) ~ 'IRPJ' then 'IRPJ'
                   when split_part(d.nome_padrao, '_', 3) ~ 'CSLL' then 'CSLL'
                   when split_part(d.nome_padrao, '_', 3) ~ 'IRRF' then 'IR'
                   when split_part(d.nome_padrao, '_', 3) ~ 'ICMS|DARE|GNRE' then 'ICMS|GNRE|DARE'
                   else '.' end))
    from x
   order by x.data_vencimento, x.empresa_id, x.id
$$;
revoke execute on function public.fiscal_guias(date, date) from public, anon;
grant execute on function public.fiscal_guias(date, date) to authenticated;

-- ---------- Guias que a contabilidade mandou e que não estão no contas a pagar ----------
-- Lê o vencimento do nome padrão (…_VENC-DD-MM) e procura um título de imposto da mesma empresa
-- com vencimento até 7 dias de diferença e o mesmo tipo de imposto.
create or replace function public.fiscal_guias_sem_titulo()
returns table (documento_id bigint, empresa_id integer, nome text, vencimento date, drive_id text, recebido_em timestamptz)
language sql stable security definer set search_path = public as $$
  with cat as (select * from public.fiscal_categorias()),
  d as (
    select d.*, split_part(d.nome_padrao, '_', 3) tipo_doc,
           make_date(extract(year from d.recebido_em)::int,
                     substring(d.nome_padrao from 'VENC-\d\d-(\d\d)')::int, substring(d.nome_padrao from 'VENC-(\d\d)-\d\d')::int) v0
      from public.documentos_contabeis d
     where (select public.pode('fiscal')) and d.nome_padrao ~ 'VENC-\d\d-\d\d' and d.empresa_id is not null
       and d.recebido_em > now() - interval '120 days'
  ),
  d2 as (select d.*, case when d.v0 < (d.recebido_em::date - 60) then (d.v0 + interval '1 year')::date else d.v0 end venc from d)
  select d2.id, d2.empresa_id, d2.nome_padrao, d2.venc, d2.drive_id, d2.recebido_em
    from d2
   where not exists (
     select 1 from public.titulos_pagar t left join public.categorias_financeiras cf on cf.id = t.categoria_financeira_id
      where t.empresa_id = d2.empresa_id and t.situacao <> 'cancelado'
        and t.data_vencimento between d2.venc - 7 and d2.venc + 7
        and (t.categoria_financeira_id in (select id from cat) or t.descricao ~* '(parcel|pgfn|sispar|darf|dare|das|icms|simples)')
        and (coalesce(cf.nome, '') || ' ' || coalesce(t.descricao, '')) ~* (case
              when d2.tipo_doc ~ 'PARCELAMENTO|PARC' then 'parcel|pgfn|sispar'
              when d2.tipo_doc ~ '^DAS' then 'DAS|simples'
              when d2.tipo_doc ~ 'COFINS' then 'COFINS'
              when d2.tipo_doc ~ 'PIS' then 'PIS'
              when d2.tipo_doc ~ 'IRPJ' then 'IRPJ'
              when d2.tipo_doc ~ 'CSLL' then 'CSLL'
              when d2.tipo_doc ~ 'IRRF' then 'IR'
              when d2.tipo_doc ~ 'ICMS|DARE|GNRE' then 'ICMS|GNRE|DARE'
              else '.' end))
   order by d2.venc
$$;
revoke execute on function public.fiscal_guias_sem_titulo() from public, anon;
grant execute on function public.fiscal_guias_sem_titulo() to authenticated;

-- ---------- Resumo de cada parcelamento pelo contas a pagar ----------
create or replace function public.fiscal_parcelamentos_resumo()
returns table (parcelamento_id bigint, titulos integer, pagas integer, em_aberto integer, vencidas integer,
               valor_pago numeric, saldo numeric, ultima_paga date, proxima_venc date, proxima_valor numeric, ultima_venc date,
               ultima_parcela_paga integer)
language sql stable security definer set search_path = public as $$
  select p.id, count(t.id)::int, count(t.id) filter (where t.situacao = 'pago')::int,
         count(t.id) filter (where t.situacao <> 'pago')::int,
         count(t.id) filter (where t.situacao <> 'pago' and t.data_vencimento < current_date)::int,
         coalesce(sum(coalesce(t.valor_pago, t.valor)) filter (where t.situacao = 'pago'), 0),
         coalesce(sum(coalesce(t.saldo, t.valor)) filter (where t.situacao <> 'pago'), 0),
         max(t.data_vencimento) filter (where t.situacao = 'pago'),
         min(t.data_vencimento) filter (where t.situacao <> 'pago'),
         (array_agg(coalesce(t.saldo, t.valor) order by t.data_vencimento) filter (where t.situacao <> 'pago'))[1],
         max(t.data_vencimento),
         max(substring(t.descricao from '(?i)parcela\s*\((\d+)\s*/')::int) filter (where t.situacao = 'pago')
    from public.fiscal_parcelamentos p
    left join public.titulos_pagar t on t.empresa_id = p.empresa_id and t.situacao <> 'cancelado'
          and p.identificador is not null and p.identificador <> '' and t.descricao ~* p.identificador
   where (select public.pode('fiscal'))
   group by p.id
$$;
revoke execute on function public.fiscal_parcelamentos_resumo() from public, anon;
grant execute on function public.fiscal_parcelamentos_resumo() to authenticated;

select public.ligar_auditoria('fiscal_parcelamentos');
select public.ligar_tempo_real('fiscal_parcelamentos');

-- Resultado esperado:
--   select count(*) from public.modulos where id = 'fiscal';                       -> 1
--   select grupo from public.modulos where id = 'impostos';                         -> fiscal
--   select count(*) from public.fiscal_parcelamentos;                               -> 0 (os parcelamentos são cadastrados depois, fora do repositório)
--   (como administrador) select count(*) from public.fiscal_guias('2026-01-01', '2027-12-31'); -> guias de imposto do contas a pagar
