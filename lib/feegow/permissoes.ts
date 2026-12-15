export const permissoesCatalogoFeegow = [
  ["unidades", "Consultar unidades"],
  ["locais", "Consultar locais de atendimento"],
  ["profissionais", "Consultar profissionais"],
  ["especialidades", "Consultar especialidades"],
  ["procedimentos", "Consultar tipos de atendimento"],
  ["convenios", "Consultar grupos de convênios"],
  ["planos", "Consultar planos de convênio"],
] as const;

export const permissoesDeAtendimentoFeegow = [
  ["buscar_paciente", "Buscar paciente por CPF ou telefone"],
  ["cadastro_paciente", "Consultar cadastro do paciente"],
  ["medicos_paciente", "Consultar médicos do paciente"],
  ["consultas_paciente", "Consultar consultas do paciente"],
  ["profissionais_disponiveis", "Consultar profissionais disponíveis"],
  ["calendario", "Consultar calendário"],
] as const;

export const permissoesFeegow = [...permissoesCatalogoFeegow, ...permissoesDeAtendimentoFeegow] as const;

export function ferramentaCatalogoFeegow(operacao: (typeof permissoesFeegow)[number][0]) {
  return `crm_feegow_consultar_${operacao}`;
}
