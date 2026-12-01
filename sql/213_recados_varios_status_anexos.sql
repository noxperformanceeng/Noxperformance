-- =====================================================================
-- 213 · Recados: vários destinatários, "em andamento" e anexos
--  · Mandar o mesmo recado para várias pessoas de uma vez (ou para todos). Cada pessoa recebe o seu e marca o seu;
--    quem mandou vê, numa linha só, a situação de cada um.
--  · Situação do recado: não viu → visto → em andamento → feito. O "em andamento" é a pessoa quem marca
--    (botão "Comecei"); visto continua automático ao abrir a tela.
--  · Anexos (imagem, print, PDF, planilha): quem manda pode anexar ao recado e quem recebe pode anexar na resposta.
--    Ficam numa pasta privada; só quem mandou e quem recebeu o recado veem. Até 15 MB por arquivo.
--  · Nada existente muda: os recados antigos continuam iguais (sem grupo e sem anexo).
--  · Para desfazer: as telas voltam ao que eram; colunas e tabela novas ficam sem uso.
-- =====================================================================

alter table public.recados add column if not exists grupo uuid;          -- mesmo recado mandado para várias pessoas
alter table public.recados add column if not exists iniciado_em timestamptz;   -- "em andamento"
create index if not exists recados_grupo_idx on public.recados (grupo) where grupo is not null;
grant update (iniciado_em) on public.recados to authenticated;

-- Anexos dos recados
create table if not exists public.recados_anexos (
  id          bigint generated always as identity primary key,
  recado_id   bigint not null references public.recados(id),
  caminho     text not null,                         -- no armazenamento 'recados': <usuário>/<código>/<arquivo>
  nome        text not null,
  tipo        text,
  tamanho     bigint,
  enviado_por uuid not null default auth.uid() references auth.users(id),
  criado_em   timestamptz not null default now()
);
create index if not exists recados_anexos_rec_idx on public.recados_anexos (recado_id);
alter table public.recados_anexos enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recados_anexos' and policyname = 'ver anexos dos meus recados') then
    create policy "ver anexos dos meus recados" on public.recados_anexos for select to authenticated
      using ((select public.sessao_liberada()) and exists (select 1 from public.recados r where r.id = recado_id
               and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'recados_anexos' and policyname = 'anexar nos meus recados') then
    create policy "anexar nos meus recados" on public.recados_anexos for insert to authenticated
      with check (enviado_por = (select auth.uid()) and (select public.sessao_liberada())
                  and split_part(caminho, '/', 1) = (select auth.uid())::text
                  and exists (select 1 from public.recados r where r.id = recado_id
                                and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid()))));
  end if;
end $$;
revoke all on public.recados_anexos from anon;
revoke update, delete on public.recados_anexos from authenticated;
grant select, insert on public.recados_anexos to authenticated;

-- Pasta privada dos arquivos (15 MB; imagens, PDF, planilhas e documentos)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recados', 'recados', false, 15728640,
        array['image/png','image/jpeg','image/webp','image/gif','image/heic','application/pdf','text/csv',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-excel',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/msword'])
on conflict (id) do nothing;
do $$ begin
  -- grava só na própria pasta (<seu usuário>/...)
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'recados gravar') then
    create policy "recados gravar" on storage.objects for insert to authenticated
      with check (bucket_id = 'recados' and (storage.foldername(name))[1] = (select auth.uid())::text and (select public.sessao_liberada()));
  end if;
  -- lê o arquivo se ele está ligado a um recado que a pessoa mandou ou recebeu
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'recados ler') then
    create policy "recados ler" on storage.objects for select to authenticated
      using (bucket_id = 'recados' and (select public.sessao_liberada()) and (
               (storage.foldername(name))[1] = (select auth.uid())::text
               or exists (select 1 from public.recados_anexos a join public.recados r on r.id = a.recado_id
                           where a.caminho = name and (r.de_id = (select auth.uid()) or r.para_id = (select auth.uid())))));
  end if;
end $$;

select public.ligar_auditoria('recados_anexos');
select public.ligar_tempo_real('recados_anexos');
