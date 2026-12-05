-- manifest: **`voz_quando` ganha o quinto comportamento: o AGENTE decide quando falar (#4228).** O CHECK fechado de `ai_agent_versions.voz_quando` passa a aceitar `agente_decide` ao lado de `nunca`/`espelhar`/`sempre`/`quando_pede` — mesma coluna, mesmo tipo, nenhum valor renomeado, e o default segue `espelhar`, então toda versão existente mantém o comportamento de hoje. Só o vocabulário do CHECK muda (`drop` + `add` idempotentes) e o comentário da coluna é reescrito para descrever os cinco comportamentos; quem decide é `lib/agent-engine/agent/voz-do-turno.ts` (`deveFalarNesteEnvio`), e o modelo pede a nota de voz com `falar: true` no `send_message`. Sem coluna nova, sem backfill e sem função nova.
--
-- 9657 — O AGENTE DECIDE QUANDO FALAR: `voz_quando = 'agente_decide'` (#4228).
--
-- ═══ Por quê ═══
--
-- A #4228 pede um modo entre o `'espelhar'` (só fala quando o cliente manda
-- áudio) e o `'sempre'` (fala em toda resposta): saudação, confirmação e
-- pergunta rápida não rendem áudio, mas a explicação do produto rende. No
-- modo novo a voz é resolvida no turno — credencial, voz do agente e
-- orçamento prontos — e o MODELO escolhe, envio a envio, com `falar: true`
-- no `send_message`. Quem mandou áudio continua recebendo áudio, como no
-- `'espelhar'`: o modo novo só ACRESCENTA os casos escolhidos.
--
-- ═══ Por que migration, e não só o texto livre ═══
--
-- A 9052 fechou o vocabulário de propósito (`check (voz_quando in (...))`):
-- `voz_quando` é lido pelo motor e traduzido em decisão de gasto (síntese por
-- turno), então um valor torto não pode entrar por API nem por `update` à mão.
-- Um valor novo, portanto, exige o CHECK novo — não há como vivê-lo só no
-- código. Nenhum valor é renomeado: `nunca`/`espelhar`/`sempre`/`quando_pede`
-- continuam com o mesmo significado e o default segue `'espelhar'`.
--
-- ═══ O que NÃO entra aqui ═══
--
--  · Nenhuma coluna nova e nenhum backfill: o comportamento é por versão, e
--    versão que não foi reeditada continua exatamente como está.
--  · Nenhuma função nova — a imutabilidade de versão publicada
--    (`fn_ai_agent_version_content_immutable`, 9052) já cobre `voz_quando`
--    desde que nasceu, e a lista de colunas dela não muda.
--  · Nenhuma mudança de grants/RLS: a coluna é a mesma, escrita pelo mesmo
--    caminho (a ação do editor de agente, via service role).
--
-- Idempotente; espelho no bloco ÚNICO do apêndice do `supabase/baseline.sql`
-- (o da 9338, ampliado — um segundo `add constraint` do mesmo nome quebraria o
-- `update.sh` de quem já tem linha com o valor novo). Não cria função.

-- Drop e add num bloco só: o update.sh aplica sem ON_ERROR_STOP, e um add que
-- falhasse depois de um drop solto deixaria a coluna sem guarda.
do $voz_quando$
begin
  alter table public.ai_agent_versions
    drop constraint if exists ai_agent_versions_voz_quando_check;
  alter table public.ai_agent_versions
    add constraint ai_agent_versions_voz_quando_check
    check (voz_quando in ('nunca', 'espelhar', 'sempre', 'quando_pede', 'agente_decide'));
end
$voz_quando$;

comment on column public.ai_agent_versions.voz_quando is
  'Migration 9338/9657 (a coluna nasceu na 9052). ''nunca'' (nunca fala, mesmo '
  'com voz_enabled=true — existe para desligar sem apagar a config), ''espelhar'' '
  '(fala só quando o CLIENTE mandou áudio nesta mensagem — o default), '
  '''sempre'', ''quando_pede'' (fala quando o cliente mandou áudio OU pediu '
  'áudio por escrito / avisou que não consegue ler; quem pede texto continua '
  'recebendo texto), ou ''agente_decide'' (a voz é resolvida no turno e o '
  'modelo escolhe por envio com `falar: true` no send_message; o áudio do '
  'cliente continua espelhado). Decidido em '
  'lib/agent-engine/agent/voz-do-turno.ts, com a leitura do turno em '
  'lib/agent-engine/agent/pedido-de-audio.ts.';
