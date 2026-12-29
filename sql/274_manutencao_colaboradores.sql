-- =====================================================================
-- 274 · Manutenção do cadastro de colaboradores, desligamento em um passo e cobrança de recados atrasados
--  · Colaboradores: nova marcação "Dispensado do ponto" (sócio, cargo de confiança, externo), para o sistema
--    não cobrar batida de quem não bate ponto.
--  · Pendências do cadastro (funcionarios_pendencias): ativo sem batida no ponto há mais de 10 dias (sem férias
--    lançadas), nunca bateu ponto, sem admissão, sem CPF, sem cargo ou setor, sem salário, desligado sem data,
--    data de desligamento já passada com o colaborador ainda ativo.
--  · Recado automático ao RH com a lista (toda segunda às 8h10); nos outros dias a lista do recado se atualiza
--    e, quando tudo estiver em ordem, o recado se fecha sozinho.
--  · "Desligar colaborador" (funcionario_desligar, nível Tudo em Colaboradores): data e motivo → marca desligado, bloqueia o login,
--    tira da escala, anota nas observações e manda recado ao financeiro para pagar a rescisão (prazo: 10 dias).
--  · Cobrança: recado enviado em nome do administrador principal (inclusive os automáticos) que passou 3 dias
--    do prazo sem ser concluído vira um resumo diário para ele (9h20), cada recado uma vez só.
--  · RHiD: a ligação desligada por engano quando o RHiD ficou fora do ar volta a tentar de hora em hora.
-- =====================================================================

alter table public.funcionarios add column if not exists dispensa_ponto boolean not null default false;
comment on column public.funcionarios.dispensa_ponto is 'Não bate ponto (sócio, cargo de confiança, externo): fora das pendências de ponto';
alter table public.recados add column if not exists cobrado_em timestamptz;
comment on column public.recados.cobrado_em is 'Quando o atraso deste recado foi avisado ao administrador (SQL 274)';

-- ---------- Pendências do cadastro ----------
create or replace function public.funcionarios_pendencias()
returns table (funcionario_id bigint, nome text, problema text)
language plpgsql stable security definer set search_path = public as $$
declare v_ult date;
begin
  if auth.uid() is not null and not public.pode('funcionarios') then raise exception 'Sem acesso a Colaboradores'; end if;
  select max(m.data) into v_ult from public.rh_marcacoes m where m.origem = 'relogio';
  return query
  with b as (select m.funcionario_id fid, max(m.data) ultima from public.rh_marcacoes m where not coalesce(m.desconsiderada, false) group by 1)
  select f.id, f.nome, p.problema
    from public.funcionarios f left join b on b.fid = f.id
    cross join lateral (values
      -- ponto: só quando o ponto do relógio está chegando (alguém bateu nos últimos dias)
      (case when f.situacao = 'ativo' and not f.dispensa_ponto and v_ult is not null and v_ult >= current_date - 14
                 and (auth.uid() is null or public.pode('ponto'))
                 and coalesce(f.data_admissao, date '1900-01-01') <= v_ult - 10
                 and not exists (select 1 from public.rh_ferias r where r.funcionario_id = f.id and r.situacao <> 'cancelada'
                                   and r.gozo_inicio <= v_ult and r.gozo_fim >= coalesce(b.ultima, v_ult - 10))
            then case when b.ultima is null then 'Nunca bateu ponto (se não bate ponto, marque "Dispensado do ponto")'
                      when b.ultima < v_ult - 10 then 'Sem batida no ponto desde ' || to_char(b.ultima, 'DD/MM') || ': demitido, afastado ou de férias?' end end),
      (case when f.situacao <> 'desligado' and f.data_admissao is null then 'Sem data de admissão' end),
      (case when f.situacao <> 'desligado' and coalesce(btrim(f.cpf), '') = '' then 'Sem CPF' end),
      (case when f.situacao <> 'desligado' and (coalesce(btrim(f.cargo), '') = '' or coalesce(btrim(f.setor), '') = '') then 'Sem cargo ou setor' end),
      (case when f.situacao <> 'desligado' and f.tipo_contrato = 'clt' and coalesce(f.salario_base, 0) = 0 then 'Sem salário' end),
      (case when f.situacao = 'desligado' and f.data_demissao is null then 'Desligado sem data de desligamento' end),
      (case when f.situacao <> 'desligado' and f.data_demissao is not null and f.data_demissao < current_date
            then 'Desligamento em ' || to_char(f.data_demissao, 'DD/MM/YYYY') || ', mas continua como "' || f.situacao || '"' end)
    ) p(problema)
   where p.problema is not null
     and (f.situacao <> 'desligado' or f.data_demissao is null)
   order by f.nome;
end $$;
revoke execute on function public.funcionarios_pendencias() from public, anon;
grant execute on function public.funcionarios_pendencias() to authenticated;

-- ---------- Recado ao RH com as pendências (todo dia; novo só na segunda) ----------
create or replace function public.rh_cadastro_lembrete()
returns int language plpgsql security definer set search_path = public as $$
declare v_de uuid; v_link text := 'pages/cadastros/funcionarios.html?pendencias=1'; v_txt text; v_n int; v_k int := 0;
begin
  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  if v_de is null then return 0; end if;
  select count(*), left('Manutenção do cadastro de Colaboradores (' || count(*) || ' pendência(s)). Acerte no cadastro de cada um; '
           || 'este recado se atualiza sozinho e se fecha quando tudo estiver em ordem:' || chr(10)
           || string_agg('• ' || split_part(p.nome, ' ', 1) || ' ' || coalesce(nullif(split_part(p.nome, ' ', 2), ''), '') || ' — ' || p.problema, chr(10)), 1990)
    into v_n, v_txt from public.funcionarios_pendencias() p;
  if v_n = 0 then
    update public.recados set feito_em = now(), resposta = coalesce(resposta, 'Cadastro em ordem') where link = v_link and feito_em is null;
    return 0;
  end if;
  update public.recados set texto = v_txt where link = v_link and feito_em is null and texto is distinct from v_txt;
  if extract(isodow from current_date) = 1 and not exists (select 1 from public.recados where link = v_link and feito_em is null) then
    insert into public.recados (de_id, para_id, texto, link, prazo, etiquetas, automatico)
    select v_de, u.id, v_txt, v_link, current_date + 2, array['rh'], true
      from public.usuarios u
     where u.ativo and u.id <> v_de and u.perfil_id <> 'admin'
       and public.nivel_rank(coalesce((select pu.nivel from public.permissoes_usuario pu where pu.usuario_id = u.id and pu.modulo_id = 'funcionarios'),
                                      (select p.nivel from public.permissoes p where p.perfil_id = u.perfil_id and p.modulo_id = 'funcionarios'))) >= 2;
    get diagnostics v_k = row_count;
  end if;
  return v_k;
end $$;
revoke execute on function public.rh_cadastro_lembrete() from public, anon, authenticated;

-- ---------- Desligar colaborador em um passo ----------
create or replace function public.funcionario_desligar(p_id bigint, p_data date, p_motivo text, p_obs text default null)
returns text language plpgsql security definer set search_path = public as $$
declare f public.funcionarios; v_nome text; v_n int := 0; v_bloq boolean := false; v_adm uuid;
begin
  -- mesma regra do cadastro (047): passar para desligado exige o nível Tudo em Colaboradores
  if not public.pode('funcionarios', 'total') then raise exception 'Sem permissão para desligar colaborador'; end if;
  select * into f from public.funcionarios where id = p_id for update;
  if not found then raise exception 'Colaborador não encontrado'; end if;
  if f.situacao = 'desligado' then raise exception 'Este colaborador já está desligado'; end if;
  if length(coalesce(p_motivo, '')) > 100 or length(coalesce(p_obs, '')) > 300 then raise exception 'Motivo ou observação longos demais'; end if;
  if p_data is null then raise exception 'Informe a data do desligamento'; end if;
  if f.data_admissao is not null and p_data < f.data_admissao then raise exception 'O desligamento não pode ser antes da admissão'; end if;
  if coalesce(btrim(p_motivo), '') = '' then raise exception 'Informe o motivo do desligamento'; end if;
  v_nome := f.nome;
  update public.funcionarios set situacao = 'desligado', data_demissao = p_data, escala_id = null,
         observacoes = concat_ws(chr(10), nullif(observacoes, ''), 'Desligado em ' || to_char(p_data, 'DD/MM/YYYY') || ' · ' || btrim(p_motivo)
                                 || coalesce(' · ' || nullif(btrim(p_obs), ''), ''))
   where id = p_id;
  -- login no sistema: bloqueado (a trava de inativar usuário aceita este caminho; login de administrador fica como está)
  if f.usuario_id is not null then
    perform set_config('nox.desligando', '1', true);
    update public.usuarios set ativo = false where id = f.usuario_id and perfil_id <> 'admin' and ativo;
    v_bloq := found;
    perform set_config('nox.desligando', '', true);
  end if;
  -- financeiro: pagar a rescisão (CLT: até 10 dias depois do término)
  insert into public.recados (de_id, para_id, texto, link, prazo, etiquetas, automatico)
  select auth.uid(), u.id,
         'Colaborador desligado: ' || v_nome || ' em ' || to_char(p_data, 'DD/MM/YYYY') || ' (' || btrim(p_motivo) || '). '
         || 'Programar o pagamento da rescisão e das verbas: prazo legal até ' || to_char(p_data + 10, 'DD/MM/YYYY') || '.',
         'pages/cadastros/funcionarios.html', p_data + 10, array['financeiro','rh'], true
    from public.usuarios u
   where u.ativo and u.perfil_id = 'financeiro' and u.id <> auth.uid();
  get diagnostics v_n = row_count;
  -- sem ninguém no financeiro: o aviso vai para o administrador principal
  if v_n = 0 then
    select id into v_adm from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
    if v_adm is not null and v_adm <> auth.uid() then
      insert into public.recados (de_id, para_id, texto, link, prazo, etiquetas, automatico)
      values (auth.uid(), v_adm, 'Colaborador desligado: ' || v_nome || ' em ' || to_char(p_data, 'DD/MM/YYYY') || ' (' || btrim(p_motivo) || '). '
              || 'Programar o pagamento da rescisão e das verbas: prazo legal até ' || to_char(p_data + 10, 'DD/MM/YYYY') || '.',
              'pages/cadastros/funcionarios.html', p_data + 10, array['financeiro','rh'], true);
      v_n := 1;
    end if;
  end if;
  return v_nome || ' desligado em ' || to_char(p_data, 'DD/MM/YYYY') || case when v_bloq then ' · login bloqueado' else '' end
         || ' · aviso da rescisão: ' || v_n || ' recado(s)';
end $$;
revoke execute on function public.funcionario_desligar(bigint, date, text, text) from public, anon;
grant execute on function public.funcionario_desligar(bigint, date, text, text) to authenticated;

-- Trava de inativar usuário (185): aceita o desligamento feito por funcionario_desligar
do $$
declare v text := pg_get_functiondef('public.trava_inativar_usuario()'::regprocedure);
begin
  if position('nox.desligando' in v) = 0 then
    v := replace(v, 'if old.ativo and not new.ativo and auth.uid() is not null',
                    'if old.ativo and not new.ativo and auth.uid() is not null and coalesce(current_setting(''nox.desligando'', true), '''') <> ''1''');
    if position('nox.desligando' in v) = 0 then raise exception 'trava_inativar_usuario: trecho não encontrado'; end if;
    execute v;
  end if;
end $$;

-- ---------- Cobrança de recados atrasados (resumo diário ao administrador principal) ----------
create or replace function public.recados_cobrar_atrasados()
returns int language plpgsql security definer set search_path = public as $$
declare v_adm uuid; v_txt text; v_ids bigint[]; v_resto int;
begin
  select id into v_adm from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  if v_adm is null then return 0; end if;
  -- até 15 por dia (os mais antigos primeiro); o restante entra nos dias seguintes
  with atr as (
    select r.id, r.criado_em, r.texto, r.prazo, u.nome from public.recados r join public.usuarios u on u.id = r.para_id
     where r.feito_em is null and r.cobrado_em is null and r.de_id = v_adm and r.para_id <> v_adm and u.ativo
       and coalesce(r.prazo, r.criado_em::date) <= current_date - 3),
  lote as (select * from atr order by criado_em limit 15)
  select array_agg(l.id), 'Recados atrasados (mais de 3 dias do prazo sem concluir):' || chr(10)
           || string_agg('• ' || coalesce(split_part(l.nome, ' ', 1), '?') || ': ' || left(regexp_replace(l.texto, '\s+', ' ', 'g'), 100)
                         || ' (prazo ' || to_char(coalesce(l.prazo, l.criado_em::date), 'DD/MM') || ')', chr(10) order by l.criado_em),
         (select count(*) from atr) - count(*)
    into v_ids, v_txt, v_resto from lote l;
  if v_ids is null then return 0; end if;
  if v_resto > 0 then v_txt := v_txt || chr(10) || '+ ' || v_resto || ' outro(s) nos próximos dias'; end if;
  insert into public.recados (de_id, para_id, texto, link, prazo, etiquetas, automatico)
  values (v_adm, v_adm, v_txt, 'pages/recados.html', current_date, array['urgente'], true);
  update public.recados set cobrado_em = now() where id = any(v_ids);
  return array_length(v_ids, 1);
end $$;
revoke execute on function public.recados_cobrar_atrasados() from public, anon, authenticated;

-- ---------- Agendamentos (horário de Brasília = UTC − 3) ----------
do $$ begin
  if not exists (select 1 from cron.job where jobname = 'nox-rh-cadastro') then
    perform cron.schedule('nox-rh-cadastro', '10 11 * * *', $c$select public.rh_cadastro_lembrete()$c$);
  end if;
  if not exists (select 1 from cron.job where jobname = 'nox-recados-atrasados') then
    perform cron.schedule('nox-recados-atrasados', '20 12 * * *', $c$select public.recados_cobrar_atrasados()$c$);
  end if;
end $$;

-- ---------- RHiD: volta a tentar (foi desligado por um erro do próprio RHiD, não por senha) ----------
update public.rhid_api set situacao = 'erro', atualizado_em = now()
 where situacao = 'desligado' and ultimo_status like '%HTTP 5%' and email is not null;
