-- =====================================================================
-- 242 · Desempenho dos colaboradores (RH)
--  · Nova tela RH › Desempenho dos colaboradores, só para administradores (Paulo e Leila).
--  · Mostra, por pessoa e no período escolhido:
--      - quantas vezes entrou no sistema e em quantos dias úteis;
--      - quanto tempo ficou usando (tempo com a tela aberta e em uso);
--      - quantos registros fez (o que criou/alterou, pela Auditoria) e em quais telas;
--      - recados: recebidos, concluídos, atrasados, pendentes e tempo até ver;
--      - números do setor (OCs, entradas de NF, pagamentos, perguntas do ML, expedição, RH, produção…).
--  · Tempo de uso e "vezes que entrou" passam a ser registrados a partir desta versão
--    (tabela uso_sistema). Dias de acesso já têm histórico desde 29/11 (verificação por e-mail).
--  · uso_sistema NÃO liga auditoria nem tempo real de propósito: é gravada a cada 5 minutos por
--    pessoa e encheria a Auditoria e as telas abertas de avisos à toa.
--  · Nada existente é alterado. Desfazer: tirar o item do menu; a tabela pode ficar.
-- =====================================================================

-- 1) Registro de uso por pessoa e dia
create table if not exists public.uso_sistema (
  usuario_id  uuid not null references public.usuarios(id),
  dia         date not null,
  entradas    integer not null default 0,
  minutos     integer not null default 0,
  primeiro_em timestamptz,
  ultimo_em   timestamptz,
  primary key (usuario_id, dia)
);
alter table public.uso_sistema enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'uso_sistema' and policyname = 'admin ve uso') then
    create policy "admin ve uso" on public.uso_sistema for select to authenticated using ((select public.eh_admin()));
  end if;
end $$;

-- 2) A casca do sistema chama: ao abrir (p_entrada) e a cada 5 min em uso (p_minutos)
create or replace function public.uso_registrar(p_minutos integer default 0, p_entrada boolean default false)
returns void
language plpgsql security definer set search_path = public
as $$
declare v_dia date := (now() at time zone 'America/Sao_Paulo')::date; v_min int := greatest(0, least(coalesce(p_minutos, 0), 5));
begin
  if auth.uid() is null or not exists (select 1 from public.usuarios where id = auth.uid() and ativo) then return; end if;
  insert into public.uso_sistema as u (usuario_id, dia, entradas, minutos, primeiro_em, ultimo_em)
  values (auth.uid(), v_dia, case when p_entrada then 1 else 0 end, v_min, now(), now())
  on conflict (usuario_id, dia) do update
     set entradas = u.entradas + case when p_entrada then 1 else 0 end,
         -- várias abas/janelas abertas não somam tempo em dobro: no máximo 5 min a cada 4 min
         minutos  = u.minutos + case when u.ultimo_em is null or u.ultimo_em < now() - interval '4 minutes' or p_entrada then v_min else 0 end,
         ultimo_em = case when v_min > 0 or p_entrada then now() else u.ultimo_em end;
end $$;
revoke execute on function public.uso_registrar(integer, boolean) from public, anon;
grant execute on function public.uso_registrar(integer, boolean) to authenticated;

-- 3) Números por colaborador no período (só administrador)
create or replace function public.desempenho_colaboradores(p_de date, p_ate date)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_ini timestamptz; v_fim timestamptz; v_res jsonb;
begin
  if not public.eh_admin() then raise exception 'Só administradores veem o desempenho dos colaboradores'; end if;
  v_ini := (p_de::timestamp at time zone 'America/Sao_Paulo');
  v_fim := ((p_ate + 1)::timestamp at time zone 'America/Sao_Paulo');

  select coalesce(jsonb_agg(x order by x->>'nome'), '[]') into v_res from (
    select jsonb_build_object(
      'id', u.id, 'nome', u.nome, 'perfil', u.perfil_id,
      'dias_uteis', (select count(*) from generate_series(p_de, p_ate, interval '1 day') d where extract(isodow from d) < 6),
      'dias_uso', (select count(distinct d) from (
                     select s.dia d from public.dois_fatores_sessoes s where s.usuario_id = u.id and s.dia between p_de and p_ate
                     union select us.dia from public.uso_sistema us where us.usuario_id = u.id and us.dia between p_de and p_ate) z),
      'entradas', (select coalesce(sum(entradas), 0) from public.uso_sistema us where us.usuario_id = u.id and us.dia between p_de and p_ate),
      'verificacoes', (select count(*) from public.dois_fatores_sessoes s where s.usuario_id = u.id and s.dia between p_de and p_ate),
      'minutos', (select coalesce(sum(minutos), 0) from public.uso_sistema us where us.usuario_id = u.id and us.dia between p_de and p_ate),
      'uso_desde', (select min(dia) from public.uso_sistema us where us.usuario_id = u.id),
      'registros', (select count(distinct (a.tabela, a.registro, a.em::date)) from public.auditoria a
                     where a.usuario_id = u.id and a.em >= v_ini and a.em < v_fim
                       and a.tabela not in ('dois_fatores_sessoes', 'recados', 'recados_mensagens', 'rh_titulos_itens', 'titulos_pagar_rateio',
                                            'titulos_receber_rateio', 'uso_sistema', 'melhorias_apoios', 'guias_leituras')),
      'por_tela', (select coalesce(jsonb_agg(jsonb_build_object('tela', t.tela, 'n', t.n) order by t.n desc), '[]') from (
                     select coalesce(nullif(a.tela, 'inicio'), 'Início / avisos') tela, count(distinct (a.tabela, a.registro, a.em::date)) n
                       from public.auditoria a
                      where a.usuario_id = u.id and a.em >= v_ini and a.em < v_fim
                        and a.tabela not in ('dois_fatores_sessoes', 'recados', 'recados_mensagens', 'rh_titulos_itens', 'titulos_pagar_rateio',
                                             'titulos_receber_rateio', 'uso_sistema', 'melhorias_apoios', 'guias_leituras')
                      group by 1 order by 2 desc limit 6) t),
      'recados', (select jsonb_build_object(
                     'recebidos', count(*) filter (where r.criado_em >= v_ini and r.criado_em < v_fim),
                     'concluidos', count(*) filter (where r.feito_em >= v_ini and r.feito_em < v_fim),
                     'atrasados', count(*) filter (where r.criado_em >= v_ini and r.criado_em < v_fim and r.prazo is not null
                                                     and coalesce((r.feito_em at time zone 'America/Sao_Paulo')::date, current_date) > r.prazo),
                     'pendentes', count(*) filter (where r.feito_em is null),
                     'horas_ver', round((avg(extract(epoch from (r.visto_em - r.criado_em)) / 3600)
                                   filter (where r.visto_em is not null and r.criado_em >= v_ini and r.criado_em < v_fim))::numeric, 1))
                   from public.recados r where r.para_id = u.id),
      'setor', jsonb_strip_nulls(jsonb_build_object(
        'oc_criadas',      (select nullif(count(*), 0) from public.pedidos_compra p where p.criado_por = u.id and p.criado_em >= v_ini and p.criado_em < v_fim),
        'oc_enviadas',     (select nullif(count(*), 0) from public.pedidos_compra p where p.enviado_por = u.id and p.enviado_em >= v_ini and p.enviado_em < v_fim),
        'cotacoes',        (select nullif(count(*), 0) from public.cotacoes_compra c where c.criado_por = u.id and c.criado_em >= v_ini and c.criado_em < v_fim),
        'chegadas',        (select nullif(count(*), 0) from public.almox_chegadas c where c.registrado_por = u.id and c.chegou_em >= v_ini and c.chegou_em < v_fim),
        'entradas_nf',     (select nullif(count(*), 0) from public.pedidos_compra_recebimentos r where r.criado_por = u.id and r.criado_em >= v_ini and r.criado_em < v_fim),
        'horas_chegada_entrada', (select round((avg(extract(epoch from (c.conferido_em - c.chegou_em)) / 3600))::numeric, 1)
                                    from public.almox_chegadas c where c.conferido_por = u.id and c.conferido_em >= v_ini and c.conferido_em < v_fim),
        'nf_lancadas_cp',  (select nullif(count(*), 0) from public.pedidos_compra_recebimentos r where r.lancado_por = u.id and r.lancado_em >= v_ini and r.lancado_em < v_fim),
        'pagamentos',      (select nullif(count(*), 0) from public.pagamentos g where g.criado_por = u.id and g.criado_em >= v_ini and g.criado_em < v_fim and not coalesce(g.estornado, false)),
        'pagos_atraso',    (select nullif(count(*), 0) from public.pagamentos g join public.titulos_pagar t on t.id = g.titulo_id
                             where g.criado_por = u.id and g.criado_em >= v_ini and g.criado_em < v_fim and not coalesce(g.estornado, false)
                               and g.data_pagamento > t.data_vencimento),
        'perguntas_ml',    (select nullif(count(*), 0) from public.ml_perguntas q where q.respondida_por = u.id and q.respondida_em >= v_ini and q.respondida_em < v_fim),
        'horas_resp_perguntas', (select round((avg(extract(epoch from (q.respondida_em - q.criada_em)) / 3600))::numeric, 1)
                                   from public.ml_perguntas q where q.respondida_por = u.id and q.respondida_em >= v_ini and q.respondida_em < v_fim),
        'msgs_ml',         (select nullif(count(*), 0) from public.ml_mensagens m where m.enviada_por = u.id and m.enviada_em >= v_ini and m.enviada_em < v_fim),
        'msgs_shopee',     (select nullif(count(*), 0) from public.shopee_mensagens m where m.enviada_por = u.id and m.enviada_em >= v_ini and m.enviada_em < v_fim),
        'leads',           (select nullif(count(*), 0) from public.crm_leads l where l.criado_por = u.id and l.criado_em >= v_ini and l.criado_em < v_fim),
        'separados',       (select nullif(count(*), 0) from public.pedidos_venda_entregas e where e.separado_por = u.id and e.separado_em >= v_ini and e.separado_em < v_fim),
        'expedidos',       (select nullif(count(*), 0) from public.pedidos_venda_entregas e where e.expedido_por = u.id and e.expedido_em >= v_ini and e.expedido_em < v_fim),
        'reclamacoes',     (select nullif(count(*), 0) from public.reclamacoes c where c.respondida_por = u.id and c.atualizado_em >= v_ini and c.atualizado_em < v_fim),
        'lanc_rh',         (select nullif(count(*), 0) from public.rh_lancamentos l where l.criado_por = u.id and l.criado_em >= v_ini and l.criado_em < v_fim),
        'ordens_producao', (select nullif(count(*), 0) from public.producao_ordens o where o.criado_por = u.id and o.criado_em >= v_ini and o.criado_em < v_fim),
        'apontamentos',    (select nullif(count(*), 0) from public.producao_apontamentos a where a.criado_por = u.id and a.criado_em >= v_ini and a.criado_em < v_fim)
      ))
    ) x
    from public.usuarios u where u.ativo
  ) q;
  return v_res;
end $$;
revoke execute on function public.desempenho_colaboradores(date, date) from public, anon;
grant execute on function public.desempenho_colaboradores(date, date) to authenticated;

-- 4) Módulo da tela (só administradores: nenhum perfil recebe permissão)
insert into public.modulos (id, grupo, nome, ordem) values ('desempenho_colab', 'rh', 'Desempenho dos colaboradores', 83)
on conflict do nothing;

-- Resultado esperado:
--  select jsonb_array_length(public.desempenho_colaboradores(current_date - 30, current_date));  -- (como admin) 1 linha por usuário ativo
