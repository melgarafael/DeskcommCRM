/**
 * Labels pt-br congelados da aba Automações (UI-T3). Fonte única — a timeline
 * de atividade (UI-T4) importa os mesmos mapas, nunca redeclara os textos.
 */
import type { TRIGGER_EVENTS } from "@/lib/schemas/webhooks";
import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import type { CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";

export type TriggerEvent = (typeof TRIGGER_EVENTS)[number];
export type ActionType =
  | "create_or_move_lead"
  | "send_whatsapp_message"
  | "send_email"
  | "send_ai_message"
  | "add_tag"
  | "remove_tag"
  | "assign_owner"
  | "call_webhook"
  | "start_message_flow"
  | "create_task"
  | "apply_task_plan"
  // #3727 — grava a data do comparecimento num campo de data do negócio; quem
  // conta os dias é a regra do gatilho de data do funil (#989).
  | "set_lead_date_field"
  // #2642 — o único destino que não é o lead: a EQUIPE.
  | "notify_team"
  // #3881 — a automação escolhe a FILA da conversa (módulo `setores`).
  | "define_sector"
  // A pesquisa de satisfação aberta por uma regra (o check-out do hotel, o
  // fim da consulta): a resposta volta como o gatilho `satisfaction.rated`.
  | "request_satisfaction"
  // #5619 — arquiva a conversa do contato (o funil não é tocado).
  | "archive_conversation"
  // #5932 — a DM para quem comentou a palavra-chave no Instagram. Só o texto é
  // configuração; a conta é a que recebeu o comentário.
  | "reply_private_comment";

export const TRIGGER_LABELS: Record<TriggerEvent, string> = {
  "lead.created": "Quando entrar um contato novo (webhook)",
  "lead.stage_changed": "Quando um lead mudar de etapa",
  // #1528 — os quatro que nascem do trigger do banco e valem para todo caminho
  // que termina num UPDATE do lead (arraste, botão, lote, IA, o mover da
  // automação). Criar já ganho/perdido ou já com dono NÃO emite: o trigger
  // retorna cedo no INSERT. A frase diz o DESFECHO, que é
  // o que quem integra escuta — não o botão que a pessoa apertou.
  "lead.won": "Quando um negócio for ganho",
  "lead.lost": "Quando um negócio for perdido",
  "lead.reopened": "Quando um lead encerrado for reaberto",
  "lead.assigned": "Quando o responsável do lead mudar",
  "message.received": "Quando chegar mensagem no WhatsApp",
  // A frase é do ponto de vista de quem RECEBE o aviso: a falha é do envio, e
  // é ela que manda o integrador verificar. "não for entregue" cobre os dois
  // caminhos que emitem (recusa da plataforma e pré-voo), sem prometer que a
  // causa é sempre a mesma.
  "message.failed": "Quando uma mensagem não for entregue",
  "lead.tag_added": "Quando um lead ganhar uma tag",
  "contact.tag_added": "Quando um contato ganhar uma tag",
  // #2812 — a frase diz a TRANSIÇÃO (ficha que estava SEM número recebe um), e
  // não "contato atualizado": o que interessa a quem monta a regra é o fato
  // novo, e "atualizado" aconteceria em toda edição de ficha.
  "contact.phone_added": "Quando um contato ganhar um telefone",
  // A frase evita "agendamento criado", que não diz ao operador o que ele vê na
  // agenda: um horário marcado pode nascer pendente (o tipo pede confirmação) ou
  // já confirmado, e os dois caem aqui.
  "appointment.created": "Quando um horário for marcado",
  "appointment.confirmed": "Quando um horário pendente for confirmado",
  "appointment.rescheduled": "Quando um horário for remarcado",
  "appointment.cancelled": "Quando um horário for cancelado",
  // O desfecho (#1612): a frase diz o que a EQUIPE registrou na tela —
  // "compareceu" e "faltou" são os botões Realizado/Faltou do histórico, e
  // usar outro vocabulário aqui faria o operador procurar o gatilho que já viu.
  "appointment.completed": "Quando alguém comparecer ao compromisso",
  "appointment.no_show": "Quando alguém faltar ao compromisso",
  "contact.birthday": "No aniversário de um contato",
  // A frase diz o que a regra vê ("uma data do funil"), e não o que o operador
  // escreveu — o campo é escolhido embaixo, e o mesmo rótulo serve para "data
  // do casamento", "vencimento" e "data da prova".
  "lead.date_field_due": "Quando faltarem N dias para uma data do funil",
  // #1540 — gatilhos por TEMPO: a frase diz a DURAÇÃO, e os detalhes (N, direção,
  // funil) ficam embaixo, na configuração da regra.
  "lead.silent_for": "Quando ficar N dias sem mensagem",
  "lead.stage_stale": "Quando um lead ficar N dias na mesma etapa",
  // #5354 — a frase diz o FATO (a faixa mudou), e não "a nota foi recalculada":
  // o recálculo acontece a cada turno e não é acontecimento; a mudança de faixa
  // é. O filtro da faixa de DESTINO (item 4 da #5354) ainda não existe nas
  // regras de automação; a nota como condição vale para os fluxos de follow-up
  // (#5355, PR #5410), não aqui.
  // O rótulo é curto de propósito: medido em 375 px, a lista do seletor tem a
  // largura do rótulo mais largo, e a frase inteira ("… da nota de chance de
  // compra …") empurrava a lista para fora da tela. "Nota de compra" é o nome
  // que a condição dos fluxos de follow-up já usa ("Faixa da nota de compra").
  "lead.score_band_changed": "Quando a faixa da nota de compra mudar",
  // #1749 — "negócio alterado". A frase diz o FATO (a edição do negócio) e não
  // "negócio atualizado", que sugeriria qualquer escrita do sistema: o evento
  // nasce só do PATCH de edição do negócio, e o detalhe do que mudou vai na
  // condição, embaixo.
  "lead.updated": "Quando um negócio for alterado",
  // #4365 — a frase diz o DESFECHO para quem ligou ("não for atendida"), que é
  // o fato que a regra escuta. "Recebida" separa da ligação FEITA que ninguém
  // atendeu — essa não é perdida, e não dispara este gatilho.
  "voice_call.missed": "Quando uma ligação recebida não for atendida",
  // O par do de cima: "feita" é a ligação que a empresa fez, pelo sistema de
  // voz que avisa o CRM. A frase diz o desfecho, como a irmã.
  "voice_call.outbound_unanswered": "Quando uma ligação feita não for atendida",
  // A nota da pesquisa de satisfação — a do encerramento ou a pedida por
  // automação (`request_satisfaction`). O valor fica em `event.nota`.
  "satisfaction.rated": "Quando o cliente responder a nota de 1 a 5",
  // Hotelaria (T5): a frase diz o que aconteceu NA ESTADIA, do jeito que a
  // recepção fala — o status canônico do PMS fica por trás.
  "hotelaria.reserva_confirmada": "Quando uma reserva for confirmada",
  "hotelaria.checkin": "Quando o hóspede fizer check-in",
  "hotelaria.checkout": "Quando o hóspede fizer check-out",
  "hotelaria.reserva_cancelada": "Quando uma reserva for cancelada",
  "hotelaria.nao_compareceu": "Quando o hóspede não comparecer",
  "hotelaria.datas_alteradas": "Quando as datas da reserva mudarem",
  "hotelaria.data_da_estadia": "Alguns dias antes ou depois da chegada ou da saída",
  // #4900 — o CASO da Central. A frase diz o FATO que o operador conhece ("um
  // caso"), e não "escalação" nem "agent_case": quem monta a regra vê o caso na
  // tela de atendimento. O desfecho (resolvido, cancelado, passado adiante) não
  // entra na frase porque é CONDIÇÃO (`event.status`), e a mesma regra serve aos
  // três se o operador não filtrar.
  "ai.case_opened": "Quando a Central abrir um caso",
  "ai.case_closed": "Quando a Central encerrar um caso",

  // #4075 — o fato novo vem de FORA do CRM (comentário num post do Instagram):
  // a frase diz o canal e o ato, e o post/palavra ficam na configuração logo
  // abaixo. "Palavra-chave" é o termo que quem compra o produto usa.
  "instagram.comment": "Quando alguém comentar uma palavra-chave num post do Instagram",
  "order.created": "Quando um pedido for criado no checkout",
  "order.paid": "Quando um pedido for pago no checkout",
  "order.payment_refused": "Quando um pagamento for recusado no checkout",
  "order.tracking_updated": "Quando o rastreio do pedido for atualizado",
  "cart.abandoned": "Quando um carrinho for abandonado no checkout",
  "pagamento.pago": "Quando um cliente pagar uma cobrança",
  "pagamento.a_conferir": "Quando um pagamento precisar ser conferido",
  "pagamento.link_enviado": "Quando uma cobrança for enviada ao cliente",
  "pagamento.cancelado": "Quando uma cobrança for cancelada",
  "pagamento.expirado": "Quando uma cobrança vencer sem pagamento",
  "pagamento.estornado": "Quando um pagamento for devolvido",
};

export const ACTION_LABELS: Record<ActionType, string> = {
  create_or_move_lead: "Criar/mover lead no funil",
  send_whatsapp_message: "Enviar mensagem no WhatsApp",
  // #2726 — mesma altura das irmãs: a frase diz o CANAL, que é o que quem
  // monta a regra escolhe. "E-mail" e não "correo": o rótulo é o do produto.
  send_email: "Enviar e-mail",
  send_ai_message: "Mensagem escrita pela IA",
  add_tag: "Adicionar tag",
  remove_tag: "Tirar tag",
  assign_owner: "Atribuir a um atendente",
  call_webhook: "Avisar outro sistema (webhook)",
  start_message_flow: "Iniciar fluxo de mensagem",
  // #1540 — a ação que não fala com o cliente: o lembrete é da equipe.
  create_task: "Criar tarefa interna (sem mensagem ao cliente)",
  // #1752 — a SEQUÊNCIA em vez do lembrete único: aplica um plano salvo em
  // Tarefas › Planos ao negócio, criando as N tarefas de uma vez e na ordem.
  apply_task_plan: "Aplicar um plano de tarefas ao negócio",
  // #3727 — a ação que não fala com ninguém e não espera: ela GRAVA a data do
  // atendimento, e quem conta os dias é a regra do gatilho de data do funil.
  // A frase diz o dado e o destino, que é o que quem monta a regra escolhe.
  set_lead_date_field: "Gravar a data do atendimento num campo do negócio",
  // #2642 — o único destino que não é o lead. A frase diz "equipe" e não
  // "WhatsApp" porque quem recebe é o WhatsApp cadastrado em Avisos, e quem
  // lê a lista precisa saber que quem recebe é GENTE DA CASA, não o cliente.
  notify_team: "Mensagem para a equipe (resumo do negócio ganho)",
  // #3881 — a frase diz o que muda na operação (a conversa passa a ser
  // distribuída para quem atende aquele setor) e não fala em "sector_id".
  define_sector: "Definir o setor da conversa",
  // A frase diz o que o CLIENTE recebe — uma pergunta de nota —, não "pesquisa".
  request_satisfaction: "Pedir nota de 1 a 5 ao cliente",
  // #5619 — a frase diz o GESTO e o alcance: arquiva a conversa, não o card.
  archive_conversation: "Arquivar a conversa do cliente (o negócio não muda de etapa)",
  // #5932 — "no privado" é o que separa esta ação da resposta pública no post,
  // que a issue deixou de fora. A frase diz quem recebe ("quem comentou").
  reply_private_comment: "Responder no privado a quem comentou",
};

/** O único gatilho que carrega os ids que a resposta privada precisa (#5932). */
export const GATILHO_DA_RESPOSTA_PRIVADA: TriggerEvent = "instagram.comment";

/**
 * #3881 — ação que só existe com um módulo opcional ligado. O seletor
 * "Adicionar ação" e a paleta do canvas não a oferecem com o módulo desligado
 * (o padrão de toda instalação); uma regra que JÁ a grava continua mostrando a
 * caixa, porque o que está salvo não some da tela.
 */
const MODULO_DA_ACAO: Partial<Record<ActionType, ModuloOpcional>> = { define_sector: "setores" };

export function acaoOferecida(
  tipo: ActionType,
  modulosLigados: readonly string[] | undefined,
  gatilho?: TriggerEvent | "",
  capacidadesLigadas?: readonly string[],
): boolean {
  const modulo = MODULO_DA_ACAO[tipo];
  if (modulo && !(modulosLigados ?? []).includes(modulo)) return false;
  // #5932 — a resposta privada depende dos ids do comentário E de uma conta
  // social conectada. Sem o gatilho certo (o canvas desta entrega não o passa,
  // de propósito) ou sem a capacidade, ela não é oferecida. A regra JÁ salva
  // continua abrindo: o que some é a opção de ADICIONAR.
  if (tipo === "reply_private_comment") {
    return gatilho === GATILHO_DA_RESPOSTA_PRIVADA && (capacidadesLigadas ?? []).includes("rede_social");
  }
  return true;
}

/**
 * #4409 — o gatilho que só dispara com uma capacidade da organização ligada. A
 * ligação perdida nasce do worker de voz, e quem não usa telefonia (o padrão)
 * veria uma opção que nunca dispara. Mesmo desenho de `acaoOferecida`: o gatilho
 * JÁ gravado na regra (`atual`) continua na lista, porque o que está salvo não
 * some da tela.
 */
export const CAPACIDADE_DO_GATILHO: Partial<Record<TriggerEvent, CapacidadeDaOrganizacao>> = {
  "voice_call.missed": "telefonia",
  // #4075 — o comentário só chega por uma conta social conectada.
  "instagram.comment": "rede_social",
  // Hotelaria (T5): só quem é hotel (módulo instalado + a empresa ligou) vê os
  // sete. A regra já salva continua aparecendo, como nos irmãos acima.
  "hotelaria.reserva_confirmada": "hotelaria",
  "hotelaria.checkin": "hotelaria",
  "hotelaria.checkout": "hotelaria",
  "hotelaria.reserva_cancelada": "hotelaria",
  "hotelaria.nao_compareceu": "hotelaria",
  "hotelaria.datas_alteradas": "hotelaria",
  "hotelaria.data_da_estadia": "hotelaria",
};

export const MODULO_DO_GATILHO: Partial<Record<TriggerEvent, ModuloOpcional>> = {
  "order.created": "yampi",
  "order.paid": "yampi",
  "order.payment_refused": "yampi",
  "order.tracking_updated": "yampi",
  "cart.abandoned": "yampi",
  "pagamento.pago": "link_de_pagamento",
  "pagamento.a_conferir": "link_de_pagamento",
  "pagamento.link_enviado": "link_de_pagamento",
  "pagamento.cancelado": "link_de_pagamento",
  "pagamento.expirado": "link_de_pagamento",
  "pagamento.estornado": "link_de_pagamento",
};

export function gatilhoOferecido(
  ev: TriggerEvent,
  capacidadesLigadas: readonly string[] | undefined,
  atual?: string,
  modulosLigados?: readonly string[] | undefined,
): boolean {
  const capacidade = CAPACIDADE_DO_GATILHO[ev];
  if (capacidade && ev !== atual && !(capacidadesLigadas ?? []).includes(capacidade)) {
    return false;
  }
  const modulo = MODULO_DO_GATILHO[ev];
  if (modulo && ev !== atual && !(modulosLigados ?? []).includes(modulo)) {
    return false;
  }
  return true;
}
