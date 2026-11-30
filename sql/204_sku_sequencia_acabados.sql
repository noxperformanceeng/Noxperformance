-- =====================================================================
-- 204 · SKU automático para defletor, tubo d'água, pressurização e downpipe
--  · Na tela de Produtos, o botão "Gerar" do código passa a sugerir o próximo SKU livre também para
--    produtos fabricados pela NOX destes grupos:
--      Defletor                     → DF-072 (DF- + 3 dígitos)
--      Tubo d'água                  → NXTD032
--      Pressurização e acessórios   → PRESS007
--      Downpipe e tubos de escape   → NOXDP010
--    O próximo número olha produtos, Tiny, anúncios, pedidos de venda e compatibilidades (nunca repete).
--  · Ponteira e abafador continuam com o código digitado (o código leva as medidas da peça).
--  · Cria o grupo "Tubo d'água" no cadastro de grupos (já existia nos produtos, mas não aparecia na lista)
--    e passa para ele os tubos d'água (NXTD) que estavam em "Pressurização e acessórios".
--  · Sem drop. Para desfazer: voltar a função produtos_proximo_codigo(text, text) da versão anterior.
-- =====================================================================

-- Grupo "Tubo d'água" no cadastro de grupos
insert into public.produto_grupos (nome, tipo_produto, descricao, situacao)
select 'Tubo d''água', 'acabado', 'Tubos d''água inox fabricados pela NOX', 'ativo'
where not exists (select 1 from public.produto_grupos where nome = 'Tubo d''água');

-- Tubos d'água (NXTD) que estavam no grupo de pressurização
update public.produtos set grupo = 'Tubo d''água'
 where upper(codigo) ~ '^NXTD' and grupo = 'Pressurização e acessórios';

-- Maior número já usado num prefixo, em qualquer lugar do sistema (interna)
create or replace function public.sku_maior_numero(p_prefixo text) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(max(substring(c from '^' || p_prefixo || '-?0*(\d{1,6})')::int), 0) from (
    select upper(trim(codigo)) c from public.produtos
    union all select upper(trim(resumo->>'codigo')) from public.tiny_brutos where recurso = 'produtos'
    union all select upper(trim(sku)) from public.anuncios
    union all select upper(trim(sku)) from public.pedidos_venda_itens
    union all select upper(trim(sku)) from public.compatibilidades) z
  where c ~ ('^' || p_prefixo || '-?\d')
$$;
revoke execute on function public.sku_maior_numero(text) from public, anon, authenticated;

create or replace function public.produtos_proximo_codigo(p_tipo text, p_grupo text)
 returns text language plpgsql stable security definer set search_path = public as $function$
declare v_max int; v_g text := upper(trim(coalesce(p_grupo, ''))); v_pre text; v_sep text := '';
begin
  if not (public.pode('produtos', 'criar')) then raise exception 'Sem permissão para cadastrar produtos'; end if;
  if p_tipo = 'semiacabado' and v_g = 'USINAGEM' then
    select coalesce(max(n), 0) + 1 into v_max from (
      select substring(upper(codigo) from 3)::int n from public.produtos where upper(codigo) ~ '^NX\d{1,3}$'
      union all
      select substring(upper(trim(resumo->>'codigo')) from 3)::int from public.tiny_brutos
       where recurso = 'produtos' and upper(trim(resumo->>'codigo')) ~ '^NX\d{1,3}$') z
     where n < 300;
    return 'NX' || v_max;
  end if;
  if v_g = 'DESENVOLVIMENTO (P&D)' then
    select coalesce(max(substring(upper(codigo) from 3)::int), 0) + 1 into v_max
      from public.produtos where upper(codigo) ~ '^PD\d{1,6}$';
    return 'PD' || lpad(v_max::text, 3, '0');
  end if;
  -- produtos fabricados pela NOX com SKU em sequência (204)
  if p_tipo in ('acabado', 'kit') then
    v_pre := case v_g when 'DEFLETOR' then 'DF' when 'TUBO D''ÁGUA' then 'NXTD'
                      when 'PRESSURIZAÇÃO E ACESSÓRIOS' then 'PRESS' when 'DOWNPIPE E TUBOS DE ESCAPE' then 'NOXDP' end;
    if v_pre is not null then
      if v_pre = 'DF' then v_sep := '-'; end if;
      return v_pre || v_sep || lpad((public.sku_maior_numero(v_pre) + 1)::text, 3, '0');
    end if;
  end if;
  return public.produtos_proximo_codigo(p_tipo);
end $function$;
