/**
 * O vocabulário da timeline — fonte ÚNICA, escrita e leitura.
 *
 * Esta é a terceira vez, nesta entrega, que duas listas de strings que
 * precisavam concordar viviam em arquivos diferentes: o LGPD dizia
 * `customer_redact` e o banco exigia `redact`; os workers filtravam pelo
 * vocabulário errado; e aqui a tela conhecia 13 rótulos com ponto
 * (`lead.stage_changed`) enquanto o banco grava 5 com underscore
 * (`stage_changed`). Interseção: ZERO. Toda linha que já existiu caiu no
 * fallback e mostrou o nome cru do tipo.
 *
 * O gate é o compilador: `ACTIVITY_LABELS` é `Record<ActivityType, string>`
 * EXAUSTIVO. Tipo novo sem rótulo não compila — não existe caminho para
 * divergir em silêncio de novo.
 *
 * Deliberadamente SEM check constraint no banco: um clone com tipo legado que
 * não conhecemos quebraria no `update.sh` (doutrina de migrations). O banco
 * aceita; quem escreve daqui é que fica preso ao vocabulário.
 */
export type ActivityType =
  // Spec 17: o lead nasceu da primeira mensagem. Sem esta linha na timeline, o
  // card aparece no kanban sem que ninguém saiba de onde veio — e "apareceu
  // sozinho" é como se perde a confiança num automatismo.
  | "lead_created"
  | "stage_changed"
  /** Um humano desfez ou redirecionou o que a IA tinha movido (spec 17 passo 5). */
  | "agent_move_corrected"
  | "note"
  | "ai_turn"
  | "send_vetoed"
  | "handoff_triggered"
  | "handoff_resolved"
  | "next_action_approved"
  | "next_action_dismissed"
  | "lead_edited"
  | "lead_cooled"
  | "lead_reactivated"
  /**
   * O NEGÓCIO PERDIDO VOLTOU A ABERTO (#4076) — a mensagem do contato chegou
   * dentro da janela de `settings.reabrir_perdido_dias` e o MESMO card voltou
   * para a etapa de onde saiu, com descrição, campos e motivo intactos.
   *
   * Não é `lead_created`: nada nasceu, e um evento de criação por reabertura
   * inflaria a contagem de cards do funil — justamente o número que a issue
   * relata estar sujo. Também não é `lead_reactivated` (risco de silêncio,
   * "voltou a ter movimento"): aqui o negócio estava PERDIDO e mudou de
   * `status`, e quem lê a timeline precisa saber que foi a mensagem do cliente
   * — e não uma pessoa arrastando o card — que o trouxe de volta.
   */
  | "lead_reopened"
  | "reactivation_accepted"
  | "reactivation_dismissed"
  | "reactivation_expired"
  | "followup_scheduled"
  // DECISÃO 22 — a agenda na timeline do lead. `appointment_completed` e
  // `appointment_no_show` são o PAR que a DECISÃO 17 exige: sem os dois,
  // "aconteceu" e "faltou" não chegam à timeline, e o Radar não distingue lead
  // atendido de lead que sumiu. A lista-espelho vive em `lib/agenda/tipos.ts`
  // (`ATIVIDADES_DA_AGENDA`), e o compilador amarra as duas lá.
  | "appointment_scheduled"
  | "appointment_rescheduled"
  | "appointment_cancelled"
  | "appointment_completed"
  | "appointment_no_show"
  | "followup_cancelled"
  /**
   * As quatro formas de INTERVIR num follow-up em andamento, sem matá-lo.
   * Antes delas, a única saída era cancelar — e quem lesse a timeline via o
   * fluxo sumir sem saber se alguém desistiu ou se ele terminou.
   */
  | "followup_paused"
  | "followup_resumed"
  | "followup_snoozed"
  | "followup_step_skipped"
  /**
   * O RETORNO COMBINADO QUE NÃO VAI SAIR (#4696).
   *
   * O job `followup_turn` foi descartado porque o atendimento mudou antes do
   * disparo (`service_boundary_stale` em `assertCurrentServiceBoundary`). Não é
   * `followup_cancelled`: ninguém desistiu do fluxo, e o cancelamento é decisão
   * de um fluxo que continua vivo. Aqui o combinado morre por mudança de
   * atendimento, e quem abre a ficha precisa ler isso — senão a conversa
   * simplesmente para, e "por que ninguém falou com este cliente?" volta a ser a
   * pergunta sem resposta visível que `consent_declined` já documenta aqui.
   */
  | "followup_discarded"
  /**
   * A RESPOSTA QUE UMA PESSOA ESCREVEU NO CASO E NÃO SAIU (#5336).
   *
   * Mesmo veto da linha acima — a demanda mudou entre a escrita e o envio —,
   * mas o fato é outro: não era um combinado de follow-up, era o texto que
   * alguém digitou na tela e viu a tela aceitar. Reusar
   * `followup_discarded` faria a ficha dizer «retorno combinado», que descreve
   * o que não aconteceu, e quem escreveu não teria como reconhecer o próprio
   * caso na timeline.
   */
  | "resposta_descartada"
  | "demand_closed"
  /**
   * O NEGÓCIO FOI (OU DEIXOU DE SER) CLASSIFICADO COMO NÃO COMERCIAL (#4191).
   * A classificação não é desfecho — não muda status, etapa nem `closed_at` —,
   * então ela não cabe em `demand_closed`: quem lê a timeline precisa ver a
   * classificação E a reversão sem confundir nenhuma das duas com uma perda.
   */
  | "demand_classified"
  | "promise_unowned"
  /**
   * O respondente disse NÃO no formulário de captação (ex.: Respondi). A
   * recusa é sinal, não ausência de sinal — sem linha na timeline, "por que
   * ninguém mandou WhatsApp pra este lead" fica sem resposta visível, e é
   * justamente esse silêncio que a automação de 1º toque precisa respeitar.
   */
  | "consent_declined"
  /**
   * Classificação inicial (ver `lib/leads/classificacao-inicial.ts`) bateu um
   * dos 3 motivos exatos de desqualificação. Igual a `consent_declined`: o
   * "não" é sinal — sem esta linha, um lead que some do funil comercial de
   * primeiro toque parece esquecido, não desqualificado por regra.
   */
  | "lead_disqualified"
  /**
   * Classificação inicial pediu olho humano antes de classificar. São TRÊS
   * motivos possíveis — conflito de identidade (o nome do envio diverge do já
   * gravado no contato casado por telefone/e-mail), sinal de spam, ou
   * contradição entre o que a empresa diz investir hoje e o que diz ser
   * viável. Qual deles foi vai no `reason` da atividade; o rótulo não nomeia
   * um só, porque nomear um dos três seria descrever errado os outros dois.
   * Sem linha, ninguém sabe que o lead está parado esperando alguém decidir.
   */
  | "lead_needs_review"
  /**
   * A TROCA DE COMANDO ENTRE PESSOAS. A ida e a volta IA↔humano já estavam aqui
   * (`handoff_triggered`/`handoff_resolved`); assumir, transferir e liberar não
   * geravam linha nenhuma — grep nas três rotas devolvia zero. O efeito era uma
   * timeline em que o cliente saía do automático, alguém resolvia, e a conversa
   * reaparecia com outro dono sem nada explicando a passagem.
   *
   * Não vieram como tabela nova de propósito: a auditoria de atribuição
   * (`conversation_assignment_events`) existe, é append-only e serve ao
   * roteamento — mas uma SEGUNDA linha do tempo ao lado desta, no mesmo painel,
   * seria dois lugares contando a mesma história.
   */
  | "conversation_claimed"
  | "conversation_transferred"
  | "conversation_released"
  | "conversation_ai_paused"
  /**
   * A CONVERSA MUDOU DE DONO ENTRE A IA E UMA EXTENSÃO (#3076).
   *
   * `conversation_claimed`/`conversation_released` contam a troca entre PESSOAS; a
   * ida e a volta IA↔humano contam o handoff. A extensão que dirige o turno não era
   * nenhuma das duas: ela toma a conversa por conta própria, coleta o que precisa e
   * devolve — e sem estas duas linhas a timeline mostrava o cliente atendido por
   * ninguém, porque a bolha dela sai pelo host, não pela IA.
   *
   * São um PAR, e a razão é a mesma de `handoff_triggered`/`handoff_resolved`: a ida
   * sozinha é meia continuidade lida como continuidade. `assumed` abre a coleta;
   * `returned` fecha (concluiu, devolveu a mensagem fora do fluxo, ou a extensão
   * deixou de dirigir — desligada/removida/sem aceite).
   */
  | "extension_turn_assumed"
  | "extension_turn_returned"
  /**
   * Chamada de voz WhatsApp (WaCalls, spec 18) encerrada — gravada na timeline
   * junto com mensagens/notas. Emitida pela ponte de eventos do worker
   * (`lib/wacalls/events-bridge.ts`) ao receber `call-ended`, via
   * `emitAgentActivityForContact` (mesmo roteador contato→lead que o resto do
   * sistema usa, `sourceModule: 'voice_calls'`).
   */
  | "voice_call"
  /**
   * Chamada de voz que TOCOU e ninguém atendeu.
   *
   * Tipo próprio, e não um campo dentro de `voice_call`, porque quem decide o
   * que fazer com esta linha é um TRIGGER que só enxerga `new.type`:
   * `fn_update_last_activity_at` (migration 0079) carimba `last_activity_at`
   * pela lista positiva de tipos. Uma ligação atendida quebra o silêncio do
   * negócio; um telefone que tocou sem resposta é constatação de silêncio, e
   * carimbar ali esfriaria o Radar de Risco por um contato com quem ninguém
   * falou. Os dois desfechos precisam ser distinguíveis lá dentro.
   */
  | "voice_call_missed"
  /**
   * Ligação FEITA pelo CRM que ninguém atendeu. Não é "perdida": quem discou
   * sabe que ninguém pegou, e o rótulo da linha do tempo sai do TIPO — gravar
   * `voice_call_missed` aqui escrevia "Chamada de voz perdida" no negócio de
   * quem acabou de ligar. Fora da lista positiva de `fn_update_last_activity_at`
   * pelo mesmo motivo de `voice_call_missed`: ninguém falou com ninguém.
   */
  | "voice_call_unanswered"
  /**
   * O AVISO DE PAGAMENTO do cliente final (#3509). O provedor confirmou o
   * pagamento do link que foi colado nesta conversa.
   *
   * Tipo próprio, e não `note`: quem lê a timeline precisa distinguir "alguém
   * escreveu que pagou" de "o provedor confirmou que pagou" — a diferença é
   * exatamente a que faz o negócio andar sozinho. Nasce UMA vez por pagamento
   * (o compare-and-set de `lib/pagamentos/confirmar.ts` é quem garante).
   */
  | "payment_confirmed"
  /** A cobrança criada pelo CRM na conta da empresa (ADR-0009): criada, com dinheiro que não bate, cancelada. */
  | "charge_created"
  | "charge_to_check"
  | "charge_canceled"
  | "charge_refunded"
  /**
   * A TAREFA COMBINADA, na linha do tempo do negócio (migration 0210).
   *
   * "Ligar de volta na terça" só existe por causa de um negócio. Sem estas duas
   * linhas, quem abre o card vê a conversa parar e não sabe que há um retorno
   * marcado — e "por que ninguém falou com este cliente?" fica sem resposta
   * visível, que é o modo de morte que `consent_declined` já documenta aqui.
   *
   * São DUAS e não uma pelo mesmo motivo de `appointment_completed`/
   * `appointment_no_show`: "foi combinado" e "foi feito" são fatos diferentes, e
   * só o par permite distinguir o que ainda está pendurado do que já fechou.
   */
  | "task_created"
  | "task_completed"
  /**
   * A SEGUNDA ORIGEM QUE NÃO VIROU SEGUNDA TAREFA (#5357): a regra pediu uma
   * tarefa, o negócio já tinha uma pendente e a opção "anexar à pendente" estava
   * ligada — o título e a origem foram acrescentados à linha existente.
   *
   * É tipo próprio e não `task_created` porque "nasceu uma tarefa" e "esta
   * tarefa cresceu" são fatos diferentes para quem lê o card: no primeiro caso
   * há uma linha nova na tela de Tarefas, no segundo não.
   */
  | "task_attached"
  /**
   * O PLANO de tarefas (#1752) aplicado ao negócio — a sequência reutilizável
   * (`organizations.settings.task_plans`) que virou N tarefas de uma vez.
   *
   * A linha é DUAS coisas: o "foi aplicado" que quem abre o card lê, e a MARCA
   * de idempotência que `lib/tarefas/plano.ts` consulta antes de criar — sem
   * coluna `plan_id` em `crm_tasks` (migration), esta é a única identidade
   * exata de "este plano já rodou aqui" que o banco guarda.
   */
  | "task_plan_applied"
  /**
   * UM ITEM AVULSO entrou no checklist do card (#4717, item 6).
   *
   * Tipo próprio, e não `task_created`: quem lê a timeline precisa distinguir
   * "alguém combinou uma tarefa" de "alguém acrescentou uma etapa à cadência
   * deste card". A linha carrega `source_id` = id da tarefa, e é ela que
   * `lib/tarefas/checklist.ts` lê para incluir o item na lista.
   */
  | "task_checklist_item_added"
  /**
   * DOIS CADASTROS DA MESMA PESSOA VIRARAM UM. Emitido por
   * `fn_mesclar_contatos` (migration 0215) em cada negócio que o contato
   * vencedor passou a ter — inclusive nos que ELE não tinha e herdou do
   * perdedor, que é justamente onde a linha explica por que o negócio mudou de
   * dono sem ninguém o ter movido.
   *
   * ⚠️ O emissor é SQL, e é a única linha deste vocabulário que o compilador
   * não amarra ao escritor: a função grava o literal `'contacts_merged'`. Se
   * alguém renomear a constante daqui, renomeie no corpo da função também — a
   * coluna `crm_lead_activities.type` é de vocabulário ABERTO (sem CHECK, por
   * doutrina de migrations), então o banco aceitaria a divergência calado e a
   * timeline cairia no fallback.
   */
  | "contacts_merged"
  /**
   * O negócio nasceu da TROCA DE FUNIL (`POST /api/v1/leads/[id]/clone`).
   *
   * ⚠️ Não é `lead_created`: aquele diz "Entrou no funil" pela primeira
   * mensagem de um canal, e este negócio não entrou por canal nenhum — ele veio de outro funil, e é isso que
   * quem abre o card no destino precisa ler. O outro lado da troca é a
   * `demand_closed` da origem, com a razão "Levado para o funil X".
   */
  | "moved_from_pipeline"
  | "proposal_drafted"
  | "proposal_sent"
  | "proposal_accepted"
  | "proposal_declined"
  | "proposal_expired"
  | "proposal_value_changed"
  /**
   * N2 — o envio tentou agendar o follow-up automático e NÃO conseguiu por um
   * motivo que não é "já existe retorno" (esse tem atividade própria, a do
   * retorno que já serve). Sem esta linha, "a proposta foi enviada e nenhum
   * retorno veio" seria indistinguível de "o retorno está a caminho" — e é
   * justamente no silêncio que a demanda morre. O PORQUÊ vai no `reason`.
   */
  | "proposal_followup_skipped"
  /**
   * O CONTATO VIROU PESSOAL / DEIXOU DE SER PESSOAL (spec 21).
   *
   * Tipos próprios, e não `note`, porque quem decide o que some da vista é um
   * FILTRO que só enxerga `new.type`: sem tipo próprio, marcar não teria como
   * pendurar a prova na timeline do negócio — e sem negócio aberto não há linha
   * possível (`lead_id` é NOT NULL), só auditoria (D6).
   */
  | "contact_marked_personal"
  | "contact_unmarked_personal"
  /**
   * O TELEFONE ENTROU SOZINHO NA FICHA (#2593).
   *
   * A exceção da spec 17 §4b — o dado ouvido é proposto, não gravado — só vale
   * para o telefone de um cadastro SEM número, e só com a opção da organização
   * ligada (`organizations.settings.crm.telefone_de_ficha_vazia`). Sem esta
   * linha, o número apareceria no cadastro e o ÚNICO registro seria a auditoria
   * (`contact.field_auto_applied`), que não tem tela: quem opera lê a timeline,
   * e "isso entrou sozinho" é exatamente o que ele precisa saber para não
   * achar que alguém digitou.
   *
   * Emitida por `registrarTelefoneAplicadoNaTimeline` — junto e não dentro do
   * UPDATE do telefone, porque a linha é rastro: falhar nela não pode desfazer
   * a escrita que ela descreve.
   */
  | "contact_field_auto_applied"
  /**
   * O DOCUMENTO ENTROU NO CARD (#3316) — o anexo (PDF, imagem) registrado em
   * `crm_lead_attachments` pela rota de anexos do negócio.
   *
   * Sem esta linha, o documento apareceria no card e sumiria da linha do tempo:
   * quem abre o negócio dias depois não vê QUANDO o voucher chegou, nem que era
   * aquele arquivo que sustentava a proposta de campo lida por IA. É a memória
   * do porquê daquela fila de revisão.
   *
   * O payload NÃO leva o conteúdo nem o texto do documento: chave do campo,
   * nome do arquivo, tipo. A leitura da IA não entra no vocabulário porque a
   * própria fila é a memória dela, com trecho e decisão por proposta.
   */
  | "document_attached"
  /**
   * HOTELARIA (módulo opcional, migration 9636): a reserva que o sistema do
   * hotel mandou, na vida do card dela (`lib/hotelaria/ingestao.ts`). Só nasce
   * onde o módulo está instalado e ligado; o `reason` não leva nome, telefone
   * nem e-mail do hóspede.
   */
  | "hotelaria_reserva_recebida"
  | "hotelaria_status_mudou"
  | "hotelaria_datas_mudaram"
  | "cold_call_result";

export const ACTIVITY_LABELS: Record<ActivityType, string> = {
  cold_call_result: "Ligação de cold call",
  lead_created: "Entrou no funil",
  stage_changed: "Mudou de estágio",
  agent_move_corrected: "Correção do que o assistente tinha feito",
  note: "Anotação",
  ai_turn: "Atendimento da IA",
  send_vetoed: "Envio bloqueado",
  handoff_triggered: "Passou para humano",
  // A IDA existia e a VOLTA não: a linha do tempo mostrava o cliente saindo para
  // uma pessoa e nunca voltando, como se o atendimento tivesse parado ali. Meia
  // continuidade lida como continuidade — e é justamente na volta que quem lê
  // precisa saber que o combinado com a pessoa foi repassado ao agente.
  handoff_resolved: "Voltou para o atendimento automático",
  // A RECUSA é sinal, não ausência de sinal: "o humano viu e disse não" é o que
  // impede o agente de repropor o mesmo. Ignorar sem registro faz a IA insistir
  // no que já foi negado — por isso os dois lados geram atividade.
  next_action_approved: "Próxima ação aprovada",
  next_action_dismissed: "Próxima ação descartada",
  // Editar campo era INVISÍVEL na timeline: a IA deixava rastro e o humano não.
  // Não era "falta um emissor" — era meia continuidade vendida como
  // continuidade, e o dossiê teria mostrado só metade da vida do lead.
  lead_edited: "Dados do negócio alterados",
  // O NEGÓCIO ESFRIANDO É ACONTECIMENTO, não telemetria: é o sistema dizendo
  // "ninguém falou com esta pessoa dentro do prazo deste estágio". Sem linha na
  // timeline, o card mudaria de cor e o dossiê não teria explicação — e o
  // usuário concluiria que a timeline está incompleta, não que o negócio esfriou.
  lead_cooled: "Negócio esfriou",
  lead_reactivated: "Negócio voltou a andar",
  // #4076: "perdido", e não "encerrado" — o gatilho também reabre ganho, mas
  // ESTA linha só existe para o caminho da mensagem, que trata perda.
  lead_reopened: "Negócio perdido reaberto",
  // As três decisões sobre a proposta de reativação. VENCER é uma delas: a
  // ausência de decisão humana é informação sobre o negócio, e a proposta some
  // do card justamente para não simular atenção — a timeline é onde isso fica
  // dito, senão o botão sumiria sem explicação.
  reactivation_accepted: "Retomada de contato aprovada",
  reactivation_dismissed: "Retomada de contato descartada",
  reactivation_expired: "Sugestão de retomada venceu sem decisão",
  // O RETORNO É O ANTI-MORTE (invariante 4): marcar e desmarcar são os dois
  // acontecimentos que decidem se a demanda continua viva. Sem as duas linhas,
  // o negócio some do radar (ou volta a ele) e a timeline não sabe explicar por
  // quê — e é justamente o cancelamento que o agente precisa enxergar ao
  // retomar, para não repropor o que uma pessoa já desmarcou.
  followup_scheduled: "Retorno agendado",
  // ⚠️ "Agendamento", não "Consulta". O produto é MULTI-NICHO por design:
  // imobiliária faz visita, agência faz call, obra faz vistoria. "Consulta
  // marcada" seria o vocabulário de UM nicho imposto aos outros quatro, que é o
  // que o `VISION.md` proíbe. Quem quiser a palavra do próprio ramo tem o
  // `vocabulary` do pipeline para isso — o rótulo padrão fica neutro.
  appointment_scheduled: "Agendamento marcado",
  appointment_rescheduled: "Agendamento remarcado",
  appointment_cancelled: "Agendamento cancelado",
  appointment_completed: "Agendamento realizado",
  appointment_no_show: "Não compareceu",
  followup_cancelled: "Retorno cancelado",
  // PAUSAR NÃO É CANCELAR, e a diferença importa para quem pega o atendimento
  // depois: cancelado é decisão fechada, pausado é o fluxo parado esperando uma
  // pessoa. Sem as duas linhas, quem lê a timeline não sabe se o silêncio do
  // agente é desistência ou espera — e, no caso do adiamento, nem que existe
  // uma data combinada.
  followup_paused: "Follow-up pausado",
  followup_resumed: "Follow-up retomado",
  followup_snoozed: "Follow-up adiado",
  followup_step_skipped: "Passo do follow-up pulado",
  // Rótulo com OBJETO e o desfecho do lado do cliente: "Descartado" sozinho é
  // palavra de fila, e quem lê a linha do tempo precisa saber que uma mensagem
  // combinada não sai.
  followup_discarded: "Retorno combinado não será enviado",
  // Rótulo que nomeia a AÇÃO de quem lê: o texto que a pessoa escreveu não
  // chegou ao cliente. "Descartado" sozinho seria palavra de fila.
  resposta_descartada: "Resposta escrita não foi enviada",
  // PROMESSA SEM RESPONSÁVEL. Entra na timeline pelo mesmo critério do
  // `diffCheckpoint`: só o que muda o que alguém faria a seguir. Turno em que o
  // Operador AGIU não gera linha própria — as ferramentas dele já geram as delas
  // (`stage_changed`, `followup_scheduled`), e uma segunda linha dizendo "o
  // Operador trabalhou" é o ruído que o diff existe para matar.
  //
  // O rótulo não diz "não cumprida": o sistema não apura cumprimento, apura se
  // alguém assumiu.
  promise_unowned: "Promessa sem responsável",
  // ENCERRAR É O OUTRO LADO do invariante 4: uma demanda aberta precisa de
  // próximo passo OU de desfecho registrado. Fechar como ganho ou perdido era
  // invisível na timeline — só existia em audit e event_log, que ninguém lê na
  // tela — e o dossiê de um negócio fechado terminava sem dizer que fechou.
  demand_closed: "Demanda encerrada",
  demand_classified: "Negócio classificado (não comercial / comercial)",
  consent_declined: "Consentimento de contato recusado no formulário",
  lead_disqualified: "Desqualificado na triagem inicial",
  lead_needs_review: "Aguardando revisão humana",
  // Rótulos com OBJETO, nunca verbo nu: "Liberou" sozinho não diz o quê, e numa
  // clínica "liberar" é o que se faz com um exame. O resto do arquivo já segue
  // essa régua ("Retorno agendado", "Demanda encerrada").
  conversation_claimed: "Assumiu a conversa",
  conversation_transferred: "Transferiu a conversa",
  conversation_released: "Liberou a conversa",
  // "automático" e não "IA": a palavra do estado já é contrato em quatro
  // arquivos e o controle NEGATIVO de `handoff-por-orcamento.test.ts` usa
  // literalmente "Voltar para a IA" como a sabotagem que deve reprovar.
  conversation_ai_paused: "Pausou o automático",
  // O par da extensão (#3076). "Extensão" é o nome que o produto usa na tela de
  // gestão — quem lê a timeline precisa ligar a linha ao que instalou.
  extension_turn_assumed: "Extensão assumiu a conversa",
  extension_turn_returned: "Conversa voltou para o atendimento automático",
  voice_call: "Chamada de voz",
  voice_call_missed: "Chamada de voz perdida",
  voice_call_unanswered: "Chamada de voz sem resposta",
  payment_confirmed: "Pagamento confirmado pelo provedor",
  charge_created: "Cobrança criada",
  charge_to_check: "Pagamento a conferir",
  charge_canceled: "Cobrança cancelada",
  charge_refunded: "Pagamento devolvido",
  task_created: "Tarefa combinada",
  task_completed: "Tarefa concluída",
  task_attached: "Tarefa anexada à pendente",
  task_plan_applied: "Plano de tarefas aplicado",
  task_checklist_item_added: "Item acrescentado ao checklist do card",
  // Rótulo com OBJETO e sem jargão de banco: "Mesclado" sozinho é palavra de
  // engenheiro. O que aconteceu, para quem lê a timeline do negócio, é que dois
  // cadastros da mesma pessoa viraram um — e é por isso que este negócio pode
  // ter mudado de contato sem ninguém tê-lo movido.
  contacts_merged: "Contatos duplicados juntados",
  moved_from_pipeline: "Veio de outro funil",
  proposal_drafted: "Rascunho de proposta criado",
  proposal_sent: "Proposta enviada",
  proposal_accepted: "Proposta aceita",
  proposal_declined: "Proposta recusada",
  proposal_expired: "Proposta venceu sem decisão",
  proposal_value_changed: "Valor do negócio atualizado pela proposta",
  proposal_followup_skipped: "Follow-up automático não agendado",
  // Rótulos com o veredito, nunca o mecanismo: quem lê a timeline quer saber
  // que o contato saiu da operação (ou voltou), não o nome da coluna.
  contact_marked_personal: "Marcado como pessoal",
  contact_unmarked_personal: "Desmarcado como pessoal",
  // Rótulo que diz DUAS coisas de uma vez: que entrou sozinho (e não por
  // digitação de alguém) e de onde veio. Só assim quem lê a linha do tempo não
  // vai procurar quem foi que digitou o número.
  contact_field_auto_applied: "Telefone informado pelo cliente aplicado automaticamente",
  // Rótulo com objeto, como o resto ("Documento anexado", não "Anexou"): o que
  // quem lê a timeline do negócio precisa saber é que um documento entrou; qual
  // campo e qual arquivo saem do payload (`field_key`/`file_name`).
  document_attached: "Documento anexado ao negócio",
  hotelaria_reserva_recebida: "Reserva recebida do hotel",
  hotelaria_status_mudou: "Status da reserva mudou",
  hotelaria_datas_mudaram: "Datas da reserva mudaram",
};

/** Quando o tipo é legado/desconhecido, a linha ainda é honesta — sem jargão. */
export const ACTIVITY_LABEL_FALLBACK = "Atividade registrada";

/**
 * Rótulo para exibir. Aceita `string` porque o banco tem histórico anterior a
 * este vocabulário — o que não se pode é ESCREVER fora dele.
 *
 * O fallback NÃO devolve o identificador cru: era exatamente isso que punha
 * "stage_changed" no rosto do usuário, e reintroduzir aqui seria trazer de
 * volta, pelo lado da leitura, o defeito que este arquivo existe para matar.
 * Nenhum teste pegaria: "stage_changed" não é uuid, então a asserção que caça
 * uuid na tela continuaria verde.
 */
export function activityLabel(type: string): string {
  return ACTIVITY_LABELS[type as ActivityType] ?? ACTIVITY_LABEL_FALLBACK;
}

/** Como o marcador do ator é desenhado (BRIEFING §5: forma, nunca cor). */
export type ActivityActorShape = "filled" | "ring" | "dashed";

/**
 * TRÊS desenhos, os mesmos do card: preenchido = gente, anel = agente,
 * tracejado = nem um nem outro.
 *
 * A forma carrega a leitura GROSSA (foi gente / foi agente / não foi nenhum dos
 * dois); a distinção fina entre "Automação" e "Autor não registrado" já está no
 * TEXTO, que fica ao lado. Um quarto desenho obrigaria o usuário a decorar um
 * alfabeto no kanban e outro na timeline, para dizer o que a palavra já diz.
 */
export function actorShape(actorKind: string | null): ActivityActorShape {
  if (actorKind === "user" || actorKind === "contact") return "filled";
  if (actorKind === "ai") return "ring";
  return "dashed";
}

/**
 * QUEM agiu, com nome quando se sabe o nome.
 *
 * "Agente" e "Você/time" respondem o TIPO de ator; numa org com três agentes e
 * cinco atendentes, isso não responde a pergunta que o humano faz olhando a
 * timeline, que é "quem fez isso?". O genérico vira último recurso — e continua
 * existindo porque nome pode faltar (agente apagado, usuário sem full_name).
 */
export function actorName(
  actorKind: string | null,
  nomes: { agente?: string | null; usuario?: string | null } = {},
  t: (texto: string) => string = (texto) => texto,
): string {
  if (actorKind === "ai" && nomes.agente) return nomes.agente;
  if ((actorKind === "user" || actorKind === "contact") && nomes.usuario) return nomes.usuario;
  return t(actorLabel(actorKind));
}

/**
 * Quem agiu, em uma palavra — vai ao lado do rótulo na linha.
 *
 * SEMPRE devolve texto, porque `actorShape` sempre desenha: marcador sem
 * legenda é ruído que o leitor não consegue decifrar. As duas funções têm de
 * concordar, inclusive no caso desconhecido.
 */
export function actorLabel(actorKind: string | null): string {
  switch (actorKind) {
    case "user":
      return "Você/time";
    case "ai":
      return "Agente";
    case "contact":
      return "Cliente";
    case "rule":
      return "Automação";
    case "system":
      return "Sistema";
    default:
      return "Autor não registrado";
  }
}

/** Como os campos do lead se chamam para quem lê — nunca o nome da coluna. */
const NOME_DO_CAMPO: Record<string, string> = {
  title: "o título",
  description: "a descrição",
  value_cents: "o valor",
  recurring_value_cents: "o valor recorrente",
  recurring_period: "a periodicidade",
  recurring_months: "a duração",
  currency: "a moeda",
  owner_user_id: "o responsável",
  owner_agent_id: "o agente responsável",
  expected_close_date: "a data prevista de fechamento",
  tags: "as tags",
  custom_fields: "os campos personalizados",
  lost_reason: "o motivo da perda",
  contact_id: "o contato",
};

/**
 * "o título e o valor" — a lista de campos alterados, legível.
 *
 * ⚠️ NOMES, NUNCA VALORES. Esta função existe para dizer O QUE mudou sem dizer
 * PARA QUÊ. Acrescentar o conteúdo aqui vazaria PII para uma linha que aparece
 * na tela, em captura e em exportação — e a tentação é real, porque "mostrar o
 * valor" parece só deixar a timeline mais informativa. Quem precisa do valor
 * tem o `api_audit_log`, sob controle de acesso.
 *
 * Campo desconhecido cai no próprio nome em vez de sumir: uma coluna nova
 * apareceria na timeline como `expected_close_date`, feio mas honesto — some
 * seria pior, porque a frase diria menos do que aconteceu.
 */
export function listaLegivel(campos: string[]): string {
  const nomes = campos.map((c) => NOME_DO_CAMPO[c] ?? c);
  if (nomes.length === 0) return "nada";
  if (nomes.length === 1) return nomes[0]!;
  return `${nomes.slice(0, -1).join(", ")} e ${nomes[nomes.length - 1]!}`;
}
