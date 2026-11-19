/**
 * Capacidades de AGENDAMENTO — marcar, remarcar e cancelar horário no
 * calendário único da empresa (Google Calendar), pela conversa de WhatsApp.
 */
import { declararTools } from "./tipos";

export const TOOLS_AGENDAMENTO = declararTools([
  {
    name: "crm_list_appointments",
    category: "read",
    rotulo: "Listar agendamentos",
    explicacao:
      "Mostra os compromissos marcados no calendário da empresa, com data, horário e quem é o cliente.",
    oQueToca: "Agenda",
    risco: "seguro",
    pacotes: ["agendar"],
  },
  {
    name: "crm_get_appointment",
    category: "read",
    rotulo: "Ver um agendamento",
    explicacao:
      "Abre os detalhes de um compromisso marcado: horário, cliente e se já está sincronizado com o Google Agenda.",
    oQueToca: "Agenda",
    risco: "seguro",
    pacotes: ["agendar"],
  },
  {
    name: "crm_check_appointment_availability",
    category: "read",
    rotulo: "Checar horário livre",
    explicacao:
      "Confere se um horário está livre na agenda da empresa antes de oferecer esse horário ao cliente.",
    oQueToca: "Agenda",
    risco: "seguro",
    pacotes: ["agendar"],
  },
  {
    name: "crm_create_appointment",
    category: "write",
    rotulo: "Marcar horário",
    explicacao:
      "Marca um novo compromisso na agenda da empresa e sincroniza com o Google Agenda, para o cliente não precisar confirmar duas vezes.",
    oQueToca: "Agenda",
    risco: "atencao",
    pacotes: ["agendar"],
  },
  {
    name: "crm_reschedule_appointment",
    category: "write",
    rotulo: "Remarcar horário",
    explicacao:
      "Muda o horário de um compromisso já marcado, atualizando também o Google Agenda.",
    oQueToca: "Agenda",
    risco: "atencao",
    pacotes: ["agendar"],
  },
  {
    name: "crm_cancel_appointment",
    category: "write",
    rotulo: "Cancelar horário",
    explicacao:
      "Cancela um compromisso marcado e remove o evento correspondente do Google Agenda.",
    oQueToca: "Agenda",
    risco: "atencao",
    pacotes: ["agendar"],
  },
]);
