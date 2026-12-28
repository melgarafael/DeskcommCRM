-- manifest: **O pacote da LGPD sai pela rota de quem administra.** O bucket `lgpd-exports` não tem policy de leitura: o download é das rotas com `requireRole("admin")`, que assinam a URL com a service role.
--
-- 9789_pacote_lgpd_so_pela_rota
--
-- O bucket guarda o pacote do titular (`report.pdf`, `data.json`) e o atestado. O
-- pacote sai pela rota de quem administra: worker e rotas usam a service role, que
-- ignora RLS, e nenhum código do produto lê este bucket com a sessão da pessoa
-- ("leitura via signed URL only", EPIC-08).
--
-- A URL assinada vale até vencer.
--
-- Idempotente. Espelho em `supabase/baseline.sql`, no bloco da 0017.

drop policy if exists "tenant_read_lgpd_exports" on storage.objects;
