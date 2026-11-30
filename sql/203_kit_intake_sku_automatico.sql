-- =====================================================================
-- 203 · Kit intake com SKU automático (cadastro feito pelo Caio / comercial)
--  · Botão "+ Novo kit intake" na tela de Produtos: informa o carro/motor, se vem com defletor e quais
--    versões de filtro existem (sem filtro, filtro NOX, filtro K&N). O sistema escolhe o número e cria
--    todas as versões de uma vez, com SKU e descrição no padrão. Ninguém digita SKU.
--  · Padrão do SKU (o mesmo que já existe):
--      ITK<nº>      sem filtro, sem defletor      ITKD<nº>      sem filtro + defletor
--      ITKF<nº>     filtro NOX, sem defletor      ITKFD<nº>     filtro NOX + defletor
--      ...KN no fim = filtro K&N (ex.: ITKFD098KN). Daqui pra frente K&N é sempre "KN" (os antigos com "K" ficam).
--    O <nº> (3 dígitos) é o carro/aplicação: o mesmo em todas as versões. Carro novo = maior número já usado + 1
--    (olha produtos, Tiny, anúncios, pedidos de venda e compatibilidades, para nunca repetir).
--  · Também dá para acrescentar uma versão nova a um intake que já existe (ex.: faltava o K&N do 097).
--  · O cadastro feito por quem não é master continua indo para aprovação (Paulo/Leila).
--  · Sem drop e sem mudar tabela. Para desfazer: basta não usar o botão (as funções ficam sem uso).
-- =====================================================================

-- Todos os SKUs de intake já usados em qualquer lugar do sistema (interna; lê Tiny e anúncios por quem cadastra)
create or replace function public.intake_skus_usados() returns table (codigo text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.pode('produtos', 'criar') then raise exception 'Sem permissão para cadastrar produtos'; end if;
  return query
  select distinct c from (
    select upper(trim(p.codigo)) c from public.produtos p
    union all select upper(trim(t.resumo->>'codigo')) from public.tiny_brutos t where t.recurso = 'produtos'
    union all select upper(trim(a.sku)) from public.anuncios a
    union all select upper(trim(i.sku)) from public.pedidos_venda_itens i
    union all select upper(trim(x.sku)) from public.compatibilidades x) z
  where c ~ '^ITK';
end $$;
revoke execute on function public.intake_skus_usados() from public, anon;
grant execute on function public.intake_skus_usados() to authenticated;

-- Número (3 dígitos) de um SKU de intake: ITKFD097KN → 97; ITKFD25K → 25
create or replace function public.intake_numero(p_codigo text) returns int
language sql immutable set search_path = public as $$
  select nullif(substring(upper(p_codigo) from '^ITK(?:FD|F|D)?0*(\d{1,4})'), '')::int
$$;

-- Prévia (p_criar = false) ou criação (p_criar = true) das versões de um kit intake.
--  p_carro: carro/motor como vai na descrição (ex.: CHEVROLET SONIC 1.6 16V)
--  p_versoes: 'sem' (sem filtro), 'nox' (filtro NOX), 'kn' (filtro K&N)
--  p_numero: vazio = carro novo (próximo número); preenchido = acrescentar versão a um intake existente
-- Roda com o usuário logado (security invoker): valem as permissões, a aprovação do master e a auditoria.
create or replace function public.produtos_kit_intake(p_carro text, p_defletor boolean, p_versoes text[],
  p_numero int default null, p_criar boolean default false)
returns table (codigo text, descricao text, situacao text, produto_id bigint)
language plpgsql security invoker set search_path = public as $$
#variable_conflict use_column
declare
  v_carro text := upper(regexp_replace(trim(coalesce(p_carro, '')), '\s+', ' ', 'g'));
  v_num int := p_numero; v text; v_cod text; v_desc text; v_id bigint; v_usados text[]; v_lista text[];
begin
  if not public.pode('produtos', 'criar') then raise exception 'Sem permissão para cadastrar produtos (peça ao administrador)'; end if;
  v_carro := regexp_replace(v_carro, '^INTAKE\s+', '');                    -- "INTAKE" já entra sozinho
  if length(v_carro) < 3 then raise exception 'Informe o carro / motor do intake'; end if;
  if coalesce(array_length(p_versoes, 1), 0) = 0 then raise exception 'Marque ao menos uma versão (sem filtro, filtro NOX ou filtro K&N)'; end if;
  if exists (select 1 from unnest(p_versoes) x where x not in ('sem', 'nox', 'kn')) then raise exception 'Versão inválida'; end if;
  if p_criar then perform pg_advisory_xact_lock(hashtext('produtos_kit_intake')); end if;   -- dois cadastros ao mesmo tempo não pegam o mesmo número

  select array_agg(u.codigo) into v_usados from public.intake_skus_usados() u;
  v_usados := coalesce(v_usados, '{}');
  if v_num is null then
    select coalesce(max(public.intake_numero(c)), 0) + 1 into v_num from unnest(v_usados) c;
  elsif v_num < 1 or v_num > 999 or not exists (select 1 from unnest(v_usados) c where public.intake_numero(c) = v_num) then
    raise exception 'Não existe intake com o número %', v_num;
  end if;

  select array_agg(x order by array_position(array['sem','nox','kn'], x)) into v_lista from (select distinct unnest(p_versoes) x) q;
  foreach v in array v_lista loop
    v_cod := 'ITK' || case when v = 'sem' then '' else 'F' end || case when p_defletor then 'D' else '' end
             || lpad(v_num::text, 3, '0') || case when v = 'kn' then 'KN' else '' end;
    v_desc := 'INTAKE ' || v_carro || case when p_defletor then ' + DEFLETOR' else '' end || ' - '
             || case v when 'sem' then 'SEM FILTRO' when 'nox' then 'FILTRO NOX' else 'FILTRO K&N' end;
    v_id := null;
    if v_cod = any (v_usados) or (v = 'kn' and (left(v_cod, -2) || 'K') = any (v_usados)) then
      codigo := v_cod; descricao := v_desc; situacao := 'já existe'; produto_id := null; return next; continue;
    end if;
    if p_criar then
      insert into public.produtos (codigo, descricao, tipo, grupo, unidade, ncm, situacao, controla_estoque, origem)
      values (v_cod, v_desc, 'acabado', 'Intake', 'UN', '84213100', 'ativo', true, 'erp')
      returning id into v_id;
    end if;
    codigo := v_cod; descricao := v_desc; situacao := case when p_criar then 'criado' else 'novo' end; produto_id := v_id;
    return next;
  end loop;
end $$;
revoke execute on function public.produtos_kit_intake(text, boolean, text[], int, boolean) from public, anon;
grant execute on function public.produtos_kit_intake(text, boolean, text[], int, boolean) to authenticated;

-- Intakes existentes por número (para "acrescentar versão"): número + uma descrição de referência
create or replace function public.intake_familias() returns table (numero int, descricao text, skus text)
language sql stable security invoker set search_path = public as $$
  select public.intake_numero(p.codigo), (array_agg(p.descricao order by p.situacao = 'ativo' desc, length(p.codigo)))[1],
         string_agg(p.codigo, ' · ' order by p.codigo)
    from public.produtos p where p.codigo ~* '^ITK' and public.intake_numero(p.codigo) is not null
   group by 1 order by 1
$$;
revoke execute on function public.intake_familias() from public, anon;
grant execute on function public.intake_familias() to authenticated;
