-- =====================================================================
-- 263 · Tiny: leituras automáticas desligadas
--  · Desde 27/11 ninguém lança mais nada no Tiny (orçamentos, pedidos, contas a pagar e a receber são
--    feitos só no sistema). Em 22/12/2026 o Paulo confirmou que o Tiny está totalmente sem uso.
--  · Desliga os 11 agendamentos que liam o Tiny todo dia (contas a pagar, contas a receber, pedidos, notas
--    de entrada e produtos, das duas empresas). Assim a leitura também não reabre nem altera títulos que
--    já foram ajustados no sistema.
--  · Nada é apagado: os dados que vieram do Tiny ficam, e a função tiny-sync continua publicada.
--  · Desfazer: cron.alter_job(<jobid>, active := true) em cada agendamento "nox-tiny-…".
-- =====================================================================
do $$
declare j record;
begin
  for j in select jobid from cron.job where jobname like 'nox-tiny-%' and active loop
    perform cron.alter_job(j.jobid, active := false);
  end loop;
end $$;
