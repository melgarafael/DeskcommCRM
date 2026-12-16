# Funil & CAPI — consolidação (gap G13) + plano pronto para G5 / G9 / G12-gravação

> **Régua desta medida.** Trabalho de noite sobre `main` local, a partir de
> `bccf779d10` (G8) e `874b3090aa` (G12, fatia de leitura). Tudo abaixo é
> leitura estática de código (grep/read), sem banco. As afirmações sobre
> *comportamento em runtime* são inferência marcada como tal.
>
> **Escopo deste documento.** É a peça que o plano de gap-analysis pediu para
> G13 — *"reconcile funnel models / consolidate CAPI config (design doc first —
> decision, not just code)"*. Aqui vive a **decisão**: os dois modelos de
> funil, as três tabelas de config CAPI, e o mecanismo de ponte que já existe
> mas está incompleto. No fim, as fatias de **G5 (picker de formulário)**,
> **G9 (rodízio por formulário/campanha)** e **G12-gravação (post orgânico,
> welcome-message, media-type, toque mais recente)** entram como **plano
> pronto para construir na manhã** — escopado, com os artefatos nomeados, sem
> código. Ninguém lê este arquivo e tem de re-escopar nada.

---

## (a) O que medi

### a.1 — Dois modelos de funil, e a ponte que já existe pela metade

O banco tem **duas máquinas de funil** que falam o mesmo domínio sem se
saberem:

| Máquina | Onde | Vocabulário | Dono |
|---|---|---|---|
| **Agente** | `lead_state` / `lead_state_transitions` (baseline:6514/6528) | **SETI valores fixos**: `new, contacted, qualifying, qualified, negotiating, won, lost` | o runtime do agente de IA |
| **Pipeline do tenant** | `crm_stages` / `crm_leads` | **arbitrário por tenant** (clínica: *Primeiro contato, Avaliação, Proposta…*; e-commerce: *Carrinho abandonado, Aguardando pagamento, Pago…*) | quem gerencia o funil |

Medido neste banco, a clínica tem 6 estágios e o e-commerce tem 8 — nenhum dos
dois cabe no vocabulário fixo de sete do agente.

**A ponte já existe, mas está incompleta** (baseline:9111, migration 0084):

- `crm_stages.agent_stage_hint text` — o mapeamento *estágio do tenant →
  estágio do agente*. `lib/leads/agent-mapping.ts` + `lib/leads/agent-stage-sync.ts`
  a mantêm, e `crm_stages` já carrega as duas pontes booleanas `is_won`/
  `is_lost` que o agente usa. Um CHECK de coerência (baseline:9146-9148)
  proíbe `is_won`/`is_lost` e `agent_stage_hint` dizerem coisas diferentes do
  MESMO estágio — é a família de defeito "um lado mudou e o outro não
  acompanhou" que a consolidação inteira encontrou.
- O buraco: **`null` é legítimo** (estágios como *Em separação* ou *Pós-venda*
  não têm equivalente no funil do agente) — e é por isso que a ponte não pode
  ser forçada. O agente que avança o PRÓPRIO funil (`lead_state`) move o card
  só quando o estágio do tenant tem `agent_stage_hint` / `is_won` / `is_lost`.
  Estágio sem ponte = o card fica parado num estágio que já não é verdade.

> **Decisão G13 (funil).** Não fundir os dois modelos — o vocabulário do
> agente é fixo de propósito (a máquina do agente precisa de um domínio
> fechado para o seu estado), e o do tenant é arbitrário de propósito
> (o clone renomeia lead/deal/won/lost). O que se consolida é a **PONTE**:
> `agent_stage_hint` já é a régua única; falta torná-la a ÚNICA fonte de
> "que estágio do agente corresponde a este do tenant", e não uma segunda
> declaração paralela. Isso é trabalho de repositório (ver (c.1)), não decisão
> nova — a decisão aqui é *manter a ponte como é* e *não* inventar um
> terceiro modelo.

### a.2 — CAPI: três tabelas de credencial, e a pergunta de onde mora o quê

A configuração de conversão (CAPI) está espalhada em **três** tabelas
(baseline, medido):

| Tabela | O que guarda | Quem lê |
|---|---|---|
| `ad_platform_connections` (23032) | `dataset_id`, `test_event_code`, `access_token_encrypted`, as colunas do Google (`google_customer_id`, `google_conversion_action_id`, `google_api`, `google_refresh_token_encrypted`…), `enabled` | `lib/plataformas-de-anuncio/credenciais.ts`, `lib/conversoes/estado-da-conexao.ts` |
| `ad_insights_connections` (23134) | o par de leitura separado de **insights/gasto** (o token de leitura de métricas, distinto do token de escrita de conversão) | `lib/plataformas-de-anuncio/credenciais-de-leitura.ts`, `lib/plataformas-de-anuncio/meta/fecho-do-gasto.ts` |
| `channel_sessions` / `campaign_channel_sessions` (37195) | o vínculo *número oficial → campanha/transporte* do canal (o 24h-window e os templates que G12 menciona "só valem no canal oficial") | o roteamento do canal, `lib/channels/meta/*` |

O G6 (gasto que vira linha e cruza com o CRM) **já** usa a separação correta:
escrita de conversão lê `ad_platform_connections`, leitura de métricas lê
`ad_insights_connections`. O risco de drift que G13 aponta não é a separação em
si — é que **não há uma única tela/doc que diga "esta config mora ali"**, e um
operador (ou uma sessão futura) pode gravar `test_event_code` num lugar e lê-lo
noutro.

> **Decisão G13 (CAPI).** A separação em três tabelas **é a arquitetura certa e
> não se muda**: escrever conversão, ler métricas e ligar número-a-campanha são
> três permissões diferentes com ciclos de vida diferentes (o token de leitura
> de insights expira à parte do token de escrita; o vínculo de número é por
> canal, não por conta). O que se consolida é **uma REGRA DE LOCALIZAÇÃO**:
> cada campo de config CAPI tem exatamente uma tabela-dona, declarada num
> lugar que a tela e o `docs` leem do mesmo sítio (ver (c.2)). Isso é
> documentação + um invariantes de "campo só num lugar", não migração de
> schema.

---

## (b) Por que não "só juntar numa tabela"

A tentação óbvia — fundir as três tabelas numa `caapi_config` — quebra três
coisas medidas:

1. **O token de leitura de insights tem vida própria.** `ad_insights_connections`
   existe para que *ler o gasto* não exija a permissão de *escrever conversão*.
   Fundir dá a quem lê o gasto o token de escrita (anti-pattern 2 do CLAUDE.md:
   "duplicação sem source of truth" — aqui seria *união* de permissões, o
   inverso, e pior).
2. **O vínculo número→campanha é por canal, não por conta.**
   `campaign_channel_sessions` liga o `meta_phone_number_id` da sessão à
   campanha; uma conta de conversão atende vários números. Fundir obrigaria a
   tabela de conta a conhecer a tabela de canal (FK na direção errada).
3. **RLS.** As duas primeiras têm RLS ligada e ZERO grant para
   `anon`/`authenticated` (medido nos cabeçalhos de `credenciais.ts` e
   `credenciais-de-leitura.ts`). Uma tabela fundida herdaria a política de
   escrita mais permissiva — o inverso da regra de menor privilégio.

Conclusão: **três tabelas, uma regra de localização.** A consolidação é de
*declaração*, não de *schema*.

---

## (c) O que a manhã constrói (plano pronto, artefatos nomeados)

### c.1 — G13-funil: a ponte vira fonte única
- **Artefato:** `lib/leads/agent-mapping.ts` já é o dono; falta **um invariantes**
  (`tests/invariants/…`) que prove: todo `crm_stages` que move o card do agente
  declara exatamente um de `{agent_stage_hint, is_won, is_lost}` — e nenhum
  estágio declara `agent_stage_hint` *e* `is_won`/`is_lost` com sentido
  conflitante (o CHECK do banco cobre a linha; o invariantes cobre a *corte* —
  que o conjunto inteiro é consistente, não só cada linha).
- **Por que agora:** G7/G10 entregaram os dados de funil; a ponte é o único
  sítio onde os dois modelos podem *discordar em silêncio* — é a família de
  defeito que a entrega inteira encontrou.
- **Gate:** só `test:db` (invariante) — não toca schema, só prova o que já está
  no banco.

### c.2 — G13-CAPI: a regra de localização declarada num sítio
- **Artefato:** uma tabela de "campo → tabela-dona" num lugar que a tela de
  Configurações › Conversões e o `docs` leem do MESMO sítio (o `docs/design/`
  deste arquivo é o início; a fonte canônica é `lib/plataformas-de-anuncio/
  credenciais.ts` para escrita e `credenciais-de-leitura.ts` para leitura).
- **Decisão:** `test_event_code` e `dataset_id` e o token de **escrita** →
  `ad_platform_connections`; o token de **leitura** de métricas →
  `ad_insights_connections`; o vínculo número↔campanha → `campaign_channel_
  sessions`. Nenhuma tela escreve num lugar que não é o dono do campo.
- **Gate:** doc + (opcional) invariantes que proíbe uma segunda coluna com o
  MESMO nome de config CAPI numa tabela não-dona.

### c.3 — G5: o PICKER de formulário (o que falta, medido)
- **O que JÁ existe (não reescrever):** `lib/leads/lead-ads/sincronizacao.ts:211`
  já faz `GET /{page_id}/leadgen_forms` (`listarFormularios`) e
  `GET /{form_id}/leads` — a varredura do G4 usa isso para "Sincronizar agora"
  na página INTEIRA. O dado está disponível.
- **O que falta (a fatia):** a **tela** — o operador hoje só varre "tudo da
  página" sob demanda. Falta o **picker**: listar os formulários da página e
  escolher **qual** sincronizar (e, mais tarde, assinar). A porta REST já tem o
  verb; falta `GET …/forms` (devolve a lista, nomeado em `sincronizacao.ts`)
  mais um `form_id` opcional no body do POST de sync para restringir a
  varredura a UM formulário.
- **Artefatos:** `app/api/v1/webhook-sources/[id]/forms/route.ts` (GET, lê a
  lista via `listarFormularios`, `manager`); `sync-meta-leads` ganha `form_id?`
  opcional (escopo mais estreito que "tudo", mesmo escritor canônico, mesmo
  índice único `uniq_crm_leads_org_source_external`); a linha do picker na tela
  da fonte de webhook. **Nada de schema novo** — `form_id` já é a chave de
  descoberta.
- **Gate:** unit da rota (injeta `fetchImpl`, padrão de `sincronizacao.test.ts`)
  + `test:db` só se o corpo ganhar campo novo; tela provada na stack local.

### c.4 — G9: rodízio por FORMULÁRIO/CAMPEMHA (o que falta, medido)
- **O que JÁ existe (não reescrever):** o rodízio é **de conversa**, na fila
  (`lib/routing/decide.ts` + `worker.ts`): `loadEligibleAttendants` dá o pool
  por setor/canal, e `decideRouting` faz round-robin (última atribuição +
  carga). `crm_stages.agent_id` é o *responsável por estágio*, não o pool.
- **O que falta (a fatia):** um **pool de rodízio por origem comercial** —
  "leads que vieram do formulário X / da campanha Y distribuem entre ESTES
  agentes", e não o pool global do setor. Isso é: (1) uma config
  `organizations.settings.routing.origin_pools` (ou por `webhook_source`),
  mapeando `{ origem: [user_ids] }`; (2) `decideRouting` recebe a origem do
  lead (que G12-agora já classifica: `ctwa`/`form`/`direto`/`desconhecido` + o
  `form_id`/`campaign_id` do `source_metadata`) e, quando há pool para aquela
  origem, distribui DENTRO dele, caindo no pool do setor quando não; (3) a
  tela do modo `round_robin` ganha a aba de pools.
- **Artefatos:** schema em `lib/schemas/routing.ts` (`originPools`), a regra
  pura em `lib/routing/decide.ts` (entrada nova `origemDoLead`, saída o mesmo
  `RoutingAction`), a tela. **A dependência é G12-tipo**: só dá para
  distribuir por origem *depois* que a origem é uma classificação estável —
  por isso G9 vai DEPOIS da fatia de leitura do G12 que já commitou.
- **Gate:** unit de `decideRouting` com origem injetada (o `now` já é
  injetado — mesmo padrão), `test:db` para a tabela de config, tela na stack
  local.

### c.5 — G12-gravação: post orgânico, welcome, media-type, toque mais recente
- **O que JÁ existe (não reescrever):** a **fatia de leitura** do G12 já
  commitou (`lib/leads/origem-do-contato.ts` — o tipo do canal) e a gravação da
  atribuição paga (`extrairAtribuicaoMeta` no oficial, `extrairAtribuicaoWaha`
  no QR). Os dois extratores **já descartam** `source_type: "post"` (orgânico)
  de propósito — um post compartilhado não é anúncio pago, e carimbar
  `meta_ads` ali seria irreversível pela guarda de primeiro toque.
- **O que falta (a fatia):** capturar o post orgânico **como post orgânico**
  (tipo `organic`, não `ctwa`), e a media-type + welcome-message do
  clique-para-WhatsApp oficial, e o **toque mais recente** por contato (hoje a
  ficha mostra o PRIMEIRO toque; G12 pede o *último* — o anúncio B que a
  pessoa re-clicou semanas depois).
- **Artefatos:** um campo `ad_source_kind` em `source_metadata` (`paid` |
  `organic` | `site`) lido pelo MESMO classificador; welcome/media-type
  gravados em `messages.metadata` (o INSERT oficial já espalha `media_filename`
  e `raw_type` — é o mesmo sítio); toque mais recente = `fn_estampar_
  atribuicao_de_anuncio` hoje é **first-touch-only** de propósito — o *último*
  toca num lugar novo, porque sobrescrever o primeiro apaga o dado que explica
  o nascimento (medido no cabeçalho do módulo). **Isso toca schema/jsonb e a
  guarda de primeiro toque** — não entra à noite sem `test:db` + prova por
  tela.
- **Gate:** a fatia que escreve pede a suíte inteira (`test:db` + invariante da
  guarda LGPD que o G10 já esticou) — **manhã, com a VM de pé.**

---

## (d) Ordem de execução na manhã (o que já está no commit, o que não)

**Já commitado (7 à frente do `origin/main`):** G4, G11, G1, G6, G7, G10, G8,
+ a **fatia de leitura do G12** (`874b3090aa` — o tipo de origem na ficha,
prova por teste unit, sem schema).

**Fila da manhã, nesta ordem:**
1. `c.1` + `c.2` — G13 (só invariantes + doc; não bloqueia nada).
2. `c.3` — G5 picker (REST + tela; sem schema).
3. `c.5` — G12-gravação (o que libera a dependência do G9).
4. `c.4` — G9 rodízio por origem (depende do 3).

**Nunca rodar `git push`** — o push é do operador pela manhã. Os contêineres
da supabase/app/worker/scheduler foram pausados para RAM; o `pnpm test:db` e a
prova por tela precisam deles de volta (`docker start` / `pnpm local:up`).
