-- =====================================================================
-- 284 · Leitura das respostas dos fornecedores: libera o robô e marca o início
--  · A função boletos-email precisa chamar estas quatro funções; pessoas continuam sem acesso a elas.
--  · Os pedidos de cancelamento começam em 04/01/2027 (ok do Paulo): liga às 8h50 de Brasília e a rotina se apaga.
--  Para desistir antes disso: select cron.unschedule('nox-ligar-cancelar');
-- =====================================================================
grant execute on function public.boletos_respostas_busca() to service_role;
grant execute on function public.boleto_resposta_contexto(text) to service_role;
grant execute on function public.boleto_resposta_gravar(text, timestamptz, text, boolean, jsonb, text, text) to service_role;
grant execute on function public.boletos_pedidos_pegar() to service_role;

select cron.schedule('nox-ligar-cancelar', '50 11 4 1 *', $c$update public.integracao_config set valor = 'sim' where chave = 'boletos_cancelar'; select cron.unschedule('nox-ligar-cancelar');$c$);
