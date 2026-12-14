-- =====================================================================
-- 250 · Relógio de ponto: marcações do RHiD (Control iD) entram sozinhas, de hora em hora
--  · A Control iD confirmou (e-mail do suporte, 12/2026) que o RHiD tem API aberta, sem custo: login com um
--    operador do RHiD e download do AFD (arquivo do ponto) por período.
--  · Na tela Integrações, o administrador informa o e-mail e a senha do operador criado só para isso
--    ("SISTEMA NOX"). Ficam no cofre criptografado (Vault): nunca voltam para a tela nem aparecem em log.
--  · A cada hora o sistema entra no RHiD, baixa as marcações desde o último dia importado e grava no Ponto,
--    igual à importação do arquivo (repetidas são ignoradas). Quem não for reconhecido (PIS/CPF/código)
--    aparece na tela Integrações para ligar ao funcionário pela importação manual, como antes.
--  · Com o ponto entrando sozinho, o recado de segunda para importar (SQL 210) deixa de ser enviado.
--  · Se o RHiD recusar a senha (trocada ou vencida), a ligação se desliga sozinha para não bloquear o operador;
--    a tela Integrações mostra o motivo e o administrador cadastra de novo.
--  · O alarme de rotina parada (SQL 249) passa a avisar também se a busca do RHiD der erro ou parar.
--  · Desfazer: desligar o agendamento "nox-rhid-ponto" (cron.unschedule). As marcações já gravadas ficam.
-- =====================================================================

-- Situação da ligação (sem segredos)
create table if not exists public.rhid_api (
  id               int primary key default 1 check (id = 1),
  situacao         text not null default 'desligado' check (situacao in ('desligado', 'ativo', 'erro')),
  email            text,                        -- e-mail do operador (a senha fica no cofre)
  dominio          text,                        -- domínio do RHiD, quando o login exige
  fontes           jsonb,                       -- de onde vem o AFD: [{caminho, id_equipamento, nome}]
  ativado_em       timestamptz,
  ativado_por      uuid references public.usuarios(id),
  ultima_busca     timestamptz,
  ultimo_status    text,
  nao_reconhecidos jsonb,                       -- [{id, marcacoes}] códigos do relógio sem funcionário
  atualizado_em    timestamptz not null default now()
);
comment on table public.rhid_api is 'RHiD (Control iD) · ligação automática do ponto. Senha do operador no Vault (rhid_senha).';
alter table public.rhid_api enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'rhid_api' and policyname = 'ver rhid_api') then
    -- só quem edita o Ponto (ou o administrador): a lista de códigos não reconhecidos pode ter CPF/PIS
    create policy "ver rhid_api" on public.rhid_api for select to authenticated
      using ((select public.pode('ponto', 'editar')) or (select public.eh_admin()));
  end if;
end $$;
revoke all on public.rhid_api from anon;
revoke insert, update, delete on public.rhid_api from authenticated;

-- Cofre: guarda e lê a senha do operador (só o servidor chama)
create or replace function public.rhid_cred_guardar(p_valor text)
returns void language plpgsql security definer set search_path = public, vault as $$
declare v_id uuid;
begin
  select id into v_id from vault.secrets where name = 'rhid_senha';
  if v_id is null then perform vault.create_secret(p_valor, 'rhid_senha', 'RHiD · senha do operador da integração do ponto');
  else perform vault.update_secret(v_id, p_valor, 'rhid_senha', 'RHiD · senha do operador da integração do ponto'); end if;
end $$;
create or replace function public.rhid_cred_ler()
returns text language sql stable security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'rhid_senha';
$$;
revoke execute on function public.rhid_cred_guardar(text) from public, anon, authenticated;
revoke execute on function public.rhid_cred_ler() from public, anon, authenticated;
grant execute on function public.rhid_cred_guardar(text) to service_role;
grant execute on function public.rhid_cred_ler() to service_role;

-- De hora em hora (minuto 12). A função só busca se a ligação estiver ativa.
do $$ begin
  if not exists (select 1 from cron.job where jobname = 'nox-rhid-ponto') then
    perform cron.schedule('nox-rhid-ponto', '12 * * * *', $c$select public.integracao_disparar('rhid-ponto', '{"acao":"buscar"}'::jsonb)$c$);
  end if;
end $$;

-- Alarme de rotina parada (249): inclui o RHiD (erro, senha recusada ou sem buscar há mais de 3 horas)
do $$
declare v text := pg_get_functiondef('public.rotinas_alarme()'::regprocedure);
begin
  if position('rhid_api' in v) = 0 then
    v := replace(v, '  -- Mercado Pago: movimento novo sem nenhuma conciliação', $b$  -- relógio de ponto (RHiD, SQL 250)
  for c in select r.ultimo_status, r.ultima_busca, r.situacao from public.rhid_api r
            where r.situacao = 'erro' or (r.situacao = 'desligado' and r.ultimo_status like 'Erro%')
               or (r.situacao = 'ativo' and (r.ultima_busca is null or r.ultima_busca < now() - interval '3 hours')) loop
    v_itens := v_itens || ('Relógio de ponto (RHiD): '
      || case when c.situacao = 'ativo' then 'não busca desde ' || coalesce(to_char(c.ultima_busca at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'), 'nunca')
              else left(c.ultimo_status, 200) end);
  end loop;
  -- Mercado Pago: movimento novo sem nenhuma conciliação$b$);
    if position('rhid_api' in v) = 0 then raise notice 'rotinas_alarme: trecho do Mercado Pago não encontrado; alarme do RHiD não incluído';
    else execute v; end if;
  end if;
end $$;

select public.ligar_auditoria('rhid_api');
select public.ligar_tempo_real('rhid_api');
