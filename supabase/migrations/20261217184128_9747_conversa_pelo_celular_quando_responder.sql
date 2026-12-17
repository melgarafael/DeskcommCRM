-- 9747_conversa_pelo_celular_quando_responder — #6462: a conexão decide se a
-- conversa iniciada pelo celular cria negócio na hora ou só quando o contato
-- responder.
--
-- manifest: **A conexão decide se a conversa iniciada pelo celular cria negócio na hora ou só quando o contato responder (#6462).** Coluna `channel_sessions.conversa_pelo_celular_cria_negocio`, `text not null default 'na_hora'` com CHECK em `('na_hora', 'quando_responder')`: o DEFAULT é o comportamento de TODA instalação de hoje — desde a #2448 a primeira fala do operador pelo celular abre o card na hora —, então quem só atualiza continua igual. `na_hora` = como hoje; `quando_responder` = a fala do operador não faz nascer card (o contato, a conversa e o Inbox seguem, a IA atende), e o card nasce pelo caminho normal de quem chega (`aplicarEfeitosPosEntrada` → `garantirLeadDaConversa`) na primeira mensagem do contato, com origem `whatsapp_operador` porque a conversa começou pelo operador (marcador `conversations.metadata.iniciada_pelo_celular`, gravado quando o celular deixa de criar o card). A chave principal `conversa_nova_cria_negocio` continua valendo por cima: desligada, nenhuma porta cria card; a conversa recebida (anúncio, orgânico) não muda por nenhum dos dois valores. A decisão é lida junto com a chave principal, na mesma consulta embutida de `lib/channels/negocio-da-conversa.ts`; a RPC `fn_nascer_lead_da_conversa` continua a guarda de idempotência. Sem RLS nova: a coluna anda com as policies que `channel_sessions` já tem, e a escrita auditada sai de rota de admin com o cliente de serviço. Gate: `tests/unit/conversa-pelo-celular-so-cria-quando-responder.test.ts`.
--
-- ---- a CONEXÃO decide se a fala do celular cria negócio na hora ou quando o contato responder (issue #6462) ----
--
-- O caso de uso está na issue: quem faz prospecção ativa pelo celular enche a
-- etapa de entrada com contatos que nunca responderam. A chave da #4670
-- (`conversa_nova_cria_negocio`) desliga TODAS as portas do número, inclusive a
-- conversa que chega pelo anúncio — não serve para número misto. Esta opção é
-- só para a porta do celular, ao lado da chave principal.
--
-- ⚠️ `default 'na_hora'` NÃO É DETALHE: é o que faz a atualização ser invisível.
-- Toda linha existente nasce no comportamento de hoje (a primeira fala do
-- operador pelo celular abre o card), e a instalação antiga que nunca abrir a
-- tela continua exatamente como estava.
--
-- Por que COLUNA com CHECK e não `metadata`: a leitura acontece no caminho
-- quente da ingestão; o CHECK impede um valor fora do vocabulário e o default
-- diz o que vale quando ninguém escolheu. Mesma régua da #4670.

alter table public.channel_sessions
  add column if not exists conversa_pelo_celular_cria_negocio text not null default 'na_hora';

alter table public.channel_sessions
  drop constraint if exists channel_sessions_conversa_pelo_celular_modo_valido;
alter table public.channel_sessions
  add constraint channel_sessions_conversa_pelo_celular_modo_valido
  check (conversa_pelo_celular_cria_negocio in ('na_hora', 'quando_responder'));

comment on column public.channel_sessions.conversa_pelo_celular_cria_negocio is
  'Issue #6462: a conversa iniciada pelo celular desta conexão cria negócio na hora? na_hora (DEFAULT, e o estado de toda instalação de antes) = sim, como desde a #2448, a primeira fala do operador pelo celular abre o card. quando_responder = a fala do operador não faz nascer card; o contato, a conversa e o Inbox seguem, e o card nasce pelo caminho normal na primeira mensagem do contato (origem whatsapp_operador). A conversa recebida (anúncio, orgânico) não é afetada por nenhum dos valores; a chave conversa_nova_cria_negocio continua valendo por cima.';
