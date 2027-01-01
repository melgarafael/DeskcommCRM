# Contrato das rotas REST que aceitam token de integração (`dsk_...`)

Este documento lista todas as rotas de `app/api/v1` que usam `resolveAuthDual` (`lib/api/auth-dual.ts`),
ou seja, aceitam **tanto cookie de sessão do painel quanto `Authorization: Bearer dsk_...`**.

A completude desta tabela é vigiada pelo teste-guarda
`tests/unit/contrato-rotas-com-token.test.ts` (nenhuma rota com `resolveAuthDual` pode ficar
de fora, nenhuma rota listada pode deixar de existir, e a coluna **Métodos** de cada rota tem de
listar exatamente os handlers que chamam `resolveAuthDual`).

## Como autenticar

Envie o token criado em **Configurações › Tokens de API** no cabeçalho HTTP:

```http
Authorization: Bearer dsk_...
```

- **Escopo (`scope`):** cada rota exige o escopo listado na tabela. Tokens antigos não ganham
  escopos novos automaticamente.
- **Papel do token (`role:*`):** sem nenhum escopo `role:*`, o token age como `agent`. Algumas
  rotas exigem `role:ai_operator`, `role:manager` ou `role:admin` (além do escopo).
- **`config:read` / `config:write`:** não cobrem apenas agentes e roteadores de IA — cobrem
  também configurações da organização como funis, etiquetas, respostas rápidas, equipe atribuível
  e modelos. Além disso, `config:read` cobre as janelas de manutenção dos canais
  (`GET /api/v1/channel-schedules`), e `config:write` cobre o título da agenda
  (`PATCH /api/v1/settings/agenda-apresentacao`). Consulte a tabela abaixo.
- **Exceção fora de `resolveAuthDual`:** `/api/v1/contacts` aceita Bearer por um helper próprio
  (`resolveContactsAuth`, exigindo `mcp:read` na leitura).

## O que hoje é somente sessão do painel (e alternativas via MCP)

As ações abaixo ainda exigem sessão do navegador em `/api/v1` (a liberação para token é decisão
de produto em aberto na issue #6654):

- Reagir a mensagem (`POST /api/v1/messages/[id]/reactions`).
- Encaminhar mensagem (`POST /api/v1/messages/[id]/forward`).
- Editar, apagar ou reenviar mensagem (`PATCH/DELETE /api/v1/messages/[id]`, `POST /api/v1/messages/[id]/retry`).
- Assumir, transferir ou devolver conversa pela rota REST (`claim`, `transfer`, `release`).
- Marcar conversa como lida/não lida (`mark-read`, `mark-unread`) ou arquivar via `PATCH /api/v1/conversations/[id]`.
- Agendar envio de mensagem (`/api/v1/mensagens-agendadas`).

Além disso, uma rota do inventário abaixo pode ter outros métodos que só aceitam sessão do painel:
com token, vale apenas o que está na coluna **Métodos** da rota.

**Alternativas que já funcionam com o mesmo token `dsk_...` via `POST /api/mcp` (`mcp:write`):**

- **Atribuir, transferir e devolver à fila:** ferramenta `crm_assign_conversation` (`reason='transfer'` ou `reason='release'`).
- **Aplicar e remover tag da conversa:** ferramenta `crm_manage_tags` com `target_kind: "conversation"`.

## Resumo por escopo

| Escopo | Rotas |
| --- | ---: |
| `mcp:read` | 106 |
| `mcp:write` | 83 |
| `config:read` | 71 |
| `config:write` | 69 |
| `conversations:write` | 4 |
| `contacts:read` | 1 |
| `trabalhadores:missoes` | 3 |

## Inventário completo

| Rota | Métodos | Escopo(s) | Papel mínimo do token |
| --- | --- | --- | --- |
| `/api/v1/ads/meta/accounts` | `GET` | `mcp:read` | `manager` |
| `/api/v1/ads/meta/campaigns` | `GET` | `mcp:read` | `manager` |
| `/api/v1/agenda/agendamentos` | `DELETE`, `PATCH`, `POST` | `mcp:write` | `ai_operator` |
| `/api/v1/agenda/aviso` | `GET` | `mcp:read` | `admin` |
| `/api/v1/agenda/configuracao` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/agenda/enderecos` | `GET`, `POST` | `mcp:read`, `mcp:write` | `agent` |
| `/api/v1/agenda/excecoes` | `DELETE`, `GET` | `mcp:read`, `mcp:write` | `agent`, `manager` |
| `/api/v1/agenda/horarios-livres` | `GET` | `mcp:read` | `agent` |
| `/api/v1/agenda/pessoas` | `GET` | `mcp:read` | `agent (padrão)` |
| `/api/v1/agenda/servicos` | `POST` | `mcp:write` | `manager` |
| `/api/v1/agenda/servicos/atualizar` | `POST` | `mcp:write` | `agent` |
| `/api/v1/agenda/tipos` | `DELETE`, `GET`, `PATCH`, `POST` | `mcp:read`, `mcp:write` | `viewer`, `manager` |
| `/api/v1/agenda/tipos/reativar` | `POST` | `mcp:write` | `manager` |
| `/api/v1/agenda/vinculos` | `GET` | `mcp:read` | `agent` |
| `/api/v1/ai/agents` | `GET`, `POST` | `mcp:read`, `config:write` | `manager`, `admin` |
| `/api/v1/ai/agents/[id]` | `DELETE`, `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/agents/[id]/duplicate` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/agents/[id]/pause` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/agents/[id]/proposals` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/agents/[id]/proposals/[pid]/apply` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/agents/[id]/publish` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/agents/[id]/reconcile` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/agents/[id]/runs` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/agents/[id]/tool-usage` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/agents/[id]/versions` | `GET`, `POST` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/agents/[id]/versions/[vid]` | `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/agents/[id]/versions/[vid]/test` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/agents/assignable` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/automatico-ativo` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/budget` | `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/cases` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/cases/[id]` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/evolution` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/followup-flows` | `GET`, `POST` | `mcp:read`, `mcp:write` | `viewer`, `manager` |
| `/api/v1/ai/followup-flows/[id]` | `DELETE`, `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/followup-flows/[id]/disable` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/followup-flows/[id]/duplicate` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/followup-flows/[id]/export` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/followup-flows/from-model` | `POST` | `mcp:write` | `manager` |
| `/api/v1/ai/followup-flows/import` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/followup-flows/modelos-aprovados` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/followups/enrollments` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/followups/enrollments/[id]` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/followups/enrollments/[id]/cancel` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/followups/enrollments/[id]/pause` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/followups/enrollments/[id]/snooze` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/followups/promises/[id]/cancel` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/followups/queue` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/guardrail-layers` | `GET`, `PUT` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/knowledge/busca` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/knowledge/reindex-all` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/knowledge/sources` | `GET`, `POST` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/knowledge/sources/[id]` | `DELETE`, `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/knowledge/sources/[id]/conteudo` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/knowledge/sources/[id]/reindex` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/knowledge/sources/[id]/trechos` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/knowledge/sources/upload` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/mapas` | `DELETE`, `GET`, `PUT` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/mapas/testar` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/memory` | `GET`, `POST` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/memory/entries` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/memory/entries/[id]` | `PATCH` | `config:write` | `admin` |
| `/api/v1/ai/memory/versions/[id]` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/operator-metrics` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/pacing` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/routers` | `GET`, `POST` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/routers/[id]` | `DELETE`, `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/routers/[id]/members` | `PUT` | `config:write` | `admin` |
| `/api/v1/ai/routers/[id]/test` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/routing-results` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/routing-results/[id]` | `PATCH` | `config:write` | `admin` |
| `/api/v1/ai/runs` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/skills` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/skills/[name]` | `DELETE`, `GET`, `PUT` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/skills/[name]/install` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/skills/[name]/restore` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/skills/[name]/versions` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/skills/import` | `POST` | `config:write` | `admin` |
| `/api/v1/ai/style-adjustments` | `GET`, `PUT` | `config:read`, `config:write` | `admin` |
| `/api/v1/ai/turn-traces` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/usage` | `GET` | `config:read` | `admin` |
| `/api/v1/ai/voz` | `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/attendants/availability` | `GET` | `config:read` | `admin` |
| `/api/v1/attendants/sectors` | `GET` | `config:read` | `admin` |
| `/api/v1/audit` | `GET` | `mcp:read` | `manager` |
| `/api/v1/automation-rules` | `GET` | `config:read` | `admin` |
| `/api/v1/automation-rules/[id]` | `DELETE` | `config:write` | `admin` |
| `/api/v1/automation-rules/[id]/runs` | `GET` | `config:read` | `admin` |
| `/api/v1/automation-rules/runs` | `GET` | `config:read` | `admin` |
| `/api/v1/calls` | `GET` | `mcp:read` | `manager` |
| `/api/v1/campaign-suppressions` | `GET`, `POST` | `mcp:read`, `mcp:write` | `manager` |
| `/api/v1/campaign-suppressions/[id]` | `DELETE` | `mcp:write` | `manager` |
| `/api/v1/campaign-templates` | `GET`, `POST` | `mcp:read`, `mcp:write` | `manager` |
| `/api/v1/campaign-templates/[id]` | `DELETE`, `PATCH` | `mcp:write` | `manager` |
| `/api/v1/campaigns` | `GET`, `POST` | `mcp:read`, `mcp:write` | `manager` |
| `/api/v1/campaigns/[id]` | `GET`, `PATCH` | `mcp:read`, `mcp:write` | `manager` |
| `/api/v1/campaigns/[id]/metrics` | `GET` | `mcp:read` | `manager` |
| `/api/v1/campaigns/[id]/recipients` | `GET` | `mcp:read` | `manager` |
| `/api/v1/campaigns/modelos` | `GET` | `mcp:read` | `manager` |
| `/api/v1/campaigns/preview` | `POST` | `mcp:write` | `manager` |
| `/api/v1/channel-schedules` | `GET` | `config:read` | `admin` |
| `/api/v1/channel-sessions` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/channel-sessions/[id]` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/channel-sessions/[id]/acervo` | `GET` | `mcp:read` | `admin` |
| `/api/v1/channel-sessions/[id]/ai-access` | `GET` | `mcp:read` | `admin` |
| `/api/v1/channel-sessions/[id]/disabled` | `GET` | `mcp:read` | `admin` |
| `/api/v1/channel-sessions/[id]/groups` | `GET` | `mcp:read` | `manager` |
| `/api/v1/channel-sessions/[id]/historico` | `GET` | `mcp:read` | `admin` |
| `/api/v1/channel-sessions/[id]/pausa-antes-da-primeira-resposta` | `GET` | `mcp:read` | `admin` |
| `/api/v1/companies` | `GET`, `POST` | `mcp:read`, `mcp:write` | `viewer`, `agent` |
| `/api/v1/companies/[id]` | `DELETE`, `GET`, `PATCH` | `mcp:read`, `mcp:write` | `viewer`, `agent`, `manager` |
| `/api/v1/companies/[id]/enrich` | `POST` | `mcp:write` | `manager` |
| `/api/v1/companies/lookup` | `GET` | `mcp:read` | `manager` |
| `/api/v1/company-people` | `POST` | `mcp:write` | `agent` |
| `/api/v1/company-people/[id]` | `PATCH` | `mcp:write` | `agent` |
| `/api/v1/contact-tags` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/contacts/[id]` | `GET`, `PATCH` | `mcp:read`, `mcp:write` | `agent` |
| `/api/v1/contacts/[id]/always-human` | `DELETE`, `POST` | `mcp:write` | `manager` |
| `/api/v1/contacts/[id]/avatar` | `DELETE`, `GET`, `POST` | `contacts:read`, `mcp:write` | `viewer`, `agent` |
| `/api/v1/contacts/[id]/carteira` | `GET` | `mcp:read` | `agent` |
| `/api/v1/contacts/[id]/compras` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/contacts/[id]/crm-summary` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/contacts/[id]/hierarquia-do-anuncio` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/contacts/[id]/person` | `PATCH` | `mcp:write` | `agent` |
| `/api/v1/contacts/[id]/personal` | `DELETE`, `POST` | `mcp:write` | `manager` |
| `/api/v1/contacts/[id]/proposals` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/contacts/[id]/proposals/[proposal_id]` | `POST` | `mcp:write` | `agent` |
| `/api/v1/contacts/[id]/roteiros` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/contacts/[id]/roteiros/[enrollmentId]/negocio` | `POST` | `mcp:write` | `manager` |
| `/api/v1/contacts/[id]/timeline` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/contacts/[id]/vinculos` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/contacts/bulk` | `POST` | `mcp:write` | `agent` |
| `/api/v1/contacts/compare` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/contacts/duplicates` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/contacts/duplicates/dismiss` | `POST` | `mcp:write` | `manager` |
| `/api/v1/contacts/import` | `POST` | `mcp:write` | `agent` |
| `/api/v1/contacts/import/agenda` | `POST` | `mcp:write` | `agent` |
| `/api/v1/contacts/import/etiquetas-do-whatsapp` | `POST` | `mcp:write` | `agent` |
| `/api/v1/contacts/merge` | `POST` | `mcp:write` | `manager` |
| `/api/v1/conversation-tags` | `GET` | `mcp:read` | `agent` |
| `/api/v1/conversations` | `GET` | `mcp:read` | `agent` |
| `/api/v1/conversations/[id]` | `GET` | `mcp:read` | `agent` |
| `/api/v1/conversations/[id]/close` | `POST` | `conversations:write` | `agent` |
| `/api/v1/conversations/[id]/drafts` | `POST` | `mcp:write` | `agent` |
| `/api/v1/conversations/[id]/drafts/consume` | `POST` | `mcp:write` | `agent` |
| `/api/v1/conversations/[id]/media` | `POST` | `mcp:write` | `agent` |
| `/api/v1/conversations/[id]/messages` | `GET` | `mcp:read` | `agent` |
| `/api/v1/conversations/[id]/notes` | `GET`, `POST` | `mcp:read`, `mcp:write` | `agent` |
| `/api/v1/conversations/[id]/notes/[noteId]/media` | `GET` | `mcp:read` | `agent` |
| `/api/v1/conversations/[id]/notes/media` | `POST` | `mcp:write` | `agent` |
| `/api/v1/conversations/[id]/participants` | `GET` | `mcp:read` | `agent` |
| `/api/v1/conversations/[id]/passagens` | `GET` | `mcp:read` | `agent` |
| `/api/v1/conversations/[id]/pause-ai` | `POST` | `conversations:write` | `agent` |
| `/api/v1/conversations/[id]/reactivate-bot` | `POST` | `conversations:write` | `agent` |
| `/api/v1/conversations/[id]/reopen` | `POST` | `conversations:write` | `agent` |
| `/api/v1/conversations/[id]/retention` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/conversations/[id]/ritmo-de-conversas-novas` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/conversations/[id]/sector` | `GET`, `PUT` | `mcp:write`, `mcp:read` | `agent` |
| `/api/v1/conversations/[id]/snooze` | `DELETE`, `POST` | `mcp:write` | `agent` |
| `/api/v1/conversations/[id]/transfer` | `GET` | `mcp:read` | `agent` |
| `/api/v1/conversations/[id]/usable-for-rag` | `POST` | `mcp:write` | `agent` |
| `/api/v1/conversations/open-with-contact` | `POST` | `mcp:write` | `agent` |
| `/api/v1/demandas/[id]` | `PATCH` | `mcp:write` | `agent` |
| `/api/v1/financeiro/catalogo/[tipo]` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/financeiro/comandas` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/financeiro/comandas/[id]` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/financeiro/comandas/pendentes` | `GET` | `mcp:read` | `agent` |
| `/api/v1/financeiro/fidelidade` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/financeiro/lancamentos` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/honorarios/contratos` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/honorarios/contratos/[id]/parcelas` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/hotelaria/reservas` | `GET`, `POST` | `mcp:write`, `mcp:read` | `manager`, `viewer` |
| `/api/v1/imports` | `GET`, `POST` | `mcp:read`, `mcp:write` | `viewer`, `agent` |
| `/api/v1/imports/[id]` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/imports/[id]/undo` | `GET`, `POST` | `mcp:write` | `admin` |
| `/api/v1/leads` | `POST` | `mcp:write` | `agent` |
| `/api/v1/leads/[id]` | `PATCH` | `mcp:write` | `agent` |
| `/api/v1/leads/[id]/attachments` | `DELETE`, `GET`, `POST` | `mcp:read`, `mcp:write` | `viewer`, `agent` |
| `/api/v1/leads/[id]/attachments/[attachmentId]/media` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/leads/[id]/clone` | `GET`, `POST` | `mcp:read`, `mcp:write` | `agent` |
| `/api/v1/leads/[id]/contatos-relacionados` | `DELETE`, `GET`, `POST` | `mcp:read`, `mcp:write` | `viewer`, `agent` |
| `/api/v1/leads/[id]/eventos` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/leads/[id]/field-proposals` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/leads/[id]/field-proposals/[pid]` | `POST` | `mcp:write` | `agent` |
| `/api/v1/leads/[id]/lose` | `POST` | `mcp:write` | `agent` |
| `/api/v1/leads/[id]/move` | `POST` | `mcp:write` | `agent` |
| `/api/v1/leads/[id]/next-action` | `POST` | `mcp:write` | `agent` |
| `/api/v1/leads/[id]/reactivation` | `POST` | `mcp:write` | `agent` |
| `/api/v1/leads/[id]/retomar` | `POST` | `mcp:write` | `agent` |
| `/api/v1/leads/[id]/timeline` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/leads/[id]/win` | `POST` | `mcp:write` | `agent` |
| `/api/v1/leads/at-risk` | `GET` | `mcp:read` | `manager` |
| `/api/v1/leads/bulk` | `POST` | `mcp:write` | agent (`manager` em `delete` / `assign`) |
| `/api/v1/leads/import` | `GET`, `POST` | `mcp:write`, `mcp:read` | `agent` |
| `/api/v1/leads/proposals` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/leads/reactivations` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/message-template-groups` | `GET`, `POST` | `config:read`, `config:write` | `admin` |
| `/api/v1/message-template-groups/[id]` | `DELETE`, `PATCH` | `config:write` | `admin` |
| `/api/v1/message-template-groups/[id]/ordem` | `PUT` | `config:write` | `admin` |
| `/api/v1/message-templates` | `GET`, `POST` | `config:read`, `config:write` | `admin` |
| `/api/v1/message-templates/[id]` | `DELETE`, `PATCH` | `config:write` | `admin` |
| `/api/v1/message-templates/[id]/midias` | `POST` | `config:write` | `admin` |
| `/api/v1/message-templates/[id]/midias/[indice]` | `GET` | `config:read` | `admin` |
| `/api/v1/message-templates/[id]/ordem` | `PUT` | `config:write` | `admin` |
| `/api/v1/messages` | `POST` | `mcp:write` | `agent` |
| `/api/v1/messages/[id]/hide` | `DELETE`, `POST` | `mcp:write` | `manager` |
| `/api/v1/messages/[id]/media` | `GET` | `mcp:read` | `manager` |
| `/api/v1/metrics/atrito` | `GET`, `PATCH` | `mcp:read`, `mcp:write` | `manager` |
| `/api/v1/metrics/attendants` | `GET` | `mcp:read` | `manager` |
| `/api/v1/metrics/channels` | `GET` | `mcp:read` | `manager` |
| `/api/v1/metrics/contatos-novos` | `GET` | `mcp:read` | `manager` |
| `/api/v1/metrics/funil` | `GET` | `mcp:read` | `manager` |
| `/api/v1/metrics/lost` | `GET` | `mcp:read` | `manager` |
| `/api/v1/metrics/metas` | `GET` | `mcp:read` | `manager` |
| `/api/v1/metrics/serie` | `GET` | `mcp:read` | `manager` |
| `/api/v1/modulos/[modulo]/[objeto]` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/people` | `GET`, `POST` | `mcp:read`, `mcp:write` | `viewer`, `agent` |
| `/api/v1/people/[id]` | `GET`, `PATCH` | `mcp:read`, `mcp:write` | `viewer`, `agent` |
| `/api/v1/phone-numbers` | `GET`, `POST` | `mcp:read`, `mcp:write` | `manager` |
| `/api/v1/phone-numbers/[id]` | `PATCH` | `mcp:write` | `manager` |
| `/api/v1/pipelines` | `GET`, `POST` | `config:read`, `config:write` | `admin` |
| `/api/v1/pipelines/[id]` | `DELETE`, `PATCH` | `config:write` | `admin` |
| `/api/v1/pipelines/[id]/agent-mapping` | `GET`, `PUT` | `config:read`, `config:write` | `admin` |
| `/api/v1/pipelines/[id]/board` | `GET` | `config:read` | `admin` |
| `/api/v1/pipelines/[id]/forecast` | `GET` | `config:read` | `admin` |
| `/api/v1/pipelines/[id]/leads` | `GET` | `config:read` | `admin` |
| `/api/v1/pipelines/[id]/stages` | `GET`, `POST` | `config:read`, `config:write` | `admin` |
| `/api/v1/pipelines/[id]/stages/[stageId]` | `DELETE`, `PATCH` | `config:write` | `admin` |
| `/api/v1/pipelines/[id]/stages/win-rates` | `GET` | `config:read` | `admin` |
| `/api/v1/pipelines/default` | `GET` | `config:read` | `admin` |
| `/api/v1/products` | `GET`, `POST` | `config:read`, `config:write` | `admin` |
| `/api/v1/products/[id]` | `DELETE`, `PATCH` | `config:write` | `admin` |
| `/api/v1/products/[id]/fotos` | `POST`, `PUT` | `config:write` | `admin` |
| `/api/v1/products/import` | `GET`, `POST` | `config:write`, `config:read` | `admin` |
| `/api/v1/proposals` | `GET`, `POST` | `mcp:read`, `mcp:write` | `viewer`, `agent` |
| `/api/v1/proposals/[id]` | `DELETE`, `GET`, `PATCH` | `mcp:read`, `mcp:write` | `viewer`, `agent`, `manager` |
| `/api/v1/proposals/[id]/assistant/apply` | `POST` | `mcp:write` | `agent` |
| `/api/v1/proposals/[id]/assistant/disponibilidade` | `GET` | `mcp:read` | `agent` |
| `/api/v1/proposals/[id]/decide` | `POST` | `mcp:write` | `agent` |
| `/api/v1/proposals/[id]/documento` | `GET`, `PATCH` | `mcp:read`, `mcp:write` | `viewer`, `manager` |
| `/api/v1/proposals/[id]/modelo` | `PATCH` | `mcp:write` | `manager` |
| `/api/v1/proposals/[id]/previa` | `GET` | `mcp:read` | `agent` |
| `/api/v1/proposals/[id]/revise` | `POST` | `mcp:write` | `manager` |
| `/api/v1/prospecting` | `GET`, `POST` | `mcp:read`, `mcp:write` | `admin` |
| `/api/v1/prospecting/[id]/exportar` | `GET` | `mcp:read` | `admin` |
| `/api/v1/prospecting/adicionar` | `POST` | `mcp:write` | `admin` |
| `/api/v1/prospecting/importar` | `POST` | `mcp:write` | `admin` |
| `/api/v1/reports/activities` | `GET` | `mcp:read` | `manager` |
| `/api/v1/reports/financeiro` | `GET` | `mcp:read` | `viewer` |
| `/api/v1/reports/tags` | `GET` | `mcp:read` | `manager` |
| `/api/v1/settings/agenda-apresentacao` | `PATCH` | `config:write` | `admin` |
| `/api/v1/settings/campanhas` | `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/settings/links-de-contato` | `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/settings/proposal-templates` | `GET`, `POST` | `config:read`, `config:write` | `admin` |
| `/api/v1/settings/proposal-templates/[slug]` | `DELETE`, `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/settings/proposals` | `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/settings/prospeccao` | `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/settings/routing` | `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/settings/routing/channels` | `GET` | `config:read` | `admin` |
| `/api/v1/settings/sons` | `DELETE`, `GET`, `POST` | `config:read`, `config:write` | `admin` |
| `/api/v1/settings/task-plans` | `GET`, `PATCH` | `config:read`, `config:write` | `admin` |
| `/api/v1/tabelas-de-valores` | `GET`, `POST` | `mcp:read`, `mcp:write` | `viewer`, `admin` |
| `/api/v1/tabelas-de-valores/[id]/importar` | `POST` | `mcp:write` | `admin` |
| `/api/v1/tags/cores` | `GET` | `config:read` | `admin` |
| `/api/v1/tags/vocabulario` | `GET` | `config:read` | `admin` |
| `/api/v1/tasks` | `GET`, `POST` | `mcp:read`, `mcp:write` | `viewer`, `agent` |
| `/api/v1/tasks/[id]` | `DELETE`, `PATCH` | `mcp:write` | `agent`, `manager` |
| `/api/v1/team/assignable` | `GET` | `config:read` | `admin` |
| `/api/v1/trabalhadores/tarefas` | `POST` | `trabalhadores:missoes` | `manager` |
| `/api/v1/trabalhadores/tarefas/[id]` | `GET` | `trabalhadores:missoes` | `manager` |
| `/api/v1/trabalhadores/tarefas/[id]/eventos` | `GET` | `trabalhadores:missoes` | `manager` |
| `/api/v1/voice/calls/history` | `GET` | `mcp:read` | `agent` |
| `/api/v1/voice/ligacao-feita-nao-atendida` | `POST` | `mcp:write` | `agent` |
| `/api/v1/voice/opt-in` | `GET` | `mcp:read` | `manager` |
| `/api/v1/voice/sessions/status` | `GET` | `mcp:read` | `viewer` |
