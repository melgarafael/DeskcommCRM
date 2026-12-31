---
title: Spec Técnica 11 — Internal MCP Server (Tool Catalog)
parent: docs/research/pre-development/ai-agent-framework-deskcomm-whatsapp/09-handoff.md
depends_on: 01-spec-platform-base.md, 02-spec-customer-360.md, 03-spec-whatsapp-waha.md, 04-spec-pipeline-attendance.md, 10-spec-ai-agents-runtime.md
related: 12-spec-ai-agents-ui.md
version: 0.1
status: draft (pre-implementation)
date: 2026-05-05
owner: Rafael Melgaço
---

# Spec 11 — Internal MCP Server (Tool Catalog)

> Servidor MCP interno que expõe **as operações já existentes do CRM** como tools consumíveis por agentes (Spec 10) e por clientes externos MCP (guia: [`conectar-uma-ia.md`](../../.agents/skills/deskcomm-operacao/references/conectar-uma-ia.md)). Este spec descreve **somente as tools que mapeiam endpoints já existentes em `app/api/v1/`** — não cria CRUD novo, apenas reembala.

---

## 1. Visão Geral

### 1.1 Propósito

- **Para agentes internos (Spec 10)**: ToolLoopAgent consome via `createMCPClient` HTTP/SSE, executa tools no loop conforme system prompt instrui.
- **Para clientes externos**: a pessoa liga o próprio assistente de IA ao CRM com um token `dsk_` (tela API Tokens) ou por OAuth 2.1 (§2.2.1). Ficou fora do MVP original e foi entregue depois.

### 1.2 Stack

- `@modelcontextprotocol/sdk` server (TypeScript)
- Hospedado em `app/api/mcp/route.ts` (Next.js Route Handler com Streamable HTTP transport)
- Auth: Bearer token (`dsk_...`) — mesma API key do REST `/api/v1/` (Spec 01 §api-tokens). Tabela `api_tokens` reutilizada
- RLS: tools executam via Supabase client autenticado, **mesma policy** do REST. Zero código de autorização ad-hoc dentro das tools

### 1.3 Princípios

1. **Cada tool = 1 endpoint REST existente**. Nada de tool que faça query SQL custom — sempre via mesmo handler/RPC do REST. Garante que regras (audit, rate limit, RLS) já testadas se aplicam.
2. **Zod schemas são o contrato.** Mesmas schemas usadas no REST. DRY.
3. **Mutações registram audit log idêntico ao REST**. `actor_type='ai_agent'`, `actor_id=run.id` em vez do user.
4. **Idempotência nas criações**: clientes MCP externos podem enviar `Idempotency-Key`; o runtime interno deriva a chave de `sourceJobId` e do hash do input validado. A escrita usa o recibo compartilhado do handler, sem usar `claim` como identidade da operação.
5. **Handoff é uma tool nativa (não um endpoint REST)** — única exceção: `crm_request_human_handoff` é específica de runtime de agente, não tem espelho REST.

---

## 2. Transport & Auth

### Execução no turno interno

`lib/ai/runtime/tools.ts` monta a ponte em processo usada pelo atendimento e pelo
Operador. Dentro de cada montagem, escritas que recebem `lead_id` e
`crm_manage_tags` com `target_kind='lead'` aguardam a conclusão do handler
anterior para o mesmo par organização/negócio, incluindo suas atividades e
eventos. A chave usa o negócio efetivo após a tradução do contato do turno.
Leituras e negócios diferentes continuam em paralelo. Papel, escopo, auditoria
e o filtro otimista de `moveLeadHandler` continuam nativos.
Ao começar um handler de escrita, a ponte revalida a fronteira de atendimento
com `guardServiceEffect`, depois de qualquer espera na fila. A autoridade que
valia quando a chamada chegou não é reutilizada como permissão para executá-la.

A fila é local ao turno: não ordena requisições HTTP/MCP externas, turnos
distintos, ações humanas nem ferramentas que resolvem o negócio indiretamente
pela agenda. Não substitui proteção no banco e não repete conflitos. Um handler
que assenta com falha libera a próxima chamada, conservando a recusa e sua
auditoria para o modelo.
Uma chamada da fila tem teto de retorno igual à janela padrão do token MCP
(`EPHEMERAL_TOKEN_TTL_SEC`, atualmente 300 segundos), contado da entrada na
fila, incluindo a espera. Não é o prazo restante da credencial. Ao excedê-lo,
o modelo recebe `lead_write_outcome_unknown` e `resultado_incerto`, com
orientação para não confirmar nem repetir a escrita e pedir conferência humana.
A recusa continua em `mcp.tool_called` e no log estruturado da ponte.

Esse teto **não cancela** o handler nem libera o próximo: a chave fica recusada
na montagem vencida. Um registro compartilhado em processo impede novas
montagens/turnos de iniciar escrita nesse par organização/negócio até todos os
handlers vencidos assentarem realmente; a liquidação retira esse impedimento
automaticamente. Outros negócios, organizações e leituras continuam livres.
Um efeito já iniciado pode completar tarde. O registro não coordena processos
distintos ou escritas fora da ponte; um handler que nunca assenta conserva o
impedimento até a recuperação/reinício do processo. Não há retry automático.
Regressão: `tests/unit/escritas-do-negocio-no-turno.test.ts` reproduz a colisão
com handlers nativos e adaptador em memória, sem banco ou modelo externo.

### 2.1 Endpoint

```
POST /api/mcp                          (Streamable HTTP / SSE)
GET  /api/mcp                          (SSE stream initiation; AI SDK MCP client default)
```

Transport conforme MCP spec 2025-06: Streamable HTTP recomendado, fallback SSE legacy.

### 2.2 Auth

```
Authorization: Bearer dsk_xxxxxxxxxxxxxxxxxxxx
```

- Token plain prefix `dsk_`. Validado via SHA256 hash em `api_tokens` (Spec 01).
- Token resolve `organization_id` + `role` + `actor_type` (`user` ou `system`).
- Para agentes (Spec 10), o runner mints um token efêmero (TTL 5min) escopado: `actor_type='ai_agent'`, `agent_run_id=run.id`. Não aparece na UI; é interno.
- Token escopo: tools podem checar `tok.role >= manager` para mutations sensíveis (mesmas regras do REST).

#### 2.2.1 OAuth 2.1 para clientes que não aceitam cabeçalho (migration 9390)

O ChatGPT (e outros clientes de MCP) só oferece OAuth ou "sem autenticação" — não há onde colar o
`dsk_`. O CRM é o servidor de autorização do próprio recurso, conforme a especificação de
autorização do MCP:

| Passo | Endereço | Norma |
|---|---|---|
| 401 do `/api/mcp` leva `WWW-Authenticate: Bearer resource_metadata="…"` | `app/api/mcp/route.ts` | RFC 9728 §5.1 |
| Metadados do recurso | `GET /.well-known/oauth-protected-resource` (e `…/api/mcp`) | RFC 9728 |
| Metadados do servidor | `GET /.well-known/oauth-authorization-server` | RFC 8414 |
| Registro dinâmico | `POST /api/mcp/oauth/register` | RFC 7591 |
| Autorização (ponte → `/oauth/mcp/consentir`) | `GET /api/mcp/oauth/authorize` | OAuth 2.1 + PKCE S256 + `resource` (RFC 8707) |
| Token e renovação (rotação) | `POST /api/mcp/oauth/token` | OAuth 2.1 §4.1.3 / §4.3 |
| Revogação | `POST /api/mcp/oauth/revoke` | RFC 7009 |

- **O access token é um `dsk_` de `api_tokens`.** O `/api/mcp` valida pelo caminho de sempre: mesmo
  ator (`api_token`), escopos `mcp:read` / `mcp:write` + `role:admin`, mesma auditoria e isolamento.
  A marca `aud:mcp` prende o token ao `/api/mcp`: no `/api/v1` ele recebe 403 (`resolveApiToken`).
  Uma conexão = uma linha de `api_tokens` (nome `<cliente> (OAuth)`); a renovação troca o hash na
  mesma linha. Revogar na tela API Tokens desliga a conexão na renovação seguinte.
- Só **admin** da organização escolhida autoriza (a régua de quem emite token na tela). A renovação
  (a cada hora) re-confere que a pessoa segue admin; se não, revoga.
- Prazos: código 5 min, access 1 h, refresh 60 dias (renovado a cada uso; cada refresh vale uma vez, e
  reapresentar um já rotacionado desliga a conexão — a pessoa reconecta). Origem anunciada =
  `NEXT_PUBLIC_APP_URL`, nunca o `Host`.
- Mapa: `docs/architecture/mcp-oauth-servidor.architecture.json`. Prova de banco:
  `tests/invariants/mcp-oauth-servidor.test.ts`.

### 2.3 Erros

MCP error codes mapeados:

| HTTP / scenario | MCP error code |
|---|---|
| 401 invalid token | `-32001` Unauthorized |
| 403 insufficient role | `-32002` Forbidden |
| 404 not found | `-32003` Not Found |
| 422 validation | `-32602` Invalid Params |
| 429 rate limit | `-32004` Rate Limited |
| 500 | `-32603` Internal Error |

Quando a conferência do token não pôde ser feita por falha da instalação (a leitura de `api_tokens` não respondeu, ou a validação lançou por outro motivo), a resposta é a de 500 / `-32603` com a mensagem `Could not validate access right now. Try again in a moment.` (`ACESSO_NAO_VALIDADO_AGORA`, `lib/mcp/auth.ts`). O detalhe técnico fica no log — `[mcp.auth] a leitura do token falhou` ou `[mcp] a validação do acesso falhou` — com o `request_id` que a resposta devolve em `X-Request-Id`. As recusas do token (não reconhecido, revogado, expirado, organização suspensa) mantêm status e mensagem próprios. A mesma conferência serve às rotas da API que aceitam token (`lib/api/auth-dual.ts`, `app/api/v1/contacts/route.ts`): nelas, quando a leitura de `api_tokens` não respondeu, a resposta é o 500 no envelope de erro da API, com a mesma mensagem, e a linha de log leva o `request_id` do pedido. Preso em `tests/unit/mcp-acesso-nao-validado-diz-o-que-fazer.test.ts`.

---

## 3. Catálogo de Tools (MVP)

Apenas tools que mapeiam endpoints existentes em `app/api/v1/`. Verificado contra `app/api/v1/` em 2026-05-05.

### 3.1 Read tools (sempre seguras)

#### `crm_search_contacts`
**Maps to**: `GET /api/v1/contacts?query=...&limit=...`

```ts
inputSchema: z.object({
  query: z.string().min(1).max(200),
  limit: z.number().int().min(1).max(50).default(10),
  cursor: z.string().optional()
})

outputSchema: z.object({
  contacts: z.array(z.object({
    id: z.string().uuid(),
    name: z.string().nullable(),
    phone: z.string().nullable(),
    email: z.string().nullable(),
    tags: z.array(z.string()),
    created_at: z.string()
  })),
  has_more: z.boolean()
})
```

#### `crm_get_contact`
**Maps to**: `GET /api/v1/contacts/:id`

```ts
inputSchema: z.object({ contact_id: z.string().uuid() })
outputSchema: ContactDetail (full schema)
```

#### `crm_list_conversations`
**Maps to**: `GET /api/v1/conversations?contact_id=...&status=...`

```ts
inputSchema: z.object({
  contact_id: z.string().uuid().optional(),
  status: z.enum(['open', 'pending', 'closed']).optional(),
  limit: z.number().int().min(1).max(50).default(10)
})
```

#### `crm_count_conversations`
**Maps to**: `countConversationsHandler` (`app/api/v1/conversations/_handler.ts`) — sem rota REST própria.

Conta conversas **sem listá-las**. Existe porque `crm_list_conversations` pagina de 50 em 50 e traz a prévia da última mensagem: quem precisa de "quantas conversas abertas?" acabava levando mensagens ao modelo só para contar. Devolve só números.

```ts
inputSchema: z.object({
  status: z.enum(['open', 'pending', 'claimed', 'ai_handling', 'closed', 'archived']).optional()
})
outputSchema: z.object({
  total: z.number().int(),
  by_status: z.record(z.number()).optional() // só sem filtro de status: os seis status
})
```

Mesma régua de visibilidade da listagem: `organization_id` na primeira cláusula (client service-role), conversa de contato pessoal e de canal desativado não contam e, em conversa de atendimento, conta apenas as conversas do contato do turno. Contagem feita no banco (`head: true`, `count: 'exact'`).

#### `crm_get_conversation`
**Maps to**: `GET /api/v1/conversations/:id`

```ts
inputSchema: z.object({ conversation_id: z.string().uuid() })
outputSchema: ConversationDetail (with service_revision, sector_id, last_inbound_message_id, last_message_at, contact, channel_session)
```

#### `crm_close_conversation`
**Maps to**: `POST /api/v1/conversations/:id/close` (escopo `conversations:write`; proibido para `ai_agent`)

Aceita encerramento condicional seguro (`safe_close`) com validação atômica via `fn_safe_close_conversation`:

```ts
inputSchema: z.object({
  conversation_id: z.string().uuid(),
  expected_revision: z.number().int().positive().optional(),
  safe_close: z.boolean().optional(),
  expected_status: z.enum(['open', 'pending', 'claimed', 'ai_handling', 'closed', 'resolved', 'archived']).optional(),
  expected_last_inbound_message_id: z.string().uuid().nullable().optional(),
  expected_assigned_to_user_id: z.string().uuid().nullable().optional(),
  expected_sector_id: z.string().uuid().nullable().optional(),
  idempotency_key: z.string().min(1).max(200).optional()
})
```
O modo condicional liga com `safe_close: true` ou com qualquer `expected_*` além de `expected_revision` (que sozinho segue o encerramento de sempre; `idempotency_key` não liga o modo). Nele, `expected_revision` e `expected_last_inbound_message_id` são obrigatórios (sem eles, 422), e a recusa por humano atribuído e por pendência aberta é sempre aplicada.
Em caso de divergência ou pendência aberta, retorna `409 Conflict` (`error.details.reason`).

#### `crm_get_conversation_history`
**Maps to**: `GET /api/v1/messages?conversation_id=...&limit=...`

```ts
inputSchema: z.object({
  conversation_id: z.string().uuid(),
  limit: z.number().int().min(1).max(100).default(20),
  before: z.string().datetime().optional()
})

outputSchema: z.object({
  messages: z.array(z.object({
    id, role: z.enum(['inbound', 'outbound']),
    body: z.string(),
    sent_by: z.enum(['contact', 'agent_user', 'ai_agent', 'system']),
    sent_at: z.string()
  }))
})
```

> **Importante**: agente carrega histórico via esta tool, NÃO via parâmetro do system prompt. Mantém o system prompt enxuto e cobra apenas tokens de histórico relevante quando necessário.

#### `crm_list_leads`
**Maps to**: `GET /api/v1/leads?contact_id=...&pipeline_id=...&stage_id=...`

```ts
inputSchema: z.object({
  contact_id: z.string().uuid().optional(),
  pipeline_id: z.string().uuid().optional(),
  stage_id: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(50).default(10)
})
```

#### `crm_count_leads`
**Maps to**: `countLeadsHandler` (`app/api/v1/leads/_handler.ts`) — sem rota REST própria.

Conta negócios **sem listá-los**. Existe porque `crm_list_leads` só pagina por cursor e não informa o total: quem precisa de "quantos?" acabava paginando a lista inteira e levando todos os negócios ao modelo. Devolve só números — nenhum nome, contato ou id.

```ts
inputSchema: z.object({
  pipeline_id: z.string().uuid().optional(),
  stage_id: z.string().uuid().optional(),
  status: z.enum(['open', 'won', 'lost']).optional()
})
outputSchema: z.object({
  total: z.number().int(),
  by_status: z.object({ open: z.number(), won: z.number(), lost: z.number() }).optional() // só sem filtro de status
})
```

Mesma régua de visibilidade da listagem: `organization_id` na primeira cláusula (client service-role), negócio de contato pessoal não conta e, em conversa de atendimento, conta apenas os negócios do contato do turno. Contagem feita no banco (`head: true`, `count: 'exact'`).

Em `by_status.lost`, a troca de funil (`lost_reason = moved_to_another_pipeline`) não conta como perda. O `total`, as contagens por etapa e o filtro explícito `status: "lost"` continuam contando os registros como na listagem. Por isso a soma de `by_status` pode ficar abaixo do total.

#### `crm_get_lead`
**Maps to**: `GET /api/v1/leads/:id`

#### `crm_list_pipelines`
**Maps to**: `GET /api/v1/pipelines`

```ts
inputSchema: z.object({ include_archived: z.boolean().optional() })
outputSchema: z.object({
  pipelines: z.array(z.object({
    id, name, slug, description, is_default, is_archived, position,
    vocabulary: z.record(z.string()),
    // #4667: as DEFINIÇÕES dos campos personalizados, nunca valor de negócio.
    campos: z.array(z.object({
      key, label, type, escopo,
      options: z.array(z.object({ value, label })).optional(),
    })),
    // Os cadastrados no funil. Vazio: valem só os motivos padrão do produto.
    motivos_de_perda: z.array(z.object({ label, categoria: z.string().optional() })),
  }))
})
```

As etapas não vêm aqui: saem de `crm_list_stages`. A forma que vale é a do `map` em
`lib/mcp/tools/pipelines.ts`; em dúvida, leia lá. Desde a #4667, `crm_update_lead` e
`crm_create_lead` chamados pelo agente de IA recusam, em `custom_fields`, a chave que o funil
não declara (`lib/mcp/conferencia-de-campos.ts`).

### 3.2 Write tools (mutations, role >= agent)

#### `crm_send_whatsapp_message`
**Maps to**: `POST /api/v1/messages` (envio outbound) — handler já existente

```ts
inputSchema: z.object({
  conversation_id: z.string().uuid(),
  body: z.string().min(1).max(4096).optional(),
  type: z.enum(['text', 'image', 'audio', 'document', 'sticker', 'video', 'location', 'contact']).default('text'),
  media_url: z.string().url().optional(),
  media_storage_path: z.string().optional(),   // #5034
  media_filename: z.string().optional(),       // #5034 (caminho e nome ficam fora da auditoria)
  media_mime: mediaMimeSchema.optional(),
  dispatch_mode: z.enum(['operational', 'institutional']).optional() // #5284: apenas token de integração com messages:institutional (bloqueado para ai_agent)
})
// Precisa de body, media_url ou media_storage_path.
```

**Arquivo sem link público (#5034, fechado para o MCP na #5836)**: o arquivo que já está pronto
(gerado pela própria assistente, baixado por ela, produzido por um laudo) sobe por
`crm_upload_conversation_media` — a ferramenta da §3.2.1 —, que aceita base64 e devolve
`storage_path`, `kind`, `media_mime` e `media_filename`. Quem está fora do MCP sobe pela rota
REST `POST /api/v1/conversations/{id}/media` (multipart, campo `file`; sessão do navegador ou
token de integração com escrita — o token OAuth do MCP não serve para a rota REST). As duas portas
gravam no MESMO bucket, pela MESMA regra (`lib/messaging/media/upload-da-conversa.ts`), e o
`storage_path` que sai delas é o mesmo que este envio valida. Envie com:

```ts
{ conversation_id, type: kind /* 'image' | 'video' | 'audio' | 'document' */,
  media_storage_path: storage_path, media_mime, body /* legenda, opcional */,
  ...(media_filename ? { media_filename } : {}) /* o nome da resposta do upload; null não é aceito, então fica de fora */ }
```

O envio confere que o arquivo é da organização E desta conversa; caminho de outra conversa é recusado.

```ts

outputSchema: z.object({
  message_id: z.string().uuid(),
  status: z.enum(['sending', 'sent', 'failed']),
  external_id: z.string().nullable()
})
```

**Nota**: agente NÃO chama esta tool no fluxo normal — o runner Spec 10 §6 já envia o `result.text` final via `sendWAHA`. Esta tool existe para casos onde o agente precisa enviar **mais de uma mensagem** (ex: lista de produtos em mensagens separadas).

### 3.2.1 `crm_upload_conversation_media` (#5836)

**Maps to**: `POST /api/v1/conversations/{id}/media` — a MESMA regra, não uma cópia

```ts
inputSchema: z.object({
  conversation_id: z.string().uuid(),
  filename: z.string().min(1).max(255),      // com extensão; vai para o cliente neste nome
  mime_type: z.string().min(1).max(120),     // application/pdf, image/png, image/jpeg; allowlist do upload
  content_base64: z.string().min(1),         // o arquivo inteiro; limite de 10 MB conferido pela tool
})
// outputSchema: { storage_path, media_filename, media_mime, media_size_bytes, kind }
```

**Por que existe**: até a #5836, `crm_send_whatsapp_message` aceitava `media_storage_path`, mas o
`storage_path` só nascia do upload multipart da rota REST — que exige sessão de navegador ou token de
integração, não o token do MCP. Quem operava o CRM só pelo MCP conseguia **enviar** o arquivo e não
conseguia **subir** o arquivo que ele mesmo gerou; o contorno era `media_url` com link público, que
expõe o documento (laudo, proposta, exame) para a internet inteira.

**Como funciona** (e por que não é um segundo caminho de storage):

1. `decodificarMidiaEmBase64` confere o TAMANHO pela contagem de caracteres e a FORMA (alfabeto
   base64, comprimento múltiplo de 4) **antes** de qualquer `Buffer.from` — um base64 de 300 MB não
   vira 225 MB de memória, e um base64 truncado não gera um arquivo corrompido em silêncio.
2. `subirMidiaDaConversa` confere a posse da conversa (`conversations.id` **E**
   `organization_id` da autorização), aplica a allowlist de mime de `validateOutboundMedia` e grava.
3. A gravação é a mesma da rota: `{org}/{conversa}/out-<uuid>.<ext>` no bucket `whatsapp-media`,
   com `upsert: false`, pela função compartilhada `lib/messaging/media/upload-da-conversa.ts`.

**Limites**: 10 MB (`MAX_MEDIA_BASE64_BYTES`) é o teto do TRANSPORTE — base64 infla ~33% e viaja no
corpo JSON-RPC; o teto do bucket continua 50 MB (`MAX_MEDIA_BYTES`) e vale para a rota multipart. Um
arquivo entre 10 e 50 MB só sobe pela REST, e a recusa diz isso.

**Recusas**: `payload_too_large` (413, acima de 10 MB, sem decodificar), `unsupported_media_type`
(415, mime fora da allowlist), `validation_failed` (422, base64 ausente/ inválido, arquivo vazio),
`not_found` (404, conversa inexistente **ou de outra organização** — a resposta não distingue os
dois casos de propósito).

**Escopo e papel**: `write`, `requiresRole: "agent"`, `requiresScope: "mcp:write"` — os mesmos da rota
(`resolveAuthDual` com `resource: "conversation_media"`). O poder concedido é MENOR que o do envio: a
tool grava um objeto no bucket da própria organização e não alcança o cliente.

**Auditoria**: o conteúdo em base64 e o nome do arquivo são redigidos (`redigirParaAuditoria`). Fica
o registro de que houve upload, com o tipo e o tamanho no resultado — nunca o documento nem o nome da
pessoa que costuma estar no nome do arquivo.

**Uso**:

```ts
// 1) sobe
{ conversation_id, filename: "diagnostico.pdf", mime_type: "application/pdf",
  content_base64: "<...>" }
// → { storage_path: "<org>/<conversa>/out-<uuid>.pdf", media_filename: "diagnostico.pdf",
//     media_mime: "application/pdf", media_size_bytes: 48213, kind: "document" }
// 2) envia, no passo seguinte, com o que voltou
{ conversation_id, type: "document", media_storage_path: storage_path,
  media_mime, media_filename, body: "Segue o diagnóstico." }
```

**Pacote**: `vender`, `risco: critico` — `atender` está no teto de vagas do agente
(`TETO_TOOLS_POR_AGENTE`), e a tool não nasce ligada: é o primeiro passo de um envio e o arquivo não
é apagável pela tela.

#### `crm_create_lead`
**Maps to**: `POST /api/v1/leads`

```ts
inputSchema: z.object({
  pipeline_id: z.string().uuid(),
  stage_id: z.string().uuid(),
  contact_id: z.string().uuid(),
  title: z.string(),
  value_cents: z.number().int().nonnegative().optional(),
  custom_fields: z.record(z.unknown()).optional()
})
```

#### `crm_update_lead`
**Maps to**: `PATCH /api/v1/leads/:id`

```ts
inputSchema: z.object({
  lead_id: z.string().uuid(),
  stage_id: z.string().uuid().optional(),
  title: z.string().optional(),
  value_cents: z.number().int().nonnegative().optional(),
  tags: z.array(z.string()).optional(),
  custom_fields: z.record(z.unknown()).optional()
})
```

#### `crm_add_lead_note`
**No REST mirror**: a anotação é gravada direto em `crm_lead_activities`, com `type='note'`.

```ts
inputSchema: z.object({
  lead_id: z.string().uuid(),
  note: z.string().trim().min(1).max(4000)
})
outputSchema: z.object({
  note_id: z.string().uuid(),
  lead_id: z.string().uuid()
})
```

Acrescenta um texto livre à linha do tempo do negócio. Cada chamada cria uma anotação nova: não
apaga as anteriores, não move a etapa, não sobrescreve a descrição e não envia mensagem. Ela conta
como movimento do negócio: `last_activity_at` é atualizado (`fn_update_last_activity_at`).

**Escopo e papel**: `write`, `requiresRole: "agent"`, `requiresScope: "mcp:write"`, os mesmos de
`crm_update_lead`.

**Recusas**: `not_found` (404) para negócio inexistente **ou de outra organização**, sem distinguir
os dois casos. Negócio de contato pessoal não recebe anotação, pela mesma regra das demais escritas
em negócio (`recusaSeLeadDePessoal`, `lib/mcp/tools/leads.ts`).

**Auditoria**: `lead.note_added`, com o negócio e o tamanho do texto. O texto fica só na linha do
tempo; em `mcp.tool_called` ele sai redigido (`redigirParaAuditoria`).

**Pacote**: `reter`, `risco: atencao`.

#### `crm_move_lead_stage`
**Maps to**: `PATCH /api/v1/leads/:id` (atalho semanticamente claro)

```ts
inputSchema: z.object({
  lead_id: z.string().uuid(),
  to_stage_id: z.string().uuid(),
  reason: z.string().max(500).optional()
})
```

Audit log entry com `change.from_stage_id`, `change.to_stage_id`, `reason`.

#### `crm_update_pipeline_lost_reasons`
**No REST mirror**: faz o que a tela Configurações › Funis faz em `settings.lost_reasons`.

```ts
inputSchema: z.object({
  pipeline_id: z.string().uuid(),
  adicionar: z.array(z.object({ label: z.string(), categoria: z.string().optional() })).max(50).default([]),
  remover: z.array(z.string()).max(50).default([])
})
outputSchema: z.object({
  pipeline_id: z.string().uuid(),
  motivos_de_perda: z.array(z.object({ label, categoria: z.string().optional() })),
  nao_encontrados: z.array(z.string())  // pedidos em `remover` que o funil não tinha
})
```

Recebe só a diferença; os motivos não citados ficam como estão. `adicionar` com um motivo que já
existe troca a categoria dele. O rótulo não aceita vírgula, porque a tela a usa como separador.
Remover um motivo não altera negócio já perdido.

**Escopo e papel**: `write`, `requiresRole: "admin"`, `requiresScope: "mcp:write"`, `apenasHumano`: o
papel é o da tela, e o turno do assistente não monta a ferramenta.

**Recusas**: `not_found` (404) para funil inexistente ou de outra organização, `state_conflict` (409)
quando o funil mudou entre a leitura e a gravação, `unprocessable_entity` (422) para pedido vazio,
motivo nas duas listas ou mais de 50 motivos.

**Auditoria**: `pipeline.config_updated`, com a contagem e sem os textos.

### 3.3 Tool especial (sem espelho REST)

#### `crm_request_human_handoff`
**No REST mirror** — específica de runtime.

```ts
inputSchema: z.object({
  reason: z.string().min(1).max(500),
  urgency: z.enum(['low', 'normal', 'high']).default('normal'),
  suggested_assignee_role: z.enum(['agent', 'manager']).default('agent')
})

outputSchema: z.object({
  handoff_recorded: z.literal(true),
  conversation_id: z.string().uuid(),
  next_action: z.string()  // texto para o agente compor a mensagem final
})
```

**Side effects**:
1. Update `conversations.assigned_user_id` para o atendente disponível (round-robin entre users com role >= `suggested_assignee_role` e `presence='online'`)
2. Insert `crm_lead_activities` com `type='handoff'`, `metadata: { reason, urgency, source: 'ai_agent', run_id }`
3. Insert `event_log` `ai_agent.handoff_triggered`
4. Audit log entry `conversation.handoff` com `actor_type='ai_agent'`
5. **Marcar o run com `status='handoff'`** (em vez de 'completed') — runtime do Spec 10 §6.2 detecta e finaliza apropriadamente
6. Resposta `next_action` é uma string sugerindo ao agente o que dizer ao usuário ("Vou conectar você com um atendente humano agora") — agente integra na resposta final

---

### 3.4 Editar os assistentes de IA (só admin, por aplicativo conectado)

Para o dono corrigir, por um aplicativo conectado com token, como o assistente responde. Todas pedem papel `admin`, são
`apenasHumano` (o turno do agente não as monta) e ficam fora dos pacotes do seletor do assistente
(`lib/mcp/tools/ferramentas-do-administrador.ts`). As regras são as da tela, em
`lib/ai/agents/edicao.ts` e `lib/ai/agents/teste-da-versao.ts`.

Ler e alterar a configuração do assistente pede ainda a permissão de configuração do token. A ferramenta a
declara em `escopoDeConfiguracao` (`lib/mcp/types.ts`), e `lib/mcp/server.ts` a confere depois do escopo da
ferramenta (`requiresScope`) e antes do papel dela (`requiresRole`), pela regra de
`lib/mcp/alcance-de-configuracao.ts` (`recusaDeConfiguracao`). Do token comum a regra pede o papel de
administrador e `config:read` para ler ou `config:write` para alterar: é o escopo e o papel que a rota da API
de mesmo efeito pede do token (`scope` e `tokenRole` em `resolveAuthDual`, `lib/api/auth-dual.ts`), na mesma
ordem: o escopo, depois o papel. O MCP pede, a mais que a rota, o `requiresScope` da ferramenta (`mcp:read`
ou `mcp:write`).

A conexão por autorização (§2.2.1) é o token que o banco grava com `aud:mcp` e `role:admin`. Dela a regra pede
o papel de administrador e o escopo de MCP: com `mcp:read` lê (as ferramentas de `config:read`) e com
`mcp:write` salva rascunho e testa. As ferramentas marcadas com `foraDaConexao` em `lib/mcp/types.ts`
(`crm_publish_ai_agent_version`, `crm_rollback_ai_agent` e `crm_save_org_memory`) a conexão não executa, com
qualquer escopo. Com `mcp:write`, a recusa abre com um código próprio (`publicar_e_na_tela`,
`voltar_versao_e_na_tela`, `aprendizado_e_na_tela`) e diz em qual tela a pessoa faz. Com só `mcp:read`, a
recusa é a do escopo da ferramenta, que `lib/mcp/server.ts` confere antes da regra de configuração:
`Token missing required scope 'mcp:write'.`, porque as três pedem `mcp:write`. `POST /api/v1/settings/api-tokens` responde 422 ao
pedido de token com `aud:mcp`, como responde a `actor:module:` e a `integration:`.

| Ferramenta | Rota da API de mesmo efeito |
|---|---|
| `crm_get_ai_agent_version` | `GET /api/v1/ai/agents/{id}/versions/{vid}` e `GET /api/v1/ai/agents/{id}/versions` |
| `crm_get_ai_agent_turn` | `GET /api/v1/ai/turn-traces` |
| `crm_save_ai_agent_draft` | `PATCH /api/v1/ai/agents/{id}/versions/{vid}` e `POST /api/v1/ai/agents/{id}/versions` |
| `crm_test_ai_agent_version` | `POST /api/v1/ai/agents/{id}/versions/{vid}/test` |
| `crm_publish_ai_agent_version` | `POST /api/v1/ai/agents/{id}/publish` |
| `crm_rollback_ai_agent` | sem rota própria: pela API são criar rascunho e publicar, as duas rotas acima |
| `crm_get_org_memory` | `GET /api/v1/ai/memory` |
| `crm_save_org_memory` | `POST /api/v1/ai/memory/entries` |
| `crm_list_knowledge_sources` | `GET /api/v1/ai/knowledge/sources` |
| `crm_list_improvement_proposals` | `GET /api/v1/ai/evolution` e `GET /api/v1/ai/agents/{id}/proposals` |

Criar um assistente pela API (`POST /api/v1/ai/agents`) pede do token `config:write` e papel `admin`. Listar
os assistentes pela API (`GET /api/v1/ai/agents`) pede `mcp:read` e papel de gerente, e o `system_prompt` de
cada item sai para o token que lê a configuração (`config:read` e papel `admin`, a mesma regra de alcance) e
para a sessão; para os demais tokens o item vem sem essa chave. `crm_list_ai_agents` não devolve o texto das
instruções e pede `mcp:read` e papel `admin`. Na sessão da tela, `resolveAuthDual` cobra só o
papel da rota (`role`): `scope` e `tokenRole` são lidos no ramo do token. A tabela e a regra são conferidas
por `tests/unit/mcp-configuracao-pede-a-permissao-da-api.test.ts`.

A recusa do token comum responde `Token missing required scope '<escopo>'.` ou
`Role '<papel>' insufficient (required: 'admin').`. Toda recusa é gravada em `api_audit_log`
(`mcp.tool_called`, `success: false`), com o texto. O campo é lido só no servidor MCP: o turno do assistente
(`lib/ai/runtime/tools.ts`) cobra `requiresRole` e `requiresScope`, como antes.

As ferramentas da memória da empresa, dos materiais e das sugestões de melhoria seguem a mesma regra pelo
servidor MCP:
`crm_get_org_memory`, `crm_list_knowledge_sources` e `crm_list_improvement_proposals` pedem `config:read`, e
`crm_save_org_memory` pede `config:write`. `crm_get_guide` informa em `seu_token.configura` (`le`, `altera`,
`publica`) o que o token alcança, pela mesma regra de alcance. No token comum: `le` com `mcp:read`,
`config:read` e papel `admin`; `altera` e `publica` com `mcp:write`, `config:write` e papel `admin`. Na conexão
por autorização de administrador: `le` com `mcp:read`, `altera` com `mcp:write` e `publica: false`, com uma
`regra` no índice que diz onde concluir. A conexão por autorização (OAuth) leva os escopos de
`ESCOPOS_CONHECIDOS` (`lib/mcp/oauth/config.ts`), que não incluem `config:read` nem `config:write`.

Na tabela, o escopo de configuração é o que o token comum apresenta.

| Tool | Escopo | O que faz |
|---|---|---|
| `crm_list_ai_agents` | `mcp:read` | assistentes, canal, versão publicada e rascunho |
| `crm_get_ai_agent_version` | `mcp:read` + `config:read` | instruções e configuração de uma versão (`publicada`, `rascunho` ou número) |
| `crm_get_ai_agent_turn` | `mcp:read` + `config:read` | últimos turnos de uma conversa: versão usada, ferramentas, interrupção, mensagens |
| `crm_save_ai_agent_draft` | `mcp:write` + `config:write` | correção como RASCUNHO, por troca exata / anexar / texto inteiro, em 1–5 assistentes |
| `crm_test_ai_agent_version` | `mcp:write` + `config:write` | prévia (`is_dry_run`), nada é enviado |
| `crm_publish_ai_agent_version` | `mcp:write` + `config:write` | `critico` → `destructiveHint`; número explícito, devolve o anterior |
| `crm_rollback_ai_agent` | `mcp:write` + `config:write` | `critico`; clona uma versão antiga e publica |

O servidor manda a cada cliente as dicas do protocolo (`annotations`) a partir do risco do
catálogo: `readOnlyHint` para leitura, `destructiveHint` para `critico` (`dicasDaFerramenta`,
`lib/mcp/server.ts`). O limite do texto de instruções é o da tela (20.000 caracteres).

## 4. Tool selection (per agent)

A versão do agente armazena `tool_ids text[]` (Spec 10 §3.2). Validação no publish:

```ts
const VALID_TOOL_IDS = [
  'crm_search_contacts', 'crm_get_contact',
  'crm_list_conversations', 'crm_count_conversations', 'crm_get_conversation', 'crm_get_conversation_history',
  'crm_list_leads', 'crm_count_leads', 'crm_get_lead', 'crm_list_pipelines',
  'crm_send_whatsapp_message', 'crm_create_lead', 'crm_update_lead', 'crm_move_lead_stage',
  'crm_request_human_handoff'
]

validateToolIds(version.tool_ids).forEach(t => {
  if (!VALID_TOOL_IDS.includes(t)) throw new ValidationError(`Unknown tool: ${t}`)
})
```

Endpoint `GET /api/v1/mcp/tools` (admin+) retorna o catálogo completo com schemas para a UI Spec 12 §3 popular o checklist.

No runtime interno dos agentes, `ai_agent_versions.followup.callback_enabled=false`
remove `crm_schedule_followup` depois da seleção por `tool_ids`, para o
Conversador e para o Operador. O filtro mantém `crm_list_followups`,
`crm_cancel_followup`, `crm_enroll_followup_flow` e ferramentas de agendamento
de compromisso. A superfície pública genérica `/api/mcp` não recebe política
por-agente: ela continua obedecendo ao token e às permissões do seu chamador.

---

## 5. Implementação (esqueleto)

### 5.1 Estrutura de arquivos

```
app/api/mcp/
  route.ts                  # MCP server entrypoint (Streamable HTTP)
lib/mcp/
  server.ts                 # createServer com tools registradas
  auth.ts                   # validateBearerToken → { organization_id, role, actor }
  tools/
    index.ts                # exports + VALID_TOOL_IDS array
    contacts.ts             # crm_search_contacts, crm_get_contact
    conversations.ts        # 3 tools
    messages.ts             # crm_send_whatsapp_message
    midia.ts                # crm_upload_conversation_media (#5836)
    leads.ts                # 4 tools
    pipelines.ts            # crm_list_pipelines
    handoff.ts              # crm_request_human_handoff
  schemas.ts                # Zod shared schemas (importadas dos handlers REST)
```

### 5.2 Tool wiring exemplo

```ts
// lib/mcp/tools/contacts.ts
import { z } from 'zod'
import type { McpToolHandler } from '../types'
import { listContactsHandler } from '@/app/api/v1/contacts/_handler'  // refactor: extrair handler core

export const crmSearchContacts: McpToolHandler = {
  name: 'crm_search_contacts',
  description: 'Search contacts by name, phone, or email. Returns up to 50 matches.',
  inputSchema: z.object({
    query: z.string().min(1).max(200),
    limit: z.number().int().min(1).max(50).default(10)
  }),
  handler: async (input, ctx) => {
    // ctx.organization_id, ctx.role, ctx.actor injetados pelo server core
    const result = await listContactsHandler({
      organization_id: ctx.organization_id,
      query: input.query,
      limit: input.limit
    })
    return {
      contacts: result.contacts,
      has_more: result.has_more
    }
  }
}
```

**Refactor exigido**: extrair handler core de cada Route Handler `app/api/v1/<resource>/route.ts` para `app/api/v1/<resource>/_handler.ts` para que (a) Route Handler chame e (b) MCP tool chame. Mantém audit, RLS, validação centralizados. Já é boa prática que estava por fazer.

### 5.3 Server core (`lib/mcp/server.ts`)

> **O bloco abaixo é o desenho de 2026-05, não o código.** O servidor de hoje difere dele em três
> pontos: a versão declarada é a do produto em execução, o `initialize` devolve `instructions`, e a
> lista registrada começa por `crm_get_guide`, que fica fora de `allTools` (mapa em
> `docs/architecture/mcp-manual-embutido.architecture.json`). Para ver o que vale, leia o código:
>
> ```bash
> grep -n "new McpServer" -A14 lib/mcp/server.ts
> ```

```ts
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp'
import { allTools } from './tools'

export function createMcpServer() {
  const server = new McpServer({
    name: 'deskcomm-crm',
    version: '0.1.0'
  })

  for (const t of allTools) {
    server.tool(t.name, t.description, t.inputSchema.shape, async (args, extra) => {
      const ctx = await resolveContext(extra)        // organization_id, role, actor from auth
      try {
        const result = await t.handler(args, ctx)
        await auditLog(t.name, args, result, ctx)    // mesmo audit do REST
        return { content: [{ type: 'text', text: JSON.stringify(result) }] }
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: e.message }] }
      }
    })
  }

  return server
}
```

**Como a recusa e o erro voltam.** O bloco acima é o desenho original; o que vale é `lib/mcp/server.ts`:

- **Recusa que o handler devolve** — qualquer formato que `recusaDaChamada` reconhece (`lib/mcp/desfecho-da-chamada.ts`), menos o desfecho incerto — sai com `isError: true`. O corpo não muda: `content` e `structuredContent` trazem o objeto do handler, com `motivo` e `mensagem`. Cliente que trata `isError` como exceção cai nesse ramo.
- **Desfecho incerto** (`resultado_incerto: true`) sai SEM `isError`, mesmo quando a resposta também traz `error`. Não é recusa: a escrita pode ter sido feita no sistema de fora, e a marca convidaria o cliente a repetir. Continua auditado como não-sucesso.
- **Vazio declarado** ("não achei") é resposta: sai sem `isError`.
- **Argumento que a ferramenta não declara** é recusado, em toda ferramenta: `isError: true`, nada é executado, e o texto diz quais argumentos não existem e quais ela aceita — só nomes. Vale para a raiz de `arguments`; o campo que a ferramenta declara aberto (`custom_fields`, `metadata`) aceita o que aceitava, e `_meta` do protocolo não é argumento. O `inputSchema` que o `tools/list` publica é o de antes: o teste compara o de cada ferramenta com o que o SDK publica da mesma forma crua.
  - **Chaves que o cliente injeta.** `sessionId`, `action`, `chatInput` e `toolCallId` — que o nó de agente do n8n põe em toda chamada, sem ajuste que desligue — são descartadas antes da validação quando a ferramenta não as declara: a chamada não é recusada, não vira linha de falha e a ferramenta não as recebe. Ferramenta que declara uma delas vale pelo esquema dela. A lista é uma constante em `lib/mcp/server.ts`, com a origem de cada nome.
  - **Válvula.** `MCP_UNKNOWN_ARGUMENTS=ignore` (`lib/env.ts`) volta a descartar em silêncio o argumento desconhecido da raiz. Vazio, `reject` ou qualquer outro valor recusa. O valor inválido segue recusado, auditado e contado nos dois modos.
  - **Nome é texto de quem chamou.** O nome de uma chave desconhecida, na raiz ou dentro de um objeto aninhado, só volta se tiver forma de nome (`^[A-Za-z_][A-Za-z0-9_]{0,63}$`), até 20 por problema; o resto vira `(+N not shown)`. O caminho do problema (`at campo.subcampo`) sai só até onde é chave do esquema. O nome da ferramenta que não existe segue a mesma regra: fora da forma, a resposta é `Tool not found`, sem o nome.
- **Valor inválido em argumento declarado** segue recusado com o texto de sempre (`MCP error -32602: Input validation error: Invalid arguments for tool …`).
- As duas recusas acima passam pelo teto (§7) e pela auditoria (§6) como qualquer chamada. Quem faz a validação é `lib/mcp/server.ts`, no tratador de `tools/call`, e não mais o SDK antes de o nosso código rodar. O contrato está preso em `tests/unit/mcp-servidor-argumento-desconhecido.test.ts`, que varre o catálogo inteiro.
- **Exceção** sai com `isError: true` e o texto do erro (para o `ApiError` de status 500 ou maior vale o item próprio, mais abaixo nesta lista) — a que a ferramenta lança e a que a validação dos argumentos lança (um `refine` ou `transform` do esquema), as duas com linha na auditoria. Se o próprio tratamento falhar (a escrita da auditoria), a resposta é `isError` com `unknown_error` e a causa vai ao log: nenhuma exceção de dentro do tratador de `tools/call` sai como erro JSON-RPC. Quando o que foi lançado não é `Error`, só um objeto com `message` de texto em forma de nome (o erro do banco, `{ code, message, details, hint }`, com `message: "service_channel_not_found"`) sai com esse NOME; qualquer outra coisa sai `unknown_error`. `details` e `hint` nunca saem, e a causa fica no log do servidor, com o `request_id` da linha de auditoria.
- **Falha interna registrada por `falhaInterna`** (`lib/mcp/falha-interna.ts`): a ferramenta que registra por essa função a leitura ou a gravação que não concluiu grava o detalhe técnico no log, com o `request_id`, e a mensagem que sai diz o que fazer — tentar de novo em instantes e, se repetir, informar o `request_id` a quem administra a instalação. As oito ferramentas do item «`ApiError` que a ferramenta responde sem lançar», mais abaixo nesta lista, usam a função só para o registro, e a mensagem delas é a descrita lá. Quando parte da operação já tinha sido gravada antes do ponto que falhou (a passagem para humano já registrada, um dos assistentes já salvo numa chamada com vários), a função é chamada com `jaGravouParte` e a frase é outra: não manda tentar de novo, diz que parte já foi gravada e que é para conferir antes de repetir. A ferramenta segue avisando no formato dela: exceção com o código que já usava, `{ erro, mensagem }` ou `FalhaExplicada`. Texto em forma de nome segue na mensagem, pela mesma régua da exceção acima. Em `crm_request_human_handoff`, a conferência do atendimento, que vem depois de a passagem estar registrada, sai com essa segunda frase; quando o texto dela tem forma de nome (`service_boundary_stale`), a mensagem é o nome seguido de `: a passagem JÁ foi registrada nesta chamada (a conversa saiu do atendimento automático). Não repita a passagem.`; a leitura de quem pode receber, que também vem depois de a passagem estar registrada, quando não conclui registra a causa no log pela mesma função (`onde: crm_request_human_handoff.elegiveis`), a conversa segue para a fila como quando ninguém pode receber, e a resposta é a de fila (`queued: true` e `position`), também quando a causa tem forma de nome (`routing_channel_invalid`); a leitura da posição, feita com a conversa já na fila, quando não conclui registra a causa no log pela mesma função (`onde: crm_request_human_handoff.posicao`) e a resposta de fila sai com `position: null`; se a própria entrada na fila não conclui, vale a segunda frase; e quando o próprio motor da passagem não conclui por motivo interno (`orchestrator_error`, `elegibilidade_indeterminada`, ou `conversation_not_found` para a conversa que a ferramenta acabou de ler), a resposta mantém a forma de sempre (`handoff_recorded: false`) e o `next_action` traz a orientação de tentar de novo, com o `request_id`. `crm_get_channel_status` registra o detalhe pela mesma função e responde com o retorno dela. `crm_enroll_followup_flow` repassa a frase da inscrição (`lib/followup/enroll.ts`), que registra o detalhe na linha `[followup/enroll] a inscrição não concluiu`. O contrato está preso em `tests/unit/mcp-falha-da-ferramenta-diz-o-que-fazer.test.ts`, que varre `lib/mcp/tools` e a inscrição, e em `tests/unit/mcp-falha-interna-pela-rota.test.ts`.
- **`ApiError` de status 500 ou maior na execução da ferramenta** (`mensagemDaExcecao`, em `lib/mcp/falha-interna.ts`): quando a exceção capturada no tratador de `tools/call` é um `ApiError` com `status` de 500 para cima e não é `FalhaExplicada`, o servidor chama `falhaInterna` com o nome da ferramenta em `onde`, e a mensagem do erro vai ao log (até 500 caracteres), na linha `[mcp] a ferramenta não concluiu`, com o `request_id`. O texto da resposta é o mesmo que a auditoria grava. Mensagem em forma de nome volta como está: o `ApiError` criado sem mensagem tem o próprio código como mensagem, e um código como `internal_error` sai como está. Para as outras mensagens, a resposta é uma das duas frases de `mensagemDaExcecao`, e nenhuma das duas diz de quem é a causa: em ferramenta de leitura (`category: "read"`), que não foi possível concluir agora e que é para tentar de novo em instantes e, se repetir, informar o `request_id` a quem administra a instalação; nas outras categorias, que não foi possível concluir, que dali não dá para saber se algo foi gravado, que é para conferir antes de repetir e, se repetir, informar o `request_id`. `FalhaExplicada` (`lib/api/types.ts`) é a subclasse de `ApiError` para a mensagem de status 500 ou maior escrita para quem chamou, a que diz em que estado a operação ficou ou o que fazer em seguida: sai com a própria mensagem, e o servidor não chama `falhaInterna` para ela. Para ler onde ela é usada: `git grep -n "new FalhaExplicada(" -- lib app`. Em `crm_get_channel_status`, a leitura dos canais que falha lança `FalhaExplicada` com o retorno de `falhaInterna` como mensagem. `ApiError` abaixo de 500 e os outros `Error` saem com a própria mensagem, como no item da exceção. No turno do assistente, `lib/ai/runtime/tools.ts` chama a mesma função para o `Error` capturado na execução da ferramenta: a mensagem que ela devolve vai para a auditoria e, nos ramos que respondem ao modelo com a mensagem da exceção, é o `error` que o modelo recebe. O contrato está preso em `tests/unit/mcp-falha-5xx-do-handler-vira-orientacao.test.ts` e em `tests/unit/mcp-falha-5xx-pela-ponte-e-frase-do-handler.test.ts`. A varredura de `tests/unit/mcp-falha-da-ferramenta-diz-o-que-fazer.test.ts` reprova, em `lib/mcp/tools`, o `new ApiError(` com `falhaInterna(` na mensagem, e confere, em `lib` e `app`, que a mensagem de todo `new FalhaExplicada(` é texto escrito ali (string, ou template sem `.message`, com ou sem `t(…)` ou `traduzir(…)` em volta) ou chamada de `falhaInterna`, salvo as linhas declaradas nela com o motivo.
- **`ApiError` que a ferramenta responde sem lançar**: `crm_book_appointment`, `crm_reschedule_appointment`, `crm_cancel_appointment`, `crm_confirm_appointment`, `crm_set_appointment_outcome`, `crm_update_contact`, `crm_create_contact` e `crm_delete_task` capturam o `ApiError` da operação e respondem com um objeto em que o campo do verbo é `false` (`marcado`, `remarcado`, `cancelado`, `confirmado`, `registrado`, `atualizado`, `criado`, `deleted`), com `motivo` e `mensagem`. Abaixo de 500, `mensagem` é a recusa escrita na própria ferramenta. Com `status` de 500 para cima (nas cinco de agenda, salvo `FalhaExplicada`, adiante neste item), a ferramenta chama `falhaInterna` uma vez, com o próprio nome em `onde`, e a mensagem do erro vai ao log na linha `[mcp] a ferramenta não concluiu`, com o `request_id`; `mensagem` começa pelo texto da ferramenta para o erro e termina com uma frase que traz o `request_id`. O começo é, nas cinco de agenda e em `crm_delete_task`, o texto que a ferramenta dá para o código do erro; em `crm_update_contact`, `não consegui gravar agora; o cadastro ficou como estava.`; em `crm_create_contact`, `não consegui cadastrar agora; o cadastro ficou como estava.`. O fim é, nas cinco de agenda, `Daqui não dá para saber se algo foi gravado. Para investigar, informe o request_id … a quem administra a instalação (o detalhe fica no log do servidor).`; nas outras três, `Se repetir, informe o request_id … a quem administra a instalação (o detalhe fica no log do servidor).`. O agente de voz (`workers/voice-agent/agenda-da-voz.ts`) repassa só as duas primeiras frases de `mensagem`, e por isso, nas de agenda, o texto do código vem primeiro. Só nas cinco de agenda, `FalhaExplicada` sai com a própria mensagem em `mensagem`, e a captura não chama `falhaInterna` para ela. O que não é `ApiError` sobe, e vale o item da exceção. `crm_find_and_book_appointment` marca pelo handler de `crm_book_appointment`: a linha do log sai com `onde: crm_book_appointment`. O contrato está preso em `tests/unit/mcp-ferramenta-que-responde-ao-erro-do-handler.test.ts`.

**Contexto do Protocolo DeskLabs.** De `_meta` o servidor lê só `desklabs.protocol/context`; ausente, a chamada segue como sempre. O contrato (recusas, recibo em `_meta`, `desklabs_get_receipt` e `desklabs_get_manifest`, que ignoram argumento desconhecido) está em [`docs/integracao/protocolo-desklabs.md`](../integracao/protocolo-desklabs.md).

Recusa em formato que a régua não reconhece volta sem a marca. Para ler os formatos que ela reconhece hoje: `grep -n -A11 "OS FORMATOS RECONHECIDOS" lib/mcp/desfecho-da-chamada.ts`. O contrato está preso em `tests/unit/mcp-servidor-recusa-nao-e-sucesso.test.ts`.

### 5.4 Route handler

```ts
// app/api/mcp/route.ts
import { createMcpServer } from '@/lib/mcp/server'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(req: NextRequest) {
  const auth = await validateBearerToken(req.headers.get('authorization'))
  if (!auth) return new Response('Unauthorized', { status: 401 })

  const transport = new StreamableHTTPServerTransport({ /* config */ })
  const server = createMcpServer()
  await server.connect(transport)
  return transport.handleRequest(req, auth)
}

export const GET = POST   // SSE stream initiation
```

---

## 6. Audit log

Cada tool call (success ou failure) gera entrada em `api_audit_log`:

```sql
insert into api_audit_log (
  organization_id, actor_type, actor_id,
  action, resource_type, resource_id,
  request_payload, response_status,
  duration_ms
) values (
  $org, 'ai_agent', $run_id,
  'mcp.tool_called', 'mcp_tool', $tool_name,
  jsonb_build_object('args', $args, 'result_summary', $summary),
  $status, $duration
)
```

`actor_type='ai_agent'` permite filtrar audit por origem (humana vs automática) — útil pra LGPD e investigações.

O bloco acima é o desenho original; o que é gravado hoje está em `lib/mcp/audit.ts` (`metadata`). A chamada recusada por validação de argumentos também deixa linha: `success: false`, `desfecho: "recusa"`, `motivo` `argumento_desconhecido` ou `argumento_invalido`, e em `args` só `recusados`, com o campo e o tipo do problema de cada um. Quando é a própria validação que lança, a linha sai com `args` vazio.

---

## 7. Rate limiting (per token)

- Per token: 60 calls/min (sliding window Upstash)
- Per organization: 600 calls/min agregado
- Por tool: write tools (`*_create*`, `*_update*`, `*_send*`) limitadas a 30/min per token

Excedeu → MCP error `-32004` Rate Limited. Agente pode tentar continuar com tools restantes ou abortar.

---

## 8. Observability

Métrica adicional em `ai_agent_runs.tool_calls` jsonb (Spec 10 §3.4):

```jsonb
[
  {
    "step": 1,
    "tool_name": "crm_search_contacts",
    "args": { "query": "joao" },
    "result_summary": "3 contacts matched",
    "started_at": "...",
    "ended_at": "...",
    "duration_ms": 142,
    "tokens_in": 0,
    "error": null
  }
]
```

Sentry breadcrumbs: 1 por tool call, com `tool_name`, `duration_ms`, `error_code` (sem args completos para evitar leak de PII).

---

## 9. Testes

- Unit por tool: input validation, output shape, RLS escope (org A vê só de org A)
- Integration: bearer token inválido → 401; role insuficiente → 403; rate limit → 429
- Concurrent calls: 10 calls paralelas mesma tool, mesma org → todas passam, audit registra 10
- Adversarial: tool tenta acessar `organization_id` do body em vez de ctx → teste fail garante uso do ctx

---

## 10. Definition of Done

1. `app/api/mcp/route.ts` deployado, GET+POST handlers funcionando
2. 13 tools registradas (10 que mapeiam REST + 3 utilitários: handoff, list_pipelines, get_conversation_history)
3. Endpoint `GET /api/v1/mcp/tools` retornando catálogo com schemas
4. Refactor: cada Route Handler `/api/v1/<resource>/route.ts` tem `_handler.ts` extraído
5. Audit log entries `mcp.tool_called` aparecendo
6. Rate limit aplicado (Upstash)
7. Token mint efêmero para `actor_type='ai_agent'` implementado
8. Bearer plaintext nunca em log/Sentry (smoke test no CI)
9. Documentação tenant-facing: como conectar Cursor/Claude Desktop ao MCP (preview-only, no MVP exposto apenas internamente)
10. Cliente MCP do Spec 10 conecta com sucesso e lista tools

---

## 11. Cross-references

- Spec 10 — runtime que consome este MCP via `createMCPClient`
- Spec 01 — `api_tokens` table reusada para auth bearer
- Spec 02/03/04 — handlers REST que as tools encapsulam
- Spec 12 — UI mostra catálogo de tools para tenant escolher por agente
