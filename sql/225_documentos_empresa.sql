-- =====================================================================
-- 225 · Documentos da empresa (legais, técnicos e regulatórios) com aviso de vencimento
--  · Tela nova "Documentos da empresa" (menu RH): pareceres jurídicos, licença ambiental, AVCB/bombeiros,
--    laudos de segurança do trabalho, NR-13, fichas de segurança (FISPQ), alvarás, processos trabalhistas…
--    com o arquivo (PDF/foto), quem emitiu, número, emissão e validade (ou próximo prazo).
--  · Vê só quem tem a tela liberada: administradores e o perfil RH. Excluir é só do administrador.
--  · Aviso automático todo dia às 7h30: quando faltar o número de dias escolhido no documento (padrão 60),
--    o responsável recebe um recado ("vence em dd/mm"); se vencer sem renovar, recebe outro ("VENCEU").
--    Renovou (cadastrou a versão nova pelo botão Renovar) ou inativou → os recados se fecham sozinhos.
--  · A versão antiga fica no histórico ("substituído"), com o arquivo dela.
--  · Documento que a empresa ainda não tem (ou vai precisar) entra como "A providenciar", com prazo opcional:
--    o aviso funciona igual ("Providenciar até dd/mm"); quando chegar, marca como vigente e anexa o arquivo.
--  · Módulo no grupo "config" (não dá acesso à folha). Nada existente muda.
-- =====================================================================

insert into public.modulos (id, grupo, nome, ordem) values ('documentos_empresa', 'config', 'Documentos da empresa', 96)
on conflict (id) do nothing;
insert into public.permissoes (perfil_id, modulo_id, nivel) values ('rh', 'documentos_empresa', 'editar')
on conflict do nothing;

create table if not exists public.documentos_empresa (
  id              bigserial primary key,
  categoria       text not null default 'outro'
                  check (categoria in ('juridico','trabalhista','ambiental','bombeiro','seguranca','nr','fispq','alvara','fiscal','outro')),
  titulo          text not null check (length(btrim(titulo)) between 2 and 200),   -- ex.: "AVCB do galpão"
  emissor         text,                                                            -- órgão / empresa / escritório
  numero          text,                                                            -- nº do documento / processo
  data_emissao    date,
  validade        date,                                                            -- vazio = não vence (a providenciar: prazo)
  aviso_dias      int not null default 60 check (aviso_dias between 0 and 365),
  responsavel_id  uuid references public.usuarios(id),                             -- quem recebe o aviso
  arquivo_caminho text,                                                            -- no armazenamento 'empresa-documentos'
  arquivo_nome    text,
  observacao      text,
  situacao        text not null default 'vigente' check (situacao in ('vigente','pendente','substituido','inativo')),
  substitui_id    bigint references public.documentos_empresa(id),                 -- versão anterior (renovação)
  criado_em timestamptz not null default now(), criado_por uuid references public.usuarios(id),
  atualizado_em timestamptz not null default now(), atualizado_por uuid references public.usuarios(id)
);
create index if not exists documentos_empresa_validade_idx on public.documentos_empresa (validade) where situacao in ('vigente','pendente');

create or replace trigger carimbo before insert or update on public.documentos_empresa for each row execute function public.carimbo_cadastro();
create or replace trigger nivel_acesso before insert or update or delete on public.documentos_empresa for each row execute function public.nivel_cadastro('documentos_empresa');

-- Renovação: a versão nova marca a anterior como "substituído". Saiu de vigente → fecha os recados do documento.
create or replace function public.documentos_empresa_regras()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.responsavel_id := coalesce(new.responsavel_id, auth.uid());
    if new.substitui_id is not null then
      update public.documentos_empresa set situacao = 'substituido' where id = new.substitui_id and situacao = 'vigente';
    end if;
  end if;
  return new;
end $$;
create or replace function public.documentos_empresa_fechar_avisos()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' or new.situacao is distinct from old.situacao or new.validade is distinct from old.validade then
    update public.recados set feito_em = now(),
           resposta = coalesce(resposta, case when tg_op = 'DELETE' then 'Documento excluído'
                                              when new.situacao = 'substituido' then 'Documento renovado'
                                              when new.situacao = 'inativo' then 'Documento inativado'
                                              when old.situacao = 'pendente' and new.situacao = 'vigente' then 'Documento providenciado'
                                              else 'Validade alterada' end)
     where link like 'pages/rh/documentos-empresa.html?abrir=' || old.id || '&%' and feito_em is null;
  end if;
  return null;
end $$;
revoke execute on function public.documentos_empresa_regras(), public.documentos_empresa_fechar_avisos() from public, anon, authenticated;
create or replace trigger regras before insert on public.documentos_empresa for each row execute function public.documentos_empresa_regras();
create or replace trigger fechar_avisos after update of situacao, validade or delete on public.documentos_empresa
  for each row execute function public.documentos_empresa_fechar_avisos();

alter table public.documentos_empresa enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'documentos_empresa' and policyname = 'ver documentos_empresa') then
    create policy "ver documentos_empresa" on public.documentos_empresa for select to authenticated using ((select public.pode('documentos_empresa')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'documentos_empresa' and policyname = 'incluir documentos_empresa') then
    create policy "incluir documentos_empresa" on public.documentos_empresa for insert to authenticated
      with check ((select public.pode('documentos_empresa', 'editar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'documentos_empresa' and policyname = 'alterar documentos_empresa') then
    create policy "alterar documentos_empresa" on public.documentos_empresa for update to authenticated
      using ((select public.pode('documentos_empresa', 'editar'))) with check ((select public.pode('documentos_empresa', 'editar')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'documentos_empresa' and policyname = 'excluir documentos_empresa') then
    create policy "excluir documentos_empresa" on public.documentos_empresa for delete to authenticated using ((select public.eh_admin()));
  end if;
end $$;
revoke all on public.documentos_empresa from anon;

-- ---------- Arquivos (armazenamento privado, até 25 MB) ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('empresa-documentos', 'empresa-documentos', false, 26214400)
on conflict (id) do nothing;
-- só PDF, imagens e documentos do Office
update storage.buckets set allowed_mime_types = array['application/pdf','image/jpeg','image/png','image/webp','image/heic',
  'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
 where id = 'empresa-documentos';
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'empresa documentos ver') then
    create policy "empresa documentos ver" on storage.objects for select to authenticated
      using (bucket_id = 'empresa-documentos' and (select public.pode('documentos_empresa')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'empresa documentos enviar') then
    create policy "empresa documentos enviar" on storage.objects for insert to authenticated
      with check (bucket_id = 'empresa-documentos' and (select public.pode('documentos_empresa', 'editar')));
  end if;
  -- apagar arquivo (troca de arquivo / documento excluído): só o administrador
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'empresa documentos apagar') then
    create policy "empresa documentos apagar" on storage.objects for delete to authenticated
      using (bucket_id = 'empresa-documentos' and (select public.eh_admin()));
  end if;
end $$;

-- ---------- Aviso de vencimento (todo dia) ----------
-- Quem tem acesso à tela (administrador ou permissão de pelo menos "ver"); o cron roda sem usuário logado
create or replace function public.documentos_empresa_tem_acesso(p_usuario uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.usuarios u where u.id = p_usuario and u.ativo and (u.perfil_id = 'admin'
    or public.nivel_rank(coalesce((select pu.nivel from public.permissoes_usuario pu where pu.usuario_id = u.id and pu.modulo_id = 'documentos_empresa'),
                                  (select p.nivel from public.permissoes p where p.perfil_id = u.perfil_id and p.modulo_id = 'documentos_empresa'))) >= 1))
$$;
revoke execute on function public.documentos_empresa_tem_acesso(uuid) from public, anon, authenticated;

-- Um recado "vai vencer" quando entra na janela de aviso e um "VENCEU" se passar da validade; cada um uma vez só
-- para cada data de validade.
-- Vai para o responsável; sem responsável ativo, para quem pode editar a tela (fora o administrador principal).
create or replace function public.documentos_empresa_avisar()
returns int language plpgsql security definer set search_path = public as $$
declare d record; v_de uuid; v_link text; v_txt text; v_n int := 0; v_k int;
begin
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  if v_de is null then return 0; end if;
  for d in select * from public.documentos_empresa
            where situacao in ('vigente', 'pendente') and validade is not null and current_date >= validade - aviso_dias loop
    -- o link leva a validade (e se é "a providenciar"): mudou, o aviso volta a valer para a data nova
    v_link := 'pages/rh/documentos-empresa.html?abrir=' || d.id || '&validade=' || d.validade
              || case when d.situacao = 'pendente' then '&providenciar=1' else '' end
              || case when current_date > d.validade then '&vencido=1' else '' end;
    if exists (select 1 from public.recados where link = v_link) then continue; end if;
    -- venceu: o recado "vai vencer" dá lugar ao "VENCEU"
    if current_date > d.validade then
      update public.recados set feito_em = now(), resposta = coalesce(resposta, 'Venceu sem renovar (novo aviso enviado)')
       where link = 'pages/rh/documentos-empresa.html?abrir=' || d.id || '&validade=' || d.validade
                    || case when d.situacao = 'pendente' then '&providenciar=1' else '' end and feito_em is null;
    end if;
    v_txt := case when d.situacao = 'pendente' and current_date > d.validade
                  then 'PRAZO PASSOU (' || to_char(d.validade, 'DD/MM/YYYY') || ') para providenciar: ' || d.titulo || '. Quando chegar, marque como vigente e anexe o arquivo.'
                  when d.situacao = 'pendente'
                  then 'Providenciar até ' || to_char(d.validade, 'DD/MM/YYYY') || ' (faltam ' || (d.validade - current_date) || ' dias): ' || d.titulo
                       || '. Quando chegar, marque como vigente e anexe o arquivo.'
                  when current_date > d.validade
                  then 'VENCEU em ' || to_char(d.validade, 'DD/MM/YYYY') || ': ' || d.titulo || '. Providencie a renovação e cadastre a versão nova pelo botão "Renovar".'
                  else 'Vence em ' || to_char(d.validade, 'DD/MM/YYYY') || ' (faltam ' || (d.validade - current_date) || ' dias): ' || d.titulo
                       || '. Providencie a renovação; quando chegar, cadastre pelo botão "Renovar".' end;
    insert into public.recados (de_id, para_id, texto, link, prazo)
    select v_de, u.id, v_txt, v_link, greatest(d.validade, current_date)
      from public.usuarios u
     where u.ativo and ((u.id = d.responsavel_id and public.documentos_empresa_tem_acesso(u.id))
           or (not exists (select 1 from public.usuarios r where r.id = d.responsavel_id and r.ativo and public.documentos_empresa_tem_acesso(r.id))
               and u.id <> v_de and u.perfil_id <> 'admin'
               and public.nivel_rank(coalesce((select pu.nivel from public.permissoes_usuario pu where pu.usuario_id = u.id and pu.modulo_id = 'documentos_empresa'),
                                              (select p.nivel from public.permissoes p where p.perfil_id = u.perfil_id and p.modulo_id = 'documentos_empresa'))) >= 2));
    get diagnostics v_k = row_count; v_n := v_n + v_k;
  end loop;
  return v_n;
end $$;
revoke execute on function public.documentos_empresa_avisar() from public, anon, authenticated;

-- Todo dia às 7h30 (Brasília) = 10h30 UTC
do $$ begin
  if not exists (select 1 from cron.job where jobname = 'nox-documentos-vencimento') then
    perform cron.schedule('nox-documentos-vencimento', '30 10 * * *', $c$select public.documentos_empresa_avisar()$c$);
  end if;
end $$;

select public.ligar_auditoria('documentos_empresa');
select public.ligar_tempo_real('documentos_empresa');
