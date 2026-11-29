-- =====================================================================
-- 194 · Carros: lista cadastrada + "Serve nos carros" no cadastro de produto
--  · Nova lista de carros (marca, modelo/versão, anos), cadastrada uma vez só (tela Carros).
--  · No cadastro do produto aparece a parte "Serve nos carros": escolhem-se os carros da lista em que a peça serve
--    (uma peça pode servir em vários carros e um carro tem várias peças).
--  · A lista de produtos ganha o filtro "Carro" (ex.: tudo que serve no Fastback).
--  · Quem pode: as mesmas permissões do cadastro de produtos (ver / criar / editar). Carro não se apaga: inativa.
--  · Já entram o carro FIAT FASTBACK 1.3 e dois vínculos certos: o defletor DF-065 e a guarnição 4000750.
--  · Não muda nada do que já existe: só acrescenta duas tabelas.
-- =====================================================================

-- ---------- Lista de carros ----------
create table if not exists public.veiculos (
  id             bigserial primary key,
  marca          text not null,
  modelo         text not null,
  anos           text,
  observacoes    text,
  situacao       text not null default 'ativo' check (situacao in ('ativo','inativo')),
  revisado_em    timestamptz,
  revisado_por   uuid references public.usuarios(id),
  criado_em      timestamptz not null default now(),
  criado_por     uuid default auth.uid() references public.usuarios(id),
  atualizado_em  timestamptz not null default now(),
  atualizado_por uuid references public.usuarios(id)
);
create unique index if not exists veiculos_marca_modelo_uk on public.veiculos (upper(marca), upper(modelo));
create or replace trigger carimbo before insert or update on public.veiculos for each row execute function public.carimbo_cadastro();

alter table public.veiculos enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'veiculos' and policyname = 'ver veiculos') then
    create policy "ver veiculos" on public.veiculos for select to authenticated
      using ((select public.pode('produtos')) or (select public.pode('compras')) or (select public.pode('pedidos')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'veiculos' and policyname = 'incluir veiculos') then
    create policy "incluir veiculos" on public.veiculos for insert to authenticated with check ((select public.pode('produtos', 'criar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'veiculos' and policyname = 'alterar veiculos') then
    create policy "alterar veiculos" on public.veiculos for update to authenticated
      using ((select public.pode('produtos', 'alterar'))) with check ((select public.pode('produtos', 'alterar')));
  end if;
end $$;
grant select, insert, update on public.veiculos to authenticated;
grant usage, select on sequence public.veiculos_id_seq to authenticated;

-- ---------- Em que carros cada produto serve ----------
create table if not exists public.produto_veiculos (
  id          bigserial primary key,
  produto_id  bigint not null references public.produtos(id) on delete cascade,
  veiculo_id  bigint not null references public.veiculos(id),
  observacao  text,
  criado_em   timestamptz not null default now(),
  criado_por  uuid default auth.uid() references public.usuarios(id),
  unique (produto_id, veiculo_id)
);
create index if not exists produto_veiculos_veiculo_idx on public.produto_veiculos (veiculo_id);

alter table public.produto_veiculos enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'produto_veiculos' and policyname = 'ver produto_veiculos') then
    create policy "ver produto_veiculos" on public.produto_veiculos for select to authenticated
      using ((select public.pode('produtos')) or (select public.pode('compras')) or (select public.pode('pedidos')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'produto_veiculos' and policyname = 'incluir produto_veiculos') then
    create policy "incluir produto_veiculos" on public.produto_veiculos for insert to authenticated with check ((select public.pode('produtos', 'editar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'produto_veiculos' and policyname = 'alterar produto_veiculos') then
    create policy "alterar produto_veiculos" on public.produto_veiculos for update to authenticated
      using ((select public.pode('produtos', 'editar'))) with check ((select public.pode('produtos', 'editar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'produto_veiculos' and policyname = 'excluir produto_veiculos') then
    create policy "excluir produto_veiculos" on public.produto_veiculos for delete to authenticated using ((select public.pode('produtos', 'editar')));
  end if;
end $$;
grant select, insert, update, delete on public.produto_veiculos to authenticated;
grant usage, select on sequence public.produto_veiculos_id_seq to authenticated;

-- ---------- Carga inicial: Fastback e as duas peças dele que já existem ----------
insert into public.veiculos (marca, modelo, anos) values ('FIAT', 'FASTBACK 1.3', null) on conflict do nothing;
insert into public.produto_veiculos (produto_id, veiculo_id)
select p.id, v.id from public.produtos p, public.veiculos v
 where upper(p.codigo) in ('DF-065', '4000750') and upper(v.marca) = 'FIAT' and upper(v.modelo) = 'FASTBACK 1.3'
on conflict do nothing;

select public.ligar_auditoria('veiculos');
select public.ligar_auditoria('produto_veiculos');
select public.ligar_tempo_real('veiculos');
select public.ligar_tempo_real('produto_veiculos');
