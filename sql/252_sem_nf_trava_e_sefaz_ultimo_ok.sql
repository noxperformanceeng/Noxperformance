-- ==========================================================================
-- 252 · Trava do "fechar sem NF" + registro da última busca da SEFAZ que deu certo
-- Achado em 15/12: 30 de 46 recebimentos de dezembro fechados SEM NF, vários minutos depois da chegada
-- (a regra combinada era esperar 1 dia). Três deles tinham NF na SEFAZ (PC-00115 = NF 10809, PC-00137 = NF 10881,
-- PC-00106 = NF 11930). A busca da SEFAZ falha muitas vezes ("Empty reply"), então o fechamento só vale
-- depois que a busca daquela empresa rodou com sucesso depois da conferência.
--
-- Regras do "sem NF" (almox_nf_cobranca, ação sem_nf), para quem não é administrador:
--   1. só depois de compras_config.nf_pendente_dias (hoje 1) dia(s) da conferência;
--   2. só se a busca de notas da SEFAZ daquela empresa deu certo depois da conferência.
-- Pedido marcado na OC como "fornecedor não emite NF" (sem_nf_declarado) não espera. Paulo e Leila (admin) não esperam.
-- ==========================================================================

alter table public.sefaz_dfe_controle add column if not exists ultimo_ok_em timestamptz;
comment on column public.sefaz_dfe_controle.ultimo_ok_em is 'Última consulta à SEFAZ que respondeu (138/137/656); erros de conexão não mudam';

-- última busca boa conhecida: quando a espera de 1 hora foi marcada (proxima_apos - 61 min)
update public.sefaz_dfe_controle set ultimo_ok_em = proxima_apos - interval '61 minutes'
 where ultimo_ok_em is null and proxima_apos is not null;

create or replace function public.almox_nf_cobranca(p_chegada bigint, p_acao text, p_data date default null::date, p_texto text default null::text)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare c public.almox_chegadas; p public.pedidos_compra; v_txt text := upper(trim(coalesce(p_texto, ''))); v_quem text; v_para uuid; v_forn text;
        v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; v_dias int; v_libera timestamptz; v_ok timestamptz;
begin
  if not (select public.pode('pagar', 'criar')) then raise exception 'Só o financeiro registra a cobrança da NF'; end if;
  select * into c from public.almox_chegadas where id = p_chegada for update;
  if c.id is null then raise exception 'Recebimento não encontrado'; end if;
  if c.conferido_em is not null then raise exception 'Esta entrada já foi resolvida'; end if;
  if c.conferencia_em is null then raise exception 'O material ainda não foi conferido'; end if;
  select * into p from public.pedidos_compra where id = c.pedido_id;
  select coalesce(nullif(nome_fantasia, ''), nome) into v_forn from public.fornecedores where id = p.fornecedor_id;
  select nome into v_quem from public.usuarios where id = auth.uid();
  if p_acao = 'cobrado' then
    if v_txt = '' then raise exception 'Escreva com quem falou e o que o fornecedor disse'; end if;
    if p_data is null or p_data < v_hoje then raise exception 'Informe até quando o fornecedor prometeu mandar a NF (hoje ou depois)'; end if;
    update public.almox_chegadas set nf_cobrado_em = now(), nf_cobrado_por = auth.uid(), nf_prometida_ate = p_data,
        nf_obs = concat_ws(E'\n', nf_obs, to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') || ' · ' || coalesce(v_quem, '') || ': COBRADO · PROMETEU ATÉ ' || to_char(p_data, 'DD/MM') || ' · ' || v_txt)
     where id = c.id;
    update public.recados set feito_em = now() where feito_em is null and link = 'pages/financeiro/contas-pagar.html?nfpend=' || c.id;
    perform public.pc_evento(p.id, 'nf_cobrada', 'NF cobrada do fornecedor por ' || coalesce(v_quem, '') || ' · prometida até ' || to_char(p_data, 'DD/MM/YYYY') || ' · ' || v_txt);
  elsif p_acao = 'pedir_comprador' then
    if v_txt = '' then raise exception 'Escreva o que o comprador deve fazer'; end if;
    v_para := coalesce(p.comprador_id, p.criado_por);
    if v_para is null or v_para = auth.uid() then raise exception 'Este pedido não tem comprador para avisar'; end if;
    insert into public.recados (de_id, para_id, texto, link, prazo)
    values (auth.uid(), v_para, 'COBRAR NF · ' || p.numero || ' · ' || coalesce(v_forn, '') || ' · o material já foi conferido e a NF não veio. ' || v_txt,
            'pages/compras/pedidos.html?abrir=' || p.id, v_hoje + 1);
    update public.almox_chegadas set nf_obs = concat_ws(E'\n', nf_obs, to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') || ' · ' || coalesce(v_quem, '') || ': PEDIU AO COMPRADOR · ' || v_txt)
     where id = c.id;
    perform public.pc_evento(p.id, 'nf_cobrada', coalesce(v_quem, '') || ' pediu ao comprador para cobrar a NF · ' || v_txt);
  elsif p_acao = 'sem_nf' then
    if length(v_txt) < 10 then raise exception 'Explique por que fica sem NF (ex.: fornecedor confirmou que não emite, compra de pessoa física)'; end if;
    if not public.eh_admin() and not coalesce(p.sem_nf_declarado, false) then
      select coalesce(nf_pendente_dias, 1) into v_dias from public.compras_config where id = 1;
      v_libera := c.conferencia_em + make_interval(days => coalesce(v_dias, 1));
      if now() < v_libera then
        raise exception 'Ainda não dá para fechar sem NF: a regra é esperar % dia(s) depois da conferência (libera em %). Até lá, cobre o fornecedor.',
          coalesce(v_dias, 1), to_char(v_libera at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI');
      end if;
      select ultimo_ok_em into v_ok from public.sefaz_dfe_controle where empresa_id = p.empresa_id;
      if v_ok is null or v_ok < c.conferencia_em then
        raise exception 'Ainda não dá para fechar sem NF: a busca de notas na SEFAZ desta empresa não rodou com sucesso depois da conferência (última busca boa: %). A nota pode estar lá. Tente mais tarde ou peça ao Paulo ou à Leila.',
          coalesce(to_char(v_ok at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'), 'nunca');
      end if;
    end if;
    perform public.almox_postar(c.id, null, v_txt || ' (DECIDIDO POR ' || coalesce(v_quem, '') || ')');
    perform public.pc_evento(p.id, 'sem_nf', 'Fechado SEM NF por ' || coalesce(v_quem, '') || ': ' || v_txt || ' · estoque atualizado');
  else raise exception 'Ação desconhecida'; end if;
end $function$;
