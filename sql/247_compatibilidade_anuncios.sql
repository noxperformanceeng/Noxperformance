-- =====================================================================
-- 247 · Compatibilidade nos anúncios do Mercado Livre
--  · tela nova "Compatibilidade nos anúncios" (Comercial): anúncio por anúncio, quantos carros estão
--    cadastrados no ML e o que a base de Compatibilidade do sistema propõe enviar
--  · a função ml-compat lê as compatibilidades de cada anúncio ativo (só leitura) e monta a PRÉVIA:
--    para cada anúncio sem compatibilidade cujo SKU está na base, converte cada linha da base
--    (marca, modelo, anos, motor) nas versões de carro do catálogo do ML, com a observação como nota
--  · nada vai para o ML sem aprovação: só administrador (Paulo) aprova ou descarta a prévia;
--    ao aprovar, a função envia ao ML e registra quantos carros entraram (ou o erro)
--  · o que o sistema cadastrar no ML pode ser apagado depois pela própria integração
--  · tabelas novas, só leitura pela tela (gravação só pelas funções); nada existente muda
-- =====================================================================

/* ---------- Tabelas ---------- */
-- situação atual de cada anúncio no ML (lida pela função ml-compat)
create table if not exists public.compat_ml_anuncios (
  item_id text primary key,
  canal_id bigint not null,
  titulo text, sku text, link text,
  qtd_compat integer not null default 0,      -- carros compatíveis cadastrados no anúncio
  qtd_nox integer not null default 0,         -- desses, cadastrados pela NOX (os do catálogo do ML não contam)
  nota text,                                  -- uma das notas usadas (ex.: "SERVE APENAS NOS MOTORES…")
  vendas_180d numeric not null default 0,
  lido_em timestamptz not null default now()
);
create index if not exists compat_ml_anuncios_canal on public.compat_ml_anuncios (canal_id);

-- prévia/envio: uma linha por anúncio × linha da base de compatibilidade
create table if not exists public.compat_ml_propostas (
  id bigint generated always as identity primary key,
  item_id text not null,
  canal_id bigint not null,
  compatibilidade_id bigint references public.compatibilidades(id),
  descricao text,                             -- "VOLKSWAGEN POLO 2022-2026 1.0 TSI" (da base)
  produtos jsonb not null default '[]',       -- versões do catálogo do ML: [{id, nome}]
  qtd integer not null default 0,
  nota text,
  nao_encontrado text,                        -- modelos da base que o catálogo do ML não reconheceu
  situacao text not null default 'previa' check (situacao in ('previa','aprovada','enviada','erro','descartada')),
  erro text,
  enviados integer,
  criado_em timestamptz not null default now(),
  aprovado_por uuid references public.usuarios(id),
  aprovado_em timestamptz,
  enviado_em timestamptz
);
create index if not exists compat_ml_propostas_item on public.compat_ml_propostas (item_id);
create unique index if not exists compat_ml_propostas_aberta on public.compat_ml_propostas (item_id, compatibilidade_id)
  where situacao in ('previa', 'aprovada');

alter table public.compat_ml_anuncios enable row level security;
alter table public.compat_ml_propostas enable row level security;

/* ---------- Tela e permissões ---------- */
insert into public.modulos (id, grupo, nome, ordem) values ('compat_anuncios', 'comercial', 'Compatibilidade nos anúncios', 18)
on conflict (id) do nothing;
insert into public.permissoes (perfil_id, modulo_id, nivel)
select 'comercial', 'compat_anuncios', 'ver'
where not exists (select 1 from public.permissoes where perfil_id = 'comercial' and modulo_id = 'compat_anuncios');

/* ---------- Políticas: quem tem a tela lê; gravação só pelas funções ---------- */
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'compat_ml_anuncios' and policyname = 'compat_ml_anuncios_ver') then
    create policy compat_ml_anuncios_ver on public.compat_ml_anuncios for select to authenticated using ((select public.pode('compat_anuncios'))); end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'compat_ml_propostas' and policyname = 'compat_ml_propostas_ver') then
    create policy compat_ml_propostas_ver on public.compat_ml_propostas for select to authenticated using ((select public.pode('compat_anuncios'))); end if;
end $$;

/* ---------- Ações da tela (só administrador) ---------- */
-- aprovar: marca as prévias como aprovadas e pede o envio ao ML
create or replace function public.compat_ml_aprovar(p_ids bigint[])
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  if not public.eh_admin() then raise exception 'Só administrador aprova o envio de compatibilidades ao Mercado Livre'; end if;
  update compat_ml_propostas set situacao = 'aprovada', aprovado_por = auth.uid(), aprovado_em = now(), erro = null
   where id = any(p_ids) and situacao in ('previa', 'erro') and qtd > 0;
  get diagnostics v_n = row_count;
  if v_n > 0 then perform public.integracao_disparar('ml-compat', '{"acao":"enviar"}'::jsonb); end if;
  return v_n;
end $$;

-- descartar: a prévia não vai para o ML
create or replace function public.compat_ml_descartar(p_ids bigint[])
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  if not public.eh_admin() then raise exception 'Só administrador descarta prévias de compatibilidade'; end if;
  update compat_ml_propostas set situacao = 'descartada', aprovado_por = auth.uid(), aprovado_em = now()
   where id = any(p_ids) and situacao in ('previa', 'erro');
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- atualizar: relê os anúncios no ML e refaz a prévia (leva alguns minutos; a tela se atualiza sozinha)
create or replace function public.compat_ml_atualizar()
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.eh_admin() then raise exception 'Só administrador atualiza a leitura das compatibilidades'; end if;
  perform public.integracao_disparar('ml-compat', '{"acao":"ler","depois":"previa"}'::jsonb);
end $$;

revoke execute on function public.compat_ml_aprovar(bigint[]) from public, anon;
revoke execute on function public.compat_ml_descartar(bigint[]) from public, anon;
revoke execute on function public.compat_ml_atualizar() from public, anon;
grant execute on function public.compat_ml_aprovar(bigint[]) to authenticated;
grant execute on function public.compat_ml_descartar(bigint[]) to authenticated;
grant execute on function public.compat_ml_atualizar() to authenticated;

-- auditoria só nas propostas (aprovação/envio); compat_ml_anuncios é regravada a cada leitura do ML e só encheria o histórico
select public.ligar_auditoria('compat_ml_propostas');
select public.ligar_tempo_real('compat_ml_anuncios');
select public.ligar_tempo_real('compat_ml_propostas');
