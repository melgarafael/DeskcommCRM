"use client";

import { erroTecnicoConhecido, tipoDeErroConhecido } from "@/lib/automation/resultado-para-recibo";
import { runSoTemRespostaPrivadaIgnorada } from "@/lib/automation/reply-private-comment-motivos";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";

import type { Locale } from "date-fns";
import * as React from "react";
import { toast } from "sonner";
import { formatDistanceToNowStrict } from "date-fns";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Check,
  X,
  SkipForward,
  ArrowsClockwise,
  PaperPlaneTilt,
  ClockCountdown,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import {
  useAutomationRuns,
  useResendAutomationRun,
  type AutomationRuleRunRow,
  type AutomationRuleRunActionResult,
} from "@/hooks/webhooks/useAutomationRules";
import { ACTION_LABELS, type ActionType } from "./labels";
import { useT } from "@/hooks/i18n/useT";

function actionLabel(type: string, t: (texto: string) => string): string {
  return t(ACTION_LABELS[type as ActionType] ?? type);
}

function relativeCreatedAt(iso: string, locale: Locale): string {
  return formatDistanceToNowStrict(new Date(iso), { addSuffix: true, locale: locale });
}

/**
 * O run é um "ignorado" honesto? Só quando a ação é SÓ a resposta privada, tudo
 * pulou e cada motivo é um desfecho esperado. Um run misto (outra ação falhou,
 * ou uma resposta privada que falhou) continua com o selo do agregador.
 */
export function runFoiIgnorado(
  run: Pick<AutomationRuleRunRow, "actions_result">,
): boolean {
  return runSoTemRespostaPrivadaIgnorada(run.actions_result ?? []);
}

function statusBadgeVariant(
  status: AutomationRuleRunRow["status"],
): "success" | "error" | "warning" | "info" {
  if (status === "success") return "success";
  if (status === "failed") return "error";
  if (status === "adiado") return "info";
  return "warning";
}

function statusBadgeLabel(
  run: AutomationRuleRunRow,
  t: (texto: string) => string,
): string {
  const status = run.status;
  if (status === "success") return t("Sucesso");
  if (status === "failed") return t("Falhou");
  // "Aguardando envio", e não "Aguardando horário": desde que o agregador passou
  // a marcar `adiado` também quando a mensagem ficou na fila do canal (número
  // desconectado, transporte não configurado), o rótulo antigo afirmava uma
  // causa — o relógio — que muitas vezes não é a certa. A causa exata aparece
  // na linha da ação, logo abaixo, onde ela pode ser específica.
  //
  // #6168 — a espera que NÃO é de envio (o arquivamento que aguarda o turno da
  // IA terminar) não pode ser anunciada como "Aguardando envio": o selo passou
  // a olhar o motivo da espera. O genérico é SÓ do turno em curso: a fila do
  // canal (`aguardando_o_canal`, transporte não configurado) também chega aqui
  // como `adiado`, e essa é espera de envio de verdade.
  if (status === "adiado") {
    return run.actions_result[0]?.detail?.reason === "turno_em_curso" ? t("Aguardando") : t("Aguardando envio");
  }
  return t("Parcial");
}

/**
 * POR QUE a ação não aconteceu, em português.
 *
 * Os motivos técnicos vinham no `detail.reason` e NUNCA chegavam à tela: o ícone
 * de "pulou" aparecia sozinho, e quem montou a automação ficava sem saber se o
 * contato estava bloqueado, sem telefone, ou se a regra simplesmente não tinha
 * a quem escrever. `explicacao` é a frase que o backend já monta quando conhece
 * o caso (ver lib/automation/desfecho-do-envio.ts); este mapa cobre os motivos
 * que nascem no próprio executor.
 */
const MOTIVO_DA_PARADA: Record<string, string> = {
  internal_error: "Não foi possível concluir a ação. Confira o código técnico nos detalhes.",
  conta_de_email_indisponivel:
    "Não foi possível ler a conta de e-mail da empresa. Confira a conexão em Configurações › Marca e tente de novo.",
  no_contact: "Esse lead entrou sem contato vinculado, então não havia para quem escrever.",
  contact_blocked: "O contato pediu para não receber mensagens (opt-out).",
  cobranca_sem_conferencia: "Esta cobrança só é confirmada à mão, então o fluxo não começou: ele poderia insistir com quem já pagou.",
  no_phone: "O contato não tem telefone cadastrado.",
  /* #3813 — a escolha "não enviar" quando o contato tem horário marcado. O pulo
     é decisão de quem montou a regra/fluxo, não falha: a frase diz o motivo para
     quem lê a aba Atividade não confundir com erro. Emitido por
     lib/agenda/escolha-no-envio.ts (MOTIVO_DO_PULO). */
  compromisso_na_agenda:
    "O contato tem horário marcado na agenda — esta automação foi configurada para não enviar quando isso acontece.",
  missing_config: "Falta preencher alguma configuração desta ação — abra a automação e revise.",
  fora_da_janela_de_envio:
    "Está fora da janela de envio configurada para esse número. A mensagem sai sozinha quando ela reabrir.",
  // #7583: a janela de 24 h do canal oficial (lib/automation/recusa-fora-da-janela.ts).
  janela_fechada:
    "O cliente não escreveu nas últimas 24 horas. Fora desse prazo, o WhatsApp oficial só aceita modelo aprovado, e as redes sociais não aceitam mensagem da empresa. Nada foi enviado.",
  aguardando_o_canal: "A mensagem está na fila e sai assim que o canal aceitar.",
  sem_agente_publicado:
    "O agente escolhido não tem versão publicada. Publique-o em Agentes de IA para a automação poder usá-lo.",
  ia_indisponivel:
    "A IA não está configurada nesta instalação — cadastre uma chave em Provedores de IA.",
  texto_vazio: "A IA não devolveu texto. Revise o contexto que você escreveu para ela.",
  /*
   * Os motivos abaixo chegam à tela pelos mesmos dois canais que os de cima
   * (`detail.reason` e `action.error`) e NÃO tinham frase: quem opera a
   * automação lia o código cru. A lista não é mantida a olho —
   * `tests/unit/motivo-de-parada-tem-frase.test.ts` varre o que as ações emitem
   * e reprova motivo sem frase aqui, com arquivo e linha de quem o emitiu.
   */
  membro_indeterminado:
    "Não deu para saber quem atende este contato: a consulta ao sistema falhou na hora (rede ou banco), e não é erro de configuração. Tente de novo em alguns minutos.",
  user_not_in_org:
    "A pessoa escolhida como responsável não é atendente desta equipe. Escolha outra pessoa na automação.",
  invalid_owner:
    "A pessoa escolhida como responsável não pode atender — o papel dela é só de visualização. Escolha um atendente.",
  /* #2041 — o modo rodízio de `assign_owner`. Nascem em
     fn_automation_rodizio_atribuir e saem literais de lib/automation/actions/assign-owner.ts. */
  ninguem_disponivel:
    "Ninguém da fila do rodízio pode receber agora: todos estão pausados, saíram da equipe ou só visualizam. O lead ficou sem responsável.",
  fila_vazia: "A fila do rodízio desta automação está vazia. Abra a automação e escolha quem entra no rodízio.",
  sem_rodizio:
    "A automação foi alterada e não tem mais o rodízio que disparou esta ação. Nada foi atribuído.",
  /* #3881 — a ação `define_sector`. `setor_id_ausente` nasce no executor da
     ação; `sem_conversa` também (negócio sem contato ou contato sem conversa
     aberta). As recusas da régua chegam pelo `error` e a frase delas é a
     deste mapa — o detalhe não leva `explicacao`, que venceria a tradução. */
  sector_id_ausente:
    "A ação Definir o setor está sem setor escolhido. Abra a automação e escolha o setor da conversa.",
  sem_conversa:
    "Não há conversa aberta para classificar: o contato deste evento não tem conversa em andamento. Nada mudou.",
  /* #3881 — as recusas da régua do setor. Cada uma é uma pergunta diferente
     para quem opera: a conversa sumiu, acabou, a fila não existe, quem escolheu
     foi uma pessoa, ou o banco não deixou gravar. */
  conversa_nao_encontrada:
    "A conversa não existe mais nesta organização — nada foi alterado.",
  conversa_encerrada:
    "A conversa está encerrada: não aceita mais ser classificada em um setor.",
  setor_inexistente:
    "O setor escolhido na regra não existe nesta organização. Abra a automação e escolha um setor da lista.",
  setor_manual_preservado:
    "A conversa já foi classificada por uma pessoa e a regra não sobrescreve essa escolha. Nada mudou.",
  limpeza_nao_permitida:
    "A ação precisa de um setor de destino: só uma pessoa pode deixar a conversa sem setor.",
  setores_desligados: "Os setores de atendimento estão desligados nesta instalação. Nada mudou.",
  falha_ao_gravar:
    "Não foi possível gravar o setor da conversa. Tente de novo; se persistir, veja o log da automação.",
  lead_nao_encontrado: "O lead deste evento não foi encontrado nesta organização, então ninguém foi atribuído.",
  /* #4297 — a automação que move para a etapa de perda SEM motivo. A recusa é a
     mesma do arrasto (#917, `decideMotivoDaPerda`), devolvida pelo executor como
     CÓDIGO: sem esta frase o operador lia `lost_reason_required` — ou, antes do
     conserto, "erro interno" — e não sabia o que fazer. */
  lost_reason_required:
    "Esta automação move o card para uma etapa de perda sem dizer o motivo. Abra a automação e escolha o “Motivo da perda”.",
  /* #4297 — o outro lado da troca: a ação passou a devolver o CÓDIGO no lugar da
     frase (era a frase que virava `internal_error`), então quem traduz a recusa
     para o operador é este mapa. Sem esta linha o card parava e a Atividade
     mostrava só `required_fields_missing`. */
  required_fields_missing:
    "A etapa de destino exige campos que o card ainda não tem. Preencha-os no card e a automação move na próxima passada.",
  /* #3804 — o destino dinâmico não achou ninguém: nem o dono do negócio, nem a
     carteira do cliente, nem o fallback servem. Emitido como `error` literal por
     lib/automation/actions/assign-owner.ts. */
  sem_destino:
    "Ninguém pôde receber este negócio: o responsável e a carteira do cliente não existem ou estão fora da equipe, e o fallback também não pôde atender. O negócio ficou sem responsável.",
  /* #3514 — a passagem SDR → Closer. O negócio JÁ mudou de dono nestes dois
     casos; a frase diz o que ficou para trás, senão a ação "falhou" esconde uma
     troca que aconteceu. Emitidos como `error` literal por
     lib/automation/actions/assign-owner.ts. */
  carteira_nao_passou:
    "O negócio passou para a pessoa escolhida, mas a carteira do cliente não: ela e as conversas que iam junto continuam com o dono anterior. A ficha do contato mostra quem é o dono agora.",
  conversas_nao_passaram:
    "O negócio passou para a pessoa escolhida, mas as conversas abertas do cliente que estavam com outra pessoa não foram transferidas: nenhuma mudou de dono. Transfira pela conversa, se precisar.",
  missing_input:
    "A ação não recebeu o que precisava (o lead do evento ou a pessoa configurada). Abra a automação e revise.",
  no_tags: "Esta ação não tem nenhuma etiqueta escolhida. Abra a automação e escolha pelo menos uma.",
  nada_a_tirar: "Nenhuma das etiquetas pedidas estava lá, então não havia nada a tirar.",
  no_target: "O evento que disparou a regra não trouxe um lead nem um contato para etiquetar.",
  no_lead_or_contact: "O evento que disparou a regra não trouxe um lead para criar ou mover.",
  cross_pipeline_move_not_allowed: "Mover um lead para outro funil está desligado nesta organização.",
  /*
   * #2769 — o caso específico do ganho, com frase própria: a porta está aberta
   * (a ação é permitida em `lead.won`), então "mover para outro funil está
   * desligado" seria mentira. O diagnóstico é outro e o conserto é uma linha:
   * apontar a ação para o funil de pós-venda. Emitido por
   * lib/automation/actions/create-or-move-lead.ts como `error`, o mesmo canal
   * de `cross_pipeline_move_not_allowed` (canal cobrado pela guarda da #1090).
   */
  continuacao_exige_outro_funil:
    "A continuação de um negócio ganho só nasce em OUTRO funil. Aponte esta ação para o funil de pós-venda — nada foi movido.",
  lead_already_transferred_in_event:
    "Outra regra deste mesmo evento já levou o lead para outro funil. Vale a primeira regra; esta não transfere de novo.",
  flow_not_active:
    "O funil escolhido não está ativo, então a inscrição não foi feita. Ative o funil ou escolha outro na automação.",
  live_enrollment_exists: "O contato já está em um funil ativo — esta ação não inscreve duas vezes.",
  /* #2647 — o roteiro de ATENDIMENTO alcançado pela MESMA ação. Os dois motivos
     nascem em lib/automation/actions/start-message-flow.ts e chegam pelos
     mesmos dois canais (`detail.reason` e `action.error`). */
  banco_do_roteiro_indisponivel:
    "O roteiro de atendimento não começou: esta instalação não tem a conexão direta do banco configurada, e é por ela que o roteiro é conduzido. Configure-a e execute a regra de novo.",
  modulo_desligado:
    "O roteiro de atendimento não começou: o módulo Fluxos de atendimento está desligado nesta instalação.",
  roteiro_nao_iniciado:
    "O roteiro de atendimento não começou para este contato: o fluxo pode não estar publicado, o contato já pode ter um roteiro em andamento, ou já ter concluído este sem poder recomeçar.",
  same_flow: "O contato já está neste mesmo fluxo — a automação não o recomeça.",
  live_enrollment_paused:
    "O contato está em outro fluxo pausado por uma pessoa da equipe, e a automação não passa por cima dessa decisão.",
  consent_declined: "O contato não autorizou o recebimento de mensagens de marketing.",
  /* As duas recusas próprias da mensagem ESCRITA PELA IA
     (`checarGuardasDeContatoParaIA`, em lib/automation/guarda-do-contato.ts). A
     primeira chave é o valor de `RECUSA_DO_ATENDIMENTO_AUTOMATIZADO`. */
  titular_recusou_atendimento_automatizado:
    "Este contato recusou o atendimento por IA, então a mensagem escrita pela IA não foi enviada. A conversa continua com a equipe.",
  contato_sempre_humano:
    "Este contato está marcado como sempre atendimento humano, então a mensagem escrita pela IA não foi enviada.",
  fora_do_pre_go_live:
    "O número deste canal ainda não entrou no pré-go-live, então a mensagem escrita pela IA não sai por ele.",
  numero_de_teste: "Este número está marcado como número de teste do canal.",
  fora_da_lista_de_teste:
    "O canal está em modo de teste e este contato não está na lista de teste. Nada foi enviado.",
  elegibilidade_indeterminada:
    "Não deu para saber se este número pode receber a mensagem da IA: a consulta falhou na hora (rede ou banco), e não é erro de configuração. Tente de novo em alguns minutos.",
  /*
   * #3274 — o veto da camada "valores e negociação só com a equipe" (#2877) na
   * MENSAGEM ESCRITA PELA IA. Nasce literal em
   * lib/automation/actions/send-ai-message.ts como `detail.reason`, o mesmo
   * código que a cadeia `before_send` usa; a conversa passa para a equipe.
   */
  commercial_requires_human:
    "Esta empresa deixou valores e negociação só com a equipe, e a mensagem escrita pela IA falava disso: ela não foi enviada e a conversa passou para o atendimento humano.",
  // Spec 34 — a automação não passa a conversa à equipe quando o cliente não
  // perguntou nada: reescreve uma vez e, barrada de novo, só não envia. Código
  // próprio, para a frase não aparecer em execução antiga que passou à equipe.
  commercial_requires_human_duas_tentativas:
    "Esta empresa deixou valores e negociação só com a equipe, e a mensagem escrita pela IA falava disso nas duas tentativas: nada foi enviado, e a conversa continua com a IA.",
  // A mesma parada quando o orquestrador RECUSOU a passagem
  // (`passagem_para_a_equipe: false`): a frase acima afirmaria um handoff que
  // não houve.
  commercial_requires_human_sem_passagem:
    "Esta empresa deixou valores e negociação só com a equipe, e a mensagem escrita pela IA falava disso: ela não foi enviada. A conversa não foi passada para a equipe nesta execução — abra a conversa e confira quem vai responder ao cliente.",
  missing_url: "Esta ação de webhook não tem endereço configurado. Abra a automação e preencha.",
  segredo_ilegivel:
    "O segredo de assinatura deste webhook não pôde ser aberto, e nada foi enviado: o aviso não sai sem assinatura. Use Reenviar. Se falhar de novo, abra a automação, grave o segredo outra vez e reenvie.",
  unknown_action:
    "A regra usa um tipo de ação que esta instalação não tem (pode ter saído em uma atualização). Abra a automação e escolha outra ação.",
  /* #2974 — o motor verifica os dois limites na entrada. A resposta privada
     também os confere após preparar a credencial (#5932). */
  uma_vez_por_contato:
    "Esta automação está configurada para rodar no máximo uma vez por contato, e este contato já passou por ela. Nada foi enviado agora e nada será.",
  intervalo_por_contato:
    "Esta automação não repete para o mesmo contato dentro do intervalo configurado, e este contato passou por ela há menos tempo que isso. Nada foi enviado agora; ela volta a valer quando a janela terminar.",
  /* Doc 301 = B — a IA mexeu no modo assistido. Nasce em
     lib/automation/parada-no-assistido.ts; o aviso na Central tem o botão. */
  parada_no_assistido:
    "Quem disparou foi a IA no modo assistido, e no assistido nada fala com o cliente sem aprovação: esta ação ficou parada. O aviso na Central de avisos tem o botão para disparar.",
  // #1528 — o motor pula atribuir/mover nos gatilhos do trigger (laço).
  acao_fecharia_laco:
    "Neste gatilho esta ação não roda: atribuir responsável ou mover o lead dispararia a automação de novo, sem fim. Abra a automação e tire a ação.",
  /*
   * #1540 — a ação criar tarefa. Estes quatro não passam por literal nenhum
   * em lib/automation: nascem em lib/tarefas/criar-tarefa.ts como
   * `resultado.codigo` e chegam aqui pelo `reason` da ação (declaração em
   * ORIGENS, no teste da guarda). A guarda não os varre — o produtor só lê
   * propriedade chamada `reason`/`motivo`, e lá o nome é `codigo` —, então a
   * lista é escrita a mão aqui por quem conhece o caso: sem ela a tela
   * mostraria o código cru, que é o defeito da #1090.
   */
  sem_alvo:
    "A tarefa não foi criada: o evento que disparou a regra não trouxe um lead nem um contato para pendurar nela.",
  sem_dono:
    "A tarefa não foi criada: a pessoa escolhida como responsável não ficou resolvida para esta tarefa. Escolha outro responsável na automação.",
  /* #7581 — os dois jeitos de a regra apontar para um dono que não existe. Nascem
     em lib/automation/actions/create-task.ts como `detail.reason`. */
  tarefa_sem_negocio:
    "A tarefa não foi criada: a regra entrega ao dono do negócio, e este evento não trouxe nenhum negócio. Abra a automação e, em “Atribuir a”, escolha o dono da carteira do contato ou uma pessoa da equipe.",
  contato_sem_carteira:
    "A tarefa não foi criada: a regra entrega ao dono da carteira, e este contato não tem um. Defina o dono na ficha do contato ou escolha uma pessoa da equipe na automação.",
  titulo_vazio:
    "A tarefa não foi criada: o título ficou vazio depois de preencher os campos do texto. Escreva um título que não dependa só de dado que faltou.",
  falha:
    "A tarefa não foi criada: o banco recusou a gravação. Tente de novo em alguns minutos; se persistir, abra a tarefa na agenda para ver o detalhe.",
  /*
   * #1752 — o PLANO de tarefas. Mesmo caminho dos quatro acima: nasce em
   * `lib/tarefas/plano.ts` como `resultado.codigo` e chega pelo `reason` da
   * ação `apply_task_plan` (declaração em ORIGENS, no teste da guarda). Só
   * este é novo — os outros quatro já têm frase por virem do criar-tarefa.
   */
  plano_nao_encontrado:
    "O plano não foi aplicado: o plano escolhido nesta regra não existe mais na lista da organização. Abra a automação e escolha outro plano.",
  /* #3727 — a ação set_lead_date_field: os seis motivos nascem em
     lib/automation/actions/set-lead-date-field.ts como `detail.reason`. */
  sem_compromisso:
    "A data do atendimento não foi gravada: o evento que disparou a regra não trouxe um compromisso. Use esta ação no gatilho “Quando alguém comparecer ao compromisso”.",
  data_do_compromisso_ilegivel:
    "A data do atendimento não foi gravada: o horário do compromisso veio num formato que não deu para ler.",
  sem_contato:
    "A data do atendimento não foi gravada: o compromisso não está ligado a um contato, então não havia negócio onde gravar.",
  sem_negocio_aberto:
    "A data do atendimento não foi gravada: o contato não tem negócio aberto no funil escolhido. Esta ação não cria negócio.",
  campo_nao_e_data:
    "A data do atendimento não foi gravada: o campo escolhido não é mais um campo de data do negócio neste funil. Abra a automação e escolha o campo de novo.",
  sem_negocio:
    "A data do atendimento não foi gravada: o negócio não existe mais nesta organização.",
  /* #5619 — a ação archive_conversation: os dois motivos de pulo nascem em
     lib/automation/actions/archive-conversation.ts como `detail.reason`. */
  no_conversation:
    "A conversa não foi arquivada: o contato deste evento não tem conversa em andamento. Nada mudou.",
  already_archived:
    "A conversa já estava em Arquivadas. Nada mudou e nenhum rastro novo foi gravado.",
  /* #1970 — a ação ai_decide. Estes quatro nascem aqui em lib/automation/actions/ai-decide.ts
     e chegam ao run por `detail.reason`/`action.error` (mesmo casal de canais da guarda). */
  custo_de_token_nao_registrado:
    "A ação não rodou: a regra foi gravada sem declarar o gasto de IA (custo_de_token). Corrija a regra pela API; este passo ainda não tem tela.",
  config_invalida:
    "A ação não rodou: a instrução ou as opções estão incompletas. Abra a automação e revise o texto e as alternativas.",
  escolha_fora_do_conjunto:
    "A IA devolveu uma opção que não está na lista desta ação, então nada foi executado. Corrija a instrução da regra para deixar as opções mais claras.",
  acao_alvo_desconhecida:
    "A opção escolhida aponta para uma ação que esta instalação não tem (pode ter saído em uma atualização). Abra a automação e escolha outra ação.",
  /* #2367 — o interruptor POR EMPRESA: o quinto motivo que nasce no mesmo arquivo,
     e o único que a tela pode consertar por aqui (o caminho está na própria frase). */
  ai_decide_desligado_na_empresa:
    "A ação não rodou: o interruptor desta empresa desligou todos os passos a IA decide, então o modelo não foi consultado e nada foi executado. Ligue o interruptor em Configurações, na tela Automações.",
  /* #2367 — o mesmo interruptor, mas ILEGÍVEL: erro de leitura não vira "ligado"
     (o operador pode ter desligado) nem "desligado" (a tela mentiria sobre quem). */
  ai_decide_interruptor_ilegivel:
    "A ação não rodou: não deu para ler agora o interruptor da IA desta empresa, então o modelo não foi consultado e nada foi executado. As próximas execuções tentam de novo.",
  /* vêm do decider (lib/automation/decider.ts) pelo mesmo `decisao.motivo`. */
  resposta_vazia: "A IA não devolveu nenhuma escolha entre as opções desta ação. Tente de novo ou corrija a instrução.",
  sem_json: "A IA respondeu fora do formato esperado e nada foi executado. Tente de novo em alguns minutos.",
  escolha_ausente: "A IA respondeu sem dizer qual opção escolher, então nada foi executado. Tente de novo ou corrija a instrução.",
  /*
   * Os motivos da ação 'Mensagem para a equipe' (notify_team, #2642): depois do
   * recorte do PR #2834 o aviso sai SÓ pelo WhatsApp do número cadastrado em
   * Avisos, então os motivos de e-mail que existiam aqui saíram com o caminho —
   * o e-mail para uma pessoa da equipe é o `send_email`, cujas frases estão no
   * bloco abaixo.
   */
  sem_numero_de_aviso_cadastrado: "O aviso à equipe não tem número cadastrado. Cadastre-o em Configurações › Avisos.",
  sem_negocio_no_evento: "O evento não trouxe um negócio, então não havia o que resumir para a equipe.",
  sem_resumo_para_enviar: "O negócio não tinha nada para resumir, então a equipe não foi avisada.",
  canal_da_equipe_nao_encontrado: "O número cadastrado para avisar a equipe não está mais entre as conexões desta organização.",
  canal_sem_chave: "A conexão do número da equipe está sem credencial. Reconecte o número em Conexões.",
  telefone_da_equipe_invalido: "O telefone cadastrado para avisar a equipe não é válido para este canal. Corrija-o em Configurações › Avisos.",
  whatsapp_falhou: "O canal do número da equipe recusou a mensagem agora. A automação tenta de novo no próximo disparo.",
  whatsapp_enviado: "A equipe foi avisada pelo WhatsApp.",
  canal_nao_suportado: "A regra guarda um canal que esta ação não envia. Abra a automação e salve de novo com o WhatsApp da equipe.",
  /* #2726 — a ação `send_email`. Os códigos nascem em
     lib/automation/actions/send-email.ts e chegam aos DOIS canais da tela:
     `detail.reason` nas recusas (pelo `para.motivo`, origem declarada em
     ORIGENS no teste da guarda — `no_contact`, `contact_blocked` e
     `consent_declined` já moravam aqui, `no_email` e `dono_sem_email` são
     novos) e `action.error` nos cinco códigos do provedor (pelo
     `codigoDaFalha`, literal no resultado). Sem frase aqui quem operava a
     automação lia o código cru.
     #2642 — o destinatário "membro da equipe" acrescenta os três motivos do
     vínculo conferido no envio (`sem_membro`, `membro_fora_da_equipe`,
     `membro_sem_email`) e `membro_indeterminado` quando a consulta não volta. */
  no_email: "O contato não tem e-mail cadastrado, então não havia endereço para onde enviar.",
  dono_sem_email:
    "O negócio não tem responsável com e-mail cadastrado, então não havia endereço para onde enviar. Escolha outro destinatário na automação.",
  dono_fora_da_equipe:
    "O responsável do negócio não faz mais parte da equipe, então o e-mail não foi enviado. Troque o responsável do negócio ou escolha outro destinatário na automação.",
  sem_membro: "A regra não tem a pessoa da equipe escolhida. Abra a automação e escolha quem deve receber.",
  membro_fora_da_equipe:
    "A pessoa escolhida não faz mais parte da equipe, então o e-mail não foi enviado. Escolha outra pessoa na automação.",
  membro_sem_email: "A pessoa escolhida não tem e-mail cadastrado no acesso dela.",
  email_nao_configurado:
    "Nenhum e-mail está configurado nesta instalação: ligue o servidor em Admin › E-mail ou conecte o serviço externo de envio.",
  email_recusado:
    "O servidor de e-mail recusou a mensagem. O detalhe técnico abaixo traz o motivo que o provedor devolveu.",
  email_limite_atingido:
    "O provedor de e-mail limitou os envios por causa do volume. Tente de novo mais tarde.",
  destinatario_recusado:
    "O servidor de e-mail recusou o destinatário. Confira o endereço do destinatário desta automação.",
  remetente_recusado:
    "O servidor recusou o endereço de quem envia. Confira o remetente em Admin › E-mail.",
  dominio_nao_verificado:
    "O domínio do remetente não está verificado na Resend. Verifique o domínio na conta Resend e tente de novo.",
  /* A ação `request_satisfaction` (pedir nota de 1 a 5). Os motivos do
     contato e da janela reusam os de cima (`contact_blocked`, `no_contact`,
     `fora_da_janela_de_envio`); estes são os do pedido. */
  contato_sem_conversa:
    "O cliente não tem conversa com a empresa (no número escolhido, quando houver um), então a nota não foi pedida. A ação não abre conversa nova.",
  ja_pedida:
    "Já havia um pedido de nota esperando resposta nesta conversa, então a pergunta não foi repetida.",
  contato_pessoal:
    "O contato está marcado como pessoal: ele não recebe mensagens da empresa.",
  org_parada:
    "A organização está suspensa ou arquivada, então nenhuma mensagem sai.",
  pergunta_nao_enviada:
    "A pergunta da nota não pôde ser enviada (canal fora do ar ou envio recusado). O pedido foi fechado sem nota.",
  /* #5932 — a resposta privada ao comentário do Instagram. Os motivos nascem
     em lib/automation/actions/reply-private-comment.ts (evento, linha,
     janela, texto) e em lib/channels/social/resposta-privada.ts (sessão,
     credencial, subcódigos da Meta, 429 e 502). */
  evento_sem_comentario:
    "A automação não rodou: o evento que disparou a regra não é um comentário do Instagram, ou veio sem o id do comentário.",
  regra_nao_encontrada:
    "A regra desta automação não existe mais nesta empresa. Nada foi enviado.",
  regra_parada:
    "A regra foi desativada depois que o comentário chegou. Nada foi enviado; reative a regra para voltar a responder.",
  regra_sem_acao:
    "A ação de resposta privada foi removida desta regra. Nada foi enviado.",
  followup_indisponivel:
    "Não foi possível verificar o follow-up do contato. Esta ação não enviou a resposta.",
  agenda_do_contato_indisponivel:
    "Não foi possível consultar a agenda do contato. Esta ação não enviou a resposta.",
  historico_da_regra_indisponivel:
    "Não foi possível verificar o histórico desta regra para o contato. Esta ação não enviou a resposta.",
  regra_nao_aplicavel:
    "O comentário deixou de atender ao gatilho ou às condições atuais da regra. Esta ação não enviou a resposta.",
  data_do_comentario_invalida:
    "Não foi possível confirmar a data do comentário. Esta ação não enviou a resposta.",
  regra_indisponivel:
    "Não foi possível reler a regra agora. Nada foi enviado.",
  comentario_nao_encontrado:
    "O comentário não foi encontrado nesta empresa. Nada foi enviado; confira se ele ainda existe no Instagram.",
  comentario_divergente:
    "O comentário do evento não confere com o que está gravado (conversa, post ou contato). Nada foi enviado.",
  comentario_autor_removido:
    "O autor do comentário foi apagado pela anonimização depois que o comentário entrou na fila. Nada foi enviado.",
  contato_anonimizado:
    "O contato foi anonimizado depois que o comentário entrou na fila. Nada foi enviado.",
  contato_indisponivel:
    "Não foi possível ler a ficha atual do contato. Nada foi enviado.",
  org_indisponivel:
    "Não foi possível verificar se a organização ainda pode operar. Nada foi enviado.",
  canal_nao_encontrado:
    "A conta do Instagram que recebeu o comentário não está mais conectada nesta empresa. Nada foi enviado.",
  conta_arquivada:
    "A conta do Instagram que recebeu o comentário está arquivada. Desarquive ou reconecte a conta para responder.",
  canal_desativado:
    "O canal desta conta está desativado. Nada foi enviado; reative o canal para a automação voltar a responder.",
  canal_inativo:
    "A conta do Instagram não está conectada agora. Reconecte em Conexões para a automação voltar a responder.",
  conta_social_sem_chave:
    "A conta do Instagram está sem credencial válida. Reconecte em Conexões.",
  canal_indisponivel:
    "Não foi possível ler a conta do Instagram agora (rede ou banco). Nada foi enviado. Confira a conexão e a conversa antes de responder.",
  janela_de_7_dias_expirada:
    "O prazo de 7 dias para responder a este comentário terminou. Esta ação não enviou a resposta.",
  comentario_ja_respondido:
    "Este comentário já recebeu a resposta privada. O Instagram só permite uma por comentário; nada foi enviado de novo.",
  oportunidade_de_resposta_esgotada:
    "A resposta privada deste comentário já foi usada (por esta tentativa ou por uma anterior). O Instagram não permite outra, e não dá para confirmar se a anterior chegou. Confira a conversa no Instagram.",
  limite_do_provedor:
    "O Instagram limitou os envios desta conta. Esta tentativa não enviou a resposta.",
  resultado_incerto:
    "Não houve confirmação do envio. Confira a conversa no Instagram antes de tentar de novo.",
  falha_do_provedor:
    "O provedor recusou a resposta privada. Confira a conexão da conta e tente de novo.",
  comentador_nao_encontrado:
    "O Instagram não encontrou mais quem comentou. Nada foi enviado.",
  comentario_nao_elegivel:
    "O Instagram não permite resposta privada para este comentário (por exemplo, o autor restringiu mensagens). Nada foi enviado.",
  comentario_recusado:
    "O autor do comentário recusou receber mensagem privada. Nada foi enviado.",
  texto_da_resposta_vazio:
    "A mensagem ficou vazia depois de preencher as variáveis. Nada foi enviado; escreva um texto que não dependa só de um dado que pode faltar.",
};

/** Os moldes de `explicacaoDoDestino` (lib/automation/actions/assign-owner.ts), por destino. */
const MOLDE_DO_DESTINO: Record<string, string> = {
  responsavel_do_negocio: "Ficou com {nome}, o responsável do negócio.",
  dono_da_carteira: "Ficou com {nome}, o dono da carteira do cliente.",
  fallback_fixo: "Nenhum destino do negócio serviu: ficou com {nome}, a pessoa fixa do fallback.",
};

function explicacaoDe(
  action: AutomationRuleRunActionResult,
  t: (texto: string) => string,
): string | null {
  const detail = action.detail ?? {};
  // A vez do rodízio (#2041) leva nome e posição: a frase pronta em
  // `explicacao` muda a cada lead e nunca casaria com o dicionário. Traduz o
  // molde e só depois cola os valores.
  if (typeof detail.nome === "string" && typeof detail.posicao === "number") {
    return t("Vez de {nome}, posição {posicao} da fila do rodízio.")
      .replace("{nome}", detail.nome)
      .replace("{posicao}", String(detail.posicao));
  }
  // O destino dinâmico (#3804) tem o mesmo problema do rodízio: a frase pronta
  // leva o nome de quem recebeu. O molde vem de QUAL destino decidiu.
  const destino = typeof detail.destino === "string" ? detail.destino : null;
  if (destino && MOLDE_DO_DESTINO[destino] && typeof detail.nome === "string") {
    return t(MOLDE_DO_DESTINO[destino]).replace("{nome}", detail.nome);
  }
  if (typeof detail.explicacao === "string") return t(detail.explicacao);
  // O motivo chega por DOIS canais: `detail.reason` (quem monta o detalhe) e
  // `action.error` (quem devolve só o código — `user_not_in_org` e
  // `invalid_owner` são assim). Consultar só o primeiro deixava esses dois como
  // código cru na tela, mesmo com frase no mapa (issue #1090).
  const doDetalhe = typeof detail.reason === "string" ? detail.reason : null;
  const doErro = typeof action.error === "string" ? action.error : null;
  const motivo = doDetalhe ?? doErro;
  if (motivo === "limite_do_provedor") {
    const segundos = detail.retry_after_seconds;
    const espera =
      detail.upstream_status === 429 &&
      typeof segundos === "number" &&
      Number.isSafeInteger(segundos) &&
      segundos >= 0
        ? t("Aguarde {segundos} segundos antes de tentar de novo.").replace(
            "{segundos}",
            String(segundos),
          )
        : null;
    return [
      t(MOTIVO_DA_PARADA.limite_do_provedor!),
      espera,
      t(
        "Esta chamada não tenta de novo, mas outras ações, regras ou execuções retomadas podem fazer outro pedido.",
      ),
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (motivo && MOTIVO_DA_PARADA[motivo]) return t(MOTIVO_DA_PARADA[motivo]);
  // Exceção estruturada: o código continua no detalhe para suporte; a leitura
  // principal não pode virar ECONNRESET no lugar de uma frase para quem opera.
  if (tipoDeErroConhecido(detail.error_type) && erroTecnicoConhecido(detail.error_code)) {
    return t(MOTIVO_DA_PARADA.internal_error ?? "Essa ação não funcionou.");
  }
  return motivo;
}

/**
 * O detalhe técnico continua ajudando o suporte (#1090), com código e classe.
 * Mensagem livre de provedor pode citar e-mail/telefone (#3267); os novos
 * recibos passam pelo serializador antes de gravar, preservando motivos e IDs.
 * As duas grafias legadas (`erro`/`error`) continuam legíveis até o saneamento
 * do histórico. O texto principal em português permanece antes do detalhe.
 */
function detalheTecnicoDe(action: AutomationRuleRunActionResult): string | null {
  const detail = action.detail ?? {};
  if (erroTecnicoConhecido(detail.error_code)) {
    const classe = tipoDeErroConhecido(detail.error_type) ? detail.error_type : null;
    return [classe, detail.error_code].filter(Boolean).join(" · ");
  }
  for (const chave of ["erro", "error"]) {
    const valor = detail[chave];
    if (typeof valor === "string" && valor.trim()) return valor.trim();
  }
  return null;
}

/** Spec 34 — o que a trava barrou, na execução que escreveu duas vezes e não enviou. */
function textosBarradosDe(action: AutomationRuleRunActionResult): { textos: string[]; trecho: string | null } | null {
  const detail = action.detail ?? {};
  const textos = Array.isArray(detail.textos_barrados)
    ? detail.textos_barrados.filter((x): x is string => typeof x === "string" && x.trim() !== "")
    : [];
  if (textos.length === 0) return null;
  return { textos, trecho: typeof detail.trecho === "string" && detail.trecho ? detail.trecho : null };
}

function horarioDeRetorno(action: AutomationRuleRunActionResult, idioma: string): string | null {
  const retryAt = action.detail?.retry_at;
  if (typeof retryAt !== "string") return null;
  const quando = new Date(retryAt);
  if (Number.isNaN(quando.getTime())) return null;
  return quando.toLocaleString(idioma, { dateStyle: "short", timeStyle: "short" });
}

function ActionLine({ action, run }: { action: AutomationRuleRunActionResult; run: AutomationRuleRunRow }) {
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();
  const resend = useResendAutomationRun();

  const icon =
    action.status === "success" ? (
      <Check className="h-4 w-4 shrink-0 text-success" />
    ) : action.status === "failed" ? (
      <X className="h-4 w-4 shrink-0 text-error" />
    ) : action.status === "postponed" ? (
      <ClockCountdown className="h-4 w-4 shrink-0 text-muted-foreground" />
    ) : (
      <SkipForward className="h-4 w-4 shrink-0 text-muted-foreground" />
    );

  // A explicação vale TAMBÉM em `failed` — era aqui que os motivos da ação de
  // IA (`sem_agente_publicado`, `ia_indisponivel`, `texto_vazio`) morriam: eles
  // chegam em `action.error` como CÓDIGO, o ramo de falha imprime `error` cru, e
  // o mapa de frases logo acima nunca era consultado. Escrever as frases e não
  // ligá-las é o mesmo que não tê-las.
  const explicacao = explicacaoDe(action, t);
  const detalheTecnico = detalheTecnicoDe(action);
  const retorno = horarioDeRetorno(action, tagDoIdioma);
  const barrados = textosBarradosDe(action);

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 text-sm">
        {icon}
        <span>{actionLabel(action.type, t)}</span>
      </div>
      {action.status === "failed" ? (
        // `action.error` é texto de fora (resposta do webhook externo) — sem
        // tamanho garantido. `flex-wrap` + `break-words` impedem que um erro
        // comprido empurre o botão "Reenviar" pra fora da tela.
        <div className="ml-6 flex flex-wrap items-center justify-between gap-2 rounded-sm bg-muted px-2 py-1.5">
          <div className="min-w-0 space-y-0.5">
            <p className="break-words text-xs text-muted-foreground">
              {/* A frase ANTES do código cru. `action.error` já é texto de gente
                  nas falhas de envio (desfechoDoEnvio traduz), mas nas falhas da
                  IA ele é o código (`sem_agente_publicado`) — e é para esses que
                  `explicacao` existe. O `??` mantém o erro do webhook externo,
                  que não tem tradução possível e é a única pista real. */}
              {explicacao ?? action.error ?? t("Essa ação não funcionou.")}
            </p>
            {detalheTecnico ? (
              // Subordinado à frase, e não no lugar dela: ver a decisão escrita
              // em `detalheTecnicoDe`.
              <p className="break-words text-[11px] text-muted-foreground">
                {t("Detalhe técnico:")} {detalheTecnico}
              </p>
            ) : null}
          </div>
          {action.type === "call_webhook" || action.detail?.acao_alvo === "call_webhook" ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="shrink-0"
              disabled={resend.isPending}
              onClick={() =>
                resend.mutate(run.id, {
                  onSuccess: () => toast.success(t("Reenviado.")),
                })
              }
            >
              <PaperPlaneTilt /> {t("Reenviar")}
            </Button>
          ) : null}
        </div>
      ) : explicacao ? (
        // Pular e adiar também precisam de razão visível: o ícone sozinho fazia
        // "não fiz nada" parecer "fiz e deu certo, só sem alarde".
        <div className="ml-6 rounded-sm bg-muted px-2 py-1.5">
          <p className="break-words text-xs text-muted-foreground">
            {explicacao}
            {retorno ? ` ${t("Nova tentativa em")} ${retorno}.` : null}
          </p>
          {barrados ? (
            <div className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
              {barrados.textos.map((texto, i) => (
                <p key={i} className="break-words">
                  {t("Texto barrado:")} {texto}
                </p>
              ))}
              {barrados.trecho ? (
                <p className="break-words">
                  {t("Trecho que acionou a trava:")} {barrados.trecho}
                </p>
              ) : null}
            </div>
          ) : null}
          {detalheTecnico ? (
            <p className="break-words text-[11px] text-muted-foreground">
              {t("Detalhe técnico:")} {detalheTecnico}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ActivityTab() {
  const localeDaData = useLocaleDeData();
  const t = useT();
  const { data, isLoading, refetch, isRefetching } = useAutomationRuns();
  const runs = data?.data ?? [];

  return (
    <div className="space-y-4 pt-4">
      <div className="flex sm:justify-end">
        <Button
          type="button"
          variant="secondary"
          onClick={() => refetch()}
          disabled={isRefetching}
          className="w-full sm:w-auto"
        >
          <ArrowsClockwise className={cn(isRefetching && "animate-spin")} /> {t("Atualizar")}
        </Button>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : runs.length === 0 ? (
        <div className="flex justify-center pt-10">
          <Card className="max-w-md">
            <CardContent className="pt-6 text-center text-sm text-muted-foreground">
              {t(
                "Nenhuma automação rodou ainda. Assim que uma regra ligada disparar, o histórico aparece aqui.",
              )}
            </CardContent>
          </Card>
        </div>
      ) : (
        <div className="space-y-3">
          {runs.map((run) => {
            const ignorado = runFoiIgnorado(run);
            return (
              <Card key={run.id}>
                <CardHeader className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="truncate text-sm">
                      {run.automation_rules?.name ?? t("Automação removida")}
                    </CardTitle>
                    <Badge variant={ignorado ? "info" : statusBadgeVariant(run.status)}>
                      {ignorado ? t("Ignorado") : statusBadgeLabel(run, t)}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">{relativeCreatedAt(run.created_at, localeDaData)}</p>
                </CardHeader>
                <CardContent className="space-y-2">
                  {run.actions_result.map((action, idx) => (
                    <ActionLine key={idx} action={action} run={run} />
                  ))}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
