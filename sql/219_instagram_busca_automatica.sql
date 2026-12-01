-- =====================================================================
-- 219 · Instagram Direct: busca automática a cada minuto
-- O aviso automático da Meta (webhook) do Instagram não está chegando.
-- Para não depender dele, o sistema passa a buscar as mensagens novas do
-- Direct a cada minuto e grava na tela "WhatsApp e Instagram" e no CRM.
-- A mesma mensagem nunca entra duas vezes (código da Meta), então, quando o
-- aviso voltar a funcionar, os dois convivem sem duplicar.
-- Não cria tabela nem muda permissões. Para desligar: cron.unschedule('meta_buscar_instagram').
-- =====================================================================

do $$
begin
  if not exists (select 1 from cron.job where jobname = 'meta_buscar_instagram') then
    perform cron.schedule(
      'meta_buscar_instagram',
      '* * * * *',
      $c$select public.integracao_disparar('meta-webhook', '{"acao":"buscar_ig"}'::jsonb)$c$
    );
  end if;
end $$;
