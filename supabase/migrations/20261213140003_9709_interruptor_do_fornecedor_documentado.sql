-- manifest: documenta organizations.settings.routing.distribuir_contato_fornecedor (#3937, o resto) — comentário de catálogo, sem DDL e sem backfill; a chave nasce ausente e ausente = desligado.
--
-- ## O que esta migration NÃO faz, de propósito
--
-- Nenhum DDL e nenhum backfill. A chave mora no jsonb
-- `organizations.settings.routing`, e o DEFAULT dela é a AUSÊNCIA: o worker
-- (`lib/routing/worker.ts`) lê a configuração com `routingConfigSchema`, cujo
-- `.default(false)` transforma chave ausente em `false` — fornecedor fora do
-- rodízio, o comportamento de quem já está em produção.
--
-- Escrever `false` em toda organização existente seria backfill decorativo: o
-- mesmo estado que a ausência já produz, com uma escrita em cada linha do
-- tenant para não mudar nada. E escrever `true` mudaria o comportamento de
-- quem nunca pediu — o oposto do que a issue pede.
--
-- ## Por que a migration existe então
--
-- Num self-host, o que não está no catálogo não existe: quem administra o banco
-- à mão (o caminho que a doutrina registra como o único fora da tela) precisa
-- achar a chave pelo nome. O comentário da coluna é o registro que sobrevive ao
-- `update.sh` — a mesma forma já usada em `organizations.currency`.
--
-- A tela (Configurações → Distribuição de atendimento) é o caminho normal, e a
-- rota `/api/v1/settings/routing` é a terceira porta. As três dizem a MESMA
-- coisa: `boolean`, ausente = `false`.

comment on column public.organizations.settings is
  'Configuração da organização em jsonb. Entre as chaves: routing.mode (manual | round_robin | load), routing.distribuir_contato_fornecedor (boolean, AUSENTE = false — ligado, o contato de contact_type fornecedor entra no rodízio como qualquer cliente; desligado, ele fica sem dono na fila da Central, #3937), visibility_mode e crm. Chave ausente é sempre o comportamento de fábrica: nenhuma delas precisa ser escrita para valer.';
