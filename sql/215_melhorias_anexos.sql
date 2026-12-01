-- =====================================================================
-- 215 · Melhorias e ajuste ERP: anexos (prints, PDF, planilhas, vídeos curtos)
--  · Quem pede a melhoria pode anexar arquivos ao pedido (na hora de pedir ou depois);
--    o administrador também pode anexar (ex.: print da tela pronta junto com a resposta).
--  · Quem enxerga o pedido enxerga os anexos; anexos de itens internos só o administrador vê.
--  · Arquivos numa pasta privada "melhorias" (até 25 MB cada). Quem anexou pode tirar o anexo
--    enquanto o pedido ainda é "nova"; o administrador tira a qualquer momento.
--  · Nada existente muda.
-- =====================================================================

create table if not exists public.melhorias_anexos (
  id          bigint generated always as identity primary key,
  melhoria_id bigint not null references public.melhorias(id) on delete cascade,
  caminho     text not null,                         -- no armazenamento 'melhorias': <usuário>/<código>/<arquivo>
  nome        text not null,
  tipo        text,
  tamanho     bigint,
  enviado_por uuid not null default auth.uid() references auth.users(id),
  criado_em   timestamptz not null default now()
);
create index if not exists melhorias_anexos_mel_idx on public.melhorias_anexos (melhoria_id);
alter table public.melhorias_anexos enable row level security;
do $$ begin
  -- vê o anexo quem vê o pedido (a regra da tabela melhorias esconde os internos de quem não é administrador)
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'melhorias_anexos' and policyname = 'ver anexos das melhorias') then
    create policy "ver anexos das melhorias" on public.melhorias_anexos for select to authenticated
      using ((select public.sou_usuario_ativo()) and exists (select 1 from public.melhorias m where m.id = melhoria_id));
  end if;
  -- anexa quem pediu (no próprio pedido) ou o administrador
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'melhorias_anexos' and policyname = 'anexar na melhoria') then
    create policy "anexar na melhoria" on public.melhorias_anexos for insert to authenticated
      with check (enviado_por = (select auth.uid()) and (select public.sou_usuario_ativo())
                  and split_part(caminho, '/', 1) = (select auth.uid())::text
                  and exists (select 1 from public.melhorias m where m.id = melhoria_id
                                and (m.autor_id = (select auth.uid()) or (select public.eh_admin()))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'melhorias_anexos' and policyname = 'tirar anexo da melhoria') then
    create policy "tirar anexo da melhoria" on public.melhorias_anexos for delete to authenticated
      using ((select public.eh_admin()) or (enviado_por = (select auth.uid()) and (select public.sou_usuario_ativo())
             and exists (select 1 from public.melhorias m where m.id = melhoria_id and m.situacao = 'nova')));
  end if;
end $$;
revoke all on public.melhorias_anexos from anon;
revoke update on public.melhorias_anexos from authenticated;
grant select, insert, delete on public.melhorias_anexos to authenticated;

-- Pasta privada dos arquivos (25 MB; imagens, PDF, planilhas, documentos e vídeo curto)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('melhorias', 'melhorias', false, 26214400,
        array['image/png','image/jpeg','image/webp','image/gif','image/heic','application/pdf','text/csv',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-excel',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/msword',
              'video/mp4','video/quicktime','video/webm'])
on conflict (id) do nothing;
do $$ begin
  -- grava só na própria pasta (<seu usuário>/...)
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'melhorias gravar') then
    create policy "melhorias gravar" on storage.objects for insert to authenticated
      with check (bucket_id = 'melhorias' and (storage.foldername(name))[1] = (select auth.uid())::text and (select public.sou_usuario_ativo()));
  end if;
  -- lê o arquivo se ele está ligado a um pedido que a pessoa enxerga
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'melhorias ler') then
    create policy "melhorias ler" on storage.objects for select to authenticated
      using (bucket_id = 'melhorias' and (select public.sou_usuario_ativo()) and (
               (storage.foldername(name))[1] = (select auth.uid())::text
               or exists (select 1 from public.melhorias_anexos a join public.melhorias m on m.id = a.melhoria_id where a.caminho = name)));
  end if;
end $$;

select public.ligar_auditoria('melhorias_anexos');
select public.ligar_tempo_real('melhorias_anexos');
