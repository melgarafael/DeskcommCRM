-- manifest: índice `conversations (organization_id, id)` — a fila da devolução de handoff anda por `id` dentro da organização (#5905).
--
-- A varredura de retorno de handoff (`app/api/v1/cron/handoff-devolucao/route.ts`)
-- lia as conversas com `.limit(500)` e SEM ordenação nem cursor: o Postgres
-- devolvia o mesmo lote em toda rodada, e a elegibilidade (sessão com agente
-- publicado ou roteador ativo, modo "IA com o dono", relógio do último sinal) é
-- decidida depois, em TypeScript. Linha inelegível não é devolvida nem conta
-- como falha, então 500 conversas inelegíveis de uma organização ocupavam a
-- janela para sempre e a conversa vencida da outra nunca era examinada.
--
-- O conserto é uma fila ordenada por `id` com cursor durável por organização
-- (`watchdog_cursors`, `id > último lido`). Sem este índice, essa leitura
-- ordenada viraria varredura da tabela inteira ou leitura da PK filtrando
-- `organization_id` — a cada 5 minutos, em produção.
--
-- Sem CONCURRENTLY: o runner aplica em transação, e um índice inválido por
-- falha de build ficaria pulado pelo `if not exists` para sempre.
create index if not exists idx_conversations_org_id
  on public.conversations (organization_id, id);
