import { ferramentaCatalogoFeegow, permissoesFeegow } from "@/lib/feegow/permissoes";
import { declararTools } from "./tipos";

// O catálogo do módulo tem um pacote próprio para preservar a folga do agente inicial.
export const TOOLS_FEEGOW = declararTools([
  ...permissoesFeegow.map(([operacao, rotulo]) => ({
    name: ferramentaCatalogoFeegow(operacao),
    category: "read" as const,
    rotulo: `${rotulo} no Feegow`,
    explicacao: "Consulta informações autorizadas pela clínica.",
    oQueToca: "Feegow",
    risco: "seguro" as const,
    pacotes: ["agenda_feegow" as const],
    modulo: "feegow" as const,
  })),
  {
    name: "crm_feegow_consultar_vagas",
    category: "read",
    rotulo: "Consultar vagas no Feegow",
    explicacao: "Mostra horários livres para a consulta particular configurada.",
    oQueToca: "Agenda Feegow",
    risco: "seguro",
    pacotes: ["agenda_feegow"],
    modulo: "feegow",
  },
  {
    name: "crm_feegow_marcar_consulta",
    category: "write",
    rotulo: "Marcar consulta no Feegow",
    explicacao: "Marca no Feegow após confirmação do paciente identificado nesta conversa.",
    oQueToca: "Agenda Feegow",
    risco: "critico",
    pacotes: ["agenda_feegow"],
    modulo: "feegow",
  },
]);
