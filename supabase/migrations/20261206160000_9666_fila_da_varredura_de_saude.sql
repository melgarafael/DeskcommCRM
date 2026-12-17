-- manifest: coluna `channel_sessions.health_probe_at` — a vez da sessão na fila da varredura de saúde (#5722)
--
-- A varredura de saúde (`app/api/v1/cron/channel-health/route.ts`) lia as
-- sessões não arquivadas com `.limit(50)` e NENHUMA ordenação: o Postgres
-- devolvia o mesmo lote em toda rodada, e uma conexão de outra organização
-- ficou com o transporte em `FAILED` e a coluna em `WORKING` por três rodadas
-- seguidas — o vigia não pode avisar de uma queda que nunca observou.
--
-- A fila não pode morar em `last_health_check_at`: essa coluna significa
-- "última verificação BEM-SUCEDIDA" e tem leitores (a tela de Conexões mostra a
-- idade dela e a ferramenta MCP `crm_get_channel_status` a entrega aos
-- agentes). Carimbá-la antes da pergunta faria um transporte fora do ar
-- aparecer como "Verificado agora"; carimbá-la só no sucesso deixaria na
-- cabeça, para sempre, a sessão que nunca responde.
--
-- `health_probe_at` é a POSIÇÃO na fila: carimbada a cada TENTATIVA (inclusive
-- quando a sonda lança, volta `reachable:false` ou sai antes da pergunta), e
-- ordenada com NULLS FIRST — quem nunca foi sondado é a cabeça. A vez mora nas
-- LINHAS, não num cursor em memória: sobrevive ao reinício do agendador.
--
-- Nula por padrão e sem backfill: `null` é exatamente "nunca sondada nesta
-- fila", que é a cabeça. Nenhuma linha existente muda de comportamento.
--
-- O índice parcial é a ordem da consulta da rodada (`archived_at is null` é o
-- único filtro da leitura). Não usa CONCURRENTLY: o runner aplica em transação,
-- e índice inválido por falha de build ficaria pulado pelo `if not exists`.
alter table public.channel_sessions
  add column if not exists health_probe_at timestamp with time zone;

create index if not exists idx_channel_sessions_probe_fila
  on public.channel_sessions (health_probe_at, id)
  where archived_at is null;

comment on column public.channel_sessions.health_probe_at is
  'A vez da sessão na fila da varredura de saúde: carimbada a cada TENTATIVA de sonda (inclusive a que lança ou não responde). NULL = nunca sondada, a cabeça da fila. NÃO é "última verificação bem-sucedida" — essa é last_health_check_at.';
