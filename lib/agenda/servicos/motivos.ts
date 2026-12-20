/** Vocabulário do operador, compartilhado pelo painel e pelas recusas da rota. */
export const MOTIVOS_DO_SERVICO: Readonly<Record<string, string>> = {
  service_not_found: "Serviço não encontrado.",
  service_inactive: "Este serviço não está ativo para novas reservas.",
  outside_schedule: "Fora da programação deste serviço.",
  outside_booking_window: "Fora do período permitido para reservar.",
  schedule_ambiguous: "Há horários sobrepostos na programação. Confira a configuração.",
  availability_unverified: "Disponibilidade não verificada. Confira a conexão do calendário.",
  publication_unavailable: "O calendário de destino não está disponível. Confira a conexão.",
  blocked: "Bloqueado para novas reservas. As reservas existentes permanecem.",
  capacity_reached: "A capacidade deste horário foi atingida.",
  /** Cota diária do serviço (convênio) já gasta (#5369). */
  teto_de_vagas_por_dia: "O teto de vagas deste serviço no dia foi atingido.",
  professional_not_eligible: "Este profissional não está habilitado para o serviço.",
  professional_unavailable: "Nenhum profissional habilitado está disponível neste horário.",
  resource_unavailable: "Um recurso necessário está indisponível neste horário.",
  service_stale: "A configuração mudou. Consulte os horários novamente.",
  /** Lugar (mesa, camarote, quadra): o serviço tem lugares e a reserva precisa dizer qual. */
  space_required: "Escolha o lugar desta reserva.",
  space_not_eligible: "Este lugar não é oferecido por este serviço.",
  space_unavailable: "Este lugar está bloqueado neste período.",
  space_capacity_reached: "O lugar já está ocupado neste período.",
  party_exceeds_space_capacity: "O número de pessoas passa da capacidade deste lugar.",
  party_invalid: "O número de pessoas precisa estar entre 1 e 100000.",
  service_resource_in_use: "Este recurso já está em uso; o tipo dele não pode ser trocado.",
  service_resource_invalid: "Nome, capacidade, tipo ou área do recurso inválidos.",
  service_resource_not_found: "Recurso não encontrado. Atualize a tela e tente de novo.",

  /**
   * ─── AS RECUSAS DA GRAVAÇÃO (#5661) ────────────────────────────────────
   *
   * O mapa acima é o vocabulário da CHECAGEM de disponibilidade
   * (`fn_calendar_service_check`): ela responde `available:false` com um destes
   * motivos, e a tela os mostra ao lado do horário. As recusas abaixo vêm da
   * GRAVAÇÃO (`fn_calendar_service_book`, `fn_calendar_service_book_group` e
   * `fn_appointment_change`) e ficavam de fora — então toda reserva recusada na
   * hora de gravar caía na frase genérica "Não foi possível concluir a reserva",
   * sem dizer o que faltava nem o que fazer. Medido no relato: o horário era
   * oferecido como livre, Confirmar recusava, e o operador trocava horário e
   * excluía agenda procurando um defeito de disponibilidade que não existia.
   *
   * Cada frase nomeia o PRÓXIMO PASSO, não só a condição: quem está com o
   * cliente na frente precisa saber o que corrigir sem abrir chamado.
   */
  service_contact_not_found:
    "Escolha o cliente: a reserva de um serviço precisa de um contato salvo. Se você digitou um nome, confirme em “Criar” — nome digitado e não salvo não vale como cliente.",
  service_conversation_not_found:
    "A conversa vinculada não é deste cliente. Remova o vínculo e reserve de novo.",
  service_idempotency_conflict:
    "Este pedido já foi usado para outro horário ou outro cliente. Refaça a reserva pela tela.",
  service_execution_stale:
    "O atendimento que pediu esta reserva não está mais em curso. Peça a reserva novamente pela conversa.",
  service_creation_invalid:
    "Os dados da reserva não formam um pedido válido. Confira tipo, horário e profissional.",
  service_duration_mismatch:
    "A duração enviada não é a da agenda deste serviço. Consulte os horários novamente.",
  service_occurrence_mismatch: "A vaga deste horário mudou. Consulte os horários novamente.",
  service_participants_invalid:
    "A lista de participantes não é válida. Confira os nomes e tente de novo.",
  service_writer_required:
    "Esta reserva precisa ser feita por quem tem permissão de escrita na agenda.",
  service_forbidden: "Seu acesso não permite reservar neste serviço.",
};
