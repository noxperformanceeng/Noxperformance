-- =====================================================================
-- 217 · Guias e orientações de uso do ERP
--  · Tela nova "Guias e orientações de uso": os guias e manuais do sistema ficam guardados no próprio
--    ERP, separados por setor (Geral, Compras, Vendas, Financeiro, RH…).
--  · Cada guia diz quem pode ver: todos, ou só alguns perfis (ex.: guias do Financeiro só para o
--    Financeiro; do RH só para o RH). O Paulo e a Leila (administradores) veem e editam todos.
--  · Guia pode pedir "Li e estou ciente": o sistema registra quem leu e quando (substitui a assinatura
--    em papel) e o administrador vê quem ainda falta.
--  · Anexos nos guias (PDF, vídeo tutorial, planilha), numa pasta privada "guias".
--  · Nada existente muda. O conteúdo dos guias fica só no banco (não vai para o GitHub).
-- =====================================================================

create table if not exists public.guias (
  id             bigint generated always as identity primary key,
  titulo         text not null check (length(btrim(titulo)) between 3 and 200),
  setor          text not null default 'geral',      -- área do menu (slug) ou 'geral'
  descricao      text check (descricao is null or length(descricao) <= 500),
  conteudo       text not null default '',            -- texto do guia (markdown)
  perfis         text[],                              -- quem vê; vazio = todos (administrador sempre vê)
  exige_ciencia  boolean not null default false,      -- pede "Li e estou ciente"
  ativo          boolean not null default true,
  ordem          integer not null default 0,
  origem         text,                                -- link do documento original, se houver
  criado_por     uuid default auth.uid() references auth.users(id),
  criado_em      timestamptz not null default now(),
  atualizado_por uuid references auth.users(id),
  atualizado_em  timestamptz not null default now()
);
create index if not exists guias_setor_idx on public.guias (setor, ordem);

create table if not exists public.guias_leituras (
  guia_id    bigint not null references public.guias(id) on delete cascade,
  usuario_id uuid not null default auth.uid() references auth.users(id),
  lido_em    timestamptz not null default now(),
  primary key (guia_id, usuario_id)
);

create table if not exists public.guias_anexos (
  id          bigint generated always as identity primary key,
  guia_id     bigint not null references public.guias(id) on delete cascade,
  caminho     text not null,                          -- no armazenamento 'guias': <usuário>/<código>/<arquivo>
  nome        text not null,
  tipo        text,
  tamanho     bigint,
  enviado_por uuid not null default auth.uid() references auth.users(id),
  criado_em   timestamptz not null default now()
);
create index if not exists guias_anexos_guia_idx on public.guias_anexos (guia_id);

-- Quem pode ver um guia (usada nas regras abaixo)
create or replace function public.guia_visivel(p_ativo boolean, p_perfis text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.sou_usuario_ativo() and (public.eh_admin()
         or (p_ativo and (p_perfis is null or cardinality(p_perfis) = 0 or public.meu_perfil() = any(p_perfis))))
$$;
revoke execute on function public.guia_visivel(boolean, text[]) from public, anon;
grant execute on function public.guia_visivel(boolean, text[]) to authenticated;

create or replace function public.guias_carimbo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.atualizado_em := now();
  new.atualizado_por := auth.uid();
  return new;
end $$;
revoke execute on function public.guias_carimbo() from public, anon, authenticated;
create or replace trigger guias_carimbo before update on public.guias
  for each row execute function public.guias_carimbo();

alter table public.guias enable row level security;
alter table public.guias_leituras enable row level security;
alter table public.guias_anexos enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'guias' and policyname = 'ver guias') then
    create policy "ver guias" on public.guias for select to authenticated
      using ((select public.guia_visivel(ativo, perfis)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'guias' and policyname = 'administrador cria guia') then
    create policy "administrador cria guia" on public.guias for insert to authenticated
      with check ((select public.eh_admin()));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'guias' and policyname = 'administrador altera guia') then
    create policy "administrador altera guia" on public.guias for update to authenticated
      using ((select public.eh_admin())) with check ((select public.eh_admin()));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'guias' and policyname = 'administrador apaga guia') then
    create policy "administrador apaga guia" on public.guias for delete to authenticated
      using ((select public.eh_admin()));
  end if;

  -- leituras: cada um vê e registra a própria; o administrador vê todas
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'guias_leituras' and policyname = 'ver leituras') then
    create policy "ver leituras" on public.guias_leituras for select to authenticated
      using ((select public.sou_usuario_ativo()) and (usuario_id = (select auth.uid()) or (select public.eh_admin())));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'guias_leituras' and policyname = 'registrar leitura') then
    create policy "registrar leitura" on public.guias_leituras for insert to authenticated
      with check ((select public.sou_usuario_ativo()) and usuario_id = (select auth.uid())
                  and exists (select 1 from public.guias g where g.id = guia_id));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'guias_anexos' and policyname = 'ver anexos dos guias') then
    create policy "ver anexos dos guias" on public.guias_anexos for select to authenticated
      using (exists (select 1 from public.guias g where g.id = guia_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'guias_anexos' and policyname = 'administrador anexa no guia') then
    create policy "administrador anexa no guia" on public.guias_anexos for insert to authenticated
      with check ((select public.eh_admin()) and enviado_por = (select auth.uid()) and split_part(caminho, '/', 1) = (select auth.uid())::text);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'guias_anexos' and policyname = 'administrador tira anexo do guia') then
    create policy "administrador tira anexo do guia" on public.guias_anexos for delete to authenticated
      using ((select public.eh_admin()));
  end if;
end $$;
revoke all on public.guias, public.guias_leituras, public.guias_anexos from anon;
grant select, insert, update, delete on public.guias to authenticated;
grant select, insert on public.guias_leituras to authenticated;
grant select, insert, delete on public.guias_anexos to authenticated;

-- Pasta privada dos anexos (até 100 MB: cabe vídeo tutorial curto)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('guias', 'guias', false, 104857600,
        array['image/png','image/jpeg','image/webp','image/gif','application/pdf','text/csv',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-excel',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/msword',
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
              'video/mp4','video/quicktime','video/webm'])
on conflict (id) do nothing;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'guias gravar') then
    create policy "guias gravar" on storage.objects for insert to authenticated
      with check (bucket_id = 'guias' and (storage.foldername(name))[1] = (select auth.uid())::text and (select public.eh_admin()));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'guias ler') then
    create policy "guias ler" on storage.objects for select to authenticated
      using (bucket_id = 'guias' and (select public.sou_usuario_ativo()) and (
               (select public.eh_admin())
               or exists (select 1 from public.guias_anexos a join public.guias g on g.id = a.guia_id where a.caminho = name)));
  end if;
end $$;

select public.ligar_auditoria('guias');
select public.ligar_auditoria('guias_leituras');
select public.ligar_auditoria('guias_anexos');
select public.ligar_tempo_real('guias');
select public.ligar_tempo_real('guias_leituras');
select public.ligar_tempo_real('guias_anexos');
