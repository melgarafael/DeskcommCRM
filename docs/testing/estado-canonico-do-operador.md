# Estado canônico do Operador

## Conferência da oferta no catálogo

A candidata consulta produtos ativos da organização quando há um cartão com funil autorizado e a saída de texto contém valor em reais e link. A consulta seleciona os preços citados. A conferência exige preço e checkout rotulado na descrição do mesmo produto, vigentes na data da mensagem. Correspondências ambíguas são descartadas. O Operador recebe o identificador da mensagem e o trecho do preço. Um anúncio retirado ou citado como exemplo ainda exige interpretação pelo critério da etapa. Em uma indisponibilidade do catálogo, a conversa continua disponível como fonte.

## Problema e contrato resultante

O Operador podia receber a capacidade de mover o card pelo CRM sem passar pelo estado canônico do atendimento. Além disso, considerar `crm_update_lead` equivalente a `update_lead_state` retirava do Conversador a ferramenta de qualificação, embora editar o card não atualize `lead_state.qualification`.

A delegação agora distingue esses contratos:

| Configuração publicada | Conversador | Operador |
|---|---|---|
| Papel desligado | Mantém as capacidades nativas conforme a configuração existente | Não recebe novo job de operação |
| Papel ligado, somente `crm_update_lead` entre essas duas capacidades | Mantém `update_lead_state` | Mantém a edição do card pelo CRM; essa capacidade não equivale a atualizar a memória canônica |
| Papel ligado e `crm_move_lead_stage` delegada | Entrega `update_lead_state` ao Operador | Recebe a nativa `update_lead_state`; o caminho direto `crm_move_lead_stage` é retirado do seu toolset |

A nativa usa `applyLeadStateUpdateAndMirror`, compartilhado com o Conversador. O executor chama o validador e a máquina de estados de `applyLeadStateUpdate`. Uma transição inválida não grava qualificação parcial nem chama o espelho. O espelho só roda após uma transição real e válida; repetir o estágio atual não reposiciona um card movido por uma pessoa.

O briefing apresenta o estado canônico atual e os próximos estágios permitidos. Para propor um estágio, a nativa também exige que exista um `agent_stage_hint` correspondente nas etapas não arquivadas do card ativo, dentro dos pipelines autorizados. A existência desse mapeamento não substitui a validação da máquina de estados.

A restrição é **um avanço válido por chamada**, não um avanço por turno. Após sucesso, `formatOperatorStateSuccess` recalcula `valid_next_stages` a partir do estado gravado e filtra os mapeamentos autorizados. O mesmo retorno inclui `next_stage_criteria`, com `{ stage, name, criterion }` copiados literalmente das etapas correspondentes; descrição ausente continua `null`. Em terminais, ambas as listas ficam vazias. O formatter puro é compartilhado pelo executor e pelos runners de prévia.

Outra chamada sequencial só se justifica quando as mensagens já sustentam o critério seguinte. A lista e o critério literal não autorizam avanço automático nem repetição de etapas para reposicionar um card antigo. A interpretação comercial depende do modelo e deve ser validada com cenários do funil.

`crm_update_lead` continua disponível conforme a delegação publicada. Seus campos de card seguem o contrato anterior; esta correção não acrescenta a todas as escritas MCP uma validação factual.

## Corrigir a memória sem avançar

Um exemplo inteiramente fictício do corpo entregue ao executor canônico, depois da conferência da evidência:

```json
{
  "qualification": {
    "budget": "",
    "need": "Produto A"
  }
}
```

Não há campo `stage`. A string vazia remove o valor incorreto de `budget` na mesclagem; omitir esse campo preservaria o valor anterior. `null` não pertence ao contrato de `budget` e é recusado. A preferência de produto pode ser registrada em `need`, sem fabricar orçamento.

Na ferramenta do Operador, `null` em um dos quatro campos de qualificação conhecidos é convertido em string vazia. Para definir uma ação, `next_action` precisa corresponder a uma das citações verificadas. A interpretação do compromisso ainda depende do conteúdo.

A chamada do Operador ainda precisa incluir referências válidas em `evidence`; o exemplo acima mostra somente a atualização canônica, não uma chamada completa de ferramenta. Uma correção sem transição não cria linha em `lead_state_transitions` e não executa o espelho. A mesma regra vale ao reiterar explicitamente o estágio atual.

## Fonte ligada ao turno de origem

Quando a capacidade canônica está delegada, `loadOperatorEvidence` fornece ao Operador uma fonte limitada pelo turno que originou o job:

- Checkpoint exato por organização, contato, conversa e `origin_job_id`; não usa como substituto o último checkpoint genérico do contato.
- Conversa na mesma revisão de serviço e demanda atual do checkpoint. A revisão da demanda deve coincidir e a demanda não pode estar encerrada.
- Mensagens da mesma organização, contato e conversa, com `created_at` e `sent_at` anteriores ou iguais ao instante do checkpoint.
- Inbound na mesma revisão de serviço e demanda. A consulta restringe as saídas a `sent`, `delivered` e `read`. Isso comprova o registro de envio; leitura depende do status correspondente. **Limite herdado:** para outbound, a fronteira adicional é `sent_at >= service_started_at`; não se exige a mesma revisão/demanda em cada mensagem de saída.
- Etapas não arquivadas apenas do pipeline do card ativo, quando esse pipeline está autorizado na versão publicada. Sem card ou etapas utilizáveis, uma correção de memória ainda pode ser proposta; avanço sem mapeamento é recusado.
- Janela de mensagens limitada pela configuração, com teto de 50. O orçamento de tokens é aplicado ao JSON serializado; cortes são indicados por `truncated: true`, fora do texto citado.

A projeção preserva a autoria e a natureza da fonte:

| Entrada | Texto fornecido como evidência |
|---|---|
| Texto ou template | Corpo da mensagem, com origem `text` |
| Áudio com transcrição | ASR real em `text`, com origem `audio_transcript` |
| Mídia com legenda | Legenda real, com origem `caption` |
| Imagem ou outra mídia sem legenda utilizável | Texto vazio, origem `unavailable`; descrição gerada por IA é descartada |

Mensagens inbound são identificadas como fala do cliente; saídas mantêm a distinção de autoria IA/humano feita pelo contrato de mensagens. Uma descrição gerada de imagem não vira afirmação do cliente nem recibo de compra.

O mapa `LEITORES_DA_DESCRICAO` registra esse leitor como **somente áudio**. Não há componente novo em `haLeitorDaDescricao`: a função decide se a empresa precisa pagar a descrição de **fotos**, que esta projeção descarta. Uma foto sem legenda permanece `unavailable` mesmo com descrição pronta; legenda real usa `body`. Os testes de projeção prendem essa diferença, sem ativar visão para empresas que não têm outro leitor.

Checkpoint ou histórico ausentes tornam a fonte indisponível e impedem a escrita por essa nativa. Erros de leitura não acionam uma fonte alternativa silenciosa. O escopo dessa recusa é o caminho canônico protegido, não uma nova proibição de todas as capacidades legadas do Operador.

## Procedência não é prova semântica

A nativa exige de uma a oito referências `{ message_id, quote }`. Cada ID deve pertencer às mensagens fornecidas; a citação precisa existir no texto, após normalização de Unicode, caixa e espaços. Uma referência ausente, estranha, inventada ou a uma fonte indisponível é recusada. Atualizar `qualification` exige ao menos uma referência inbound. Campos extras continuam até o validador canônico estrito, que os rejeita em vez de apagá-los silenciosamente.

Essa conferência demonstra **procedência textual**, não que a conclusão decorre da citação. Uma mensagem expressando intenção de comprar não comprova pagamento. Uma referência verdadeira também pode ser interpretada de modo errado. A declaração do Conversador é uma interpretação auxiliar; não autoriza a escrita por si só.

O significado comercial de uma etapa continua dependendo do funil autorizado e da evidência interpretada pelo agente. Esta alteração não redefine globalmente `won` como “pagamento comprovado” nem instala um segundo modelo para validar semântica.

## Assumir e efeitos de escrita

O Operador conserva a verificação de handoff na entrada do job. A nativa acrescenta uma segunda verificação **depois da resposta do modelo e imediatamente antes de persistir**: `guardServiceEffect` verifica a fronteira do atendimento, e `isLeadInHandoff` relê a posse humana da conversa. Se uma pessoa usou **Assumir**, a operação retorna `handoff_humano` e não chama o executor de estado.

Essa barreira evita usar como autorização de escrita uma leitura de posse feita antes da chamada do modelo. Não muda a configuração de retomada automática por inatividade humana nem exige um novo teste manual de handoff do usuário.

No modo assistido, `operationMode` percorre builder → executor compartilhado → espelho → sincronização de etapa. A sincronização usa `marcaDoAssistido` no evento e `escritaComMarca` na escrita do card, incluindo `x-actor-operation-mode: assisted` para os triggers. Os consumidores existentes reconhecem essa marca: o teste de `acaoFicaParada` confirma a recusa de saídas de WhatsApp/e-mail para o evento assistido. Automático e chamadas legadas sem modo informado continuam sem essa marca.

A nova nativa mantém `stateExecutionResults` somente com `ok` e código de recusa, sem argumentos ou citações. Só execuções confirmadas entram na apuração de ação e responsabilidade por promessa. Se a atualização foi recusada e não houve outra ação registrada, o desfecho é `pulado/estado_recusado`, com os códigos; se a recusa veio de Assumir tardio, é `pulado/handoff_humano`, sem atribuir dono à promessa. Uma tentativa recusada seguida de sucesso conta somente a execução confirmada. A apuração do caminho MCP legado permanece fora desse recorte.

## Persistência e observabilidade

| Resultado | Efeito confirmado e limite |
|---|---|
| Transição canônica válida | Persiste `lead_state` e a transição; depois tenta o espelho de etapa no CRM |
| Correção de qualificação sem transição | Persiste a memória; não move o card e não cria histórico de transição |
| Espelho recusado ou falho | Mantém o estado canônico; `abreAvisoDoEspelhoRecusado` aplica a política existente de avisos conforme o motivo |
| Recusa de evidência, transição inválida ou handoff antes da escrita | Retorna motivo ao chamador; não há gravação canônica por essa chamada |
| Desfecho do Operador | `registrarDesfecho` tenta gravar `event_log` com `agent.operator_turn`, contagens, nomes de ferramentas e códigos pertinentes; recusas da nova nativa não contam como execução confirmada |
| Promessa sem responsável | Segue a atividade `promise_unowned` e o aviso `promise_unfulfilled` previstos no fluxo existente |

O caminho nativo não equivale a uma chamada MCP auditada. Este trabalho não demonstra persistência dedicada dos argumentos ou citações da nativa. Também não cria timeline própria para uma correção de `qualification` sem transição. Não foi identificado um painel que renderize diretamente `lead_state.qualification`; não se declara aqui uma nova superfície BANT.

O consumidor real do desfecho é `PainelDoOperador.tsx` → `useOperatorMetrics.ts` → `GET /api/v1/ai/operator-metrics` → `event_log`. As métricas de promessas tratam de responsabilidade assumida, não comprovam o cumprimento da promessa. As atividades das ferramentas de CRM e os avisos da Central mantêm seus consumidores existentes.
