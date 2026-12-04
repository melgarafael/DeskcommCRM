import { ferramentaCatalogoFeegow, permissoesFeegow } from "@/lib/feegow/permissoes";
import type { ToolBundle } from "../pacotes";
import { declararTools } from "./tipos";

const PACOTE_DA_OPERACAO = {
  unidades: "organizar",
  locais: "escalar",
  profissionais: "escalar",
  especialidades: "vender",
  procedimentos: "vender",
  // A marcação automática é particular: convênio e plano ajudam no repasse à recepção.
  convenios: "escalar",
  planos: "escalar",
  buscar_paciente: "reter",
  cadastro_paciente: "reter",
  consultas_paciente: "reter",
  medicos_paciente: "escalar",
  profissionais_disponiveis: "escalar",
  calendario: "escalar",
} as const satisfies Record<(typeof permissoesFeegow)[number][0], ToolBundle>;

export const TOOLS_FEEGOW = declararTools([
  ...permissoesFeegow.map(([operacao, rotulo]) => ({
    name: ferramentaCatalogoFeegow(operacao),
    category: "read" as const,
    rotulo: `${rotulo} no Feegow`,
    explicacao: "Consulta informações autorizadas pela clínica.",
    oQueToca: "Feegow",
    risco: "seguro" as const,
    pacotes: [PACOTE_DA_OPERACAO[operacao]],
    modulo: "feegow" as const,
  })),
  {
    name: "crm_feegow_consultar_vagas",
    category: "read",
    rotulo: "Consultar vagas no Feegow",
    explicacao: "Mostra horários livres para a consulta particular configurada.",
    oQueToca: "Agenda Feegow",
    risco: "seguro",
    pacotes: ["vender"],
    modulo: "feegow",
  },
  {
    name: "crm_feegow_marcar_consulta",
    category: "write",
    rotulo: "Marcar consulta no Feegow",
    explicacao: "Marca no Feegow após confirmação do paciente identificado nesta conversa.",
    oQueToca: "Agenda Feegow",
    risco: "critico",
    pacotes: ["reter"],
    modulo: "feegow",
  },
]);
