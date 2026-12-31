-- manifest: **O e-mail da ficha e a prévia da conversa ganham o índice de trigrama que faltava — os dois braços de busca que ainda obrigavam a ler a tabela inteira no caminho do token (#4326, item 4).** Medido num Postgres descartável (pg15) com o baseline e 40 mil contatos + 20 mil conversas numa organização: a busca de contatos do MCP (`crm_search_contacts`, `contacts/_handler.ts`, cliente de service role) monta um `or` de quatro braços — `busca_sem_acento like`, **`email ilike`**, `phone_number ilike` e `endereco_sem_acento like` — e **um braço sem índice derruba o `BitmapOr` inteiro**: o plano era `Seq Scan on contacts`, `Rows Removed by Filter: 40000`, **51,3 ms**, para devolver 1 ficha. Com `idx_contacts_email_trgm`, o mesmo SQL vira `BitmapOr` sobre os quatro índices de trigrama em **0,19 ms** (267× menos), mesmo resultado, byte a byte. A busca do Inbox pelo token (`conversations/_handler.ts`) tem a mesma forma sobre `last_message_preview`: `Seq Scan on conversations`, `Rows Removed by Filter: 19999`, **9,2 ms** → `BitmapOr` com `idx_conversations_preview_trgm` em **0,09 ms**, mesmo conjunto de conversas. Estes dois índices fecham a lista do item 4: os de telefone (`contacts.phone_number`, `contact_phones.phone_number`) entraram na 9421 e o do nome já existia desde a 9098; o texto das mensagens entrou na 9644 (`idx_messages_body_trgm`). **O que este bloco NÃO faz, e não dá para prometer aqui:** sob `authenticated` (a tela), `like`/`ilike` não são `leakproof` e o planejador segue sem usar índice antes da política — medido, 60,6 ms e 753 ms, os MESMOS números de antes. Levar o casamento de e-mail para fora da RLS é a fatia da busca de Contatos/seletores já declarada na 9421 (precisa das flags `?pessoais`/`_sem_agenda`), e a prévia exigiria reimplementar `fn_conversation_scope` fora da política — mudança de autorização, fora deste PR. Custo aceito: GIN em `last_message_preview` é mantido a cada mensagem nova da conversa; o ganho medido é do caminho do agente/MCP, que é o que hoje lê a organização inteira.

-- 9710 — o e-mail da ficha e a prévia da conversa têm índice de trigrama (#4326, item 4).
--
-- ═══ O DEFEITO MEDIDO ═══
--
-- Baseline aplicado num Postgres descartável (pg15), uma organização com 40 mil
-- contatos e 20 mil conversas. As consultas são as que os handlers montam, com o
-- cliente de service role (o caminho do token de integração / MCP):
--
--   busca de contatos, termo que casa 1 pelo E-MAIL:
--     Limit  ->  Seq Scan on contacts
--                Filter: (busca_sem_acento ~~ '%…%' OR email ~~* '%…%'
--                         OR phone_number ~~* '%…%' OR endereco_sem_acento ~~ '%…%')
--                Rows Removed by Filter: 40000     Execution Time: 51,3 ms
--
--   busca do Inbox, termo que casa 1 pela PRÉVIA:
--     Limit  ->  Seq Scan on conversations
--                Rows Removed by Filter: 19999     Execution Time: 9,2 ms
--
-- Depois destes dois índices, os MESMOS SQL, no MESMO banco:
--
--     BitmapOr
--       Bitmap Index Scan on idx_contacts_busca_sem_acento_trgm
--       Bitmap Index Scan on idx_contacts_email_trgm          <- este bloco
--       Bitmap Index Scan on idx_contacts_phone_trgm
--       Bitmap Index Scan on idx_contacts_endereco_sem_acento_trgm
--                                                       Execution Time: 0,19 ms
--
--     BitmapOr
--       Bitmap Index Scan on idx_conversations_preview_trgm   <- este bloco
--       Bitmap Index Scan on conversations_contact_id_idx
--                                                       Execution Time: 0,09 ms
--
-- ═══ POR QUE UM ÍNDICE SÓ NÃO BASTAVA, E POR QUE ESTES DOIS BASTAM ═══
--
-- `or` só vira `BitmapOr` quando TODOS os braços têm índice utilizável: basta um
-- braço sem índice para a consulta inteira virar filtro de linha. Era o caso do
-- e-mail — os outros três braços já tinham trigrama (nome desde a 9098, telefone
-- e endereço na 9421/9649). A prévia da conversa era o último braço sem índice
-- em `conversations`.
--
-- ═══ O QUE NÃO MUDA ═══
--
-- Nenhum predicado, nenhuma coluna, nenhum handler. Índice não altera resultado:
-- a prova de igualdade é o `md5` da lista de ids antes e depois, idêntico nas
-- duas medições. O que muda é só o caminho até a linha.
--
-- ═══ O LIMITE, DECLARADO ═══
--
-- Sob `authenticated` (a tela, com RLS na tabela) `like`/`ilike` não são
-- `leakproof`: o planejador não pode usá-los como condição de índice antes de
-- avaliar a política, e o plano segue `Seq Scan` — medido, 60,6 ms em `contacts`
-- e 753 ms em `conversations`, os mesmos números de antes deste bloco. Quem usa
-- o índice é o caminho SEM RLS: service role (MCP, token de integração, worker).
-- Levar o casamento para fora da política no e-mail é a fatia da busca de
-- Contatos/seletores declarada na 9421; na prévia, exigiria reimplementar
-- `fn_conversation_scope` fora da política — mudança de autorização, que este PR
-- não faz.
--
-- ═══ INSTALAÇÃO GRANDE ═══
--
-- Dentro da transação da migration não há `concurrently`. Em base grande, criar
-- à parte em horário calmo: `create index concurrently if not exists …`. Os dois
-- `create index if not exists` abaixo são idempotentes e auto-curativos — rodam
-- no `update.sh` de quem já tem a tabela e no `install.sh` de quem está subindo.

create extension if not exists pg_trgm;

create index if not exists idx_contacts_email_trgm
  on public.contacts using gin (email public.gin_trgm_ops);

create index if not exists idx_conversations_preview_trgm
  on public.conversations using gin (last_message_preview public.gin_trgm_ops);

comment on index public.idx_contacts_email_trgm is
  'Trigramas de contacts.email para `ilike ''%termo%''` (#4326, item 4). Sem ele, o `or` de quatro braços da busca de contatos não vira BitmapOr e lê a organização inteira no caminho do service role: medido, 40.000 linhas e 51,3 ms contra 0,19 ms com o índice. Sob RLS o planejador continua sem usá-lo (ilike não é leakproof) — o ganho é do caminho do token/MCP.';

comment on index public.idx_conversations_preview_trgm is
  'Trigramas de conversations.last_message_preview para `ilike ''%termo%''` (#4326, item 4). Último braço sem índice do `or` da busca do Inbox pelo token: medido, 19.999 linhas e 9,2 ms contra 0,09 ms com o índice. Mantido a cada mensagem nova da conversa (custo do GIN), e sem efeito sob RLS (ilike não é leakproof).';
