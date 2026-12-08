---
impacto: nada_mudou
secao: corrigido
titulo: A cerca de isolamento passa a cobrir o cliente de serviço recebido por parâmetro
---

A varredura que cobra `organization_id` nas consultas feitas com o cliente de serviço (o que contorna a RLS) só enxergava o cliente criado no próprio arquivo. O handler do MCP recebe o cliente pronto, então o arquivo dele ficava inteiro fora da régua. Agora a varredura reconhece o cliente recebido por parâmetro pela anotação de tipo e acompanha o caminho do `ctx.supabase`.

**Onda A — fechamento do caminho administrativo:**
- 29 parâmetros de `lib/mcp` retipados com `ReturnType<typeof createAdminClient>`.
- 3 funções externas retipadas: `proporDadoDoContato`, `vencePropostasDeDado`, `propoeReativacao`.
- 3 consultas corrigidas com filtro de `organization_id`:
  - `contact_field_proposals` em `lib/contacts/proposta-de-dado.ts:458`.
  - `crm_leads` em `lib/leads/reactivation.ts:69`.
  - `crm_lead_reactivations` em `lib/leads/reactivation.ts:77`.

**Dispensa da poda estreitada:**
- `CHAVE_SEM_TENANT_LIBERADA` agora exige `arquivo`, `tabela` e `funcao` correspondentes.
- A dispensa atinge somente `revogarVencidas` em `lib/mcp/servidor-externo/do-agente/revogacao.ts`.
- Outras consultas a `mcp_oauth_pedidos` no mesmo arquivo continuam sob a régua.

**Superfície do cliente admin no subgrafo do MCP congelada:**
- Um teste novo inventaria toda função alcançada com `ctx.supabase`/`cfg.supabase` e a classe com que o parâmetro foi declarado (`admin`, `dual` ou `indefinido`).
- O inventário reprova quando uma função entra sem classificação, quando uma entrada some ou quando a classe muda.
- É congelamento de superfície, não prova de procedência: ele responde "quem pode receber o cliente admin", não "de onde veio o `organization_id` de cada consulta".

Ao estender a varredura, quatro consultas que buscavam a linha apenas pelo id passaram a ser cobradas e foram corrigidas para filtrar também a organização: a leitura do `base_url` de credencial de IA, a gravação do desfecho do webhook da sessão oficial e as duas retomadas de evento de webhook (`webhook_events_log`). Nenhuma delas muda o que o operador vê; a linha continua sendo encontrada, agora com o dono conferido.

Nenhuma ação é necessária na atualização.
