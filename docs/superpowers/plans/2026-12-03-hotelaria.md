# Plano de implementação — Módulo Hotelaria

> **Para quem executa:** use `superpowers:executing-plans` (ou `superpowers:subagent-driven-development`).
> Cada tarefa abaixo vira **uma issue no Paperclip**. Os passos usam caixas `- [ ]`.
> Uma tarefa só termina com os testes DELA verdes e com o commit feito.

**Objetivo:** entregar o módulo instalável `hotelaria` (ADR-0002), desligado de fábrica, que recebe reservas de
qualquer PMS (webhook com tradutor na tela, API REST, porta de adaptadores com kit de conformidade), grava
contato, reserva e negócio no funil, emite gatilhos de automação por status e por data da estadia, mostra o
painel do dia e o bloco "Hospedagem" na conversa, e dá à IA leitura da estadia do hóspede.

**Arquitetura:** núcleo genérico primeiro (T0, PR próprio: contato compartilhado, gatilho `satisfaction.rated`,
ação `request_satisfaction`); depois o módulo em `lib/hotelaria/` (contrato puro → tradutor puro → ingestão
com gravação atômica por RPC → entradas HTTP → gatilhos → telas → IA → fechamento). O liga/desliga por
empresa é uma **capacidade da organização** (`settings.hotelaria.ativa`), somada ao módulo instalado, pelo
mesmo mecanismo de `cadencias` — é o que já esconde menu, gatilho e ferramenta da IA sem código novo.

**Stack:** Next.js 16 App Router, React 19, TypeScript estrito, Zod, Supabase (Postgres 17, RLS), Vitest,
Playwright, `event_log` + handlers, scheduler em `docker/scheduler/entrypoint.sh`.

**Desenho aprovado:** `docs/superpowers/specs/2026-12-03-hotelaria-design.md` — a seção
"Decisões do parecer do construtor" é FINAL e vence o resto do documento.

---

## Decisões das lacunas (03/12, autorização de férias — VALEM SOBRE o texto das tarefas)

As lacunas L1–L10 do fim deste arquivo foram decididas assim. Onde uma tarefa disser outra coisa, vale isto:

- **L1, L2, L3, L4, L5, L6, L10:** aceitas como o plano propõe (síncrono com o risco registrado no guia; 6 regras
  prontas; capacidade da organização com a chave `settings.hotelaria.ativa`; sem contato quando não há canal + aviso;
  campo sujo descartado com aviso; a regra é o opt-in e a ação aceita `pergunta`; RPC `fn_hotelaria_gravar_reserva`).
- **L7 → adotar a alternativa:** `request_satisfaction` aceita `channel_session_id` **opcional** na config. Com ele, usa
  a conversa mais recente do contato **naquele número**; sem ele, a mais recente de qualquer número. A jornada pronta
  (T6) sempre preenche com o número da propriedade. Teste na T0: dois números, a nota vai para a conversa do número
  configurado.
- **L8 → implementar a retenção:** `hotelaria_recebimentos` expira em **90 dias**, com o parâmetro
  `HOTELARIA_RECEBIMENTOS_RETENCAO_DIAS` (padrão 90, piso 7) em `lib/env.ts`, `.env.example` e `lib/retencao/politica.ts`,
  executado pelo cron `data-retention` existente (só onde o módulo está instalado). Entra na **T4**. Aviso de nota baixa
  na Central: não (a 6ª regra cobre).
- **L9 → corrigir um ponto:** saldo **negativo é aceito** (é crédito do hóspede, comum em PMS); o resto de L9 fica como
  o plano propõe.
  Na T1 a coluna e o campo canônico passaram a se chamar **`valor_em_aberto_cents`** (antes `saldo_cents`): a cerca
  `tests/unit/comanda-invariantes-no-schema.test.ts` recusa coluna `*saldo*` no baseline depois do bloco financeiro,
  e o valor é um retrato do PMS, não um saldo derivado de lançamentos.

## Restrições globais

- Branching: T0 é branch/PR próprio a partir de `origin/main`; T1–T9 commitam em `feat/hotelaria-pms` (PR em rascunho aberto na T1, o CI roda a cada push); atualizar com a main só por `git merge origin/main`, nunca rebase/reset/force.
- Nunca rodar Docker no Mac; nunca rodar `pnpm typecheck`, `pnpm test:db`, `pnpm build`, `pnpm test:e2e` completos na vps-teste (OOM derruba o serviço do Paperclip). Verificação local = `pnpm exec vitest run <arquivos> --maxWorkers=2` focado; typecheck, test:db, e2e e imagens são medidos pelo CI (`verify`, `invariants`, `e2e`, `build-and-size`, `imagens-ok`). Se a memória estourar, NÃO tentar de novo com heap maior.
- `pnpm test:unit` (sem caminho) é a suíte que conta — nunca `vitest run tests/unit`.
- Toda função pública nova numa migration: `revoke execute ... from public, anon` + grant só para quem precisa.
- Texto de tela e de mensagem em pt-BR para quem não é técnico; chaves de texto passam por `lib/i18n/dicionario.ts`.
- Migration nova: `supabase/migrations/<timestamp>_9628_modulo_hotelaria.sql`, com comentário `-- manifest:` no topo (o `MANIFEST.md` é histórico); confira com `ls supabase/migrations | tail -3` que 9628 ainda está livre antes de criar.
- Toda mudança de schema também entra no apêndice do `supabase/baseline.sql`, idempotente, **acima** da linha `-- ---- VARREDURA anon: função nova nasce exposta em quem ATUALIZA (migration 0116) ----`.
- Org resolvida de `path_token`, Bearer `tok_` ou sessão — **nunca** do corpo. Toda query com service role filtra `organization_id`.
- Rotas da API: `ok()`/`fail()` de `lib/api/wrappers.ts`, Zod em todo input, `X-Request-Id`, segredo nunca em query string.
- Cron: uma linha em `docker/scheduler/entrypoint.sh`; rodada que não fez nada não audita.
- Commit: mensagem em português, prefixo convencional (`feat(hotelaria):`, `feat(nucleo):`, `test(hotelaria):`), um commit por passo verde.
- Antes de cada `git commit` de tarefa: `pnpm exec vitest run <os arquivos da tarefa> --maxWorkers=2` verde; ao fim de cada tarefa, push e leitura do CI (rodapé `Tests N failed` é a autoridade, não o `grep FAIL`).

---

## Foco de revisão — os 5 modos de falha que mais machucam quem usa

| # | Falha | Teste que a prende | Tarefa |
|---|---|---|---|
| R1 | Hóspede recebe mensagem automática **em dobro** porque o PMS reenviou o mesmo evento (ou porque a gravação caiu entre salvar e emitir) | `ingestão › entrega repetida não emite segundo evento` e `ingestão › falha depois da gravação não perde o evento nem o duplica` | T3 |
| R2 | Reserva **cancelada volta a confirmada** por evento atrasado | `decidirTransicao › sem atualizado_em, cancelada não volta para confirmada` e `› com atualizado_em mais antigo, desatualizado` | T2 |
| R3 | **Vazamento entre empresas / instalação não-hotel vendo hotelaria**: `propriedade_id` de outra org aceita, rota respondendo com o módulo desligado, ferramenta da IA aparecendo | `reservas POST › propriedade de outra organização é 404`, `entrada › hotelaria desligada é 404`, invariante `hotelaria-modulo › isolamento entre duas organizações` | T4, T1 |
| R4 | **Agência configurando às cegas**: erro de tradução que só aparece no banco | `entrada › 422 lista o campo que faltou e grava recibo recusado`, `traduzir › erro por campo com índice` | T2, T4 |
| R5 | **Mensagem fora da janela / para quem pediu PARAR** saindo pela jornada pronta | `request_satisfaction › fora da janela adia o evento inteiro` e `› contato bloqueado é skipped sem pedido nascer` | T0 |

---

## Mapa de arquivos (o que nasce)

```
lib/contacts/encontrar-ou-criar.ts            T0  helper compartilhado (lead-ads + hotelaria)
lib/automation/actions/request-satisfaction.ts T0 ação nova do núcleo
lib/hotelaria/contrato.ts                      T2  ReservaCanonica (Zod), status, campos
lib/hotelaria/mapeamento.ts                    T2  schema do tradutor + traduzir() pura
lib/hotelaria/transicao.ts                     T2  decidirTransicao() + chaveDaEntrega() puras
lib/hotelaria/adaptadores/{porta,index,universal,conformidade}.ts  T2
lib/hotelaria/modulo.ts                        T1  hotelariaLigada(), leitura de settings
lib/hotelaria/ingestao.ts                      T3  processarEntrega()
lib/hotelaria/funil.ts                         T3/T6 negócio da reserva, funil "Hospedagem"
lib/hotelaria/avisos.ts                        T3  avisos na Central
lib/hotelaria/autenticacao.ts                  T4  assinatura OU segredo
lib/hotelaria/gatilhos.ts                      T5  vocabulário dos gatilhos + config da estadia
lib/hotelaria/contexto-do-motor.ts             T5  {{reserva.*}} no motor
lib/hotelaria/jornada.ts                       T6  as regras prontas
lib/hotelaria/painel.ts                        T7  números do painel do dia
lib/agent-engine/agent/estadia-do-contato.ts   T8  bloco da estadia no turno
lib/mcp/tools/{hotelaria.ts,catalogo/hotelaria.ts} T8
app/api/v1/hotelaria/...                       T4/T6
app/api/v1/cron/hotelaria-sincronizar          T4
app/api/v1/cron/hotelaria-data-da-estadia      T5
app/app/hotelaria/...  app/app/settings/hotelaria/...  T6/T7
components/inbox/HospedagemDoContato.tsx       T7
supabase/migrations/<ts>_9628_modulo_hotelaria.sql     T1
tests/invariants/hotelaria-{provisionadora,modulo}.test.ts  T1
docs/integracao/hotelaria-adaptadores.md       T9
docs/architecture/hotelaria.architecture.json  T9
tests/e2e/hotelaria-reserva-chega-na-conversa.spec.ts T9
```

---

## T0 — Núcleo: contato compartilhado, `satisfaction.rated`, `request_satisfaction` (PR próprio)

**Destino (doutrina de extensões):** **Ambos** — ponto genérico no núcleo com consumidor real (a jornada da
hotelaria na T6) e prova dos dois lados. O PR declara isso no corpo, com a razão: serve à clínica depois da
consulta do mesmo jeito.

**Branch:** `git fetch origin && git worktree add ../deskcomm-nucleo-hotelaria -b feat/nucleo-satisfacao-e-contato origin/main`
(worktree fora de `/tmp`, `node_modules` real). Nada desta tarefa entra em `feat/hotelaria-pms` até o merge na main.

**Files:**
- Create: `lib/contacts/encontrar-ou-criar.ts`, `lib/contacts/encontrar-ou-criar.test.ts`
- Modify: `lib/leads/lead-ads/entrada.ts` (`contatoDoLead` passa a delegar, ~154–228)
- Modify: `lib/atendimento/satisfacao.ts` (extrair `pedirSatisfacao`; emitir evento em `capturarRespostaDeSatisfacao`)
- Create: `lib/automation/actions/request-satisfaction.ts`, `lib/automation/actions/request-satisfaction.test.ts`
- Modify: `lib/automation/actions/register-all.ts`, `lib/schemas/webhooks.ts` (gatilho + schema da ação),
  `app/app/webhooks/_components/labels.ts`, `app/app/webhooks/_components/RuleEditor.tsx`,
  `app/app/webhooks/_components/ActionConfigForm.tsx`, `lib/i18n/dicionario.ts`
- Modify (achar com comando, não por lista): todo arquivo que enumera tipos de ação — `git grep -ln '"create_task"' -- app lib components`
- Test: `tests/unit/pesquisa-de-satisfacao-na-entrada.test.ts`, `tests/unit/pesquisa-de-satisfacao-no-encerramento.test.ts`
- Create: `.changes/<numero-do-pr>-pedir-nota-pela-automacao.md` (`impacto: capacidade_nova`, `secao: adicionado`)

**Interfaces:**
- Produces:
  - `encontrarOuCriarContato(admin: SupabaseClient, organizationId: string, pessoa: { nome: string | null; telefone: string | null; email: string | null; source: string; sourceMetadata?: Record<string, unknown> }): Promise<{ id: string | null; criado: boolean }>`
  - `pedirSatisfacao(admin: SupabaseClient, entrada: { organizationId: string; conversationId: string; contactId: string | null; channelSessionId?: string | null; settings?: unknown; agora?: Date; exigirOpcaoLigada: boolean; pergunta?: string | null; requestId: string }): Promise<DesfechoDoPedido>` — `pedirSatisfacaoAoEncerrar` vira um invólucro com `exigirOpcaoLigada: true` e assinatura inalterada.
  - Evento `satisfaction.rated`: `emit_event(p_event_type='satisfaction.rated', p_entity_kind='contact', p_entity_id=<contact_id>, p_payload={ nota, conversa_id, pedido_id }, p_organization_id=<org>)`.
  - Ação `request_satisfaction`, config `{ pergunta?: string (1..500) }`.
- Consumes: `encontrarContatoPorTelefoneComNome`, `canonicalPhoneBR` (`lib/channels/phone-variants.ts`), `checarGuardasDeContato`, `adiarAteAJanelaAbrir`, `checkDailyLimit`, `renderTemplate`.

### Passos

- [ ] **0.1 Teste do helper de contato (vermelho).** Em `lib/contacts/encontrar-ou-criar.test.ts`, com o dublê
  de banco do repo (procure `tests/helpers/` com `git grep -ln "makeDb" tests/helpers`), casos:
  ```ts
  it("acha pelo telefone em qualquer grafia do nono dígito antes do e-mail", ...)
    // contato existente com +5511987654321; entrada telefone "11 8765-4321", email de OUTRO contato
    expect(r).toEqual({ id: ID_DO_TELEFONE, criado: false });
  it("cai para o e-mail normalizado quando o telefone não acha", ...)
    // email " Ana@Hotel.COM " casa email_normalized "ana@hotel.com"
  it("cria com telefone E.164 e a origem informada", ...)
    expect(insert).toMatchObject({ organization_id: ORG, phone_number: "+5511987654321", source: "hotelaria" });
  it("23505 na criação relê o vencedor em vez de devolver nulo", ...)
  it("sem telefone e sem e-mail NÃO cria contato", ...)
    expect(r).toEqual({ id: null, criado: false }); expect(insert).not.toHaveBeenCalled();
  ```
  O último caso é decisão nova (ver Lacuna L4): um contato só com nome não é alcançável e duplicaria a cada
  reenvio. **lead-ads hoje cria só com nome** (`name: lead.nome ?? ...`); para não mudar o comportamento dele,
  o helper recebe `criarSemCanal?: boolean` (default `false`) e lead-ads passa `true`.
- [ ] **0.2** Rodar `pnpm exec vitest run lib/contacts/encontrar-ou-criar.test.ts --maxWorkers=2` → FAIL (módulo não existe).
- [ ] **0.3 Implementar** `encontrarOuCriarContato` movendo o corpo de `contatoDoLead` (`lib/leads/lead-ads/entrada.ts:154–228`)
  para o helper; `contatoDoLead` vira 1 chamada com `source: ORIGEM_DO_LEAD_ADS`, `sourceMetadata: { ad_platform, meta_lead_ads }`
  e `criarSemCanal: true`. O log de erro deixa de citar `leadgen_id` no helper (fica no chamador).
- [ ] **0.4** Rodar o teste novo + `git grep -ln "lead-ads" -- '*.test.ts' '*.test.tsx'` (todos) → PASS. Commit
  `refactor(contatos): encontrar ou criar contato vira helper compartilhado`.

- [ ] **0.5 Teste do evento `satisfaction.rated` (vermelho).** Em `tests/unit/pesquisa-de-satisfacao-na-entrada.test.ts`:
  ```ts
  it("nota gravada emite satisfaction.rated com entidade contato", async () => {
    // pedido aguardando com contact_id CONTATO, resposta "5"
    expect(rpc).toHaveBeenCalledWith("emit_event", {
      p_event_type: "satisfaction.rated", p_entity_kind: "contact", p_entity_id: CONTATO,
      p_payload: { nota: 5, conversa_id: CONVERSA, pedido_id: PEDIDO }, p_organization_id: ORG });
  });
  it("CAS perdido (segunda mensagem '5') não emite segundo evento", ...)  // emit_event chamado 1 vez
  it("resposta vencida não emite", ...)
  it("falha do emit_event não desfaz a nota nem lança", ...)  // capturada: true
  ```
- [ ] **0.6** Rodar o arquivo → FAIL.
- [ ] **0.7 Implementar** em `capturarRespostaDeSatisfacao` (`lib/atendimento/satisfacao.ts:294`): o `select`
  do pedido passa a trazer `contact_id`; depois do `update` com CAS que devolveu `gravado` (~358–372), chamar
  `admin.rpc("emit_event", …)` **só se** `contact_id` não for nulo; erro do RPC vai para `logger.warn`
  e não muda o retorno. Emitir aqui (e não em `lib/channels/pos-entrada.ts:197`) vale para todo chamador.
- [ ] **0.8** Conferir que `satisfaction.rated` não está em `fn_event_log_e_registro` (`grep -n "satisfaction" supabase/baseline.sql`
  → nenhuma ocorrência na lista de registro). Acrescentar `"satisfaction.rated": "contact"` em
  `ENTIDADE_ESPERADA_POR_GATILHO` (`lib/schemas/webhooks.ts:44`) com comentário de quem emite; rótulo em
  `TRIGGER_LABELS` (`labels.ts`): `"Quando o cliente responder a nota de 1 a 5"`; em `RuleEditor.tsx` o
  registro de campos por gatilho recebe `[...CONTACT_FIELDS, { value: "event.nota", label: "Nota (1 a 5)", op: "gte" }]`.
- [ ] **0.9** Rodar `tests/unit/pesquisa-de-satisfacao-na-entrada.test.ts lib/schemas/webhooks.test.ts` → PASS. Commit
  `feat(nucleo): a nota de satisfação vira gatilho de automação`.

- [ ] **0.10 Teste da ação `request_satisfaction` (vermelho).** `lib/automation/actions/request-satisfaction.test.ts`:
  ```ts
  it("abre o pedido na conversa MAIS RECENTE do contato e envia a pergunta da regra", ...)
    // duas conversas do contato; a de last_message_at maior é a escolhida
    expect(insertPedido).toMatchObject({ conversation_id: CONVERSA_RECENTE, contact_id: CONTATO, status: "aguardando" });
    expect(sendMessageHandler.mock.calls[0][2]).toMatchObject({ conversation_id: CONVERSA_RECENTE, type: "text",
      body: "De 1 a 5, como foi sua estadia no Hotel Mar?", metadata: { pesquisa_de_satisfacao: true } });
  it("sem a opção de satisfação ligada na empresa, a regra ainda pede (a regra é o opt-in)", ...)
  it("fora da janela do número, postponeUntil devolve o instante de abertura e nada nasce", ...)
    expect(await executor.postponeUntil!(ctx, {})).toBe("2026-12-04T10:00:00.000Z"); expect(insertPedido).not.toHaveBeenCalled();
  it("contato bloqueado é skipped com o motivo, sem pedido", ...)
    expect(r).toEqual({ type: "request_satisfaction", status: "skipped", detail: { reason: "contact_blocked" } });
  it("contato sem conversa é skipped com 'sem_conversa'", ...)
  it("pedido já aberto na conversa é skipped com 'ja_pedida'", ...)
  it("falha ao enviar fecha o pedido como sem_nota e devolve failed", ...)
  ```
- [ ] **0.11** Rodar → FAIL.
- [ ] **0.12 Implementar.**
  - `lib/atendimento/satisfacao.ts`: extrair o corpo de `pedirSatisfacaoAoEncerrar` para `pedirSatisfacao`
    (assinatura em *Interfaces*); com `exigirOpcaoLigada: false` pula só o `if (!opcao.ligado)`; `pergunta`
    vence `opcao.pergunta`; o `requestId` substitui o literal `satisfacao-${conversationId}`.
  - `lib/automation/actions/request-satisfaction.ts`: `registerAction({ type: "request_satisfaction", postponeUntil, execute })`.
    `postponeUntil`: guarda do contato primeiro (`checarGuardasDeContato`, como `send-whatsapp.ts:47`), depois
    a conversa mais recente do contato (`conversations` filtrado por `organization_id` e `contact_id`, ordem
    `last_message_at desc nulls last`, `limit 1`), depois `adiarAteAJanelaAbrir(admin, org, conversa.channel_session_id)`
    e `checkDailyLimit` — mesma ordem de `send-whatsapp.ts:47–60`. `execute`: guarda → conversa → `renderTemplate(config.pergunta, ctx.context)`
    quando houver → `pedirSatisfacao({ exigirOpcaoLigada: false, … })` → traduz o desfecho:
    `pedida` → `ok`; `ja_pedida|sem_contato|contato_bloqueado|contato_pessoal|fora_da_janela|org_parada` → `skipped` com `reason`;
    `falha_ao_enviar|erro` → `failed`.
  - `lib/schemas/webhooks.ts`: entrada em `acoesFixas` `{ type: z.literal("request_satisfaction"), config: z.object({ pergunta: z.string().trim().min(1).max(500).optional() }) }`.
  - Rótulo em `ACTION_LABELS`: `"Pedir nota de 1 a 5 ao cliente"`; formulário em `ActionConfigForm.tsx` com um
    campo de texto opcional "Pergunta (deixe vazio para usar a da empresa)" e o seletor de variáveis existente.
  - `register-all.ts`: `import "@/lib/automation/actions/request-satisfaction";`.
  - i18n: as novas frases em `lib/i18n/dicionario.ts` com `en` e `es`.
- [ ] **0.13** Rodar `lib/automation/actions/request-satisfaction.test.ts tests/unit/pesquisa-de-satisfacao-no-encerramento.test.ts lib/schemas/webhooks.test.ts`
  + os testes de todo arquivo achado por `git grep -ln '"create_task"' -- '*.test.ts' '*.test.tsx'` → PASS. Commit
  `feat(nucleo): ação de automação pede a nota de 1 a 5`.
- [ ] **0.14** `pnpm exec vitest run` dos arquivos tocados; fragmento `.changes/`; push; abrir PR para `main`
  com o destino "Ambos" e o Living System Checklist do T0 (entrada: resposta do cliente / regra; saída:
  regra de automação; log: `event_log` + recibo da regra; tela: editor de automações; laço: nota baixa →
  `create_task`). Esperar os 5 checks verdes. **T3 em diante não começa antes deste merge.**

---

## T1 — Fundação do banco + registro do módulo

**Branch:** `feat/hotelaria-pms`. Primeiro passo da tarefa: `git fetch origin && git merge origin/main`.
Ao terminar a T1, abrir o PR em **rascunho** para `main`.

**Files:**
- Create: `supabase/migrations/<ts>_9628_modulo_hotelaria.sql`
- Modify: `supabase/baseline.sql` (bloco `-- ---- módulo opcional hotelaria (migration 9628) ----` acima da VARREDURA anon)
- Create: `tests/invariants/hotelaria-provisionadora.test.ts`, `tests/invariants/hotelaria-modulo.test.ts`
- Modify: `tests/invariants/adr-0002-d8-varreduras-com-os-modulos-instalados.test.ts` (`PROVA_DE_MODULO`),
  `tests/invariants/lgpd-modulo-nao-declarado.test.ts` (`ALLOWLIST`)
- Modify: `lib/instalacao/modulos.ts` (`MODULOS_OPCIONAIS`, `MODULOS_DE_TABELA`), `lib/modulos/catalogo.ts`,
  `lib/recursos-opcionais/catalogo.ts` (`TEXTO_DO_MODULO` + entrada de organização), `lib/i18n/dicionario.ts`,
  `lib/organizacao/capacidades.ts` (+ `capacidades.test.ts`), `lib/schemas/settings.ts`,
  `lib/audit/actions.ts`, `lib/api/errors.ts`, `lib/lgpd/export-collector.ts`, `lib/lgpd/copia-do-titular.ts`
- Create: `lib/hotelaria/modulo.ts`, `lib/hotelaria/modulo.test.ts`
- Modify (achar por comando): todo registro que lista módulos — `git grep -ln '"amigo"' -- lib app components tests scripts`
  (ex.: `MODULOS_NA_TELA` em `app/admin/(protected)/sistema/_form`, `tests/unit/navegacao-registry.test.ts`).
  Para cada um: entra `hotelaria` onde o `amigo` entra por ser **módulo de tabela**, e fica fora onde o `amigo`
  entra por ser **agenda/clínica**.

**Interfaces:**
- Produces:
  - SQL: `public.fn_hotelaria_provisionar() returns void` (security definer; `revoke execute ... from public, anon, authenticated`; `grant ... to service_role`).
  - SQL: `public.fn_hotelaria_gravar_reserva(p_org uuid, p_propriedade uuid, p_reserva jsonb, p_esperado timestamptz, p_eventos jsonb) returns jsonb`
    — security definer, mesmas revogações, grant só a `service_role`. Faz, numa transação: confere módulo
    (`to_regclass('public.hotelaria_reservas')` não nulo, senão `raise exception 'hotelaria_nao_instalada'`),
    upsert por `(organization_id, propriedade_id, external_id)` com **CAS** (`p_esperado` nulo = só insere;
    não nulo = `update ... where updated_at = p_esperado`; nenhuma linha → devolve `{"conflito": true}`), e
    `perform public.emit_event(e->>'tipo', 'contact', (e->>'contact_id')::uuid, e->'payload', '{}'::jsonb, p_org)`
    para cada item de `p_eventos`. Devolve `{"reserva_id": …, "updated_at": …}`.
  - SQL: `public.fn_hotelaria_redigir_titular()` + `trg_hotelaria_redigir_titular after update of is_anonymized on public.contacts`.
  - TS: `export const HOTELARIA_CHAVE = "hotelaria"`; `hotelariaDeclarada(settings: unknown): { ativa: boolean }`;
    `hotelariaAtivaNaEmpresa(settings: unknown): boolean` em `lib/schemas/settings.ts` (molde de `ouvidoriaLigada`, `:1297–1320`).
  - TS: `hotelariaLigada(admin: SupabaseClient, orgId: string): Promise<boolean>` em `lib/hotelaria/modulo.ts`
    = `moduloLigado(admin, "hotelaria", orgId)` **E** org operante **E** `hotelariaAtivaNaEmpresa(settings)`; nunca lança
    (molde exato de `cadenciasLigadas`, `lib/cadencias/modulo.ts`).
  - TS: capacidade `"hotelaria"` em `CAPACIDADES_DA_ORGANIZACAO`, `MODULO_DA_CAPACIDADE.hotelaria = "hotelaria"`,
    e em `capacidadesLigadas`: `if (hotelariaAtivaNaEmpresa(settings) && modulos.includes("hotelaria")) daEmpresa.push("hotelaria")`.
  - Auditoria (fim do array, nunca renomear): `"hotelaria.settings_updated"`, `"hotelaria.property_created"`,
    `"hotelaria.property_updated"`, `"hotelaria.secret_rotated"`, `"hotelaria.mapping_saved"`,
    `"hotelaria.sample_capture_changed"`, `"hotelaria.funnel_created"`, `"hotelaria.journey_created"`,
    `"hotelaria.reservation_received"`, `"cron.hotelaria_sync"`, `"cron.hotelaria_stay_date"`.
  - Erros: `hotelaria_translation_failed` (422), `hotelaria_property_unknown` (404), `hotelaria_signature_invalid` (401),
    `hotelaria_property_needs_channel` (422), `hotelaria_funnel_required` (422).
- Consumes: `moduloLigado`, `ehOperante`, `fn_proteger_modulo_provisionado()`, `fn_user_org_ids()`, `fn_role_at_least()`.

### O schema (decisões que o executor não toma sozinho)

`hotelaria_propriedades`: colunas do desenho, mais `unique (organization_id, id)` (alvo das FKs compostas) e:
- `nome text not null check (char_length(nome) between 1 and 120)`;
- `fuso text not null default 'America/Sao_Paulo'`;
- `adaptador text not null default 'universal' check (adaptador ~ '^[a-z][a-z0-9_]{1,40}$')`;
- `path_token text not null unique check (char_length(path_token) >= 32)`;
- `segredo_cifrado text not null`; `credenciais_cifradas text`;
- `mapeamento jsonb not null default '{}'`, `etapa_por_status jsonb not null default '{}'`;
- `capturando_amostra boolean not null default false`, `amostra jsonb`, `amostra_em timestamptz`,
  `check (amostra is null or capturando_amostra)` — a amostra não sobrevive ao fim da captura;
- `channel_session_id uuid references public.channel_sessions(id) on delete set null`;
- `funil_id uuid references public.crm_pipelines(id) on delete set null`;
- `ativa boolean not null default true`, `falhas_seguidas integer not null default 0 check (falhas_seguidas >= 0)`,
  `ultimo_recebimento_em`, `ultimo_erro text`, `ultimo_erro_em`, `ultima_sincronizacao_em`,
  `created_by uuid`, `created_at`, `updated_at`.

`hotelaria_reservas`: colunas do desenho; `foreign key (organization_id, propriedade_id) references hotelaria_propriedades (organization_id, id) on delete cascade`;
`contact_id uuid references public.contacts(id) on delete set null`; `lead_id uuid references public.crm_leads(id) on delete set null`;
`status text not null check (status in ('pendente','confirmada','hospedada','finalizada','cancelada','nao_compareceu'))`;
`check (saida >= chegada)`; `adultos`/`criancas` `smallint check (>= 0)`;
`currency char(3) not null default 'BRL' check (currency ~ '^[A-Z]{3}$')`;
`unique (organization_id, propriedade_id, external_id)`.
Índices: `(organization_id, chegada)`, `(organization_id, saida)`, `(organization_id, contact_id)`, `(organization_id, status)`.

`hotelaria_recebimentos`: colunas do desenho; `chave text` **nula** quando `estado='recusado'` (não há reserva
traduzida para hashear); `check ((estado = 'recusado') = (chave is null))`;
`create unique index hotelaria_recebimentos_processado_uq on (organization_id, propriedade_id, chave) where estado = 'processado'`;
índice `(organization_id, propriedade_id, recebido_em desc)` para "últimos recebimentos".

RLS nas três: `enable row level security`; `revoke all ... from public, anon, authenticated, service_role`;
`grant select, insert, update, delete ... to service_role`; `grant select on hotelaria_propriedades, hotelaria_reservas, hotelaria_recebimentos to authenticated`
**exceto** as colunas cifradas: `revoke select (segredo_cifrado, credenciais_cifradas, amostra) on hotelaria_propriedades from authenticated`
(a sessão nunca lê segredo nem dado pessoal em repouso). Política por tabela, `create policy` e `on public.` em
**linhas separadas** (o `update.sh` antigo quebra com a linha única — ver comentário em 9393):
```sql
drop policy if exists tenant_isolation_hotelaria_reservas_all on public.hotelaria_reservas;
create policy tenant_isolation_hotelaria_reservas_all
  on public.hotelaria_reservas
  for all to authenticated using (organization_id in (select public.fn_user_org_ids()));
```
Termina com `perform public.fn_proteger_modulo_provisionado();`. Bloco `do $reaplicar$ … if exists (select 1 from public.modulos_instalados where modulo = 'hotelaria') then perform public.fn_hotelaria_provisionar(); end if; … $reaplicar$;` e `notify pgrst, 'reload schema';` no fim, como em 9393.

LGPD (`fn_hotelaria_redigir_titular`, molde `fn_amigo_redigir_titular`): quando `is_anonymized` vira true e
`to_regclass('public.hotelaria_reservas')` existe → `update hotelaria_reservas set observacoes = null where organization_id = new.organization_id and contact_id = new.id`
e `update hotelaria_propriedades set amostra = null, capturando_amostra = false where organization_id = new.organization_id and amostra is not null`
(a amostra pode conter o titular e é transitória). O vínculo `contact_id` fica: o contato anonimizado continua
existindo como "Cliente Anonimizado #N" e a estadia sem dado pessoal é dado do negócio.

### Passos

- [ ] **1.1** `git fetch origin && git merge origin/main` (sem conflito esperado; se houver, parar e resolver com cabeça).
- [ ] **1.2 Testes de invariante (vermelho, medidos no CI).**
  - `tests/invariants/hotelaria-provisionadora.test.ts`:
    `moldeDeProvisionadora({ modulo: "hotelaria", tabelas: TABELAS, protecaoPropria: TABELAS })` com
    `TABELAS = ["hotelaria_propriedades", "hotelaria_reservas", "hotelaria_recebimentos"]`.
  - `tests/invariants/hotelaria-modulo.test.ts` (molde `amigo-modulo.test.ts`), casos:
    ```ts
    it("isolamento entre duas organizações: a sessão de A lê só a propriedade de A", ...)  // contagem 1; filtro por B → 0
    it("a sessão não lê segredo_cifrado, credenciais_cifradas nem amostra", ...)  // permission denied
    it("a sessão não escreve em nenhuma das três", ...)  // insert/update → permission denied
    it("FK composta recusa reserva com propriedade de outra organização", ...)  // 23503
    it("saida < chegada é recusada", ...)  // 23514
    it("status fora do vocabulário é recusado", ...)  // 'checked_in' → 23514
    it("dois recibos processados com a mesma chave na mesma propriedade: o segundo é 23505", ...)
    it("recusado sem chave entra; recusado com chave não", ...)
    it("fn_hotelaria_gravar_reserva emite um event_log por item e nada quando o CAS perde", ...)
      // 2 eventos → 2 linhas em event_log com entity_kind 'contact'; p_esperado errado → {"conflito": true} e 0 linhas
    it("anonimizar o contato apaga observacoes e a amostra da organização", ...)
    it("anon e authenticated não executam fn_hotelaria_gravar_reserva nem fn_hotelaria_provisionar", ...)
    ```
  - Em `adr-0002-d8-…`: três entradas em `PROVA_DE_MODULO` apontando para `tests/invariants/hotelaria-modulo.test.ts`,
    razão ≥ 40 caracteres cada. Em `lgpd-modulo-nao-declarado.test.ts`: `"hotelaria.hotelaria_reservas"` e
    `"hotelaria.hotelaria_propriedades"` na `ALLOWLIST`, razão citando `trg_hotelaria_redigir_titular (migration 9628)`.
  - Commit `test(hotelaria): invariantes do módulo (vermelho)`; push; **esperado:** job `invariants` FAIL com
    `fn_hotelaria_provisionar` inexistente. (O verde/vermelho de invariante só se mede no CI — sem Docker no Mac.)
- [ ] **1.3 Implementar a migration** conforme a seção do schema, com o cabeçalho `-- manifest: **Hotelaria vira MÓDULO OPCIONAL `hotelaria` …**`
  (o quê e o porquê, uma frase sobre LGPD e uma sobre a RPC atômica). Espelhar **o mesmo texto** no apêndice do baseline.
- [ ] **1.4 Teste do gate em TS (vermelho).** `lib/hotelaria/modulo.test.ts`:
  ```ts
  it("módulo instalado + settings.hotelaria.ativa true + org ativa → true")
  it("ativa ausente, 'true' em texto ou false → false")
  it("módulo não instalado com ativa true → false")
  it("org suspensa → false")
  it("erro de banco → false, sem lançar")
  ```
  e em `lib/organizacao/capacidades.test.ts`: `capacidadesLigadas({ hotelaria: { ativa: true } }, ["hotelaria"])` contém `"hotelaria"`;
  com `[]` de módulos não contém.
- [ ] **1.5** Rodar `pnpm exec vitest run lib/hotelaria/modulo.test.ts lib/organizacao/capacidades.test.ts --maxWorkers=2` → FAIL.
- [ ] **1.6 Implementar** `hotelariaDeclarada`/`hotelariaAtivaNaEmpresa` (settings), `hotelariaLigada`, a capacidade,
  e os registros: `MODULOS_OPCIONAIS` (+`"hotelaria"` no fim, comentário de módulo de TABELA), `MODULOS_DE_TABELA`,
  `CATALOGO_DE_MODULOS` (slug `hotelaria`, nome "Hotelaria (hotéis, resorts e pousadas)", descrição dizendo
  que sem instalar não existe tabela, tela, rota, ferramenta nem robô), `TEXTO_DO_MODULO.hotelaria`, entrada de
  organização `hotelaria_da_empresa` em `lib/recursos-opcionais/catalogo.ts` (molde `cadencias_da_empresa`, linha ~463,
  `href: "/app/settings/hotelaria"`, `capacidade: "hotelaria"`), ações de auditoria, códigos de erro, i18n.
- [ ] **1.7 LGPD export.** `lib/lgpd/export-collector.ts`: bloco no molde do `amigo` (~1708): lê
  `modulos_instalados` com `modulo = 'hotelaria'`; instalado → `hotelaria_reservas` do titular (`contact_id` do
  titular e dos gêmeos fundidos, como o coletor já resolve), colunas `propriedade_id, external_id, status, chegada, saida, quarto, tipo_de_quarto, adultos, criancas, valor_total_cents, valor_em_aberto_cents, currency, canal, observacoes`,
  teto 500 (`conferirTeto`). Campo `hotelaria_reservas?` em `ExportPayload`; frase em `lib/lgpd/copia-do-titular.ts`:
  `"as reservas dele nos hotéis da empresa (datas, quarto, valores e observações)"`. Teste: `lib/lgpd/*.test.ts`
  que já cobre o `amigo` (`git grep -ln "amigo_vinculos" -- '*.test.ts'`) ganha o caso irmão.
- [ ] **1.8** Rodar os testes unitários tocados + `tests/unit/recursos-opcionais-catalogo.test.ts tests/unit/navegacao-registry.test.ts tests/unit/porta-do-modulo-ligado.test.tsx`
  → PASS. Commit `feat(hotelaria): módulo de tabela com provisionadora, RLS, LGPD e capacidade por empresa`.
- [ ] **1.9** Push; abrir o PR em rascunho. **Esperado:** `invariants` verde (incluindo `adr-0002-d7-funcoes-compilam-sem-tabelas`
  e `hardening-definer-varredura`). Se o `invariants` acusar a função exposta, a causa é revoke faltando — corrigir
  na migration E no baseline, nunca no teste.

---

## T2 — Contrato, tradutor, porta de adaptadores, adaptador universal, kit de conformidade

Tudo aqui é **puro** (sem banco), testado à exaustão. O adaptador nunca recebe cliente Supabase.

**Files:**
- Create: `lib/hotelaria/contrato.ts`, `lib/hotelaria/mapeamento.ts`, `lib/hotelaria/transicao.ts`,
  `lib/hotelaria/adaptadores/porta.ts`, `lib/hotelaria/adaptadores/index.ts`, `lib/hotelaria/adaptadores/universal.ts`,
  `lib/hotelaria/adaptadores/conformidade.ts`
- Test: `lib/hotelaria/contrato.test.ts`, `lib/hotelaria/mapeamento.test.ts`, `lib/hotelaria/transicao.test.ts`,
  `lib/hotelaria/adaptadores/universal.test.ts` (que roda o kit)

**Interfaces:**
- Produces (`contrato.ts`):
  - `STATUS_CANONICOS = ["pendente","confirmada","hospedada","finalizada","cancelada","nao_compareceu"] as const`; `type StatusCanonico`.
  - `CAMPOS_CANONICOS = ["id_externo","status","chegada","saida","hospede.nome","hospede.telefone","hospede.email","quarto","tipo_de_quarto","adultos","criancas","valor_total_cents","valor_em_aberto_cents","moeda","canal","observacoes","atualizado_em"] as const`; `type CampoCanonico`.
  - `reservaCanonicaSchema` (Zod) e `type ReservaCanonica`: obrigatórios `id_externo` (1..200), `status`,
    `chegada`/`saida` (`YYYY-MM-DD`, `saida >= chegada`), `hospede.nome` (1..200); `hospede.telefone` E.164
    (`^\+\d{8,15}$`), `hospede.email`, `moeda` (`^[A-Z]{3}$`), `atualizado_em` (ISO-8601 com fuso), inteiros ≥ 0
    para `adultos|criancas|valor_total_cents`; `valor_em_aberto_cents` é inteiro e **pode ser negativo** (crédito do hóspede —
    decisão L9).
- Produces (`mapeamento.ts`):
  - `FORMATOS = ["texto","numero","data_iso","data_br","dinheiro_decimal","telefone_br"] as const`.
  - `mapeamentoSchema`: `{ campos?: Partial<Record<CampoCanonico, { caminho: string; formato?: Formato }>>; status?: Record<string, StatusCanonico>; lista?: string; fixos?: { moeda?: string } }`.
  - `lerCaminho(raiz: unknown, caminho: string): unknown` — ponto + índice (`guest.phones[0]`); caminho inválido → `undefined`.
  - `aplicarFormato(valor: unknown, formato: Formato): { ok: true; valor: unknown } | { ok: false; motivo: string }`.
  - `traduzir(payload: unknown, mapeamento: Mapeamento): ResultadoDaTraducao` onde
    `ResultadoDaTraducao = { ok: true; reservas: ReservaCanonica[]; avisos: AvisoDeCampo[] } | { ok: false; erros: ErroDeCampo[] }`,
    `ErroDeCampo = { indice: number; campo: string; motivo: string }`, `AvisoDeCampo` idem.
- Produces (`transicao.ts`):
  - `type EstadoGravado = { status: StatusCanonico; chegada: string; saida: string; versao_externa: string | null }`.
  - `type TipoDeEvento = "hotelaria.reserva_confirmada" | "hotelaria.checkin" | "hotelaria.checkout" | "hotelaria.reserva_cancelada" | "hotelaria.nao_compareceu" | "hotelaria.datas_alteradas"`.
  - `decidirTransicao(atual: EstadoGravado | null, nova: ReservaCanonica): { aplicar: false; motivo: "versao_antiga" | "status_retrocede" } | { aplicar: true; eventos: TipoDeEvento[]; statusMudou: boolean; datasMudaram: boolean }`.
  - `chaveDaEntrega(reserva: ReservaCanonica): string` — sha256 hex do JSON com chaves ordenadas.
- Produces (`adaptadores/porta.ts`):
  ```ts
  export interface ContextoDoAdaptador { credenciais: unknown; fetch: typeof fetch /* anti-SSRF */; agora: () => Date; propriedadeId: string }
  export interface EntregaRecebida { corpo: unknown; cabecalhos: Record<string, string> }
  export interface ConsultaDeDisponibilidade { chegada: string; saida: string; adultos: number; criancas: number }
  export interface OfertaDeQuarto { tipo_de_quarto: string; disponiveis: number; preco_total_cents?: number; moeda?: string }
  export interface AdaptadorDePms {
    id: string; nome: string; descricao: string;
    credenciais?: z.ZodTypeAny;
    receber?(ctx: ContextoDoAdaptador, entrega: EntregaRecebida): Promise<ReservaCanonica[] | { ignorar: string }>;
    sincronizar?(ctx: ContextoDoAdaptador, desde: Date): AsyncIterable<ReservaCanonica>;
    disponibilidade?(ctx: ContextoDoAdaptador, consulta: ConsultaDeDisponibilidade): Promise<OfertaDeQuarto[]>;
    testarConexao?(ctx: ContextoDoAdaptador): Promise<{ ok: true } | { ok: false; motivo: string }>;
  }
  ```
  - `ADAPTADORES: Readonly<Record<string, AdaptadorDePms>>` e `adaptadorDe(id: string): AdaptadorDePms | null` em `index.ts`.
  - `descreverConformidade(adaptador: AdaptadorDePms, casos: { entregasValidas?: EntregaRecebida[]; entregasInvalidas?: EntregaRecebida[]; consulta?: ConsultaDeDisponibilidade; ctx: ContextoDoAdaptador }): void`
    — registra `describe("conformidade: <id>")` do Vitest. **Importado só por `*.test.ts`.**

### Regras de tradução (fixadas aqui — os valores dos testes)

- Mapeamento vazio (`{}`) = payload já canônico.
- `lista` presente → o caminho aponta para um array; cada item é traduzido; `indice` do erro é a posição.
  Sem `lista` → uma reserva, `indice` 0.
- `data_br`: `"20/12/2026"` → `"2026-12-20"`; `"31/02/2026"` → erro `"data inexistente"`.
- `data_iso`: aceita `"2026-12-20"` e `"2026-12-20T14:00:00-03:00"` (fica só a data, no fuso do texto).
- `dinheiro_decimal`: `"1.234,56"` → `123456`; `"1234.56"` → `123456`; `1234.5` → `123450`; `"R$ 99,90"` → `9990`;
  `"abc"` → erro. (Regra: o último `,` ou `.` seguido de 1–2 dígitos é o separador decimal; os outros caem.)
- `telefone_br`: `"(11) 98765-4321"` → `"+5511987654321"` (via `normalizePhoneBR`); `"+351 912 345 678"` → `"+351912345678"`;
  irreconhecível → **aviso** `hospede.telefone: "telefone não reconhecido, ignorado"` e o campo sai vazio (não é erro).
- `hospede.email` inválido → **aviso** e campo vazio (o CHECK de e-mail de `contacts` recusaria a criação; ver Lacuna L5).
- `status`: o valor bruto passa pelo mapa `status` (comparação sem caixa e sem espaços nas pontas); valor sem
  mapa e que não é canônico → erro `status: "valor 'checked_in' sem correspondência — mapeie na aba Tradutor"`.
- `fixos.moeda` vale quando o campo `moeda` não veio.
- Campo obrigatório ausente → erro `"<campo>: obrigatório"`.

### Regras de transição (decisão 4 do parecer — valores dos testes)

- `atual === null` → `aplicar: true`; eventos = o evento **do status atual** apenas (`confirmada` → `reserva_confirmada`,
  `hospedada` → `checkin`, `finalizada` → `checkout`, `cancelada` → `reserva_cancelada`, `nao_compareceu` → `nao_compareceu`,
  `pendente` → nenhum). Reserva importada já hospedada não ganha "confirmação" retroativa.
- `nova.atualizado_em` e `atual.versao_externa` presentes: `nova < atual` → `versao_antiga`; caso contrário aplica
  **qualquer** transição (inclusive cancelada → confirmada).
- Sem um dos dois: ordem `pendente(0) < confirmada(1) < hospedada(2) < finalizada(3)`; terminais
  `finalizada`, `cancelada`, `nao_compareceu`. Sair de terminal para outro status → `status_retrocede`;
  posto menor que o atual → `status_retrocede`; igual → aplica sem evento de status.
- `datasMudaram` (atual existe e `chegada` ou `saida` diferem) → acrescenta `hotelaria.datas_alteradas`.

### Passos

- [ ] **2.1 Testes (vermelho)** — um `describe` por bloco acima, com **os valores exatos** das duas listas.
  Nomes obrigatórios (prendem R2 e R4):
  ```ts
  it("sem atualizado_em, cancelada não volta para confirmada", () =>
    expect(decidirTransicao({ status: "cancelada", chegada: "2026-12-20", saida: "2026-12-23", versao_externa: null },
      reserva({ status: "confirmada" }))).toEqual({ aplicar: false, motivo: "status_retrocede" }));
  it("com atualizado_em mais antigo, desatualizado", ...)          // 2026-12-01T10:00Z gravado; chega 09:59Z → versao_antiga
  it("com atualizado_em mais novo, cancelada pode ser reativada", ...) // aplicar: true, eventos ["hotelaria.reserva_confirmada"]
  it("erro por campo com índice", () =>
    expect(traduzir({ itens: [okItem, { ...okItem, chegada: "31/02/2026" }] }, mapaComLista))
      .toEqual({ ok: false, erros: [{ indice: 1, campo: "chegada", motivo: "data inexistente" }] }));
  it("chaveDaEntrega ignora a ordem das chaves e muda com qualquer valor", ...)
  ```
  `lib/hotelaria/adaptadores/universal.test.ts` chama `descreverConformidade(ADAPTADORES.universal, { … })`.
- [ ] **2.2** `pnpm exec vitest run lib/hotelaria --maxWorkers=2` → FAIL (módulos inexistentes).
- [ ] **2.3 Implementar** os quatro arquivos. O universal: `receber` = `traduzir(entrega.corpo, ctx.mapeamento)`.
  Para isso `ContextoDoAdaptador` ganha `mapeamento: Mapeamento` (só o universal usa). O kit de conformidade
  cobre: (a) toda saída passa em `reservaCanonicaSchema`; (b) mesma entrega duas vezes → saídas iguais;
  (c) entrega inválida devolve erro ou `{ ignorar }`, **sem lançar**; (d) `disponibilidade`, quando existe, devolve
  ofertas no formato; (e) `sincronizar`, quando existe, termina em ≤ 1000 itens com o `fetch` do caso.
- [ ] **2.4** Rodar → PASS. Commit `feat(hotelaria): contrato, tradutor, transição e porta de adaptadores`.

---

## T3 — Ingestão `processarEntrega`

Pré-requisito: T0 na main e `git merge origin/main` feito.

**Files:**
- Create: `lib/hotelaria/ingestao.ts`, `lib/hotelaria/funil.ts`, `lib/hotelaria/avisos.ts`
- Test: `lib/hotelaria/ingestao.test.ts`, `lib/hotelaria/funil.test.ts`
- Modify: `lib/leads/activity-vocabulary.ts` (3 tipos + rótulos), `lib/i18n/dicionario.ts`

**Interfaces:**
- Produces:
  - `type PropriedadeLida = { id; organization_id; nome; fuso; adaptador; mapeamento: Mapeamento; funil_id: string | null; etapa_por_status: Partial<Record<StatusCanonico, string>>; falhas_seguidas: number; capturando_amostra: boolean; channel_session_id: string | null }`.
  - `processarEntrega(admin: SupabaseClient, entrada: { propriedade: PropriedadeLida; origem: "webhook" | "api" | "sincronizacao" | "teste"; payload: unknown; canonico?: boolean; requestId: string }): Promise<ResultadoDaEntrega>`
    com `ResultadoDaEntrega = { http: 200 | 422; recibos: { external_id: string | null; estado: "processado" | "repetido" | "desatualizado" | "recusado"; reserva_id: string | null }[]; erros?: ErroDeCampo[]; avisos?: AvisoDeCampo[] }`.
  - `garantirNegocioDaReserva(admin, ctx: HandlerCtx, propriedade: PropriedadeLida, reserva: { id; lead_id: string | null; contact_id: string | null; status: StatusCanonico; titulo: string }): Promise<string | null>` (`lib/hotelaria/funil.ts`).
  - `etapaPorStatusSchema` (Zod) em `funil.ts`.
  - `LIMITE_DE_FALHAS = 3`, `REF_DA_PROPRIEDADE = "hotelaria_propriedade"`, `REF_DA_RESERVA = "hotelaria_reserva"`;
    `abrirAvisoDeFalha(admin, propriedade, motivo: string)`, `resolverAvisoDeFalha(admin, propriedade)`,
    `abrirAvisoSemContato(admin, orgId, reservaId, titulo)` — `kind: "other"`, `severity: "warn"`, dedup por
    `(organization_id, ref_kind, ref_id, status='open')` (cópia do padrão de `app/api/v1/cron/catalog-feed-sync/route.ts:297–335`;
    `kind 'other'` não exige mexer no `agent_inbox_items_kind_check`).
  - Tipos de atividade: `hotelaria_reserva_recebida` ("Reserva recebida do hotel"), `hotelaria_status_mudou`
    ("Status da reserva mudou"), `hotelaria_datas_mudaram` ("Datas da reserva mudaram"); `sourceModule: "hotelaria"`.
- Consumes: `traduzir`, `adaptadorDe`, `decidirTransicao`, `chaveDaEntrega`, `encontrarOuCriarContato` (T0),
  `rpc("fn_hotelaria_gravar_reserva")` (T1), `createLeadHandler`/`moveLeadHandler` (`app/api/v1/leads/_handler.ts:682`, `:1636`), `emitLeadActivity`.

### O algoritmo (a ordem importa — é o que prende R1)

Para cada reserva traduzida, em sequência:
1. `chave = chaveDaEntrega(reserva)`; existe recibo `processado` com essa chave na propriedade → recibo `repetido`;
   **ainda assim** roda o passo 6 (reconciliação do negócio, idempotente) e segue. Nada é emitido.
2. Lê a reserva gravada (`external_id`), com `updated_at`.
3. `decidirTransicao(atual, reserva)`; `aplicar: false` → recibo `desatualizado` (o `motivo` vai em `erro`). Nada muda.
4. Contato: reserva já gravada com `contact_id` → reusa; senão `encontrarOuCriarContato(…, { source: "hotelaria", sourceMetadata: { hotelaria_propriedade_id } })`.
   Sem telefone e sem e-mail → `contact_id` nulo e, se o status for `confirmada|hospedada`, `abrirAvisoSemContato`.
5. `rpc("fn_hotelaria_gravar_reserva", { p_esperado: atual?.updated_at ?? null, p_eventos })` — `p_eventos` vazio quando
   `contact_id` é nulo (o evento é sobre o contato; sem contato não há a quem escrever). `{ conflito: true }` →
   volta ao passo 2 **uma** vez; segundo conflito → recibo `recusado` com `erro: "conflito_de_gravacao"` (sem contar falha).
   Payload de cada evento: `{ reserva_id, propriedade_id, status, chegada, saida, quarto, tipo_de_quarto }` —
   **sem nome, telefone nem e-mail** (o motor hidrata o contato pela linha).
6. `garantirNegocioDaReserva`: `funil_id` nulo → nada (a T6 garante que não fica nulo); sem `lead_id` → cria o negócio
   na etapa de `etapa_por_status[status]` (título `"<nome do hóspede> · <dd/mm>–<dd/mm>"`) e grava `lead_id`;
   com `lead_id` e etapa diferente → `moveLeadHandler` com `lost_reason` `"Reserva cancelada"` / `"Hóspede não compareceu"`
   quando a etapa de destino é de perda.
7. `emitLeadActivity` (só com `lead_id`): `hotelaria_reserva_recebida` na criação, `hotelaria_status_mudou`
   (`reason: "Confirmada → Hospedada"`), `hotelaria_datas_mudaram`.
8. Recibo `processado` com a chave — **por último**: um erro entre 5 e 8 deixa a entrega reprocessável e o passo 3
   (status igual, sem evento) impede a segunda mensagem.

Fim da entrega: algum recibo ≠ `recusado` → `falhas_seguidas = 0`, `ultimo_recebimento_em = now()`, `resolverAvisoDeFalha`.
Tradução falhou (`ok: false`) → um recibo `recusado` por erro distinto de `indice`, `falhas_seguidas + 1`,
`ultimo_erro`/`ultimo_erro_em`; ao **chegar** em `LIMITE_DE_FALHAS` (igualdade, não `>=`) → `abrirAvisoDeFalha`; `http: 422`.

### Passos

- [ ] **3.1 Testes (vermelho)** em `lib/hotelaria/ingestao.test.ts`, com dublê de banco que registra os RPCs:
  ```ts
  it("entrega repetida não emite segundo evento", ...)
    // mesma entrega duas vezes → p_eventos da 1ª = ["hotelaria.reserva_confirmada"], 2ª nem chama a RPC; recibos ["processado"], ["repetido"]
  it("falha depois da gravação não perde o evento nem o duplica", ...)
    // 1ª: RPC ok, insert do recibo lança → 2ª entrega igual: decidirTransicao vê status igual → p_eventos [] ; total de eventos = 1
  it("evento atrasado vira desatualizado e não toca a reserva", ...)
  it("sem telefone e sem e-mail: reserva gravada sem contato, sem evento, aviso aberto", ...)
  it("três traduções falhas seguidas abrem UM aviso; a quarta não abre outro", ...)
  it("sucesso zera falhas_seguidas e resolve o aviso", ...)
  it("o payload do evento não carrega nome, telefone nem e-mail", ...)
    expect(Object.keys(evento.payload)).toEqual(["reserva_id","propriedade_id","status","chegada","saida","quarto","tipo_de_quarto"]);
  it("CAS perdido duas vezes vira recusado sem somar falha", ...)
  ```
  `lib/hotelaria/funil.test.ts`: cria o negócio na etapa mapeada; move para a etapa de perda com `lost_reason`
  `"Reserva cancelada"`; segunda chamada com a mesma etapa não move.
- [ ] **3.2** Rodar `pnpm exec vitest run lib/hotelaria/ingestao.test.ts lib/hotelaria/funil.test.ts --maxWorkers=2` → FAIL.
- [ ] **3.3 Implementar** `ingestao.ts`, `funil.ts`, `avisos.ts`, os tipos de atividade (o `Record` exaustivo de
  `ACTIVITY_LABELS` obriga o rótulo) e as frases dos avisos:
  - falha: título `"O hotel <nome> não está conseguindo enviar reservas"`, corpo com o último motivo e
    `"Abra Hotelaria › Hotéis › <nome> › Tradutor para ver o campo que faltou. O aviso some sozinho na próxima reserva aceita."`;
  - sem contato: `"Reserva sem telefone nem e-mail do hóspede"`, corpo `"Ninguém consegue falar com <nome> (reserva <id_externo>). Peça ao hotel para cadastrar um contato no sistema de reservas."`.
- [ ] **3.4** Rodar → PASS. Commit `feat(hotelaria): ingestão idempotente de reservas com negócio e linha do tempo`.

---

## T4 — Entradas HTTP: webhook, API REST, cron de sincronização

**Files:**
- Create: `lib/hotelaria/autenticacao.ts` (+ `.test.ts`), `lib/hotelaria/propriedade.ts` (leitura `PropriedadeLida` por token/id)
- Create: `app/api/v1/hotelaria/entrada/[token]/route.ts` (+ `route.test.ts`)
- Create: `app/api/v1/hotelaria/reservas/route.ts` (+ `route.test.ts`), `app/api/v1/hotelaria/reservas/_schema.ts`
- Create: `app/api/v1/cron/hotelaria-sincronizar/route.ts`
- Modify: `docker/scheduler/entrypoint.sh` (linha `*/10 * * * *|120|api/v1/cron/hotelaria-sincronizar`)
- Test: `tests/unit/cron-routes-scheduled.test.ts`, `tests/shell/scheduler-entrypoint.test.sh`,
  `tests/unit/cron-aceita-os-dois-segredos.test.ts`, `tests/unit/cron-audita-so-quando-ha-efeito.test.ts` (já varrem tudo; só rodar)

**Interfaces:**
- Produces:
  - `HEADER_SEGREDO_DA_HOTELARIA = "x-deskcomm-segredo"`.
  - `autenticarEntrega(corpoCru: string, cabecalhos: Headers, segredo: string): boolean` — `verifyInboundSignature(corpoCru, cabecalhos.get(HEADER_ASSINATURA_DE_ENTRADA), segredo)` **ou** comparação em tempo constante de `x-deskcomm-segredo` (`timingSafeEqual` sobre `sha256` dos dois, para igualar comprimentos).
  - `propriedadePorToken(admin, token: string): Promise<(PropriedadeLida & { segredo_cifrado: string; amostra_em: string | null }) | null>`; `propriedadeDaOrganizacao(admin, orgId, id): Promise<PropriedadeLida | null>`.
  - `POST /api/v1/hotelaria/entrada/{token}` → `200 { data: { recibos, avisos } }` | `200 { data: { amostra_capturada: true } }` | `401` | `404` | `413` | `422 { error: { code: "hotelaria_translation_failed", message, details: { erros } } }` | `429`.
  - `POST /api/v1/hotelaria/reservas` corpo `{ propriedade_id: uuid } & ReservaCanonica` → `200 { data: { recibos } }` | `422` | `404 hotelaria_property_unknown`.
  - `GET /api/v1/hotelaria/reservas?propriedade_id&status&chegada_de&chegada_ate&contato_id&cursor&limit(≤100)` → `{ data: Reserva[], meta: { cursor, has_more } }`.
- Consumes: `checkRateLimit` (`lib/ai/dispatcher/rate-limit.ts:120`), `decryptWebhookSecret` (`lib/webhooks/secrets.ts:32`),
  `resolveAuthDual` + `tetoDeEscritaDoToken` (`lib/api/auth-dual`), `chaveDaRequisicao` + `comIdempotencia` (`lib/api/idempotency.ts`),
  cursor opaco do repo (`git grep -ln "invalid_cursor" lib/api` para achar o codificador HMAC), `autorizaCron`, `hotelariaLigada`, `processarEntrega`.

### Regras das rotas

Webhook, nesta ordem: rate limit `hotelaria_entrada:<token>` 120/min → `propriedadePorToken` → nula, propriedade
`ativa=false` ou `!hotelariaLigada(org)` → **404** idêntico (não revela qual) → corpo cru > 256 KB → 413 →
segredo não decifra → 401 + `logger.error` → `!autenticarEntrega` → 401 → `capturando_amostra` → grava `amostra`
(JSON parseado) e `amostra_em`, **não processa, não conta falha**, 200 `{ amostra_capturada: true }` → senão
adaptador com `receber` (universal = tradutor) → `processarEntrega({ origem: "webhook" })` → status `http` do resultado.
Webhook não audita (entrada externa — o recibo em `hotelaria_recebimentos` é o registro); `X-Request-Id` sempre.

API POST: `resolveAuthDual(req, { resource: "hotelaria_reservas", role: "manager", scope: "crm:write", tokenRole: "manager" })`
(confira o vocabulário de `scope` existente com `git grep -n "scope: \"" app/api/v1/leads/route.ts` e use o de escrita de CRM);
`!hotelariaLigada` → 404; `propriedadeDaOrganizacao(orgId do auth, body.propriedade_id)` nula → 404
`hotelaria_property_unknown`; `comIdempotencia` com `Idempotency-Key`; `processarEntrega({ origem: "api", canonico: true })`;
audit `hotelaria.reservation_received` quando algum recibo é `processado`.

Cron sincronizar: `autorizaCron` → `moduloLigado(db, "hotelaria")` falso → `ok({ pulado: "modulo_desligado" })` →
propriedades ativas cujo `adaptadorDe(adaptador)?.sincronizar` existe, de orgs com `hotelariaLigada` (fila por
`ultima_sincronizacao_em nulls first`, 1 por rodada) → hoje o conjunto é vazio → **não audita**; com efeito,
`cron.hotelaria_sync` com contagens.

### Passos

- [ ] **4.1 Testes (vermelho).**
  - `lib/hotelaria/autenticacao.test.ts`: assinatura HMAC certa → true; segredo no cabeçalho certo → true; segredo
    com 1 caractere a menos → false (sem lançar por comprimento); nenhum cabeçalho → false.
  - `app/api/v1/hotelaria/entrada/[token]/route.test.ts`:
    ```ts
    it("hotelaria desligada é 404", ...)              // mesmo corpo de token desconhecido
    it("segredo errado é 401 e nada é gravado", ...)
    it("422 lista o campo que faltou e grava recibo recusado", ...)
      expect(json.error.details.erros).toEqual([{ indice: 0, campo: "chegada", motivo: "chegada: obrigatório" }]);
    it("capturando amostra: guarda o corpo, responde amostra_capturada e não soma falha", ...)
    it("x-deskcomm-segredo autentica como a Cloudbeds manda", ...)
    it("129ª entrega no minuto é 429", ...)
    ```
  - `app/api/v1/hotelaria/reservas/route.test.ts`:
    ```ts
    it("propriedade de outra organização é 404", ...)   // token da org A, propriedade_id da org B
    it("mesma Idempotency-Key devolve o mesmo recibo sem reprocessar", ...)
    it("GET filtra por contato e pagina por cursor opaco", ...)  // limit 2 de 3 → has_more true; cursor adulterado → 400 invalid_cursor
    it("org_id no corpo é ignorado", ...)
    ```
- [ ] **4.2** Rodar os três arquivos → FAIL.
- [ ] **4.3 Implementar** as rotas e a linha do scheduler.
- [ ] **4.4** Rodar os três arquivos + `tests/unit/cron-routes-scheduled.test.ts tests/unit/cron-aceita-os-dois-segredos.test.ts tests/unit/cron-audita-so-quando-ha-efeito.test.ts`
  → PASS; `bash tests/shell/scheduler-entrypoint.test.sh` → PASS. Commit `feat(hotelaria): webhook por hotel, API de reservas e robô de sincronização`.
- [ ] **4.5** Push; ler `verify` e `invariants`.

---

## T5 — Gatilhos de automação e variáveis `{{reserva.*}}`

**Files:**
- Create: `lib/hotelaria/gatilhos.ts` (+ `.test.ts`), `lib/hotelaria/contexto-do-motor.ts` (+ `.test.ts`)
- Create: `app/api/v1/cron/hotelaria-data-da-estadia/route.ts` (+ `route.test.ts`)
- Modify: `lib/schemas/webhooks.ts` (7 gatilhos + refine da config), `lib/automation/engine.ts` (`buildContext`, ~86),
  `app/app/webhooks/_components/labels.ts` (`TRIGGER_LABELS`, `CAPACIDADE_DO_GATILHO`), `app/app/webhooks/_components/RuleEditor.tsx`
  (campos por gatilho + formulário âncora/dias), `lib/variaveis/catalogo.ts` (grupo `hospedagem` + 5 variáveis),
  `docker/scheduler/entrypoint.sh` (`41 * * * *|120|api/v1/cron/hotelaria-data-da-estadia`), `lib/i18n/dicionario.ts`
- Modify (por comando): todo lugar que trata `GATILHO_DE_DATA_DO_FUNIL` na tela — `git grep -ln GATILHO_DE_DATA_DO_FUNIL app lib`
  — só onde o gatilho de estadia precisa do mesmo tratamento (config obrigatória ao salvar).

**Interfaces:**
- Produces:
  - `GATILHOS_DE_STATUS = ["hotelaria.reserva_confirmada","hotelaria.checkin","hotelaria.checkout","hotelaria.reserva_cancelada","hotelaria.nao_compareceu","hotelaria.datas_alteradas"] as const`.
  - `GATILHO_DA_ESTADIA = "hotelaria.data_da_estadia"`; `DIAS_DA_ESTADIA_MIN = -30`, `DIAS_DA_ESTADIA_MAX = 30`.
  - `configDaEstadia(bruto: unknown): { ancora: "chegada" | "saida"; dias: number } | null` (inteiro na faixa; resto → null).
  - `exigirConfigDaEstadia(regra, ctx)` — refine acrescentado em `createAutomationRuleSchema` e `updateAutomationRuleSchema`
    com a mensagem `"Escolha se conta da chegada ou da saída e quantos dias (de -30 a 30)."`.
  - Em `ENTIDADE_ESPERADA_POR_GATILHO`: os 7 com `"contact"`.
  - `CAPACIDADE_DO_GATILHO`: os 7 → `"hotelaria"` (somem do seletor com a capacidade desligada; o salvo continua visível).
  - `type VariaveisDaReserva = { id: string; propriedade_id: string; quarto: string; chegada: string; saida: string; hotel: string; link_de_avaliacao: string; status: StatusCanonico }`.
  - `reservaDoContexto(admin: SupabaseClient, orgId: string, alvo: { reservaId?: string | null; contactId?: string | null }, agora: Date): Promise<VariaveisDaReserva | null>` —
    com `reservaId` (eventos `hotelaria.*`) lê aquela; só com `contactId` (ex.: `satisfaction.rated`) escolhe a
    **reserva de referência**: `hospedada` > `finalizada` com `checkout_em`/`saida` nos últimos 7 dias (a mais recente) >
    `confirmada|pendente` com `chegada >= hoje` (a mais próxima). Datas em `YYYY-MM-DD` (o texto usa `{{reserva.chegada|data}}`).
  - Evento `hotelaria.data_da_estadia`: entity `contact`, payload `{ rule_id, reserva_id, propriedade_id, ancora, dias, data_alvo }`.
- Consumes: `hotelariaLigada`, `regraDoEvento` (o motor já respeita `rule_id`, `engine.ts:723`), `HORA_DA_VARREDURA` e a mecânica
  de dedup de `app/api/v1/cron/lead-date-field-due/route.ts` (chave `regra:reserva:data_alvo`, lida do `event_log`).

### Passos

- [ ] **5.1 Testes (vermelho).**
  - `lib/hotelaria/gatilhos.test.ts`: `configDaEstadia({ ancora: "chegada", dias: -1 })` → objeto; `dias: 31` → null;
    `dias: 1.5` → null; `ancora: "meio"` → null; `createAutomationRuleSchema` recusa `hotelaria.data_da_estadia` sem config com a frase exata.
  - `lib/hotelaria/contexto-do-motor.test.ts`: com `reservaId` devolve `{ quarto: "214", chegada: "2026-12-20", saida: "2026-12-23", hotel: "Hotel Mar", link_de_avaliacao: "https://g.page/r/xyz" … }`;
    só com contato, hospedada vence confirmada futura; finalizada há 8 dias não conta; hotelaria desligada → `null` **sem consultar** `hotelaria_reservas`.
  - `lib/automation/engine.test.ts` (ou o teste de `buildContext` que já existe — `git grep -ln "buildContext" -- '*.test.ts'`):
    evento `hotelaria.checkin` com `entity_kind: "contact"` → `context.reserva.quarto === "214"` e `renderTemplate("Quarto {{reserva.quarto}}", context)` → `"Quarto 214"`.
  - `app/api/v1/cron/hotelaria-data-da-estadia/route.test.ts`:
    ```ts
    it("regra D-1 da chegada emite um evento por reserva confirmada que chega amanhã, no fuso do hotel", ...)
    it("a segunda rodada do mesmo dia não emite de novo", ...)
    it("mudar a chegada rearma o aviso", ...)
    it("reserva cancelada não recebe aviso de estadia", ...)
    it("sem regra ativa do gatilho, a rodada não lê reservas e não audita", ...)
    ```
- [ ] **5.2** Rodar → FAIL.
- [ ] **5.3 Implementar.** No `buildContext`, depois do bloco de contato: se o tipo do evento começa com `hotelaria.`
  ou é `satisfaction.rated`, `context.reserva = await reservaDoContexto(admin, org, { reservaId: payload.reserva_id, contactId }, new Date())`
  (só define quando não nulo). A varredura só considera reservas `confirmada|hospedada` (e `finalizada` para âncora `saida` com dias > 0).
  Labels:
  `reserva_confirmada` "Quando uma reserva for confirmada", `checkin` "Quando o hóspede fizer check-in",
  `checkout` "Quando o hóspede fizer check-out", `reserva_cancelada` "Quando uma reserva for cancelada",
  `nao_compareceu` "Quando o hóspede não comparecer", `datas_alteradas` "Quando as datas da reserva mudarem",
  `data_da_estadia` "Alguns dias antes ou depois da chegada ou da saída". Campos de condição por gatilho:
  `CONTACT_FIELDS` + `{ value: "event.propriedade_id", label: "Hotel", op: "eq" }` (com seletor de hotel, que a T6 alimenta).
  Variáveis no catálogo: `reserva.quarto`, `reserva.chegada`, `reserva.saida`, `reserva.hotel`, `reserva.link_de_avaliacao`,
  `disponivelEm: ["automacao"]`, grupo `hospedagem` ("Hospedagem").
- [ ] **5.4** Rodar os testes da tarefa + `lib/variaveis/*.test.ts lib/schemas/webhooks.test.ts tests/unit/cron-routes-scheduled.test.ts` → PASS.
  Commit `feat(hotelaria): gatilhos por status e por data da estadia, variáveis da reserva`.

---

## T6 — Configuração: API, telas, liga/desliga, funil e jornada pronta

**Files:**
- Create: `app/api/v1/hotelaria/configuracao/route.ts` (PATCH `{ ativa: boolean }`, admin; exige só o módulo instalado)
- Create: `app/api/v1/hotelaria/propriedades/route.ts` (GET, POST), `…/propriedades/[id]/route.ts` (GET, PATCH),
  `…/[id]/segredo/route.ts` (POST girar), `…/[id]/amostra/route.ts` (POST `{ capturando: boolean }`),
  `…/[id]/previa/route.ts` (POST `{ mapeamento }` → tradução da amostra, sem gravar), `…/[id]/funil/route.ts` (POST),
  `…/[id]/jornada/route.ts` (POST) — cada uma com `route.test.ts`
- Create: `lib/hotelaria/jornada.ts` (+ `.test.ts`), `lib/hotelaria/funil.ts` (acrescentar `criarFunilDeHospedagem`, `regrasDeGanhoPerdaSemFunil`)
- Create: `app/app/settings/hotelaria/page.tsx` + `Configuracao.tsx` (molde `app/app/settings/cadencias/`)
- Create: `app/app/hotelaria/hoteis/page.tsx`, `app/app/hotelaria/hoteis/novo/page.tsx`, `app/app/hotelaria/hoteis/[id]/page.tsx`
  com `_components/{AbaDados,AbaConexao,AbaTradutor,AbaFunilEJornada}.tsx`
- Modify: `lib/navigation/catalogo.ts` (3 entradas), `lib/i18n/dicionario.ts` (pt/en/es de toda frase nova),
  `app/app/webhooks/_components/RuleEditor.tsx` (campo de condição "Funil do negócio" — ver passo 6.6)

**Interfaces:**
- Produces:
  - `criarFunilDeHospedagem(admin, orgId: string, idioma): Promise<{ funilId: string; etapaPorStatus: Record<StatusCanonico, string> }>` —
    etapas na ordem `Reservado` (pendente), `Confirmado` (confirmada), `Hospedado` (hospedada), `Finalizado` (finalizada, `is_won`),
    `Cancelado` (cancelada **e** nao_compareceu, `is_lost` — o banco só admite uma etapa de perda por funil:
    `uniq_crm_stages_pipeline_lost`). Nome já usado → reaproveita o funil se tiver as 5 etapas pelos nomes, senão
    `"Hospedagem 2"` (validar com `validarNomeDeFunil`, `app/api/v1/pipelines/route.ts`).
  - `regrasDeGanhoPerdaSemFunil(admin, orgId): Promise<{ id: string; name: string; trigger_event: "lead.won" | "lead.lost" }[]>` —
    regras **ativas** desses gatilhos cujas `conditions` não têm campo `lead.pipeline_id`.
  - `regrasDaJornada(propriedade: { id: string; nome: string; channel_session_id: string }): CreateAutomationRuleInput[]` — pura; ver tabela.
  - `criarJornada(admin, ctx, propriedadeId): Promise<{ criadas: number; ja_existiam: number }>` — insere com
    `is_active: false`, valida cada regra em `createAutomationRuleSchema`; idempotente pelo `name` (já existe → não duplica).
  - Segredo: `randomBytes(32).toString("hex")`, gravado com `encryptWebhookSecret`; `path_token`: `randomBytes(24).toString("base64url")`.
    Plaintext do segredo só na resposta do POST de criação e do girar (`{ data: { segredo } }`), nunca no GET.
- Consumes: `hotelariaLigada`, `moduloLigado`, `requireRole`/`resolveAuthDual`, `audit`, `traduzir`, `mapeamentoSchema`, `etapaPorStatusSchema`.

### A jornada pronta (texto inicial; criadas DESLIGADAS)

Toda regra leva a condição `{ field: "event.propriedade_id", op: "eq", value: <id> }`, exceto as de
`satisfaction.rated`, que levam `{ field: "reserva.propriedade_id", op: "eq", value: <id> }` (o contexto da T5).

| Nome | Gatilho / config | Condição extra | Ação |
|---|---|---|---|
| `<hotel> · Confirmação da reserva` | `hotelaria.reserva_confirmada` | — | `send_whatsapp_message` `"Olá, {{primeiro_nome}}! Sua reserva no {{reserva.hotel}} está confirmada: chegada em {{reserva.chegada\|data}}, saída em {{reserva.saida\|data}}. Qualquer dúvida, é só responder aqui."` |
| `<hotel> · Véspera da chegada` | `hotelaria.data_da_estadia` `{ ancora: "chegada", dias: -1 }` | — | `send_whatsapp_message` `"{{primeiro_nome}}, amanhã é dia de chegar ao {{reserva.hotel}}! O check-in começa às <horario_checkin>. Precisa de algo antes?"` |
| `<hotel> · Boas-vindas no check-in` | `hotelaria.checkin` | — | `send_whatsapp_message` `"Bem-vindo(a) ao {{reserva.hotel}}, {{primeiro_nome}}! Você está no quarto {{reserva.quarto}}. Este é o nosso canal durante toda a estadia."` |
| `<hotel> · Nota no check-out` | `hotelaria.checkout` | — | `request_satisfaction` `{ pergunta: "De 1 a 5, como foi sua estadia no {{reserva.hotel}}? Responda só com o número." }` |
| `<hotel> · Pedido de avaliação` | `satisfaction.rated` | `event.nota gte 4` | `send_whatsapp_message` `"Que bom que gostou, {{primeiro_nome}}! Se puder, conte como foi para outros viajantes: {{reserva.link_de_avaliacao}}"` |
| `<hotel> · Nota baixa vira tarefa` | `satisfaction.rated` | `event.nota lte 2` | `create_task` para o gestor: `"Hóspede deu nota {{event.nota}} ao {{reserva.hotel}} — ligar hoje"` (ver Lacuna L2) |

`channel_session_id` de toda ação de WhatsApp = o da propriedade; sem ele, POST da jornada → 422
`hotelaria_property_needs_channel` e a tela pede o número antes. Sem `link_de_avaliacao`, a regra de avaliação
não é criada e a resposta diz `"Cadastre o link de avaliação em Dados para criar o pedido de avaliação."`.

### Passos

- [ ] **6.1 Testes de lib (vermelho).** `lib/hotelaria/jornada.test.ts`: `regrasDaJornada` devolve 6 regras, todas
  passam em `createAutomationRuleSchema`, nenhuma com `is_active`; as de WhatsApp levam o `channel_session_id` dado;
  a regra de avaliação some quando não há link. `lib/hotelaria/funil.test.ts` (acrescentar): `criarFunilDeHospedagem`
  cria 5 etapas com `is_won` só em Finalizado e `is_lost` só em Cancelado e devolve
  `etapaPorStatus.nao_compareceu === etapaPorStatus.cancelada`; `regrasDeGanhoPerdaSemFunil` lista a regra de `lead.won`
  sem condição de funil e omite a que tem `lead.pipeline_id eq X`.
- [ ] **6.2 Testes de rota (vermelho)**, um por arquivo, os essenciais:
  - `configuracao`: viewer/agent/manager → 403; admin liga → `settings.hotelaria.ativa === true` **sem apagar** outras chaves de `settings`
    (ler-mesclar-gravar, molde `app/actions/settings/definir-ouvidoria.ts`); audit `hotelaria.settings_updated`.
  - `propriedades POST`: devolve `segredo` em texto uma vez; GET seguinte não tem `segredo` nem `segredo_cifrado`;
    primeira propriedade sem `funil_id` → cria o "Hospedagem" (decisão 5) e grava `etapa_por_status`; audit `hotelaria.property_created`.
  - `segredo POST`: o segredo antigo deixa de autenticar no webhook (teste com `autenticarEntrega`).
  - `previa POST`: com amostra gravada e um mapeamento → `{ ok: true, reservas: [...] }` ou `{ ok: false, erros }`; não grava nada.
  - `amostra POST { capturando: false }` → `amostra = null`.
  - `PATCH` salvando `mapeamento` → zera `amostra`, desliga captura; audit `hotelaria.mapping_saved`.
  - `funil POST` → devolve `{ funil_id, regras_sem_funil: [...] }`.
  - Todas: `hotelariaLigada` falso → 404; org do path/corpo nunca vem do corpo.
- [ ] **6.3** Rodar `pnpm exec vitest run lib/hotelaria app/api/v1/hotelaria --maxWorkers=2` → FAIL.
- [ ] **6.4 Implementar** a API.
- [ ] **6.5 Implementar as telas** (componentes existentes de `components/ui`, sem estilo novo de marca):
  - `/app/settings/hotelaria`: interruptor "Usar a hotelaria nesta empresa" (admin), texto `"Liga o cadastro de hotéis, o painel do dia e as automações de hospedagem. Desligar esconde tudo e não apaga nada."`.
  - `/app/hotelaria/hoteis`: lista (nome, adaptador, estado da conexão: "Recebendo" / "Com falha há N tentativas" / "Nunca recebeu") e botão "Cadastrar hotel".
  - Detalhe, aba **Dados**: nome, fuso, horários de check-in/out, link de avaliação, número de WhatsApp (seletor das conexões).
  - Aba **Conexão**: adaptador (só "Conexão universal" hoje), URL `https://<host>/api/v1/hotelaria/entrada/<path_token>` com botão copiar;
    segredo exibido **uma vez** num quadro "Guarde agora — ele não aparece de novo" + botão "Gerar novo segredo" com confirmação;
    exemplo `curl` com `-H "x-deskcomm-segredo: <segredo>"` e um corpo canônico de exemplo; nota para n8n/Make
    ("nó HTTP Request, método POST, cabeçalho x-deskcomm-segredo"); tabela dos 20 últimos recebimentos (quando, origem, estado, erro).
  - Aba **Tradutor**: "Capturar uma reserva de exemplo" (liga captura; a tela consulta a cada 5 s até `amostra_em` aparecer) →
    mostra a amostra em árvore com o caminho de cada folha → para cada campo canônico, um seletor do caminho + formato →
    mapa de status (valores vistos na amostra × 6 status) → "Pré-visualizar" (POST `previa`) mostra a reserva traduzida ou
    os erros por campo → "Salvar tradutor". Aviso fixo quando `atualizado_em` não está mapeado:
    `"Mapeie a data de atualização para permitir reativar reservas canceladas."` (decisão 4).
  - Aba **Funil e jornada**: funil atual (ou "Criar funil Hospedagem" / escolher existente); antes de confirmar,
    se `regras_sem_funil` não for vazio: `"Estas automações rodam quando QUALQUER negócio é ganho ou perdido — inclusive as reservas finalizadas e canceladas: <lista com link>. Abra cada uma e filtre pelo funil antes de continuar."`;
    botão "Criar automações prontas (desligadas)" → mensagem com o link para `/app/webhooks` e `"Revise o texto e ligue cada uma."`.
- [ ] **6.6 Navegação e editor.** Em `lib/navigation/catalogo.ts`:
  `{ href: "/app/hotelaria", label: "Hotelaria", group: "crm", section: "O dia a dia da venda", minRole: "agent", modulo: "hotelaria", capacidade: "hotelaria" }`,
  `{ href: "/app/hotelaria/hoteis", label: "Hotéis", group: "crm", minRole: "manager", modulo: "hotelaria", capacidade: "hotelaria" }`,
  `{ href: "/app/settings/hotelaria", label: "Configurar hotelaria", group: "organizacao", section: "Sua empresa", minRole: "admin", modulo: "hotelaria" }`
  (a terceira **sem** `capacidade`: é por ela que se liga — molde das duas entradas de cadências). No `RuleEditor`, `LEAD_FIELDS`
  ganha `{ value: "lead.pipeline_id", label: "Funil do negócio", op: "eq" }` com o seletor de funil (é o "link para filtrar" da decisão 5).
- [ ] **6.7** Rodar `lib/hotelaria app/api/v1/hotelaria tests/unit/navegacao-completude.test.ts tests/unit/navegacao-registry.test.ts tests/unit/porta-do-modulo-ligado.test.tsx tests/unit/recursos-opcionais-catalogo.test.ts`
  + o teste de dicionário (`git grep -ln "dicionario" tests/unit | head`) → PASS. Commit `feat(hotelaria): cadastro de hotéis, tradutor na tela, funil e jornada pronta`.

---

## T7 — Painel do dia e bloco "Hospedagem" na conversa

**Files:**
- Create: `lib/hotelaria/painel.ts` (+ `.test.ts`), `app/app/hotelaria/page.tsx`, `app/app/hotelaria/_components/*.tsx`
- Create: `components/inbox/HospedagemDoContato.tsx` (+ `components/inbox/HospedagemDoContato.test.tsx`)
- Modify: `lib/inbox/modulos-da-lateral.ts` (`"hospedagem"` em `MODULOS_DA_LATERAL` logo depois de `"compras"`, `ROTULO_DO_MODULO.hospedagem = "Hospedagem"`),
  `components/inbox/CRMSidePanel.tsx` (entrada `hospedagem` no `conteudo`, ~1683), `lib/i18n/dicionario.ts`

**Interfaces:**
- Produces:
  - `painelDoDia(admin, orgId: string, agora: Date): Promise<PainelDoDia>` com
    `PainelDoDia = { chegadasHoje: LinhaDoPainel[]; hospedados: LinhaDoPainel[]; saidasHoje: LinhaDoPainel[]; proximos7Dias: LinhaDoPainel[]; semContatoAlcancavel: LinhaDoPainel[]; satisfacaoPorHotel: { propriedade_id: string; nome: string; media: number | null; respostas: number }[]; conexoes: { propriedade_id: string; nome: string; estado: "recebendo" | "com_falha" | "nunca_recebeu"; falhas_seguidas: number; ultimo_recebimento_em: string | null }[] }`,
    `LinhaDoPainel = { reserva_id; propriedade: string; hospede: string; contact_id: string | null; quarto: string | null; chegada; saida; status }`.
    "Hoje" é o dia no `fuso` de cada propriedade. Satisfação: média de `satisfacao_do_atendimento.nota` (status `respondida`)
    do `contact_id` da reserva, com `perguntado_em` entre `checkout_em` (ou `saida`) e +7 dias, reservas com saída nos últimos 30 dias.
  - `HospedagemDoContato({ contactId }: { contactId: string })` — usa `useCapacidadesLigadas()` (`hooks/auth/AuthProvider.tsx:134`);
    sem `"hotelaria"` → `null`. Busca `GET /api/v1/hotelaria/reservas?contato_id=<id>&limit=10`.
- Consumes: `GET /api/v1/hotelaria/reservas` (T4), `hotelariaLigada`.

### Passos

- [ ] **7.1 Testes (vermelho).** `lib/hotelaria/painel.test.ts`: reserva com chegada hoje no fuso `America/Manaus` às 23h30 UTC−4
  conta como "hoje" para Manaus e não para São Paulo; hospedada entra em `hospedados`; `confirmada` sem contato entra em
  `semContatoAlcancavel`; nota pedida 3 dias depois do check-out entra na média, a pedida 8 dias depois não; propriedade com
  `falhas_seguidas = 3` → `com_falha`. `HospedagemDoContato.test.tsx`: sem capacidade → nada renderiza e nenhum `fetch`;
  com reserva hospedada → `"Hospedado no Hotel Mar · quarto 214 · 20/12 a 23/12"` e link "Ver no painel"; sem reservas →
  `"Nenhuma reserva deste contato."`.
- [ ] **7.2** Rodar → FAIL.
- [ ] **7.3 Implementar.** Página `/app/hotelaria`: server component; `!hotelariaLigada` → `notFound()`; cartões
  "Chegam hoje", "Hospedados agora", "Saem hoje", "Próximos 7 dias", "Sem telefone nem e-mail", "Satisfação (30 dias)",
  "Conexões" — cada linha com link para a conversa do contato; estado vazio de primeira vez: `"Nenhum hotel cadastrado ainda."` + botão "Cadastrar hotel".
- [ ] **7.4** Rodar os testes + `lib/inbox/*.test.ts` (o teste do padrão da lateral compara com `MODULOS_DA_LATERAL`) → PASS.
  Commit `feat(hotelaria): painel do dia e estadia na lateral da conversa`.

---

## T8 — IA: ferramentas de leitura e estadia no turno

**Files:**
- Create: `lib/mcp/tools/catalogo/hotelaria.ts`, `lib/mcp/tools/hotelaria.ts` (+ `lib/mcp/tools/hotelaria.test.ts`)
- Modify: `lib/mcp/tools/catalogo/index.ts` (espalhar `TOOLS_HOTELARIA`), `lib/mcp/tools/index.ts` (espalhar `hotelariaTools`)
- Create: `lib/agent-engine/agent/estadia-do-contato.ts` (+ `.test.ts`)
- Modify: `lib/agent-engine/agent/abertura/ritual.ts` (parâmetro opcional `estadiaBlock = ''` depois de `origemBlock`,
  seção `## Estadia deste contato` só quando não vazio), `lib/agent-engine/agent/inbound-turn.ts` (~4350, no mesmo `Promise.all`)
- Test: `lib/agent-engine/agent/passagem-do-roteador.test.ts` (prende a ordem dos argumentos — ajustar a regex só se a ordem mudar),
  `tests/unit/peso-das-ferramentas.test.ts`, `tests/unit/tool-read-nao-muta.test.ts`

**Interfaces:**
- Produces:
  - Catálogo: `crm_hotelaria_reservas_do_hospede` e `crm_hotelaria_disponibilidade`, `category: "read"`, `risco: "seguro"`,
    `modulo: "hotelaria"`, `capacidade: "hotelaria"`, `pacotes: []` (selecionáveis por agente, fora dos pacotes — os pacotes
    estão no teto por agente, ver comentários em `lib/mcp/tools/catalogo/atendimento.ts:88`). Rótulos:
    "Ver as reservas do hóspede" / "Consultar quartos disponíveis no hotel".
  - Handler `crm_hotelaria_reservas_do_hospede` input `{ contact_id: uuid }` — recusa `fora_da_conversa` quando
    `ctx.contatoDoTurno` existe e difere (molde `lib/mcp/tools/comercio.ts:54–66`); devolve até 10 reservas
    `{ hotel, status, chegada, saida, quarto, tipo_de_quarto, adultos, criancas, valor_em_aberto_cents, currency }` — sem observações.
  - Handler `crm_hotelaria_disponibilidade` input `{ propriedade_id?: uuid, chegada, saida, adultos (1..20), criancas (0..20) }`
    — propriedade da org (ou a única ativa); adaptador sem `disponibilidade` →
    `{ disponivel: false, motivo: "sem_consulta_automatica", orientacao: "Este hotel não tem consulta automática de quartos. Diga ao hóspede que a recepção confirma a disponibilidade e passe a conversa para a equipe." }`.
  - `buildEstadiaBlock(db: Queryable, orgId: string, contactId: string, agora: Date): Promise<string>` — primeiro
    `select to_regclass('public.hotelaria_reservas') is not null as instalada, (settings->'hotelaria'->>'ativa') = 'true' as ativa from organizations where id = $1`;
    qualquer um falso → `''` sem tocar na tabela. Depois a reserva de referência (mesma regra de `reservaDoContexto`) →
    `"Hóspede do Hotel Mar, quarto 214, de 20/12 a 23/12 (hospedado)."`; nenhuma → `''`.
- Consumes: `declararTools`, `deModuloDesligado`/`deCapacidadeDesligada` (já filtram por `modulo`/`capacidade`), `adaptadorDe`.

### Passos

- [ ] **8.1 Testes (vermelho).** `lib/mcp/tools/hotelaria.test.ts`: contato do turno diferente → `fora_da_conversa`;
  devolve só reservas da org do contexto; adaptador universal → `sem_consulta_automatica` com a orientação exata;
  `deCapacidadeDesligada("crm_hotelaria_reservas_do_hospede", [])` → `true`. `estadia-do-contato.test.ts`: tabela
  inexistente → `''` e uma única query; ativa `'false'` → `''`; hospedada → a frase exata acima; ritual com
  `estadiaBlock` vazio não muda o texto do prompt byte a byte.
- [ ] **8.2** Rodar → FAIL.
- [ ] **8.3 Implementar.** Em `inbound-turn.ts`, `preview?.kind === 'sandbox' ? '' : buildEstadiaBlock(pool, tenantId, leadId, new Date())`
  no mesmo `Promise.all` (lembre: ali `leadId` É o contato — comentário em `inbound-turn.ts:4333`), e repassar ao ritual.
- [ ] **8.4** Rodar os testes da tarefa + `tests/unit/peso-das-ferramentas.test.ts tests/unit/tool-read-nao-muta.test.ts lib/agent-engine/agent/passagem-do-roteador.test.ts`
  + `git grep -ln "TOOL_CATALOG" -- '*.test.ts' | head -20` (os que medem o catálogo) → PASS.
  Commit `feat(hotelaria): a IA lê a estadia do hóspede e sabe quando não consulta quartos`.

---

## T9 — Fechamento: guia de adaptadores, mapa vivo, fragmento, jornada visual e2e

**Files:**
- Create: `docs/integracao/hotelaria-adaptadores.md`
- Create: `docs/architecture/hotelaria.architecture.json`
- Create: `.changes/<numero-do-pr>-modulo-hotelaria.md`
- Modify: `docs/testing/user-journey-map.md`
- Create: `tests/e2e/hotelaria-reserva-chega-na-conversa.spec.ts`
- Modify: `.github/workflows/e2e.yml` (spec numa `SPECS_PARTE_*` — a que tiver menos specs; conferir com o script do CLAUDE.md)
- Test: `tests/unit/mapas-de-arquitetura.test.ts`, `tests/unit/e2e-cobertura-completa.test.ts`, `pnpm release:conferir`

### Passos

- [ ] **9.1 Guia do contribuidor** (`docs/integracao/hotelaria-adaptadores.md`), seções:
  1. O que é um adaptador e o que ele **não** faz (não toca no banco; recebe `ctx` com credenciais, `fetch` anti-SSRF e relógio).
  2. Passo a passo: criar `lib/hotelaria/adaptadores/<id>.ts`, registrar em `index.ts`, escrever `<id>.test.ts` chamando
     `descreverConformidade(adaptador, casos)`, rodar `pnpm exec vitest run lib/hotelaria/adaptadores --maxWorkers=2`.
  3. O contrato `ReservaCanonica` campo a campo, a tabela de status, a regra de `atualizado_em` (decisão 4).
  4. **Exemplo trabalhado — Cloudbeds** (documentação, sem código no repo):
     - credencial: chave de API da propriedade em *Account › Apps & Marketplace › API Credentials*, enviada no cabeçalho `x-api-key`;
     - assinar eventos: `POST /postWebhook` com `{ object, action, endpointUrl, authHeaderName, authHeaderValue }`;
       usar `authHeaderName = "x-deskcomm-segredo"` e `authHeaderValue = <segredo do hotel>` — **a Cloudbeds não assina o corpo**;
     - eventos: `reservation/created`, `reservation/status_changed` (`in_progress`, `confirmed`, `not_confirmed`, `canceled`,
       `checked_in`, `checked_out`, `no_show`), `reservation/dates_changed`, `reservation/accommodation_changed`, `reservation/deleted`;
       mapa de status sugerido: `not_confirmed→pendente`, `confirmed→confirmada`, `in_progress|checked_in→hospedada`,
       `checked_out→finalizada`, `canceled→cancelada`, `no_show→nao_compareceu`;
     - o corpo traz só IDs → `receber` busca `getReservation`; a Cloudbeds reenvia 1 vez por minuto até 5 vezes, **não garante
       ordem** e espera resposta em menos de 2 s (ver Lacuna L1);
     - `sincronizar`: `getReservations` com `pageSize` ≤ 100 e `modifiedFrom`;
     - `disponibilidade`: `getAvailableRoomTypes(startDate, endDate, rooms, adults, children)`;
     - sandbox: pedir em `integrations@cloudbeds.com`;
     - fontes: `https://developers.cloudbeds.com/docs/webhooks-1`, `https://developers.cloudbeds.com/reference/get_getreservation-2`,
       `https://developers.cloudbeds.com/reference/get_getavailableroomtypes-2`.
  5. Ligar qualquer PMS **sem código** pela conexão universal (curl e n8n), apontando para a aba Tradutor.
- [ ] **9.2 Mapa vivo** `docs/architecture/hotelaria.architecture.json` no formato de `amigo-api.architecture.json`
  (`schema_version: 1`, lanes `ui|service|database|external`), nós: PMS/n8n (external) → `entrada/[token]` → `processarEntrega`
  → `hotelaria_reservas` → `event_log` → motor de automações → envio WhatsApp; `crm_leads`/linha do tempo; painel; lateral;
  ferramentas da IA; cron de estadia. A peça `processarEntrega` com ≥ 2 arestas de entrada e ≥ 2 de saída. Rodar
  `pnpm exec vitest run tests/unit/mapas-de-arquitetura.test.ts --maxWorkers=2` → PASS.
- [ ] **9.3 Fragmento** `.changes/<n>-modulo-hotelaria.md`:
  ```markdown
  ---
  impacto: capacidade_nova
  secao: adicionado
  titulo: Hotéis, resorts e pousadas recebem as reservas no Deskcomm e conduzem a estadia pelo WhatsApp
  ---
  ```
  corpo em pt-BR leigo: instalar em Administração › Módulos, ligar em Configurações › Hotelaria, cadastrar o hotel,
  colar a URL no sistema de reservas ou no n8n, conferir pelo Tradutor; nada muda para quem não instala.
  `pnpm release:conferir` → sem erro.
- [ ] **9.4 Spec e2e (frontend, como um leigo).** `tests/e2e/hotelaria-reserva-chega-na-conversa.spec.ts`, molde
  `honorarios-instalar-e-pagar.spec.ts` (mesmos helpers `loginComoDono`, `afirmarDonoDoServidor`):
  1. dono instala "Hotelaria" em `/admin/modulos` (`getByTestId("instalar-hotelaria")`);
  2. abre `/app/settings/hotelaria` e liga;
  3. `/app/hotelaria/hoteis` → "Cadastrar hotel" → nome "Pousada Teste e2e" → salvar; lê a URL e o segredo **da tela**;
  4. `request.post(url, { headers: { "x-deskcomm-segredo": segredo }, data: { id_externo: "E2E-1", status: "confirmada", chegada: <hoje no fuso>, saida: <hoje+2>, hospede: { nome: "Hóspede E2E", telefone: "+5511912345678" } } })` → 200;
  5. mesmo POST de novo → 200 com recibo `repetido`;
  6. `/app/hotelaria` mostra "Hóspede E2E" em "Chegam hoje";
  7. a conversa/contato do hóspede mostra o bloco Hospedagem (`[data-modulo="hospedagem"]`) com "Pousada Teste e2e";
  8. POST com `chegada` faltando → 422 e a aba Conexão lista o recebimento "recusado" com "chegada: obrigatório".
  Medidas por ferramenta (`getBoundingClientRect`) só onde houver assert visual; screenshot em `evidence/hotelaria/` (versionado; `.superpowers/` é ignorado pelo git).
  Registrar em uma `SPECS_PARTE_*` de `.github/workflows/e2e.yml`; rodar `pnpm exec vitest run tests/unit/e2e-cobertura-completa.test.ts --maxWorkers=2` → PASS.
  A spec **roda só no CI** (job `e2e`).
- [ ] **9.5 Mapa de jornadas** `docs/testing/user-journey-map.md`: jornada "Hotelaria" com casos `[P0]` (instalar, ligar,
  cadastrar hotel, primeira reserva chegando) e `[P1]` (tradutor, jornada pronta, avaliação), apontando para a spec.
- [ ] **9.6 Corpo do PR** com o Living System Checklist respondido (abaixo), o destino de cada parte (T0 = Ambos, módulo =
  Extensão/módulo de tabela), e a lista de lacunas que ficaram em aberto. Marcar o PR como pronto só com os 5 checks verdes.
  Commit `docs(hotelaria): guia de adaptadores, mapa vivo, fragmento e jornada e2e`.

### Living System Checklist — Módulo Hotelaria (para o corpo do PR)

```
[x] Quem me alimenta?  PMS/n8n/Make → POST /api/v1/hotelaria/entrada/[token]; sistemas via POST /api/v1/hotelaria/reservas;
                       adaptadores com sincronizar → cron hotelaria-sincronizar; relógio → cron hotelaria-data-da-estadia.
[x] Quem eu alimento?  event_log (hotelaria.* e satisfaction.rated) → motor de automações (lib/automation/engine.ts) →
                       send_whatsapp_message / request_satisfaction / create_task; crm_leads no funil "Hospedagem";
                       contexto da IA (estadia-do-contato.ts) e ferramentas crm_hotelaria_*.
[x] Que atividade/log?  crm_lead_activities (hotelaria_reserva_recebida, hotelaria_status_mudou, hotelaria_datas_mudaram);
                       hotelaria_recebimentos (recibo de cada entrega); api_audit_log (config, segredo, jornada, API).
[x] Onde apareço?      /app/hotelaria (painel do dia), /app/hotelaria/hoteis (conexão e últimos recebimentos),
                       bloco "Hospedagem" na lateral do Inbox, linha do tempo do negócio, Central de avisos.
[x] Porta?             lib/navigation/catalogo.ts: /app/hotelaria e /app/hotelaria/hoteis (crm, modulo+capacidade),
                       /app/settings/hotelaria (organizacao, só modulo).
[x] Anti-morte?        falhas_seguidas → aviso na Central ao chegar em 3; reserva sem contato → aviso; recibo repetido
                       reconcilia o negócio; cron de estadia garante a mensagem da véspera.
[x] Onde se configura? /app/settings/hotelaria (liga), aba Dados/Conexão/Tradutor/Funil e jornada; regras em /app/webhooks.
[x] Continuidade IA↔humano? A IA lê a estadia e, sem consulta automática de quartos, orienta passar à recepção.
[x] Laço de retorno?   nota ≥ 4 → pedido de avaliação; nota ≤ 2 → tarefa para o gestor; falha de tradução → aviso →
                       mapeamento corrigido → falhas_seguidas zera e o aviso se resolve.
[x] Mapa vivo?         docs/architecture/hotelaria.architecture.json.
```

---

## Lacunas e contradições encontradas (decidir antes ou durante a execução — não estão resolvidas no desenho)

- **L1 — Webhook síncrono × Cloudbeds.** O desenho processa a entrega no próprio pedido; a Cloudbeds exige resposta
  em < 2 s **e** manda só IDs, então um adaptador dela teria de chamar `getReservation` dentro do pedido. O plano mantém o
  síncrono (é o que dá o 422 legível ao universal) e registra no guia que adaptador com busca remota pode estourar o prazo;
  a saída (aceitar rápido e processar no `event_log`) fica para o primeiro adaptador que precisar.
- **L2 — Seis regras, não cinco.** A "jornada pronta" do desenho lista 5 regras, mas a decisão 1 fecha o laço com
  "nota ≤ 2 → `create_task`/`notify_team`". Sem essa regra criada pronta, o invariante 7 não fecha por padrão. O plano
  cria **6** (a sexta é "Nota baixa vira tarefa"). Se o dono quiser 5, cortar a sexta e aceitar o laço aberto até alguém montá-la.
- **L3 — Liga/desliga por empresa: capacidade, não só leitor estilo `ouvidoria`.** A decisão 3 manda espelhar
  `ouvidoria` (`lib/schemas/settings.ts:1297`). O código tem um mecanismo mais completo para "módulo de tabela + chave
  da empresa": `CAPACIDADES_DA_ORGANIZACAO` (`lib/organizacao/capacidades.ts:38`), já lido por menu
  (`capacidade:` em `lib/navigation/catalogo.ts:935`), gatilhos (`CAPACIDADE_DO_GATILHO`, `labels.ts:136`), ferramentas
  (`deCapacidadeDesligada`, `lib/ai/runtime/tools.ts:841`) e cliente (`useCapacidadesLigadas`, `hooks/auth/AuthProvider.tsx:134`).
  O plano usa a mesma chave (`settings.hotelaria.ativa`, padrão `false`) e registra a capacidade — sem isso, cada consumidor
  precisaria de um gate próprio.
- **L4 — Reserva sem telefone nem e-mail.** O desenho manda "telefone → e-mail → cria"; `contatoDoLead`
  (`lib/leads/lead-ads/entrada.ts:177–182`) cria contato só com nome. Para hotel isso duplicaria um contato inalcançável a
  cada reserva. O plano não cria (flag `criarSemCanal`, lead-ads mantém `true`) e abre o aviso; a reserva fica sem contato e
  **sem evento** (o evento é sobre o contato). Confirmar.
- **L5 — Dado sujo do PMS.** E-mail/telefone inválidos quebrariam o INSERT em `contacts` (CHECKs de formato). O desenho
  não diz se recusa a reserva inteira; o plano descarta o campo com **aviso** na resposta e segue.
- **L6 — `request_satisfaction` × opção da empresa e texto da pergunta.** `pedirSatisfacaoAoEncerrar`
  (`lib/atendimento/satisfacao.ts:176`) sai cedo com `settings.satisfacao.ligado` falso, e a pergunta padrão é "como você
  avalia **este atendimento**" (`:65`), errada para uma estadia. O plano: a regra é o opt-in (não exige a opção ligada) e a
  ação aceita `pergunta` opcional. Confirmar as duas.
- **L7 — Conversa "mais recente" para pedir a nota.** O pedido é único por conversa aberta (índice parcial em
  `satisfacao_do_atendimento`, baseline ~78019) e a captura reencerra a conversa reaberta pela nota
  (`lib/channels/pos-entrada.ts:302`). Se o hóspede tiver conversas em dois números, "mais recente" pode não ser a do hotel;
  o plano não filtra pelo `channel_session_id` da propriedade porque a ação é genérica. Alternativa: config
  `channel_session_id` opcional na ação.
- **L8 — "Satisfação baixa" como aviso na Central.** A seção Sistema vivo do desenho lista o aviso; a decisão 1 move o laço
  para regras de automação (sem handler do módulo). O plano não cria aviso de nota baixa (a sexta regra cobre). Retenção de
  `hotelaria_recebimentos` ("retenção curta pelo cron existente") não tem prazo no desenho: o plano **não** implementa —
  precisa de número (sugestão 90 dias) e de knob em `lib/retencao/politica.ts` + `.env.example` + `lib/env.ts` (DoD 9).
- **L9 — Pontas do contrato.** Saldo negativo (crédito do hóspede) recusado; eventos de transição emitem só o status atual
  numa reserva nova (sem "confirmação" retroativa de quem já chega hospedado); `finalizada` tratada como terminal na regra
  sem `atualizado_em`. São escolhas do plano, não do desenho.
- **L10 — Atomicidade.** O desenho não diz como evitar evento perdido/duplicado quando a gravação cai no meio. O plano
  cria a RPC `fn_hotelaria_gravar_reserva` (upsert com CAS + `emit_event` na mesma transação) e grava o recibo por último;
  é uma função `security definer` a mais no módulo, coberta pela varredura de hardening.
