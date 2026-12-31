-- =====================================================================
-- 280 · A data programada acompanha o vencimento, e só fica diferente quando alguém reprograma
--  · Ao lançar uma compra, o sistema já preenchia "programado para" com o vencimento calculado. Quando alguém acertava o
--    vencimento pelo boleto, essa data ficava parada, e a conta aparecia em janeiro mesmo vencendo em dezembro.
--  · Agora, se ninguém escolheu outra data, a programada muda junto com o vencimento. Data escolhida por uma pessoa não muda:
--    na tela ela sai de Vencidas e leva a tarja "Reprogramada", com o vencimento original.
--  · Acerta as contas em aberto que já estavam assim (só as que ninguém programou: confere na auditoria).
--  · Não altera vencimento, valor nem pagamento.
--  Para voltar atrás: as datas antigas ficam na auditoria de titulos_pagar.
-- =====================================================================

create or replace function public.titulo_programada_acompanha() returns trigger language plpgsql set search_path = public as $$
begin
  if new.data_programada is not distinct from old.data_programada and old.data_programada = old.data_vencimento then new.data_programada := new.data_vencimento; end if;
  return new;
end $$;
revoke execute on function public.titulo_programada_acompanha() from public, anon, authenticated;
-- roda depois do a_vencimento_boleto (ordem alfabética), que pode ter trocado o vencimento pelo do código de barras
create or replace trigger a_vencimento_programada before update of data_vencimento, codigo_barras, valor on public.titulos_pagar
  for each row when (old.situacao in ('aberto', 'programado', 'parcial')) execute function public.titulo_programada_acompanha();

update public.titulos_pagar t set data_programada = t.data_vencimento
 where t.situacao in ('aberto', 'programado', 'parcial') and t.data_programada <> t.data_vencimento
   -- nasceu com programada = vencimento e ninguém mexeu na programada desde então
   and exists (select 1 from public.auditoria a where a.tabela = 'titulos_pagar' and a.registro::text = t.id::text and a.acao = 'incluiu'
                and a.depois->>'data_programada' = a.depois->>'data_vencimento' and a.depois->>'data_programada' = t.data_programada::text)
   and not exists (select 1 from public.auditoria a where a.tabela = 'titulos_pagar' and a.registro::text = t.id::text and a.acao <> 'incluiu'
                and a.antes->>'data_programada' is distinct from a.depois->>'data_programada');
