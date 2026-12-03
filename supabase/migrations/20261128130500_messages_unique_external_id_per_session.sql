-- Permite que múltiplas sessões/canais da mesma organização (ex: 2 números no mesmo grupo)
-- gravem a mesma mensagem (mesmo external_id) sem colidir na deduplicação global.
ALTER TABLE public.messages
  DROP CONSTRAINT IF EXISTS messages_org_external_id_unique;

ALTER TABLE public.messages
  ADD CONSTRAINT messages_org_session_external_id_unique
  UNIQUE (organization_id, channel_session_id, external_id)
  DEFERRABLE INITIALLY DEFERRED;
