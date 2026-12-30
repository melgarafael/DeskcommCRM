---
title: DeskcommCRM — Catálogo de Regras de Negócio
version: 0.1
status: em revisão
date: 2026-04-28
owner: Rafael Melgaço
---

# DeskcommCRM — Catálogo de Regras de Negócio

> Regras de negócio normalizadas com IDs lookup-able. Cada regra documenta GIVEN/WHEN/THEN/EXCEPT, enforcement layer e política de override. Especificações técnicas (schema SQL, payloads) ficam nas Specs (Fase 3); aqui é onde a lógica de negócio vive.

## Notação

- **ID** prefixado por domínio: `T` (Tenancy), `L` (LGPD), `W` (WhatsApp), `P` (Pipeline), `AT` (Atendimento), `IA` (IA), `B` (Billing).
- **Origem**: link pro PRD/sub-PRD que define a capacidade subjacente.
- **Tipo de comprometimento**:
  - **Hard constraint** — violação = bug. Sistema recusa.
  - **Soft policy** — comportamento default. Configurável globalmente.
  - **Default com override** — comportamento default. Role apropriada pode pular pontualmente, com audit.
- **Enforcement** — camada onde a regra vive: `DB` / `API` / `UI` / `Worker` / `Cron` / `RAG` / `LLM-guardrail`.

---

## 1. Tenancy & Isolamento (T)

### T-01 — Toda tabela tenant-aware tem `organization_id` + RLS habilitada
- **Origem**: Sub-PRD 01 §3.2
- **Tipo**: Hard constraint
- **Regra**: GIVEN qualquer tabela que armazena dado de tenant; WHEN é criada via migration; THEN deve ter `organization_id uuid not null references organizations(id) on delete cascade` + policy `tenant_isolation_<tabela>_all` aplicada.
- **Enforcement**: DB (RLS) + linter SQL no CI + teste de isolamento obrigatório por tabela.
- **Exceção**: Tabelas globais (`provider_catalogs`, `system_config`, `feature_flags`) — explicitamente sem `organization_id`, somente leitura pra usuários, escrita só por DBA.
- **Override**: Nenhum em runtime. Mudança requer migration revisada por 2 engenheiros.

### T-02 — Service role bypass requer filtro manual de `organization_id`
- **Origem**: Sub-PRD 01 §3.2
- **Tipo**: Hard constraint
- **Regra**: GIVEN handler usando admin client (webhook receiver, cron); WHEN executa qualquer query em tabela tenant-aware; THEN deve filtrar `organization_id` resolvido de fonte confiável (cookie validado, JWT, `webhook_secret`, path token) — **NUNCA do body do request**.
- **Enforcement**: Code review + linter custom + audit log com flag `bypassed_rls=true`.
- **Exceção**: Endpoints públicos sem dado de tenant (`/api/v1/health`).

### T-03 — JWT carrega `tenant_id` claim em cada request autenticado
- **Origem**: Sub-PRD 01 §3.1
- **Tipo**: Hard constraint
- **Regra**: GIVEN usuário logado; WHEN faz qualquer chamada à API; THEN o JWT contém `tenant_id` claim e o middleware injeta no contexto da request antes de qualquer query.
- **Enforcement**: API (middleware Next.js) + DB (RLS lê via `auth.uid()` → `fn_user_org_ids()`).
- **Exceção**: Endpoints sem auth (`/api/v1/health`, `/api/v1/oauth/callback`).

### T-04 — Super-admin de plataforma é o único role cross-tenant
- **Origem**: Sub-PRD 01 §3.4
- **Tipo**: Hard constraint
- **Regra**: GIVEN um usuário sem flag `is_platform_admin`; WHEN tenta acessar dado de tenant ao qual não pertence; THEN RLS retorna conjunto vazio (404 ou 403 dependendo do endpoint).
- **Enforcement**: DB (helper RLS retorna TRUE para platform_admin em qualquer tabela tenant-aware) + audit log com flag `acting_as_platform_admin=true`.
- **Override**: Nenhum em runtime. Inclusão/remoção em `platform_admins` é processo manual de DBA com double-confirmation.

### T-05 — Roteamento de API usa subdomain OU header `X-Tenant-ID`
- **Origem**: Sub-PRD 01 §3.2 (decisão deferida na §9 do mesmo)
- **Tipo**: Soft policy
- **Regra**: GIVEN request entrando pela API; WHEN chega no edge; THEN tenant é resolvido via subdomain (`<tenant>.api.deskcomm.com`) OU header `X-Tenant-ID` (configurável global). API key NÃO determina tenant — o JWT/Bearer determina.
- **Enforcement**: Edge function / middleware.
- **Exceção**: Webhooks externos (Nuvemshop) usam path token único por tenant em vez de subdomain.

### T-06 — Tenant criado vem com pipeline default seedado
- **Origem**: Sub-PRD 01 §3.7 + Sub-PRD 04 §3.3
- **Tipo**: Hard constraint
- **Regra**: GIVEN nova organização criada; WHEN transação de criação commita; THEN trigger `fn_seed_default_pipeline_for_org` cria pipeline "Pedidos" com 7 stages canônicas e-commerce em ordem.
- **Enforcement**: DB trigger.
- **Exceção**: Tenant criado via migration de import (data lift de cliente legado) — migration pode pular o seed e popular pipelines manualmente.

### T-07 — `webhook_path_token` é único globalmente
- **Origem**: Sub-PRD 03 §3.3
- **Tipo**: Hard constraint
- **Regra**: GIVEN tenant cria nova `channel_session` ou conecta integração externa; WHEN gerar `webhook_path_token`; THEN o valor é UUID v4 + único globalmente (não por tenant) — `unique(webhook_path_token)`. Webhook URL inclui o token no path.
- **Enforcement**: DB unique constraint + verificação no service.
- **Exceção**: Nenhuma.

### T-08 — Toda query, log e métrica é tenant-scoped
- **Origem**: Doutrina herdada (memória de projeto, `project_tenancy_model`)
- **Tipo**: Hard constraint
- **Regra**: GIVEN qualquer query, log estruturado ou métrica emitida pelo backend; WHEN não envolve dado global; THEN tem `organization_id` como tag/coluna obrigatória.
- **Enforcement**: Linter custom + revisão em PR.
- **Exceção**: Logs do próprio sistema sem dado de domínio (startup, shutdown, health check).

---

## 2. LGPD (L)

### L-01 — Anonimização preferida sobre delete físico
- **Origem**: PRD-Mestre §7.1, Sub-PRD 01 §3.6, Sub-PRD 06 §3.9
- **Tipo**: Hard constraint
- **Regra**: GIVEN solicitação de redact LGPD; WHEN o contato tem **qualquer** referência em `crm_leads`, `orders`, `crm_lead_activities`, `messages` (ou seja, é praticamente sempre); THEN executar **anonimização** (não delete). Delete físico apenas se contact não tem nenhuma dependência (raro: contato criado e nunca usado).
- **Enforcement**: API (`POST /api/v1/lgpd/redact`) + worker LGPD.
- **Exceção**: Tenant pode solicitar delete forçado via processo manual com aprovação dupla (admin + super-admin) — auditado.

### L-02 — SLA de data_request: D+7 dias úteis
- **Origem**: Sub-PRD 01 §3.6, Sub-PRD 06 §3.9
- **Tipo**: Hard constraint
- **Regra**: GIVEN data_request recebido (via UI ou webhook Nuvemshop); WHEN cronômetro inicia em `request.received_at`; THEN export estruturado (JSON + PDF) deve ser entregue em ≤7 dias úteis (timezone America/Sao_Paulo).
- **Enforcement**: Worker LGPD + alarme em D+5 (Sentry/PagerDuty).
- **Exceção**: Casos com volume excepcional (>1M activities) podem solicitar extensão por escrito ao titular, mas o pedido de extensão também é auditado.

### L-03 — SLA de redact: D+15 dias úteis
- **Origem**: Sub-PRD 01 §3.6, Sub-PRD 06 §3.9
- **Tipo**: Hard constraint
- **Regra**: GIVEN redact aprovado (incluindo cascade pra messages, activities, mídia em Storage); WHEN cronômetro inicia em `redact.approved_at`; THEN cascade completo aplicado em ≤15 dias úteis.
- **Enforcement**: Worker LGPD + alarme em D+10.
- **Exceção**: Mesma da L-02.

### L-04 — Anonimização é irreversível
- **Origem**: Sub-PRD 02 §3.4 (merge), Sub-PRD 01 §3.6
- **Tipo**: Hard constraint
- **Regra**: GIVEN contact com `is_anonymized=true`; WHEN qualquer endpoint tenta atualizar dados pessoais; THEN retorna 403 `lgpd_anonymization_irreversible`.
- **Enforcement**: API + DB (check constraint).
- **Exceção**: Nenhuma. Decisão deliberada (LGPD prevê o direito do titular ao esquecimento como definitivo).

### L-05 — Consentimento granular por finalidade
- **Origem**: PRD-Mestre §7.1, Sub-PRD 01 §3.6
- **Tipo**: Hard constraint
- **Regra**: GIVEN qualquer ação de comunicação (envio WhatsApp, email, push); WHEN a comunicação tem propósito categorizado; THEN o sistema verifica `contacts.consent.<categoria>.granted_at` antes de despachar. Categorias: `marketing` / `transactional` / `profiling`.
- **Enforcement**: API (interceptor pré-envio) + UI (botão envio bloqueado se sem consent).
- **Exceção**: Comunicação `transactional` originada pelo próprio cliente (resposta a inbound do cliente) é dispensada de verificação — janela 24h da Meta cobre.

### L-06 — Audit de toda operação em dados sensíveis
- **Origem**: Sub-PRD 01 §3.5, Sub-PRD 06 §3.9
- **Tipo**: Hard constraint
- **Regra**: GIVEN qualquer create/update/delete em `contacts.email`, `contacts.phone_number`, `contacts.cpf`, `contacts.consent`; WHEN a mutação commita; THEN entrada em `api_audit_log` com `who/what/which/when/from/to`.
- **Enforcement**: DB trigger + middleware API.
- **Exceção**: Nenhuma.

### L-07 — CPF criptografado at-rest
- **Origem**: Sub-PRD 02 §3.1 (Risco C7)
- **Tipo**: Hard constraint
- **Regra**: GIVEN contact com CPF; WHEN persistido; THEN coluna usa `pgcrypto` com chave separada `CPF_ENCRYPTION_KEY` (env-only, rotação trimestral).
- **Enforcement**: DB (coluna `cpf_encrypted bytea`; função `decrypt_cpf()` com check de role).
- **Exceção**: Tenants que explicitamente desativam coleta de CPF nas regras de identity resolution (Sub-PRD 02 §3.3) não têm a coluna populada.

### L-08 — Logs nunca contêm CPF, mesmo em debug
- **Origem**: Sub-PRD 02 Risco C7
- **Tipo**: Hard constraint
- **Regra**: GIVEN qualquer log estruturado, Sentry event, request body dump; WHEN o payload contém CPF (regex `\d{3}\.?\d{3}\.?\d{3}-?\d{2}`); THEN o valor é mascarado pra `***.***.***-**` antes do log persistir.
- **Enforcement**: Sentry `beforeSend` + logger middleware + sanitizador de webhook log.
- **Exceção**: Nenhuma.

### L-09 — Token OAuth Nuvemshop criptografado at-rest
- **Origem**: Sub-PRD 06 §3.2
- **Tipo**: Hard constraint
- **Regra**: GIVEN OAuth token de plataforma e-commerce; WHEN persistido em `tenants.<provider>_oauth`; THEN coluna usa `pgcrypto` com chave separada `NUVEMSHOP_OAUTH_ENCRYPTION_KEY`.
- **Enforcement**: DB.
- **Exceção**: Nenhuma.

### L-10 — Audit log é append-only e retém 5 anos por padrão
- **Origem**: Sub-PRD 01 §3.5
- **Tipo**: Hard constraint
- **Regra**: GIVEN tabela `api_audit_log`; WHEN qualquer operação UPDATE/DELETE é tentada via API ou ORM; THEN é recusada — nenhum papel tem o GRANT (nem `service_role`). Retenção **default de 5 anos**, expurgada na fronteira; o operador da instalação pode encurtá-la por `AUDIT_LOG_RETENTION_DAYS`, **nunca abaixo de 90 dias** (piso dentro da função do banco).
- **Enforcement**: DB (sem GRANT de UPDATE/DELETE; RLS só com policy de INSERT/SELECT) + `public.fn_expurgar_auditoria_vencida` (`security definer`, sem seletor de linha, revogada de anon/authenticated, concedida só a `service_role`) chamada em lotes pelo cron `app/api/v1/cron/data-retention`. Cada rodada que apaga algo grava `retention.sweep_run` com a contagem — a trilha registra a própria erosão.
- **Não existe camada cold/S3.** Esta linha prometia "hot 90 dias + cold storage S3 com lifecycle" e **nada disso jamais foi construído** (auditoria de 2026-08-14: zero ocorrência de arquivamento ligada ao audit log; o único vestígio era um `COMMENT ON TABLE`). Num produto self-host não há para onde arquivar: o Storage do cliente é a mesma cota de 1 GB, já dividida com `whatsapp-media`.
- **Exceção**: DBA pode deletar manualmente apenas com double-confirmation e audit duplo (raro: erro de coleta de PII que precisa ser purgado).

---

## 3. WhatsApp via WAHA (W)

### W-01 — Throttle 1msg/1.2s + jitter ≤800ms por sessão
- **Origem**: Sub-PRD 03 §3.7 (Anti-banimento)
- **Tipo**: Hard constraint
- **Regra**: GIVEN envio de mensagem outbound; WHEN a sessão WAHA atual já enviou mensagem nos últimos 1.2s; THEN o envio aguarda `(last_send_ts + 1200ms + random(0..800)ms) - now`.
- **Enforcement**: Worker de envio (acquireSendLock).
- **Exceção**: Nenhuma. Vale inclusive pra envio "manual" do atendente.

### W-02 — Pedido de descadastro bloqueia o contato (era: "detecção STOP por regex")
- **Origem**: Sub-PRD 03 §3.7
- **Tipo**: Hard constraint
- **Regra**: GIVEN mensagem inbound text; WHEN `ehPedidoDeOptOut(body)` — **palavra ISOLADA** (mensagem inteira = a palavra) **ou** verbo de cessação com **objeto de comunicação** ("parar de me mandar", "sair da lista", "cancelar a inscrição das mensagens"); THEN `contacts.is_blocked=true` + emitir activity `system.contact_blocked_by_stop`. A forma SEM objeto — "cancelar a inscrição", como "cancelar a assinatura" desde a #2886 — **escala** para um humano em vez de bloquear (#4579): num curso, é a matrícula, e `is_blocked` deixaria o aluno sem resposta.
- **Por que deixou de ser regex de palavra solta** (2026-08-21): caçar a PALAVRA em qualquer posição bloqueava frase inocente na INGESTÃO, antes do modelo — e o bloqueio some a pessoa da conversa sem ninguém saber, com `blocked_reason='stop_keyword'` parecendo legítimo. Medido num corpus de 79 frases: a regra antiga produzia **12 falsos positivos** de nicho ("tem como parar a dor?", "posso sair antes das 15h?", "preciso sair mais cedo da consulta") e deixava passar **21 de 33 pedidos reais** ("não quero mais receber nada", "me tira da lista", "cancelar inscrição"). A regra nova: 0 falsos positivos, 33 de 33 pedidos.
- **Onde ela mora, para não envelhecer aqui**: `lib/opt-out/deteccao.ts`. O vocabulário em vigor sai de `sed -n '/PALAVRAS_DE_OPT_OUT/,/^]/p' lib/opt-out/deteccao.ts | grep -E '^ *"'`; as frases de controle, de `tests/unit/opt-out-deteccao.test.ts`.
- **Dois níveis, e a diferença importa**: `ehPedidoDeOptOut` (inequívoco) autoriza gravar `is_blocked`, que só uma pessoa desfaz. `ehOptOutProvavel` soma os ambíguos ("me deixa em paz") e é o sinal do runtime — para de responder e escala à Central, **sem** bloquear.
- **Espanhol é coberto, nos dois níveis** (vocabulário inequívoco no PR #275; camada ambígua e construções com pronome preso — `escribirme`, `mandarme` — no PR #416, de @JowaniOrantes).

  ⚠️ Esta linha dizia *"lacuna conhecida: espanhol não é coberto (`baja`, `salir`, `no quiero recibir`). Medido: 0 de 9"*, e **ela já estava falsa antes do #416** — não ficou falsa com ele. Medido na `main` em 2026-08-30, pelo caminho real: as **três palavras que a própria frase citava como não cobertas** devolvem `bloqueia=true ambiguo=true`. O #275 as cobriu e ninguém atualizou a prosa; a mesma frase esteve errada em dois documentos por semanas. Achado do `@Assistente e Testes` ao verificar a triagem do #416 por régua própria, e confirmado aqui antes de escrever.

  A frase antiga misturava duas coisas que precisavam ser separadas: o vocabulário inequívoco (já coberto desde o #275) e a camada ambígua mais as construções com pronome (que só o #416 trouxe). Dizer "espanhol não é coberto" era falso para a primeira e verdadeiro para a segunda.

  O número sai daqui de propósito — número envelhece, comando não:
  `grep -cE 'deja de|dejen de|no quiero|dame de baja' tests/unit/opt-out-deteccao.test.ts` conta as frases em espanhol sob teste.
- **Enforcement**: Worker de webhook (após persist da message), via `lib/channels/pos-entrada.ts`.
- **Override**: Tenant admin pode desbloquear manualmente; ação auditada.

### W-03 — Contact bloqueado nunca recebe outbound automatizado
- **Origem**: Sub-PRD 03 §3.7
- **Tipo**: Hard constraint
- **Regra**: GIVEN contact com `is_blocked=true`; WHEN qualquer fluxo automatizado (campanha, IA, recovery de carrinho) tenta enviar; THEN o envio é abortado e atividade `system.send_blocked` é registrada.
- **Enforcement**: API send (interceptor) + IA guardrail.
- **Exceção**: Atendente humano pode enviar manualmente (com confirmação dupla na UI) — registra `manual_override_blocked` no audit.

### W-04 — Janela 24h respeitada por automações
- **Origem**: Sub-PRD 03 §3.13
- **Tipo**: Hard constraint
- **Regra**: GIVEN automação tentando enviar mensagem outbound; WHEN tempo desde `last_inbound_at` do contact > 24h; THEN o envio é abortado, alerta é registrado e atendente é notificado.
- **Enforcement**: API send (interceptor).
- **Exceção**: Templates aprovados (Fase 2 — fora do MVP). Atendente humano pode tentar manualmente; risco fica com ele.

### W-05 — Idempotência de webhook inbound via `unique (org, external_id)`
- **Origem**: Sub-PRD 03 §3.3
- **Tipo**: Hard constraint
- **Regra**: GIVEN webhook inbound de WAHA; WHEN insert em `messages` com `external_id` já existente no tenant; THEN captura `code === '23505'` e retorna 200 sem duplicar efeitos colaterais.
- **Enforcement**: DB unique constraint + handler.
- **Exceção**: Nenhuma.

### W-06 — Limite diário em número novo: 200-500 msgs/dia
- **Origem**: Sub-PRD 03 §3.7
- **Tipo**: Default com override
- **Regra**: GIVEN `channel_session` com `created_at` < 30 dias; WHEN tentativa de envio outbound do dia ultrapassa o limite (default 300); THEN próximo envio é abortado com erro `daily_limit_exceeded`.
- **O que conta**: só o que o número INICIA — primeira mensagem, follow-up, prospecção e campanha. A resposta a quem escreveu (turno de resposta, resposta a caso, resposta aprovada no modo assistido, aviso de escalação de resposta e aviso fora do horário) não conta e não é barrada pelo limite; ela segue presa à janela de resposta e ao intervalo entre mensagens. Decisão do dono em 31/10/2026 (doc 246, opção A; migration 9061, `pacing_ledger.resposta`). Prospecção prevalece: abordagem fria nunca é tratada como resposta.
- **Enforcement**: `decidePacing` (`lib/agent-engine/pacing/engine.ts`) sobre a contagem de `pacing_ledger` em que `resposta = false`.
- **Opção por número — teto só na abordagem** (doc 275, opção A, 05/11/2026; #3851/#4063): a chave **Teto do dia só na abordagem**, na ficha de proteção de envio, é desligada de fábrica (`channel_knobs.teto_so_abordagem`, NULL = desligada). Desligada, nada muda: o limite conta tudo o que o número inicia. Ligada, o limite conta só a primeira mensagem a uma pessoa nova (`pacing_ledger.abordagem`), e "já recebeu" é **deste número**: quem outro número da empresa abordou é pessoa nova aqui. O follow-up a quem já recebeu deixa de gastar esse limite e passa a ter teto próprio de segurança, **200 por dia** (`channel_knobs.followup_daily_cap`, NULL = 200, fora da tela; veto `followup_cap`, que adia o turno para o dia seguinte). Intervalo entre mensagens, janela horária, prospecção, campanha, opt-out e a identificação (disclosure, que segue contando pela empresa) não mudam. Quem liga: `manager`+, pela mesma rota da ficha (`PUT /api/v1/ai/pacing`), com auditoria.
- **Override**: Tenant admin com aprovação de super-admin pode aumentar limite — ação auditada com justificativa.

### W-07 — Janela horária default 7h-22h, domingo LIBERADO
- **Origem**: Sub-PRD 03 §3.7; domingo revisto pelo dono do produto em 2026-08-20
- **Tipo**: Default com override
- **Regra**: GIVEN automação tentando envio outbound; WHEN hora local do tenant está fora de 7h-22h; THEN o envio é enfileirado pra próximo horário válido. **Domingo não veta** por default (`allowSunday: true`).
- **Por que o domingo saiu do veto**: a janela horária é CORTESIA, não anti-banimento — a distinção está em `lib/agent-engine/pacing/engine.ts` (o `banRisk` desarma warm-up, cap e throttle; a janela vale em todo canal). Calar o domingo INTEIRO num CRM de atendimento significa que quem escreve no domingo só é respondido na segunda: o custo cai sobre o cliente final, não sobre o risco de bloqueio. Quem faz prospecção ativa e prefere não incomodar no fim de semana desliga o knob.
- **Enforcement**: Worker de envio (`decidePacing`).
- **Configuração**: por canal, em Conexões → anti-banimento (`components/connections/AntiBanSheet.tsx` → `POST /api/v1/ai/pacing`), coluna `channel_knobs.allow_sunday`. `null` = default.
- **Override**: Atendente humano envia manualmente sem restrição (a regra é pra automações em massa).

### W-08 — Mídia outbound vai pra Storage, NUNCA inline base64
- **Origem**: Sub-PRD 03 §3.6
- **Tipo**: Hard constraint
- **Regra**: GIVEN envio de mensagem outbound com mídia; WHEN o tamanho da mídia > 1MB; THEN o arquivo é uploaded pro Supabase Storage (bucket `whatsapp-media`) primeiro, e a URL assinada é passada pro WAHA.
- **Enforcement**: API send + WAHA client wrapper.
- **Exceção**: Mídia <1MB pode ir inline (aceitável performance-wise). Mídia >16MB é rejeitada na UI antes de subir.

### W-09 — Mensagens em grupos não criam leads
- **Origem**: Sub-PRD 03 §3.10 (edge cases)
- **Tipo**: Hard constraint
- **Regra**: GIVEN webhook inbound com `chatId.endsWith('@g.us')`; WHEN o handler processaria binding CRM; THEN binding é abortado, mensagem é persistida como `messages.metadata.is_group=true` mas SEM lead criado.
- **Enforcement**: Worker de webhook.
- **Exceção**: Tenant pode opt-in em fase futura pra "atendimento de grupo" (fora do MVP).

### W-10 — Multi-device sync requer `message.any`
- **Origem**: Sub-PRD 03 §3.9
- **Tipo**: Hard constraint
- **Regra**: GIVEN configuração de webhook na sessão WAHA; WHEN definindo `events`; THEN deve incluir `message.any` (não apenas `message`) pra capturar mensagens enviadas por aparelhos vinculados — e tratar `fromMe=true` sem duplicar.
- **Enforcement**: WAHA client wrapper + handler que checa `fromMe + already_persisted`.
- **Exceção**: Nenhuma.

### W-11 — Sessão WAHA com volumes corrompidos é re-criada, não recuperada
- **Origem**: Sub-PRD 03 §3.10 (edge case `STARTING` indefinido)
- **Tipo**: Soft policy
- **Regra**: GIVEN sessão WAHA presa em estado `STARTING` por >5 min; WHEN cron health-check detecta; THEN registra alerta + escala pra super-admin (não tenta auto-recovery — perde sessão silenciosa é pior que pedir reescaneamento).
- **Enforcement**: Cron `sync-sessions` + alerta.
- **Exceção**: Super-admin com runbook pode forçar `docker volume rm` + reescaneamento.

### W-12 — Cron `recover-stuck-messages` marca `sending` >5min como `failed`
- **Origem**: Sub-PRD 03 §3.10
- **Tipo**: Hard constraint
- **Regra**: GIVEN mensagem com `status='sending'`; WHEN `created_at < now() - 5 min`; THEN cron muda pra `status='failed'`, emite event `message.failed` e notifica atendente se modo interativo.
- **Enforcement**: Cron de 5 min (`*/5`, `docker/scheduler/entrypoint.sh`; pior caso de cerca de 10 min entre a mensagem travar e virar `failed`) — `app/api/v1/cron/recover-stuck-messages/route.ts`, agendado no serviço `scheduler` do `docker-compose.prod.yml`. Implementado em 2026-08-05 (issue #129); antes disso a regra existia só neste catálogo. A notificação é um item `message_send_stuck` na Central de avisos, **um por organização por rodada** (um por mensagem enterraria a Central justo no dia em que ela precisa ser lida). Guardado por `tests/unit/recover-stuck-messages.test.ts`.
- **Exceção**: `status='queued'` com motivo gravado (`queued_reason`, `adiado_sem_envio`) não entra. Esse estado tem dono, e falhá-lo em 5 min perderia mensagem que ia sair: no canal por QR, o resgate do watchdog (`redriveQueued`, `lib/agent-engine/edge/crm/session-reconciler.ts`) reenvia quando a sessão volta a WORKING; a mensagem da pessoa ou do agente que o canal mandou DESACELERAR (`queued_reason` = o `throttled` do adapter) volta pelo reenvio desacelerado (`lib/messaging/reenvio-desacelerado.handler.ts`, evento `message.throttled_resend_requested`); a de campanha, automação ou integração nem chega a `queued` por esse motivo — segue `failed`, que é o que o laço próprio dela lê (`reenvioDesaceleradoAtende` em `lib/messaging/reenvio-desacelerado.ts`). `sending` é que não tem dono nenhum. (Esta linha dizia que "o agent-engine reagenda o envio por `SEND_QUEUED_RETRY_MS`"; medido em 27/10/2026, o ramo `queued` de `applySendOutcome` não tem chamador no turno do agente — confira com `grep -n "applySendOutcome(" -r lib/agent-engine/agent`.)
- **Envio que caiu no meio**: `queued` SEM motivo há mais de 10 min (`ENVIO_SEM_DESFECHO_MS`) é a linha entregue ao canal cujo processo parou antes do desfecho. Ninguém a reenvia: o replay e o vigia só levam a que tem motivo. A varredura pergunta ao canal e, sem prova, grava `failed` com `envio_incerto`, avisa na Central e não reenvia. Guardado por `tests/invariants/envio-sem-resposta-do-canal.test.ts`.
- **Rede da espera**: a `queued` que espera não muda de status, mas também não fica invisível. Outbound `queued` vencida numa conexão que JÁ VOLTOU a WORKING vira um aviso `message_send_stuck` na Central: 15 min (`ESPERA_ESQUECIDA_MS`) para a que esperava a conexão (`channel_session_not_working`), 50 min (`ESPERA_COM_TENTATIVA_MS`) para qualquer outra, que pode ter nova tentativa agendada, e nenhuma acima de 24 h (`ESPERA_TETO_MS`). Um aviso por organização enquanto o mesmo estiver aberto; resolvido, só mensagem que vencer depois dele reabre. É a rede de quem não tem dono — a mensagem de pessoa que esperava a conexão voltar num canal que o resgate do watchdog não alcança — e do reenvio desacelerado cujo pedido se perdeu. Enquanto a conexão segue fora, não avisa (repetiria o alerta de queda). Não reenvia. Guardado por `tests/unit/espera-esquecida-vira-aviso.test.ts`.

---

## 4. Pipeline & Lead (P)

### P-01 — Lead vive em UM pipeline; mover entre pipelines é cópia, salvo ao esvaziar um funil
- **Origem**: Sub-PRD 02 §3.2
- **Tipo**: Hard constraint
- **Regra**: GIVEN lead criado; WHEN qualquer endpoint tenta mudar `pipeline_id` da linha; THEN retorna 422 `pipeline_immutable_use_clone`. Pra "mover" entre funis, o caminho é `POST /api/v1/leads/[id]/clone`: cria o negócio no funil destino (etapa aberta informada, ou a primeira) com os dados da origem e encerra a origem como `lost`.
- **Repetição (#5229)**: no mesmo funil de destino, uma cópia aberta do mesmo negócio de origem é devolvida com HTTP 200. Só a criação devolve 201. O servidor decide sob a trava da origem e grava o card, os vínculos e o encerramento juntos. Ganhos e perdidos ficam no histórico e não bloqueiam uma nova tentativa permitida. A cópia devolvida completa os anexos da origem que ainda não tem: a cópia de anexo é idempotente, então repetir o pedido não duplica arquivo.
- **Uma só cópia aberta (#5281)**: a regra acima é do banco, não só da rota — o índice único `crm_leads_clone_aberto_no_funil_uidx` recusa a segunda cópia aberta por (organização, funil de destino, `clonado_de.lead_id`). A automação (`create_or_move_lead`) e o roteador de intenção (`transfereParaOFunil`), que gravam fora da transação, tratam o `23505` devolvendo a cópia existente; a rota repete a transação uma vez. Reabrir uma cópia encerrada enquanto outra do mesmo negócio está aberta no mesmo funil, ou levar uma cópia para o funil onde já há outra aberta, também é recusado pelo índice: arrasto, `moveLeadHandler` (MCP, automação, IA), edição, lote, transferência dos negócios de um funil e arquivamento de etapa respondem **409 `copia_aberta_no_funil`** (régua em `lib/leads/copia-aberta-no-funil.ts`), nunca 500.
- **Motivo da perda da origem**: o fechamento passa pelo trigger `fn_validate_lost_reason_required` (baseline.sql), que recusa qualquer `lost_reason` fora do canônico (`CANONICAL_LOST_REASONS`) e de `crm_pipelines.settings.lost_reasons`. `moved_to_pipeline_X` NÃO é aceito — a origem fecharia com `lost_reason_invalid` e o negócio ficaria aberto nos dois funis. A troca usa o motivo informado pelo chamador (`lost_reason`, canônico ou estendido pelo funil) e, sem ele, `moved_to_another_pipeline`: o motivo canônico PRÓPRIO da transferência (migration 0266, `lib/leads/motivo-da-perda.ts`), que `fn_attendant_metrics` EXCLUI da contagem de perdas — trocar de funil não é perder o negócio, e a perda de ninguém engorda com um movimento administrativo. O funil de destino vai em `crm_leads.source_metadata.movido_para` (`{lead_id, pipeline_id, stage_id}`), e a origem da cópia em `source_metadata.clonado_de` do clone.
- **Automação (issue #992)**: a ação `create_or_move_lead` de uma regra com gatilho de CONTATO, ao encontrar negócio ABERTO do contato em OUTRO funil, TRANSFERE pelo mesmo caminho — clona para o funil da regra e encerra a origem como `lost` com `moved_to_another_pipeline` — em vez de criar um segundo negócio. Negócio aberto no MESMO funil segue sendo movido de etapa (nada é encerrado, nada é criado) e, sem negócio aberto, a ação cria, como antes. Guardado por `tests/unit/automacao-troca-de-funil-transfere-o-negocio.test.ts`.
- **Estado de origem exigido**: só `status = 'open'` é clonado (422 `lead_not_open`); clonar um negócio `won` reescreveria a origem como `lost`, apagando o desfecho.
- **Enforcement**: API (interceptor) + DB check constraint.
- **Exceção (doc de decisão 400, opção B; #4802 item 3, PR #4852)**: ao ARQUIVAR ou EXCLUIR um funil, `POST /api/v1/pipelines/[id]/negocios` com `escolha: "transferir"` muda de funil os negócios **em andamento** (`status = 'open'`) sem cópia — o mesmo registro, com conversas, tarefas, propostas, anexos e linha do tempo. Vai por `fn_mover_leads_em_lote`, que grava o `pipeline_id` da própria etapa de destino (migration 9466). Ganhos e perdidos **não** mudam de funil: ficam no funil arquivado, em modo leitura; para excluí-lo de vez, a escolha é `remover`. É a ÚNICA porta: o lote do quadro (`POST /api/v1/leads/bulk`), o arrasto (`/move`) e o `moveLeadHandler` seguem recusando etapa de outro funil com 422 `pipeline_immutable_use_clone`. Fora desse caso, a decisão original vale (mover entre pipelines é semanticamente diferente — clonar deixa explícito).

### P-02 — Status `won/lost` derivado de stage com flag
- **Origem**: Sub-PRD 02 §3.8
- **Tipo**: Hard constraint
- **Regra**: GIVEN lead movido pra stage com `is_won=true`; WHEN o move commita; THEN trigger `fn_crm_lead_close_on_stage` muda `lead.status='won'` + `closed_at=now()`. Idem pra `is_lost=true → status='lost'`.
- **Enforcement**: DB trigger.
- **Exceção**: Reabertura (mudar pra stage sem flag) volta `status='open'` + `closed_at=null`. Sem exceção para troca de funil (doc de decisão 400, opção B): a transferência do arquivar/excluir só leva negócio em andamento, então o gatilho não precisa distinguir o caso.

### P-03 — `lost_reason` obrigatório em transição pra `lost`
- **Origem**: Sub-PRD 02 §3.8
- **Tipo**: Hard constraint
- **Regra**: GIVEN lead transicionando pra `status='lost'`; WHEN `lost_reason` é null; THEN trigger reverte a transição e retorna erro 422 `lost_reason_required`.
- **Enforcement**: DB trigger.
- **Exceção**: Nenhuma. Lista canônica de reasons: `requested_by_customer`, `price`, `no_response`, `product_unavailable`, `cancelled_by_store`, `cancelled_by_customer`, `payment_failed`, `other`.

### P-04 — Reabertura é evento auditado
- **Origem**: Sub-PRD 02 §3.8
- **Tipo**: Hard constraint
- **Regra**: GIVEN lead com `status` em (`won`, `lost`); WHEN movido pra stage sem flags `is_won/is_lost`; THEN registra activity `reopened` com `metadata.previous_status` e `metadata.reason`.
- **Enforcement**: DB trigger + worker.
- **Exceção**: Nenhuma.

### P-05 — Reorder de cards usa fractional indexing (numeric)
- **Origem**: Sub-PRD 02 §3.2
- **Tipo**: Hard constraint
- **Regra**: GIVEN drag-drop de card no Kanban; WHEN card é solto entre `prev` e `next`; THEN `position_in_stage = midpoint(prev.position, next.position)`. Se não há `prev`, `position = next.position - 1`. Se não há `next`, `position = prev.position + 1`.
- **Enforcement**: API (`POST /leads/:id/move`) + UI lib `@hello-pangea/dnd`.
- **Exceção**: Reposicionamento global ("compactar posições") permitido pra `manager+` quando precisão decimal degradar (ex: 30+ niveis de subdivisão).

### P-06 — Pipeline duplicação é deep clone com vocabulary preservada
- **Origem**: Sub-PRD 04 §3.2
- **Tipo**: Default
- **Regra**: GIVEN pipeline existente; WHEN admin clica "duplicar"; THEN cria novo pipeline com mesmas stages (em ordem), mesma `vocabulary`, mesmos `custom_fields` schema. Leads NÃO são clonados.
- **Enforcement**: API.
- **Exceção**: Nenhuma.

### P-07 — Vocabulary do pipeline rege rótulos da UI, não dados
- **Origem**: Sub-PRD 02 §3.7
- **Tipo**: Hard constraint
- **Regra**: GIVEN UI exibindo dados de lead/deal/stage; WHEN componente renderiza rótulo; THEN usa `vocabulary[lead]`, `vocabulary[deal]`, etc., NUNCA strings hardcoded em PT.
- **Enforcement**: Hook `usePipelineVocabulary` + linter custom em PR.
- **Exceção**: Strings de erro técnico (mensagem 422) podem ser hardcoded — não são dirigidas ao cliente final.

### P-08 — Lead duplicado vinculado ao mesmo contact é permitido
- **Origem**: Sub-PRD 02 §3.2
- **Tipo**: Soft policy
- **Regra**: GIVEN mesmo contact tem pedidos múltiplos; WHEN cada pedido cria 1 lead em "Pedidos"; THEN N leads são permitidos, distinguidos por `source_metadata.order_id`. Mas dois leads na MESMA stage com MESMO `source_metadata.order_id` devem ser detectados e mesclados.
- **Enforcement**: Worker de Nuvemshop sync (idempotência).
- **Exceção**: Nenhuma.

---

## 5. Atendimento & Roteamento (AT)

### AT-01 — Conversa e demanda têm ciclos distintos e revisionados
- **Origem**: Sub-PRD 04 §3.4
- **Tipo**: Hard constraint
- **Regra**: O vocabulário aceito é `open`, `pending`, `ai_handling`, `claimed`, `closed`, `resolved` e `archived`; os três últimos são terminais compatíveis, e a UI Fechar grava `closed`. `service_revision` avança quando o estado anterior ou o novo é terminal, não entre dois estados não terminais. Fechar a conversa preserva a demanda e não infere desfecho; o desfecho é comando explícito com CAS, incrementa `demandas.revision` e a fronteira o captura como `demanda_revision`. Inbound válido depois de estado terminal cria nova fronteira e nova demanda, preserva a anterior como histórico e não escolhe outra demanda do contato por recência. Trabalho assíncrono captura `ServiceBoundary` e a revalida antes de ferramenta mutável ou envio.
- **Enforcement**: DB (lock organização + contato, vocabulário terminal e revisões específicas) + API/worker (CAS e `ServiceBoundary`) + guarda no transporte.
- **Exceção**: Efeito já aceito pelo transporte não pode ser desfeito; isso não renova a autoridade do job nem permite novo efeito.

### AT-02 — "Eu cuido" é claim atômico
- **Origem**: Sub-PRD 04 §3.8
- **Tipo**: Hard constraint
- **Regra**: GIVEN conversation sem `assigned_to_user_id`; WHEN atendente clica "eu cuido"; THEN UPDATE atomicamente `assigned_to=ME` apenas se `assigned_to IS NULL`. Caso já tenha sido claim'ed (race), retorna 409 `already_assigned` com `details.assigned_to=<user>`.
- **Enforcement**: DB (`UPDATE ... WHERE assigned_to IS NULL`).
- **Exceção**: Manager pode reassign forçado, mesmo já assigned, com audit.

### AT-03 — Round-robin distribui entre atendentes online
- **Origem**: Sub-PRD 04 §3.9
- **Tipo**: Default com override
- **Regra**: GIVEN conversation nova sem `assigned_to`; WHEN tenant tem auto-assignment ativado; THEN ronda os atendentes com `status='online'` em ordem (last_assigned_at ASC) e atribui ao próximo.
- **Enforcement**: Worker de auto-assignment.
- **Exceção**: Tenant pode desativar auto-assignment globalmente. Atendente "busy" não recebe (mesmo se for sua vez); pula.

### AT-04 — Supervisor lê conversas em tempo real, mas não modifica
- **Origem**: Sub-PRD 04 §3.8
- **Tipo**: Hard constraint
- **Regra**: GIVEN role `manager+` ou super-admin; WHEN abre conversation que NÃO é `assigned_to=ME`; THEN UI entra em modo somente-leitura (composer desabilitado, botões "resolver"/"eu cuido" disponíveis); abertura é audita como `conversation.observed_by_supervisor`.
- **Enforcement**: UI + API (interceptor que bloqueia `POST /messages` se `assigned_to != caller`).
- **Exceção**: Manager+ pode forçar reassign pra si com audit.

### AT-05 — Notas internas nunca vão pro WhatsApp
- **Origem**: Sub-PRD 04 §3.8
- **Tipo**: Hard constraint
- **Regra**: GIVEN atendente cria activity tipo `note`; WHEN o evento entra no `event_log`; THEN nenhum worker outbound consome. Notas são exclusivamente internas.
- **Enforcement**: Worker outbound checa `activity.type` e ignora `note`.
- **Exceção**: Nenhuma.

### AT-06 — Bulk action limitado a 50 cards por request
- **Origem**: Sub-PRD 04 §3.12
- **Tipo**: Hard constraint
- **Regra**: GIVEN atendente seleciona N cards no Kanban; WHEN N > 50 e tenta executar bulk; THEN retorna 422 `bulk_too_large`. UI mostra erro com sugestão "selecione até 50 ou use filtro + script".
- **Enforcement**: API + UI.
- **Exceção**: Nenhuma no MVP.

### AT-07 — Mensagem >4096 chars é chunkada automaticamente
- **Origem**: Sub-PRD 03 §3.10 (edge case)
- **Tipo**: Hard constraint
- **Regra**: GIVEN composer recebe texto com `length > 4096`; WHEN atendente clica send; THEN o texto é particionado em chunks ≤4000 chars (preferindo `\n\n` > ` ` > tamanho fixo). Cada chunk é uma `message` separada com mesmo `conversation_id` e `metadata.chunk_of=<original_uuid>`.
- **Enforcement**: API send (worker pré-despacho).
- **Exceção**: Nenhuma.

### AT-08 — Status atendente: idle por inatividade vira offline em 15 min
- **Origem**: Sub-PRD 04 §3.8
- **Tipo**: Default com override
- **Regra**: GIVEN atendente com status `online`; WHEN sem atividade UI por 15 min; THEN status muda automaticamente pra `offline`.
- **Enforcement**: Worker (heartbeat de UI a cada 60s).
- **Exceção**: Atendente pode pinar status `online` permanentemente em sessão (com warning UX).

---

## 6. IA & Bot (IA)

### IA-01 — Bot respeita janela 24h da Meta
- **Origem**: Sub-PRD 05 §3.10 (guardrails)
- **Tipo**: Hard constraint (LLM-guardrail)
- **Regra**: GIVEN bot tentando enviar outbound; WHEN tempo desde `last_inbound_at` > 24h; THEN o envio é abortado, activity `system.window_24h_expired` é registrada e atendente é notificado.
- **Enforcement**: API send + IA guardrail pré-despacho.
- **Exceção**: Nenhuma. Templates aprovados (Fase 2) eventualmente.

### IA-02 — Bot respeita `is_blocked=true` do contact
- **Origem**: Sub-PRD 05 §3.10
- **Tipo**: Hard constraint
- **Regra**: GIVEN contact com `is_blocked=true`; WHEN bot recebe sinal de inbound (que veio antes do bloqueio) ou tenta proativo; THEN nunca responde. Conversation continua aberta pra atendente humano.
- **Enforcement**: IA guardrail.
- **Exceção**: Nenhuma.

### IA-03 — Top-K do RAG default 5, configurável por tenant
- **Origem**: Sub-PRD 05 §3.5
- **Tipo**: Default com override
- **Regra**: GIVEN bot construindo contexto pra responder; WHEN consulta vector store; THEN retorna top-5 chunks mais similares (configurável `ai_agents.config.rag_top_k` entre 1-20).
- **Enforcement**: Worker de IA (constructor de prompt).
- **Exceção**: Nenhuma.

### IA-04 — Sentiment threshold default 0.3, configurável
- **Origem**: Sub-PRD 05 §3.6
- **Tipo**: Default com override
- **Regra**: GIVEN análise de sentiment retorna score; WHEN `score < tenant.sentiment_threshold` (default 0.3); THEN gatilho de handoff é acionado.
- **Enforcement**: Worker de sentiment.
- **Exceção**: Tenant pode desativar handoff por sentiment (manter só os outros 3 gatilhos).

### IA-05 — 4 gatilhos de handoff são redundantes (OR-lógico)
- **Origem**: Sub-PRD 05 §3.7
- **Tipo**: Hard constraint
- **Regra**: GIVEN bot processando inbound; WHEN qualquer um dos 4 gatilhos dispara (G1=pedido explícito, G2=sentiment baixo, G3=incerteza IA, G4=estágio crítico); THEN handoff é triggered. Gatilhos não se anulam.
- **Enforcement**: Worker IA.
- **Exceção**: Tenant pode desativar G2 (sentiment) ou G4 (estágio) individualmente; G1 e G3 são always-on.

### IA-06 — Bot não reassume após handoff (default)
- **Origem**: Sub-PRD 05 §3.8
- **Tipo**: Default com override
- **Regra**: GIVEN handoff foi triggered numa conversation; WHEN cliente continua respondendo; THEN bot NÃO reassume. Humano fica responsável até `conversation.status='resolved'`.
- **Enforcement**: Worker IA (verifica `last_handoff_at` antes de processar).
- **Override**: Atendente clica botão "passar pra IA" → audit + bot reassume.

### IA-07 — Bot nunca promete ressarcimento sem confirmação humana
- **Origem**: Sub-PRD 05 §3.10
- **Tipo**: Hard constraint (LLM-guardrail)
- **Regra**: GIVEN resposta do bot; WHEN contém palavras-chave de comprometimento financeiro (regex `/(reembols|estorn|devolv|ressarc|crédit)/i`); THEN bot escala pra humano em vez de enviar.
- **Enforcement**: Pós-processamento da resposta do LLM.
- **Exceção**: Nenhuma.

### IA-08 — Bot só fala de produtos no catálogo Nuvemshop sincronizado
- **Origem**: Sub-PRD 05 §3.10
- **Tipo**: Hard constraint (LLM-guardrail)
- **Regra**: GIVEN cliente pergunta sobre produto X; WHEN RAG não retorna match no catálogo; THEN bot responde "vou verificar com nossa equipe" e escala (gatilho G3).
- **Enforcement**: Pós-processamento da resposta + verificação de RAG hits.
- **Exceção**: Nenhuma.

### IA-09 — Menção de fraude/jurídico escala imediato
- **Origem**: Sub-PRD 05 §3.10
- **Tipo**: Hard constraint (LLM-guardrail)
- **Regra**: GIVEN inbound matches regex `/(fraude|estelionato|polícia|justiça|processo|advogad|ANPD|procon|jurídic)/i`; WHEN o handler processa; THEN handoff imediato (gatilho G4) sem o bot tentar responder.
- **Enforcement**: Worker IA (pré-processamento do inbound).
- **Exceção**: Nenhuma.

### IA-10 — Orçamento de IA do tenant: alarme em 80%, throttle em 100%
- **Origem**: Sub-PRD 05 §3.11
- **Tipo**: Default com override
- **Regra**: GIVEN tenant com `ai_budget_cents` configurado; WHEN consumo do mês atinge 80%; THEN alarme + email pro admin. Em 100%; THEN bot é throttled (default: pausa); 4 gatilhos de handoff continuam funcionando (cliente sempre tem humano).
- **Enforcement**: Worker IA + cron de billing.
- **Override**: Tenant pode escolher comportamento em 100%: pausar bot vs continuar (paga overage). Default: pausar.
- **Estado**: o orçamento que a organização escolhe mora na tabela `ai_budgets` (`app/api/v1/ai/budget/route.ts`), não em `organizations.ai_budget_cents` — essa coluna nunca teve leitor e saiu na migration 0583 (`grep -c "drop column if exists ai_budget_cents" supabase/baseline.sql` devolve 1 enquanto a remoção estiver no baseline). O teto de IA que o revendedor põe no plano é outra régua: `cobranca_planos.teto_ia_usd_cents`.

### IA-11 — Embeddings de catálogo Nuvemshop são re-indexados em mudança
- **Origem**: Sub-PRD 05 §3.5
- **Tipo**: Hard constraint
- **Regra**: GIVEN evento `nuvemshop.product_updated` no event_log; WHEN worker RAG consome; THEN o produto correspondente tem embedding re-gerado e index atualizado em ≤30s p95.
- **Enforcement**: Worker RAG (pull-loop) + Sentry alerta se lag >5min.
- **Exceção**: Nenhuma.

---

## 7. Billing & Uso (B)

### B-01 — Métricas de uso por tenant são coletadas no MVP (mesmo sem cobrança)
- **Origem**: PRD-Mestre §1 (billing-ready), memória `project_tenancy_model`
- **Tipo**: Hard constraint
- **Regra**: GIVEN qualquer ação que consome recurso (mensagem enviada/recebida, chamada LLM, storage usage); WHEN ocorre; THEN entrada em `usage_events` com `tenant_id`, `metric_type`, `quantity`, `cost_cents` (calculado), `recorded_at`.
- **Enforcement**: Workers de cada subsistema (WhatsApp send/recv, IA invocation, storage upload).
- **Exceção**: Nenhuma.
- **Estado**: **não construída.** A tabela `usage_events` não existe (`grep -c usage_events supabase/baseline.sql`). O custo por organização que existe é o de IA, em `llm_calls.cost_cents` (B-02). A cobrança do revendedor ([ADR-0004](../adr/0004-cobranca-do-revendedor.md)) cobra plano fixo, não consumo, e não depende desta regra; para o operador de agentes, a unidade decidida é retainer, não consumo (`docs/doctrine/operacao-de-agentes.md` §0).

### B-02 — Custo de IA é rateado por tenant
- **Origem**: Sub-PRD 05 §3.9 + IA-10
- **Tipo**: Hard constraint
- **Regra**: GIVEN invocação LLM via Vercel AI Gateway; WHEN o evento de billing chega do Gateway; THEN o custo é atribuído ao `tenant_id` do agent que originou a chamada.
- **Enforcement**: Worker de billing IA.
- **Exceção**: Custos administrativos da plataforma (super-admin testando, suporte) são debitados ao tenant `internal_deskcomm`.
- **Estado**: cumprida por outro mecanismo. Não há evento de billing vindo do Gateway nem worker de billing: o próprio runtime grava o custo de cada chamada em `llm_calls.cost_cents`, com o `organization_id` de onde ela roda (`lib/agent-engine/edge/llm/run-model-call.ts`, `lib/ai/log-invocation.ts`), em centavos de **dólar**, e `fn_gasto_de_ia_do_mes` é a única soma (vigiada por `tests/unit/orcamento-uma-regua-de-gasto.test.ts`). A exceção não existe: não há tenant `internal_deskcomm` (`grep -rn internal_deskcomm lib app workers supabase/baseline.sql`). É essa soma que o teto de IA do plano do revendedor consome ([ADR-0004](../adr/0004-cobranca-do-revendedor.md)).

### B-03 — Storage de mídia tem retenção configurável por tenant
- **Origem**: PRD-Mestre §7.3
- **Tipo**: Default com override
- **Regra**: GIVEN mídia em `whatsapp-media` bucket; WHEN `created_at < now() - tenant.media_retention_days` (default 365); THEN cron `prune-old-media` move pra cold storage S3 (ou deleta se `tenant.cold_storage_disabled=true`).
- **Enforcement**: Cron diário.
- **Override**: Tenant pode aumentar retenção (paga storage extra) ou diminuir (mín 90d em modo BPO; sem mín em modo SaaS futuro).
- **Estado**: cumprida desde a migration 0432, **sem camada cold/S3** — o arquivo vencido é removido (a mensagem fica, com «Mídia indisponível»), com piso de 30 dias, o mesmo do formulário. Junto sai o arquivo órfão de conversa apagada. Quem enfileira é `fn_enfileirar_midia_vencida`, chamada pelo cron `media-retention`; quem remove é o `storage-redaction`, pela `storage_redaction_queue`. Para ver o horário em vigor: `grep -n media-retention docker/scheduler/entrypoint.sh`.

### B-04 — Quota de chamadas API por tenant: 100 RPS no MVP
- **Origem**: Sub-PRD 01 §4.2
- **Tipo**: Default com override
- **Regra**: GIVEN tenant fazendo chamadas via API; WHEN ultrapassa 100 RPS; THEN próxima chamada retorna 429 com `Retry-After` e `X-RateLimit-*` headers.
- **Enforcement**: Upstash Redis sliding window.
- **Override**: Cliente enterprise pode contratar plano com RPS maior; ajuste em `tenants.rate_limit_config`.
- **Estado**: **não cumprida como escrita.** A coluna `organizations.rate_limit_rps` (padrão 100) nunca teve leitor e saiu na migration 0583; `tenants.rate_limit_config` não existe; nenhum teto de 100 RPS por organização é aplicado. O teto real da API é de escrita, por token e por organização, numa janela fixa (`grep -n 'TETO_\|JANELA_' lib/mcp/rate-limit.ts`), aplicado rota a rota por quem chama `tetoDeEscritaDoToken` (`lib/api/auth-dual.ts`) ou o contador de `/api/v1/messages`; nem toda rota com Bearer o chama (`grep -rlE 'tetoDeEscritaDoToken|TETO_DE_ESCRITA' app/api`). A cobrança do revendedor ([ADR-0004](../adr/0004-cobranca-do-revendedor.md)) não vende nem limita RPS; a coluna sem leitor saiu com ela (`grep -c "drop column if exists rate_limit_rps" supabase/baseline.sql` devolve 1 enquanto a remoção estiver no baseline; o `CREATE TABLE` do dump continua citando o nome).

### B-05 — Sync inicial Nuvemshop respeita rate limit do upstream
- **Origem**: Sub-PRD 06 §3.11
- **Tipo**: Hard constraint
- **Regra**: GIVEN sync inicial em execução; WHEN response da Nuvemshop API retorna `X-Rate-Limit-Remaining: 0`; THEN worker pausa por `Retry-After` (ou 60s default) antes de continuar.
- **Enforcement**: Worker de sync.
- **Exceção**: Nenhuma.

---

## Anexo A — Mapa de regras por sub-PRD origem

| Sub-PRD | Regras associadas |
|---|---|
| `00-prd-master` | (visão geral; sem regras diretas) |
| `01-prd-platform-base` | T-01, T-02, T-03, T-04, T-05, T-06, T-08; L-06, L-10; B-04 |
| `02-prd-customer-360` | P-01, P-02, P-03, P-04, P-05, P-08; L-04, L-07, L-08 |
| `03-prd-whatsapp-waha` | T-07; W-01 a W-12; AT-07 |
| `04-prd-pipeline-attendance` | P-06, P-07; AT-01 a AT-08 |
| `05-prd-ai-rag-handoff` | IA-01 a IA-11; B-02 |
| `06-prd-nuvemshop-lgpd` | L-01, L-02, L-03, L-05, L-09; B-05 |

## Anexo B — Mapa de enforcement layer

| Layer | Regras |
|---|---|
| **DB** (RLS, trigger, check constraint) | T-01, T-04, T-06, T-07, T-08; L-04, L-06, L-07, L-09, L-10; W-05; P-01, P-02, P-03, P-04, P-05; AT-01, AT-02 |
| **API** (middleware, interceptor) | T-02, T-03, T-05; L-05, L-08; W-04, W-08; P-06, P-07, P-08; AT-04, AT-06; B-04 |
| **UI** (frontend) | P-07; AT-04, AT-06 |
| **Worker** (cron, queue consumer, event_log) | W-01, W-02, W-03, W-06, W-07, W-09, W-10, W-12; AT-03, AT-05, AT-07, AT-08; IA-03, IA-04, IA-05, IA-06, IA-10, IA-11; B-01, B-02, B-03, B-05 |
| **LLM-guardrail** (pós-processamento de resposta IA) | IA-01, IA-02, IA-07, IA-08, IA-09 |
| **Cron** | W-11, W-12; B-03 |

## Anexo C — Regras com override permitido

| ID | Quem pode override | Audit obrigatório |
|---|---|---|
| W-02 | Tenant admin | Sim |
| W-03 | Atendente humano (manual com confirmação dupla) | Sim |
| W-06 | Tenant admin + super-admin (aprovação dupla) | Sim |
| W-07 | Atendente humano (manual) | Não (regra é pra automação) |
| AT-03 | Tenant admin (desativar global) | Sim |
| AT-04 | Manager+ (forçar reassign) | Sim |
| AT-08 | Atendente (pin online em sessão) | Não |
| IA-04 | Tenant admin | Sim |
| IA-05 | Tenant admin (desativar G2/G4) | Sim |
| IA-06 | Atendente humano (passar pra IA) | Sim |
| IA-10 | Tenant admin (continuar em throttle) | Sim |
| B-03 | Tenant (config de retenção) | Não |
| B-04 | Plano contratual | Sim |
| L-01 | Admin + super-admin (delete forçado) | Sim |
| P-05 | Manager+ (reposicionamento global) | Sim |

## Anexo D — Estatísticas

- **Total de regras**: 60
- **Por domínio**: Tenancy (8) · LGPD (10) · WhatsApp (12) · Pipeline (8) · Atendimento (8) · IA (11) · Billing (5)
- **Por tipo**: Hard constraint (38) · Default com override (15) · Soft policy (7)
- **Com override permitido**: 15
