-- =====================================================================
-- 248 · Extrato do Itaú 37 volta a entrar sozinho
--
-- O que estava errado: desde 09/12 a busca automática do extrato do Itaú 37
-- parava com "Sem permissão para conciliar". Quando chega no banco uma entrada
-- que fecha com um saque do Mercado Pago já registrado (ex.: R$ 12.325,82 de
-- 08/12), o sistema tenta conciliar essa transferência na hora. Só que a busca
-- do Itaú roda sem usuário logado, e a trava de permissão barrava tudo: a página
-- inteira do extrato deixava de ser gravada (faltam linhas de 08 e 09/12).
--
-- O que muda: a rotina que confere as transferências (transferencias_confrontar)
-- passa a valer como rotina do sistema, igual à das 9h (mesma marca usada nos
-- SQL 041/175/247). Usuário logado continua precisando da própria permissão.
-- Nenhuma tela muda. Na próxima busca (a cada 2 h) o Itaú 37 recupera o que
-- faltou desde 05/12, sem duplicar (cada linha tem identificador único).
--
-- Para desfazer: reaplicar a versão anterior da função (SQL 076).
-- =====================================================================

create or replace function public.transferencias_confrontar(p_conta bigint default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare t record; e bigint; n int := 0;
  v_be_antes text := current_setting('nox.baixa_extrato', true);
begin
  perform set_config('nox.baixa_extrato', 'sim', true);   -- rotina do sistema
  for t in select * from public.transferencias_contas where situacao = 'aguardando_entrada' and (p_conta is null or conta_destino_id = p_conta) order by data, id for update loop
    select x.id into e from public.extrato_lancamentos x
     where x.conta_bancaria_id = t.conta_destino_id and x.conciliacao = 'pendente' and abs(x.valor - t.valor) < 0.005
       and x.data between t.data and t.data + 5
     order by x.data, x.id limit 1 for update skip locked;
    if e is null then continue; end if;
    update public.extrato_lancamentos set conciliacao = 'conciliado', titulo_receber_id = t.titulo_receber_id, recebimento_id = t.recebimento_id,
           categoria_financeira_id = (select categoria_financeira_id from public.titulos_receber where id = t.titulo_receber_id),
           conciliado_em = now(), observacoes = concat_ws(' · ', observacoes, 'Entrada da transferência #' || t.id) where id = e;
    update public.recebimentos set conciliado = true, conciliado_em = now(), data_recebimento = (select data from public.extrato_lancamentos where id = e) where id = t.recebimento_id;
    update public.transferencias_contas set situacao = 'conciliada', extrato_entrada_id = e where id = t.id;
    n := n + 1;
  end loop;
  perform set_config('nox.baixa_extrato', coalesce(v_be_antes, ''), true);
  return n;
end $$;

revoke execute on function public.transferencias_confrontar(bigint) from public, anon, authenticated;
