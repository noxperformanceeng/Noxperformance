-- =====================================================================
-- 220 · Tela "WhatsApp e Instagram" liberada para os perfis Comercial e RH
-- Testado o Instagram Direct (01/12), a tela volta para a equipe comercial
-- e para o RH (Kawane), ambos podendo ver e responder conversas. Decisão do Paulo: o Pós-venda NÃO tem acesso.
-- (No 218 os dois perfis foram previstos; as permissões foram retiradas durante o teste.)
-- =====================================================================

insert into public.permissoes (perfil_id, modulo_id, nivel) values
  ('comercial', 'atendimento', 'alterar'),
  ('rh', 'atendimento', 'alterar')
on conflict do nothing;
