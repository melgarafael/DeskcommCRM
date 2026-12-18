-- manifest: índice `conversations (organization_id, id)` — a fila da devolução de handoff anda por `id` dentro da organização (#5905); o gatilho `fn_conversa_calcula_trava_do_contato` passa a replanejar a cada execução, para o índice novo não deixar a inserção em lote quadrática.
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

-- Com o índice acima, o plano genérico que o plpgsql guarda em cache para o
-- EXISTS de `fn_conversa_calcula_trava_do_contato` (gatilho
-- `trg_conversa_calcula_trava_do_contato`) passava a usar `(organization_id, id)`
-- numa tabela ainda sem ANALYZE, percorrendo a organização inteira a cada linha:
-- inserção em lote num único comando ficava quadrática (medido no #5931: 9.000
-- linhas em 13,3 s; com o plano por execução, 0,65 s). O plano por execução
-- volta a escolher o índice único (organização, contato, sessão).
alter function public.fn_conversa_calcula_trava_do_contato()
  set plan_cache_mode = force_custom_plan;
