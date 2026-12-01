-- =====================================================================
-- 210 · Lembrete automático para importar o ponto do relógio
--  · Toda segunda às 8h (Brasília), se o arquivo do relógio não foi importado nos últimos 3 dias,
--    o sistema manda sozinho um recado para quem cuida do ponto (quem pode importar no Ponto — hoje o RH),
--    com prazo no mesmo dia e link que já abre a importação na tela de Ponto.
--  · O recado sai em nome do administrador principal (o mais antigo), que acompanha em Recados › Que eu mandei.
--  · Quando o arquivo do relógio é importado, os recados de ponto em aberto se fecham sozinhos.
--  · Nenhuma tabela nova; nada existente muda. Para desfazer: cron.unschedule('nox-rh-lembrete-ponto').
-- =====================================================================

create or replace function public.rh_lembrete_ponto()
returns integer language plpgsql security definer set search_path = public as $$
declare v_de uuid; v_n integer := 0;
begin
  -- Ponto importado nos últimos 3 dias ou lembrete ainda em aberto → nada a fazer
  if exists (select 1 from public.rh_marcacoes where origem = 'relogio' and criado_em >= now() - interval '3 days')
  then return 0; end if;
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  if v_de is null or exists (select 1 from public.recados where de_id = v_de and link = 'pages/rh/ponto.html?importar=auto' and feito_em is null)
  then return 0; end if;
  insert into public.recados (de_id, para_id, texto, link, prazo)
  select v_de, u.id,
         'Importar o ponto da semana: no RHiD clique em "Baixar AFD" e importe o arquivo aqui na tela de Ponto '
         || '(botão "Importar arquivo do relógio"). Este recado se fecha sozinho quando o ponto entrar no sistema.',
         'pages/rh/ponto.html?importar=auto', current_date
    from public.usuarios u
   where u.ativo and u.id <> v_de and u.perfil_id <> 'admin'
     -- mesmo nível que a importação exige (pode('ponto','editar')), com o ajuste individual por cima do perfil
     and public.nivel_rank(coalesce((select pu.nivel from public.permissoes_usuario pu where pu.usuario_id = u.id and pu.modulo_id = 'ponto'),
                                    (select p.nivel from public.permissoes p where p.perfil_id = u.perfil_id and p.modulo_id = 'ponto'))) >= 2;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke execute on function public.rh_lembrete_ponto() from public, anon, authenticated;

-- Arquivo do relógio importado → fecha os lembretes de ponto em aberto
create or replace function public.rh_ponto_importado()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  select count(*) into v_n from novas where origem = 'relogio';
  if v_n > 0 then
    update public.recados set feito_em = now(), resposta = coalesce(resposta, 'Ponto importado (' || v_n || ' marcações novas)')
     where link = 'pages/rh/ponto.html?importar=auto' and feito_em is null
       and de_id = (select id from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1);
  end if;
  return null;
end $$;
revoke execute on function public.rh_ponto_importado() from public, anon, authenticated;
do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'rh_ponto_importado' and tgrelid = 'public.rh_marcacoes'::regclass) then
    create trigger rh_ponto_importado after insert on public.rh_marcacoes
      referencing new table as novas for each statement execute function public.rh_ponto_importado();
  end if;
end $$;

-- Segunda-feira às 8h (Brasília) = 11h UTC
do $$ begin
  if not exists (select 1 from cron.job where jobname = 'nox-rh-lembrete-ponto') then
    perform cron.schedule('nox-rh-lembrete-ponto', '0 11 * * 1', $c$select public.rh_lembrete_ponto()$c$);
  end if;
end $$;
