-- =====================================================================
-- 231 · Produto novo: devolver para correção (sem recusar)
--  · Além de Aprovar e Recusar, o master pode "Devolver para correção" um produto novo, escrevendo o que falta
--    (ex.: "INFORMAR A MEDIDA DA PINÇA: 3/4 PARA TUBO 3/4"). O cadastro continua lá, nada se perde.
--  · Quem cadastrou recebe um recado do master com o texto e o link do produto (pode responder no recado).
--  · O produto sai da lista do master enquanto espera a correção. Quando quem cadastrou corrige e salva,
--    ele volta sozinho para "aguardando aprovação".
--  · Quem cadastrou consegue corrigir o próprio produto enquanto ele ainda não foi aprovado, mesmo tendo
--    acesso só de "criar" (ex.: Caio). Produto já aprovado continua exigindo acesso de alterar.
--  · Só acrescenta colunas e funções; sem drop. Para desfazer: não usar o botão (colunas ficam vazias).
-- =====================================================================

alter table public.produtos add column if not exists correcao_motivo text;
alter table public.produtos add column if not exists correcao_em timestamptz;
alter table public.produtos add column if not exists correcao_por uuid references auth.users(id);

-- Master devolve para correção: grava o motivo e manda recado para quem cadastrou
create or replace function public.produto_devolver(p_ids bigint[], p_mensagem text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_msg text := upper(nullif(trim(coalesce(p_mensagem, '')), '')); p record; n int := 0;
begin
  if not (select public.eh_admin()) then raise exception 'Só o master devolve cadastro para correção'; end if;
  if v_msg is null then raise exception 'Escreva o que precisa ser corrigido'; end if;
  for p in select id, codigo, descricao, criado_por from public.produtos
            where id = any(p_ids) and aprovacao in ('pendente', 'recusado') loop
    if p.criado_por is null then raise exception 'O produto % não tem quem cadastrou (veio de importação): corrija você mesmo', coalesce(p.codigo, p.id::text); end if;
    update public.produtos set aprovacao = 'pendente', correcao_motivo = v_msg, correcao_em = now(), correcao_por = auth.uid(),
           aprovacao_motivo = null where id = p.id;
    insert into public.recados (de_id, para_id, texto, link, prazo)
    values (auth.uid(), p.criado_por,
            left('CADASTRO DE PRODUTO PARA CORRIGIR: ' || coalesce(p.codigo, 'SEM CÓDIGO') || ' · ' || p.descricao || E'\n' || v_msg
                 || E'\nAbra o produto, corrija e clique em Salvar: ele volta sozinho para aprovação.', 2000),
            'pages/cadastros/produtos.html?abrir=' || p.id, (now() at time zone 'America/Sao_Paulo')::date);
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'Nenhum dos produtos está aguardando aprovação'; end if;
  return n;
end $$;
revoke execute on function public.produto_devolver(bigint[], text) from public, anon;
grant execute on function public.produto_devolver(bigint[], text) to authenticated;

-- Proteção da aprovação: quem não é master não mexe nos campos de correção; ao salvar um produto devolvido,
-- a correção é dada como feita e o produto volta para a fila do master
create or replace function public.produto_aprovacao_protege()
returns trigger language plpgsql set search_path = public as $function$
begin
  if auth.uid() is not null and not (select public.eh_admin()) then
    if old.correcao_em is not null then
      new.correcao_motivo := null; new.correcao_em := null; new.correcao_por := null;
    else
      new.correcao_motivo := old.correcao_motivo; new.correcao_em := old.correcao_em; new.correcao_por := old.correcao_por;
    end if;
  end if;
  -- reenvio: produto recusado e corrigido por quem não é master volta para aprovação
  if auth.uid() is not null and old.aprovacao = 'recusado' and new.aprovacao = 'recusado' and not (select public.eh_admin()) then
    new.aprovacao := 'pendente'; return new;
  end if;
  if auth.uid() is not null and new.aprovacao is distinct from old.aprovacao and not (select public.eh_admin()) then
    raise exception 'Só o master aprova ou recusa produto novo';
  end if;
  -- aprovado ou recusado pelo master: a correção pedida deixa de valer
  if new.aprovacao is distinct from 'pendente' then new.correcao_motivo := null; new.correcao_em := null; new.correcao_por := null; end if;
  return new;
end $function$;

-- Nível de acesso dos cadastros: quem cadastrou um produto pode corrigi-lo enquanto ele não foi aprovado
create or replace function public.nivel_cadastro()
returns trigger language plpgsql set search_path = public as $function$
declare m text := tg_argv[0]; v_sit_old text; v_sit_new text;
begin
  if current_user <> 'authenticated' or auth.uid() is null then return coalesce(new, old); end if;
  if tg_op = 'INSERT' then
    if not public.pode(m, 'criar') then raise exception 'Sem permissão para incluir nesta tela (peça ao administrador)'; end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if not public.pode(m, 'total') then raise exception 'Sem permissão para excluir nesta tela (peça ao administrador)'; end if;
    return old;
  end if;
  if not public.pode(m, 'alterar')
     and not (m = 'produtos' and public.pode(m, 'criar') and (to_jsonb(old)->>'criado_por') = auth.uid()::text
              and (to_jsonb(old)->>'aprovacao') in ('pendente', 'recusado')) then
    raise exception 'Sem permissão para alterar registros nesta tela (só incluir novos)';
  end if;
  v_sit_old := to_jsonb(old)->>'situacao'; v_sit_new := to_jsonb(new)->>'situacao';
  if v_sit_old is distinct from v_sit_new and (v_sit_new in ('inativo','desligado','cancelado') or v_sit_old in ('inativo','desligado','cancelado'))
     and not public.pode(m, 'total') then
    raise exception 'Sem permissão para inativar/reativar nesta tela (peça ao administrador)';
  end if;
  return new;
end $function$;

-- Aprovações pendentes do master: produto devolvido para correção sai da lista até ser corrigido
do $$ declare d text; v_velho text := $x$from public.produtos p left join public.usuarios u on u.id = p.criado_por where p.aprovacao = 'pendente';$x$;
begin
  d := pg_get_functiondef('public.minhas_aprovacoes()'::regprocedure);
  if position('p.correcao_em is null' in d) = 0 then
    if position(v_velho in d) = 0 then raise exception 'minhas_aprovacoes mudou: revisar 231'; end if;
    execute replace(d, v_velho, replace(v_velho, $x$where p.aprovacao = 'pendente';$x$, $x$where p.aprovacao = 'pendente' and p.correcao_em is null;$x$));
  end if;
end $$;
