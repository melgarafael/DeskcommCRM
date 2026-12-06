# Correção do turno mudo: decisão explícita

A recuperação existente de um turno sem resposta continua limitada a uma chamada de modelo, com até seis etapas. Só a primeira etapa dessa recuperação exige uma ferramenta (`firstStepToolChoice: required`, via `prepareStep`). Chamadas normais, fechamento e etapas posteriores mantêm o comportamento anterior.

A recuperação acrescenta `finish_without_reply`. A ferramenta apenas declara uma decisão local, com motivo enumerado, e encerra o laço independentemente do modo de parada após envio. Não grava no CRM, não envia e não transfere a conversa. A chamada aparece na trilha de ferramentas, sem guardar os argumentos. Perguntas ou solicitações pendentes continuam precisando de resposta pelas ferramentas de envio e pela cadeia de validação existente.

Uma tentativa de envio, inclusive anterior à correção, impede usar essa declaração para encobrir um veto. O contador é conferido também depois da execução de ferramentas paralelas. Truncamento já observado continua sendo falha mesmo se o modelo declarar silêncio depois.

O SDK instalado recusa a ausência de ferramenta na primeira etapa com `AI_ToolChoiceViolationError`; esse erro segue a propagação já existente da chamada de correção. Se o modelo usa uma consulta e depois encerra sem resposta nem decisão válida, o turno usa o caminho terminal existente (`correction_no_decision_failed`); a prévia assistida recebe `correction_no_decision`. Não há nova rodada de recuperação e texto solto nunca é convertido diretamente em mensagem. Opt-out, LGPD, descarte por mensagem mais recente, passagem à equipe e limite de envio preservam suas isenções.

## Verificação

- `lib/agent-engine/edge/llm/run-model-call.test.ts`: opção recebida por geração e streaming somente na etapa zero; chamadas normais e fechamento sem a opção.
- `lib/agent-engine/agent/turno-mudo.test.ts`: SDK real com provedor dublê, parada explícita sem escritas, texto fora de ferramentas, veto anterior, tentativa paralela e motivo livre recusado.
- `tests/unit/turno-mudo-pede-correcao.test.ts`: gates de recuperação e instrução canônica.
- `tests/unit/correcao-do-turno-mudo-so-escala-com-falha.test.ts`: uma correção, teto compartilhado, trilha e encaminhamento da falha.
- `lib/agent-engine/agent/previa-desfecho-sem-candidato.test.ts`: ausência de decisão distinta de silêncio deliberado; precedência das falhas e impedimentos existentes.
- `tests/invariants/turno-mudo-pede-uma-correcao.test.ts`: handler completo contra banco efêmero; inclui sucesso, provider que ignora required, silêncio declarado, vetos, truncamento e avisos. Requer o gate de banco do repositório e não deve apontar para banco de cliente.

A mudança não altera configuração do agente, prompt comercial, modelo, memória, esquema nem a lógica do fechamento.


## Living System Checklist

1. **Entrada.** `runAgentTurn()` e `executarTurnoDoAgente()` em `lib/agent-engine/agent/inbound-turn.ts` recebem o contexto real do atendimento. A recuperação reaproveita histórico, resultado da primeira chamada e ferramentas; o rascunho assistido compartilha esse caminho.
2. **Saída.** `runModelCall()` recebe a correção com ferramenta obrigatória apenas no primeiro passo. A resposta passa por `send_message`/`send_template` e suas proteções existentes. `criarEncerramentoSemResposta()` em `agent/turno-mudo.ts` registra somente uma decisão local; não envia, escreve no CRM ou transfere.
3. **Registro.** `envolverFerramentasComTraco()` em `agent/traco-do-turno.ts` registra nome, estado, erro e duração; `runAgentTurn()` persiste `agent_turn_traces`. Permanecem `llm_calls` e o log com `silencio_declarado`/`sem_desfecho`. A falha terminal usa `insertInboxItem()` ou `openCase()` existentes.
4. **Tela.** A falha sem decisão aparece em `app/app/ai/inbox/_components/AgentInboxList.tsx` ou em `CaseList`/`CaseDetail`, conforme a configuração existente. O novo texto usa `lib/i18n/avisos-da-central.ts`. **Dívida preexistente:** o detalhe do traço real tem API em `/api/v1/ai/turn-traces`, mas sua UI está registrada na issue 3201; `RunDetailDrawer`/`RunTrace` não comprovam essa visibilidade para execuções reais.
5. **Porta.** `lib/navigation/catalogo.ts`, projetado por `registry.ts`, já expõe IA → Alertas (`/app/ai/inbox`) e Casos (`/app/ai/cases`). `lib/ai/inbox-destino.ts` resolve o aviso `other/conversation` para `/app/inbox/{id}`, respeitando organização e acesso. Não há rota nova.
6. **Próximo passo.** A recuperação é única, limitada por `Math.min(maxSteps, PASSOS_DA_CORRECAO)`, com teto de seis passos. Se ela retorna sem envio nem decisão válida, o bloco terminal existente abre caso humano ou cria aviso crítico. Violação de ferramenta obrigatória pelo modelo propaga o erro do SDK. Obsolescência, handoff, teto de envio e vetos irrevogáveis preservam suas isenções. Aviso/caso continua sendo persistência de melhor esforço; não se promete entrega quando o banco falha.
7. **Configuração.** Não há configuração nova: desfecho explícito é uma regra mecânica da recuperação. Modelo, instruções e ferramentas permanecem na versão do agente. `cases_enabled`, exposto na seção Casos humanos do `AgentForm.tsx`, decide o mecanismo humano; desligado, há aviso na Central.
8. **Continuidade IA ↔ humano.** O caso recebe `title`, `summary`, `blocker` e `buildCaseContextSnapshot()`; o aviso aponta para a conversa. `CaseReplyPanel.tsx` envia a decisão a `POST /api/v1/ai/cases/[id]/reply`; `resolved`/`need_lead_info` registram decisão e enfileiram `case_reply_turn` na mesma transação. Resolver um aviso não reenvia mensagem nem reproduz o turno.
9. **Retorno.** A ausência de entrega altera a próxima chamada, que recebe a correção e começa por ferramenta. A omissão posterior deixa de ser tratada como silêncio legítimo e entra no mecanismo de falha existente. A resposta humana ao caso volta como entrada estruturada. Não há treinamento automático nem edição de prompt em produção.
10. **Mapa.** O nó `turn` em `docs/architecture/agent-turn.workflow.json` foi anotado com a recuperação única, teto de seis passos e desfechos explícitos. Não há novo módulo topológico. `central-avisos.architecture.json` já descreve produtor → Central → destino → resolução; `retencao-de-historico.architecture.json` declara a dívida da UI do traço real.

`guardServiceTools()` em `lib/atendimento/fronteira-server.ts` continua validando a fronteira do atendimento antes da execução da ferramenta. Essa validação não transforma a decisão local em escrita nem cria caminho alternativo até o canal. Graphify não estava disponível; os consumidores foram confirmados por busca e leitura do código.
