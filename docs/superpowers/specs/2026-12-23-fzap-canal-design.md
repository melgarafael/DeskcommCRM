# Canal FZAP — desenho

*23/12/2026. Aprovado em conversa: provedor `fzap` selecionável, API nativa (whatsmeow/QR), paridade operacional com o WAHA no escopo de mensagens 1:1.*

## Intenção

Uma organização que já opera uma instância **FZAP** — ou que quer que o Deskcomm provisione uma pelo
token de admin — conecta o número em **Conexões**, lê o QR quando a instância pede pareamento,
troca texto/mídia/áudio e recebe mensagens, recibos e reações pelo webhook. O número vira um canal
como outro qualquer: conversa, inbox, agente, handoff, follow-up e envio passam pelo mesmo seam.

O FZAP entra como mais um provedor de WhatsApp ao lado de `waha`, `meta_cloud`, `zernio` e
`datafy`. O WAHA continua existindo e não é substituído. **Não** usamos a camada de compatibilidade
`/waha` do FZAP: ela é não primária, exige licença `WAHA_MEGA` para mídia e esconderia o contrato
real atrás de um segundo vocabulário.

## Objetivos

1. `fzap` é um `ChannelProvider` de mensagem, selecionável na tela de Conexões e classificado como
   provider de telefone.
2. Conexão em dois modos:
   - **Gerenciado pela instalação**: `FZAP_BASE_URL` + `FZAP_ADMIN_TOKEN` opcionais no ambiente;
     o Deskcomm cria a instância com `POST /admin/users` e opera com o token dela.
   - **Manual**: o operador informa URL base e token da instância que já existe.
3. Ciclo de vida: conectar, exibir QR, consultar status, reconectar e desconectar com limpeza do
   que foi criado por nós.
4. Mensagens 1:1:
   - entrada: texto, imagem, áudio, vídeo, documento, legenda, mídia recebida, recibo/ack e reação;
   - saída: texto, imagem, áudio/nota de voz, documento e vídeo; reação e marcar como lido por ids.
5. Saúde: sonda de status alimenta `checkHealth`, o cron de saúde e o aviso de número.
6. Isolamento: credenciais por sessão, RLS, organização sempre da sessão, auditoria, validação Zod
   e falha fechada quando faltar credencial/segredo.
7. Documentação e guias internos corretos: um registro único do que foi **confirmado** na
   documentação/OpenAPI do FZAP, do que é **conflito** e do que foi **medido ao vivo**, sem
   transformar suposição em contrato.

## Não-objetivos (primeira entrega)

- Grupos, listas de transmissão, newsletters, catálogo, botões, listas, templates, enquetes,
  status, figurinhas, nota de vídeo, edição/apagar mensagem, agenda de contatos e etiquetas do
  aparelho.
- Campanha com transmissão pelo provedor (`transmissao: false`).
- Provedor padrão ou migração automática de sessões WAHA.
- Instalar, atualizar ou reiniciar o servidor FZAP; o Deskcomm só fala com a API.
- Alterar a documentação pública/upstream do FZAP. A revisão é do nosso contrato técnico e dos
  nossos guias.

## Anti-objetivos

- Uma segunda tela ou um segundo caminho de envio que não passe pelo adapter/capabilities.
- Chamar `/waha` por baixo e declarar paridade que depende de licença paga.
- Considerar `connected: true` como número autenticado: só `loggedIn: true` é `WORKING`.
- Excluir ou deslogar a instância FZAP do operador ao desconectar do CRM.
- Guardar token em claro, em log, em `metadata`, ou devolvê-lo em resposta de API.
- Aceitar webhook só porque a URL secreta chegou: o segredo do webhook precisa ser conferido.
- Publicar `fzap` com campos/eventos adivinhados quando a documentação se contradiz.

## Restrições de doutrina

- `fzap` é nome de provedor: mora em `lib/channels/fzap/` e no adapter
  `lib/channels/adapters/fzap.ts`, nunca em tela, rota genérica, worker ou feature. A tela recebe
  rótulo do servidor e fala com a rota neutra do canal. O padrão do `lint:channels` ganha
  `fzap`/`Fzap` no mesmo commit do provider, para a catraca fechar a grafia nova.
- Toda lista/registro exaustivo do seam é atualizado: `ChannelProvider`,
  `ProviderDeMensagem`, `CHANNEL_CAPABILITIES`, `PROVIDERS_DE_MENSAGEM`,
  `PROVIDERS_DE_TELEFONE`, `ADAPTERS`, `ChannelSessionRef`/`CHANNEL_SESSION_REF_COLUMNS`.
- Migração em tripla: `.sql` versionado com `-- manifest:`, apêndice idempotente em
  `supabase/baseline.sql`, sem editar migração já aplicada; nunca reescrever CHECK no meio do
  baseline — o bloco final é a única autoridade pelo vocabulário final.
- Servidor: `getUser()`, `requireRole("admin")`, `requireSupportWrite` em mutação, org da sessão,
  `ok()`/`fail()`, Zod em body/query, `audit()` em mutação, `organization_id` filtrado à mão quando
  usar service role.
- Segredos cifrados com o helper existente, nunca logados; `webhook_events_log` e logs não podem
  guardar `token` em claro.
- Env nova nos dois lugares (`lib/env.ts` e `.env.example`), opcional; o boot não pode exigir FZAP.
- Fragmento em `.changes/`: `impacto: capacidade_nova`, seção de adicionado, efeito no operador
  (quem não usa FZAP não muda nada).
- Prova visual em tela real antes de declarar pronto; mock não substitui a instância FZAP.

## Abordagens consideradas

| | Abordagem | Veredito |
|---|---|---|
| A | Módulos nativos `lib/channels/fzap/` + adapter no seam, API nativa | **Escolhida** |
| B | Usar `/waha` compatível e fingir provider `waha` | Recusada: não primária, exige `WAHA_MEGA`, perde contrato FZAP |
| C | Integração isolada fora do seam, só para um cliente | Recusada: duplica envio/entrada e quebra multi-canal |

## Contrato FZAP — confirmado, conflitos e medição

### Confirmado na documentação/OpenAPI

- Token de admin vai no header `Authorization`; token de instância vai no header `token`. O token
  de instância opera `/session/*`, `/chat/*`, `/user/*`, `/group/*` e `/webhook`.
- `POST /admin/users`: `CreateUser` exige `name` e `token` (o token pode ser gerado por nós), aceita
  `expiration` etc.; resposta 201 com `data.id`. Esse `id` é o `fzap_instance_id`.
- `POST /session/connect`: corpo `Connect`, sem campos obrigatórios; `{"immediate": true}` inicia o
  websocket. Resposta pode trazer `connected: true, loggedIn: false` — aguardando QR/pareamento.
- `GET /session/status` devolve `data.connected`, `data.loggedIn`, `data.qrCode` (data URL completa),
  `data.jid`, `data.webhooks`, `data.providerType`. `GET /session/qr` devolve `data.QRCode`
  (PascalCase). A documentação recomenda `/session/status`.
- `POST /webhook`: `WebhookSet` exige `url`; aceita `webhookUrl`, `label` (até 60), `events`,
  `headers`; devolve `data.id`. `PUT /webhook/{id}` exige `url` e regrava `url`/`events`, só altera
  `label`/`headers` quando enviados. `DELETE /webhook/{id}`. Lista de eventos confirmada inclui
  `Message`, `Receipt`, `ReadReceipt`, `MediaRetry`, `Connected`, `Disconnected` e `All`.
- Envio:
  - `POST /chat/send/text`: `{ phone, body, id?, ... }`;
  - `POST /chat/send/image`: `{ phone, image, caption?, mimeType?, fileName?, ... }`;
  - `POST /chat/send/audio`: `{ phone, audio, ptt?, ... }` — OGG/Opus para nota de voz;
  - `POST /chat/send/document`: `{ phone, document, fileName?, mimeType?, caption?, ... }`;
  - `POST /chat/send/video`: `{ phone, video, caption?, ... }`;
  - `POST /chat/react`: `{ phone, body, id, participant? }` — `body: "remove"` remove reação; em DM
    `id` é o id da mensagem, com prefixo `me:` quando for mensagem nossa;
  - `POST /chat/markread`: `{ id: string[], chat }`.
- Respostas de envio: `MessageSentResponse` (`{ code, success, data: { id, timestamp, details?,
  warning? } }`); sucesso genérico: `SuccessResponse`; erro: `ErrorResponse`.
- Consulta de envio: `GET /chat/send/status?Id=`. Histórico: `GET /chat/messages` (paginado/filtros).
  Mídia de mensagem: `GET /chat/messages/{messageId}/media?force=` e endpoints de download.

### Conflitos documentados (tratar o OpenAPI como canônico provisório)

- `chat.md` usa PascalCase/outros nomes (`{ Phone, Body, Id }`, `Reaction`/`MessageId`,
  `Mimetype`) enquanto o OpenAPI usa camelCase (`phone`, `body`, `id`, `mimeType`). Implementar pelo
  OpenAPI; medir ao vivo antes do release.
- `webhook.md` descreve envelope `{ event, timestamp, instanceId, data }`; `estrutura-webhook.md`
  descreve JSON `{ type, event, ..., token }` **ou** form-urlencoded com `jsonData` + `type`,
  `token`, `instanceName`, `file`. O parser deve aceitar os dois envelopes documentados e o teste
  vivo decide o formato real; não existe terceiro formato inventado.
- `WebhookSet` no OpenAPI não tem `active`, embora `webhook.md` fale em ativar/desativar. Não enviar
  `active` sem medir; registrar só o que a API aceita.
- A documentação não define assinatura HMAC de webhook. `headers` são cabeçalhos **de saída** do
  FZAP; usar `x-fzap-secret` neles é uma **hipótese de desenho** até a medição ao vivo confirmar que
  o FZAP entrega cabeçalhos customizados no POST recebido.
- `event/Info` aparece em PascalCase e `event.Message` em camelCase; JIDs são strings, datas
  RFC3339 e binários base64. Extras citados: `state`, `base64`, `mimeType`, `fileName`,
  `downloadURL`.

### Inferido / aberto — exige instância real

- Formato exato do JSON recebido pelo webhook e se `headers` customizados chegam ao destino.
- Se o corpo contém `token` da instância e em qual campo; se o segredo `x-fzap-secret` chega,
  aceitar; se não chegar, decidir fallback seguro com o token da instância **sem** arquivar o token.
- Formato de `data` em `Message` para cada tipo de mídia (URL/base64, nome, mimetype) e como o
  `MediaRetry` se relaciona com a mensagem original.
- Formato de `Receipt`/`ReadReceipt` (ids, estado, participantes) para preencher `ack` por mensagem.
- Resposta real de `/chat/messages/{messageId}/media` e dos endpoints de download (binário? JSON
  com URL assinada? base64?).
- Códigos HTTP do FZAP para token inválido, instância desconectada, número inválido e rate limit;
  mapeamento para `codes` do adapter sem depender de texto frágil.
- Se `POST /session/connect` em instância já pareada devolve `loggedIn: true` imediatamente e se
  `/session/status` expõe QR expirado.
- Existência de `instanceId` em `GET /session/status` para preencher `fzap_instance_id` no modo
  manual; se não vier, o modo manual fica com `fzap_instance_id` nulo e a checagem de vínculo usa
  URL + token decifrado.

**Regra de bloqueio:** nenhum item acima vira lógica silenciosa. Cada um recebe um caso de contrato
com amostra real (ou, enquanto não houver instância, fica marcado como pendente e a feature
correspondente não é declarada pronta).

## Modelo de dados

### `channel_sessions` (migração nova + apêndice idempotente no baseline)

Colunas novas, só usadas quando `provider = 'fzap'`:

- `fzap_instance_id text` — id da instância no FZAP; nulo no modo manual se o provedor não informar.
- `fzap_token_encrypted bytea` — token da instância cifrado.
- `fzap_base_url text` — URL base resolvida no momento da conexão (env ou manual).
- `fzap_webhook_id text` — id do webhook criado por nós, para atualizar/remover só o nosso.
- O segredo do webhook usa `webhook_secret_encrypted`, já existente na sessão; não criar coluna
  redundante.

Regras:

- `channel_sessions_provider_check` passa a aceitar `'fzap'`.
- `channel_sessions_provider_ref_check` aceita `provider = 'fzap'` quando
  `fzap_token_encrypted is not null and fzap_base_url is not null`; demais providers mantêm a regra
  atual.
- Índice único parcial em `(organization_id, fzap_instance_id)` para `provider = 'fzap'`, ativo
  (`archived_at is null`) e `fzap_instance_id is not null`: o mesmo número não pode aparecer duas
  vezes na mesma organização.
- `webhook_events_log_provider_check` passa a aceitar `'fzap'`.
- `fn_channel_sessions_ligacao_ao_provedor_e_do_servidor` (trigger de proteção) inclui as colunas
  novas e impede `authenticated`/`anon` de gravar ou alterar credenciais/URL/instance id do FZAP.
  As concessões de coluna seguem o padrão de `*_encrypted`: sessão autenticada não lê segredo.
- `conversations.channel` continua `whatsapp`: FZAP transporta WhatsApp, não um canal novo de
  conversa.

### Env

- `FZAP_BASE_URL` (URL http/https, opcional)
- `FZAP_ADMIN_TOKEN` (segredo opcional)

Ambas em `lib/env.ts` e `.env.example`. Só habilitam o modo gerenciado quando as duas existem;
ausência não quebra o boot nem outras conexões.

### Credenciais (`lib/channels/fzap/credentials.ts`)

Resolve por sessão: base URL da coluna, token decifrado, segredo do webhook decifrado. Nunca cai
para o token de admin do ambiente ao operar uma instância. Devolve resultado tipado
(`ok`/`indisponivel`) e falha fechada se a sessão não é FZAP, se falta campo ou se a decifra
falhou. O token de admin só é lido pela rota de provisionamento gerenciado.

## Fluxos

### Conexão gerenciada

1. Admin escolhe “criar instância no FZAP” (só aparece se env estiver completa).
2. Servidor gera token aleatório forte, chama `POST /admin/users` com `name` e `token`, recebe
   `data.id`.
3. Cifra o token, grava sessão FZAP em estado inicial, chama `POST /session/connect`
   (`{"immediate": true}`).
4. Registra `POST /webhook` com URL montada por `basePublicaDaInstalacao(req)` (o mesmo helper
   dos outros canais, para não divergir `NEXT_PUBLIC_APP_URL`/origem) +
   `/api/v1/webhooks/channel/${webhook_path_token}`, eventos necessários, label e header
   `x-fzap-secret: <segredo da sessão>`. Guarda `data.id` em `fzap_webhook_id`.
5. Falha em qualquer passo: compensação best-effort (apaga o webhook criado, não apaga instância do
   operador), sessão não fica `WORKING` e a resposta é `fail()` com código do catálogo. Auditoria
   registra o efeito sem segredo.

### Conexão manual

1. Admin informa `base_url` e `token`. Zod valida URL http/https; guarda anti-SSRF recusa loopback,
   faixas privadas, link-local/metadata e redirecionamentos, resolvendo DNS antes da chamada.
2. Servidor chama `GET /session/status` com o token; token inválido/inalcançável não grava sessão.
3. Cifra o token, grava `fzap_base_url`, `fzap_token_encrypted`, `fzap_instance_id` se disponível.
4. Registra o webhook como acima; se já existir webhook nosso na mesma URL, atualiza
   (`PUT /webhook/{id}`) em vez de duplicar.
5. Desconectar remove apenas o webhook criado (se houver `fzap_webhook_id`); **nunca** chama
   `/session/logout`, `/session/reset` ou `DELETE /admin/users` em nenhum modo.

### QR e status

- `POST /session/connect` leva a instância a `connected`, com `loggedIn` ainda falso.
- A tela faz polling de `GET /api/v1/channels/fzap/status?session_id=...` a cada ~2s enquanto a
  sessão está em pareamento; o servidor consulta `GET /session/status` e devolve apenas
  `{ connected, loggedIn, qrCode?, jid?, status }`, sem token/base URL.
- Mapeamento de status existente (`STARTING | SCAN_QR_CODE | WORKING | STOPPED | FAILED`):
  - `loggedIn: true` → `WORKING` (número autenticado);
  - `connected: true, loggedIn: false`, com QR → `SCAN_QR_CODE`;
  - `connected: true, loggedIn: false`, sem QR ainda → `STARTING`;
  - `connected: false` após desconectar → `STOPPED`;
  - credencial recusada/erro irrecuperável → `FAILED`;
  - sonda inalcançável → `ChannelHealth.reachable = false`, sem inventar queda de canal.
- QR expirado: novo `POST /session/connect` (`immediate: true`) antes de pedir outro QR.

### Entrada (webhook)

- URL: `POST /api/v1/webhooks/channel/[token]` (genérica, token vivo em `channel_sessions`).
- Fluxo comum continua: resolve sessão pelo `webhook_path_token`, recusa arquivada, confere
  `acceptsInboundWebhook("fzap")`, arquiva/loga com status, processa e responde.
- **Antes do arquivamento**, a normalização do FZAP redige campos `token`/segredo do corpo e
  cabeçalhos; o arquivo/log nunca guarda o token da instância.
- Autenticação específica FZAP:
  1. confere `x-fzap-secret` contra `webhook_secret_encrypted` com comparação em tempo constante;
  2. se o header não existir e a medição ao vivo provar que o FZAP não entrega cabeçalhos
     customizados, aceita o campo `token` do envelope **somente** se bater em tempo constante com o
     token decifrado da instância, mantendo o path token válido; qualquer divergência → 401;
  3. sem segredo configurado ou sem nenhum dos dois → falha fechada, 401, log de erro sem segredo.
- Parser aceita JSON documentado e form-urlencoded com `jsonData`, valida com Zod por tipo de
  evento e descarta forma desconhecida de forma observável (`webhook_events_log` com erro), sem
  derrubar o processo.
- Eventos:
  - `Message`: cria/atualiza contato pelo JID/telefone, conversa e mensagem; texto, imagem, áudio,
    vídeo, documento, legenda e mídia (base64/URL extraídos só após medição); eco da própria
    mensagem é reconhecido pelo adapter (`canonicalExternalId`/`echoExternalIds`).
  - `Receipt`/`ReadReceipt`: aplica ack por id de mensagem (entrega/lida) e estado da conversa,
    com idempotência.
  - `Connected`/`Disconnected`: alimenta status/saúde sem confundir `connected` com `loggedIn`.
  - `MediaRetry` e demais eventos: registrados/observados; só viram efeito quando o contrato vivo
    mostrar o necessário.
- Deduplicação por id externo como nas outras entradas; repetição não cria segunda mensagem.

### Saída

`lib/channels/adapters/fzap.ts` implementa o contrato existente, sem regra de negócio:

- `resolveRecipient`: normaliza telefone para DDI+DDD+número sem símbolos, como o FZAP exige.
- `send`: escolhe endpoint pelo `OutboundEnvelope` (texto, imagem, áudio/nota de voz, documento,
  vídeo), converte mídia URL/base64 conforme documentado, usa `POST /chat/send/*`, extrai
  `data.id` (`externalId`), timestamp e mapeia erro/rate limit para `codes` e `throttled`.
- `react`/`markRead` quando presentes no contrato do adapter: reação via `/chat/react` e leitura via
  `/chat/markread` com os ids do envelope.
- `isConfigured`: falha fechada se a sessão não tem credencial resolvível.
- `fetchInboundMedia`: endpoint de mídia/documento medido ao vivo; devolve o mesmo `FetchedMedia`
  canônico dos outros canais, com limite de tamanho e validação de tipo.
- `checkHealth`: `GET /session/status`; devolve `ChannelHealth` sem credenciais e com defeito de
  número quando aplicável, seguindo o contrato dos demais adapters.
- `canonicalExternalId`/`echoExternalIds` apenas se a medição mostrar formatos diferentes entre
  envio e eco; caso contrário herda o caminho comum.

### Capabilities (alvo)

`CHANNEL_CAPABILITIES.fzap`:

- `freeformOutsideWindow: true`, `requiresTemplates: false`, `canManageTemplates: false`,
  `banRisk: true`, `minIntervalMs: null`, `voiceNote: "opus-only"` (OGG/Opus documentado para PTT),
  `groups: "none"`, `costPerMessage: false`, `alteraMensagemEnviada: false`, `podeReagir: true`,
  `transmissao: false`, `phonebook: false`, `whatsappLabels: false`, `statusUpdates: false`,
  `reportaConversao: false`, `marcaLidasPorMensagem: true`, `figurinha: false`,
  `notaDeVideo: false`.
- `confirmaAckPorMensagem: true` só entra depois da amostra viva de `Receipt`; se o FZAP não
  entregar ack por mensagem, a capability fica `false` e não se promete o sinal.

## API e telas

- `app/api/v1/channels/whatsapp-qr/route.ts` (caminho neutro: `lint:channels` reprova rota
  nova com nome de provedor, como já reprovou as antigas que estão na dívida)
  - `GET`: estado das conexões de QR alternativo da organização e disponibilidade dos modos
    (gerenciado só com env completa), sem segredo.
  - `POST`: união Zod discriminada por `acao`: `conectar_gerenciado`, `conectar_manual`,
    `reconectar`, `desconectar`. Só `admin`, com `requireSupportWrite`; org da sessão; auditoria.
- `app/api/v1/channels/whatsapp-qr/status/route.ts` (ou subrota equivalente): `GET` autenticado
  que consulta o status vivo da sessão e devolve só o estado normalizado + QR efêmero.
- Tela: nova aba com o rótulo vindo do servidor em Conexões, seguindo o padrão das abas opcionais
  (estado na URL `?aba=`), componente neutro de caminho
  `components/connections/CanalWhatsappQrClient.tsx` com:
  - cartão de modo gerenciado quando disponível;
  - formulário manual (URL + token) com ajuda e nunca ecoando o token;
  - lista de conexões com status, botão reconectar/desconectar e diálogo de QR;
  - polling só durante pareamento, parando ao sair da tela/atingir `WORKING`.
- Chaves de i18n nos três idiomas do repo, sem citar nomes de outros provedores na copy.

## Saúde, observabilidade e sistema vivo

- `app/api/v1/cron/channel-health` já pergunta `checkHealth` por adapter; FZAP entra pelo método,
  sem branch de provider no cron.
- `webhook_events_log` registra cada POST FZAP (status, erro, sem payload sensível/token);
  `event_log` segue para processamento assíncrono; `audit()` cobre conectar/reconectar/desconectar.
- Aviso de número/defeito usa o mesmo contrato de `lib/channels/defeito-do-numero.ts`.
- Todo laço fecha: status na tela, falha visível na Central/avisos existentes, webhook sem evento
  esquecido, desconexão limpa o webhook e interrompe polling.
- Mapa em `docs/architecture/` atualizado quando a peça nova for de arquitetura (adapter + aba +
  fluxo de webhook), na fase de implementação.

## Testes

- Unitários:
  - capabilities, listas de providers, `resolveSessionRef` e exaustividade;
  - credenciais: sessão errada, coluna ausente, decifra falha, nunca usa admin token em operação;
  - webhook: JSON e form-urlencoded, dois envelopes documentados, segredo por header (tempo
    constante), fallback condicionado, redação de token antes de arquivar, rejeição de envelope
    desconhecido;
  - adapter: cada endpoint de envio, normalização de telefone, mapeamento de sucesso/erro/429,
    reação, markread, mídia recebida, `checkHealth` e mapeamento de status (incluindo
    `connected && !loggedIn`);
  - rotas: Zod, RBAC admin, `requireSupportWrite`, org da sessão, auditoria, ausência de token em
    resposta/log;
  - UI: estados de conexão, QR, erro, formulário manual, sem vazamento de segredo.
- Banco (`pnpm test:db`):
  - CHECKs aceitam `fzap` e recusam sessão sem credencial/base URL;
  - índice único parcial impede duplicata ativa na mesma org;
  - isolamento RLS cross-tenant;
  - trigger de servidor bloqueia escrita de `authenticated` nas colunas FZAP/segredos;
  - `webhook_events_log` aceita `fzap`;
  - gate de baseline/migração (tripla e idempotência).
- E2E/visual (instância FZAP real, ambiente estilo VPS):
  - conexão manual e gerenciada (se houver admin token no laboratório);
  - QR até `WORKING`, envio/recebimento de texto, imagem, áudio/PTT, documento, vídeo, ack, reação,
    markread, reconexão/status, desconexão sem deslogar a instância;
  - captura de tela dos estados principais. Sem instância real, os casos ficam pendentes e a
    entrega não é declarada pronta.
- `pnpm gov:verify` e `pnpm test:db`; `pnpm test:shell` só se o artefato/packaging for tocado.

## Documentação, guias e “skills superpowers”

- **Documento de contrato**: `docs/integracao/fzap-canal.md` (ou o nome que o índice de docs
  exigir) com matriz endpoint → confirmado no OpenAPI/docs → conflito → medido ao vivo, datada e
  com amostras redigidas. O desenho acima é a decisão; o doc de integração é a prova.
- **Guias embutidos do repositório** (`.agents/skills/` e espelho `.claude/skills/` sincronizado
  com `pnpm skills:sync`), sem transformar guia em manual de API:
  - `deskcomm-instalar`: variáveis opcionais `FZAP_BASE_URL`/`FZAP_ADMIN_TOKEN` e que não são
    exigidas para instalar/atualizar;
  - `deskcomm-operacao`: onde conectar/desconectar FZAP em Conexões e o que o QR significa;
  - `deskcomm-cliente-novo`: oferecer FZAP na configuração de número quando o cliente já tem
    instância ou admin token.
- **Skills genéricas do superpowers** (`using-superpowers`, brainstorming, depuração etc.) não
  citam WAHA nem outro provedor: são metodologia, não produto. Não vamos inserir nome de provedor
  nelas. Se a intenção era documentar uso do FZAP para o assistente, o lugar correto é um guia
  Deskcomm do repositório (novo ou existente) + doc de integração; confirmar antes de criar um guia
  novo, para não duplicar `deskcomm-operacao`/`deskcomm-instalar`.
- **Documentação externa do FZAP** não é editada por nós; divergências encontradas viram relatório
  no doc de integração e amostra de teste, sem “corrigir” o texto upstream no repositório.
- Fragmento `.changes/` e, se a mudança de tela exigir, atualização do mapa de jornadas em
  `docs/testing/user-journey-map.md`.

## Decisão pendente de confirmação

1. A frase “atualize as skill superpowers também para usar ela” significa atualizar os **guias
   embutidos do Deskcomm** (itens acima) ou também criar/alterar uma skill **genérica do
   superpowers**? A recomendação é a primeira; a segunda precisa de escopo explícito porque o
   superpowers global é metodologia e não deve carregar nome de provedor.
