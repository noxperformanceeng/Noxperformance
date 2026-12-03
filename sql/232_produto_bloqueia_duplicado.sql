-- =====================================================================
-- 232 · Cadastro de produto: não deixa duplicar (nem com cadastro inativo)
--  · O aviso "já existe produto parecido" só procurava produtos da MESMA origem. O parafuso
--    PARAFUSO ALLEN ABAULADO INOX M6X16MM foi cadastrado como "adquirido pronto" e o antigo (4000703,
--    inativo) era "matéria-prima": o aviso não apareceu. Agora procura em todas as origens, ativos e
--    inativos, com o idêntico primeiro.
--  · Trava no banco: ninguém consegue salvar um produto com a MESMA descrição de outro já cadastrado
--    (ativo ou inativo), MESMO COM AS PALAVRAS EM OUTRA ORDEM, acento, maiúscula, "MM" ou " - " diferentes
--    (PARAFUSO INOX ALLEN ABAULADO M6X16 = PARAFUSO ALLEN ABAULADO INOX M6X16MM). As medidas continuam na
--    ordem (M6X16 ≠ M16X6) e palavras como CHAPA, SAÍDA, ENTRADA, CORPO, SEM e COM ficam presas à seguinte
--    (PONTEIRA DUPLA CHAPA SIMPLES ≠ PONTEIRA SIMPLES CHAPA DUPLA). Conferido contra o cadastro inteiro:
--    só juntou produtos que são de fato o mesmo. A mensagem mostra o SKU existente e manda reativar em vez de criar outro.
--    Vale para cadastro novo e para quem trocar a descrição de um produto. Importações automáticas não
--    passam por essa trava (rodam sem usuário logado).
--  · Os produtos que já existem duplicados não mudam.
--  · Sem drop. Para desfazer: voltar produtos_parecidos e tirar o gatilho produtos_sem_duplicado.
-- =====================================================================

-- Chave da descrição: palavras em ordem alfabética + medidas na ordem em que aparecem
create or replace function public.produto_chave(t text) returns text
language sql immutable set search_path = public, extensions as $f$
  with tk as (select w, o, coalesce(lag(w) over (order by o), '') ant, lead(w) over (order by o) prox
                from unnest(public.produto_tokens(t)) with ordinality u(w, o)),
  b as (select case when w in ('CHAPA','SAIDA','ENTRADA','CORPO','SEM','COM') and prox is not null and prox !~ '\d' then w || '_' || prox else w end w, o
          from tk where not (ant in ('CHAPA','SAIDA','ENTRADA','CORPO','SEM','COM') and w !~ '\d'))
  select coalesce(string_agg(w, ' ' order by w) filter (where w !~ '\d'), '') || ' | '
      || coalesce(string_agg(replace(regexp_replace(w, '^(\d+(?:[.,]\d+)?)MM$', '\1'), ',', '.'), ' ' order by o) filter (where w ~ '\d'), '') from b   -- 1,20 = 1.20
$f$;
create index if not exists produtos_chave_idx on public.produtos (public.produto_chave(descricao));

-- Parecidos: qualquer origem; idêntico primeiro, depois ativos (p_tipo fica só para a ordem); cadastro recusado não conta
create or replace function public.produtos_parecidos(p_descricao text, p_tipo text, p_ignorar bigint default null)
returns table (id bigint, codigo text, descricao text, situacao text, nivel text)
language sql stable set search_path = public, extensions as $function$
  select p.id, p.codigo, p.descricao, p.situacao,
         case when public.produto_chave(p.descricao) = public.produto_chave(p_descricao) then 'identico' else public.produto_nivel_duplicado(p_descricao, p.descricao) end
  from public.produtos p
  where p.id is distinct from p_ignorar and p.tipo <> 'despesa' and p.aprovacao <> 'recusado'   -- recusado (ex.: duplicado já resolvido) não conta
    and (public.produto_chave(p.descricao) = public.produto_chave(p_descricao)
         or (p.descricao_norm operator(extensions.%) public.texto_norm(p_descricao)
             and extensions.similarity(p.descricao_norm, public.texto_norm(p_descricao)) >= 0.55
             and public.produto_numeros(p.descricao) = public.produto_numeros(p_descricao)
             and public.produto_nivel_duplicado(p_descricao, p.descricao) is not null))
  order by (public.produto_chave(p.descricao) = public.produto_chave(p_descricao)) desc, (p.situacao = 'ativo') desc, (p.tipo = p_tipo) desc
  limit 5
$function$;

-- Trava: mesma descrição de outro produto (ativo ou inativo) não salva
create or replace function public.produtos_sem_duplicado()
returns trigger language plpgsql set search_path = public as $function$
declare o record;
begin
  if auth.uid() is null then return new; end if;                          -- importações e rotinas do sistema
  if tg_op = 'UPDATE' and public.produto_chave(new.descricao) is not distinct from public.produto_chave(old.descricao) then return new; end if;
  select p.codigo, p.situacao into o from public.produtos p
   where public.produto_chave(p.descricao) = public.produto_chave(new.descricao) and p.id is distinct from new.id and p.tipo <> 'despesa' and p.aprovacao <> 'recusado'
   order by (p.situacao = 'ativo') desc limit 1;
  if found then
    raise exception 'Já existe o produto % com esta mesma descrição (mesmo com as palavras em outra ordem)%. %', coalesce(o.codigo, '(sem código)'),
      case when o.situacao = 'inativo' then ' (inativo)' else '' end,
      case when o.situacao = 'inativo' then 'Reative esse cadastro em vez de criar outro.' else 'Use esse cadastro.' end;
  end if;
  return new;
end $function$;

do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'produtos_sem_duplicado' and tgrelid = 'public.produtos'::regclass) then
    create trigger produtos_sem_duplicado before insert or update of descricao on public.produtos
      for each row execute function public.produtos_sem_duplicado();
  end if;
end $$;
