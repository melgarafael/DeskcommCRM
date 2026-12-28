import { telasDePreferencias, camposDePreferencias } from "./preferencias-nativas-schema";
import { IDIOMAS } from "@/lib/i18n/idiomas";
import { z } from "zod";
export const telasDosAjustes = {
  ...telasDePreferencias,
  cadastro: "/app/settings/tenant",
  assinatura: "/app/settings/atendimento",
  atendimento: "/app/settings/atendimento",
  agenda: "/app/settings/tenant/agenda",
  campanhas: "/app/campaigns",
  propostas: "/app/settings/tenant/proposals",
  operacao: "/app/operacao",
  atrito: "/app/metrics",
  orcamento: "/app/ai/usage",
  espera: "/app/agenda/lista-de-espera",
} as const;
export const campos = {
  ...camposDePreferencias,
  nome_de_exibicao: {
    grupo: "cadastro",
    chave: "display_name",
    titulo: "Nome de exibição da empresa",
    limites: null,
  },
  idioma_padrao: {
    grupo: "cadastro",
    chave: "locale",
    titulo: "Idioma padrão da empresa",
    limites: null,
  },
  fuso_da_empresa: {
    grupo: "cadastro",
    chave: "timezone",
    titulo: "Fuso da empresa para horários e relatórios",
    limites: null,
  },
  assinar_humanos: {
    grupo: "assinatura",
    chave: "humanos",
    titulo: "Assinar mensagens de atendentes",
    limites: null,
  },
  assinar_ia: {
    grupo: "assinatura",
    chave: "ia",
    titulo: "Assinar respostas da IA",
    limites: null,
  },
  pesquisa_ativa: {
    grupo: "atendimento",
    chave: "ligado",
    titulo: "Enviar pesquisa ao encerrar próximos atendimentos",
    limites: null,
  },
  prazo_da_nota_horas: {
    grupo: "atendimento",
    chave: "janela_horas",
    titulo: "Prazo da pesquisa em horas",
    limites: [1, 168],
  },
  confirmacao_minutos: {
    grupo: "agenda",
    chave: "confirmation_delay_minutes",
    titulo: "Espera para confirmar em minutos",
    limites: [1, 10080],
  },
  protecao_minutos: {
    grupo: "agenda",
    chave: "unknown_protection_minutes",
    titulo: "Proteção de horário incerto em minutos",
    limites: [1, 10080],
  },
  expirar_pendencia_minutos: {
    grupo: "agenda",
    chave: "pending_expires_after_minutes",
    titulo: "Reserva pendente em minutos",
    limites: [15, 10080],
  },
  atribuicao_campanha_horas: {
    grupo: "campanhas",
    chave: "atribuicao_horas",
    titulo: "Atribuição de campanha em horas",
    limites: [1, 720],
  },
  intervalo_minimo_segundos: {
    grupo: "campanhas",
    chave: "intervalo_segundos",
    titulo: "Intervalo mínimo entre envios em segundos",
    limites: [1, 86400],
  },
  intervalo_maximo_segundos: {
    grupo: "campanhas",
    chave: "intervalo_max_segundos",
    titulo: "Intervalo máximo entre envios em segundos",
    limites: [1, 86400],
  },
  inicio_envios_hora: {
    grupo: "campanhas",
    chave: "janela_inicio_hora",
    titulo: "Hora inicial dos envios",
    limites: [0, 23],
  },
  fim_envios_hora: {
    grupo: "campanhas",
    chave: "janela_fim_hora",
    titulo: "Hora final dos envios",
    limites: [1, 24],
  },
  teto_diario_campanhas: {
    grupo: "campanhas",
    chave: "teto_diario",
    titulo: "Teto diário de campanha",
    limites: [1, 10000],
  },
  teto_horario_campanhas: {
    grupo: "campanhas",
    chave: "teto_horario",
    titulo: "Teto de campanha por hora",
    limites: [1, 10000],
  },
  validade_proposta_dias: {
    grupo: "propostas",
    chave: "default_valid_days",
    titulo: "Validade das novas propostas em dias",
    limites: [1, 365],
  },
  retorno_proposta_dias: {
    grupo: "propostas",
    chave: "followup_dias",
    titulo: "Retorno de propostas em dias",
    limites: [1, 365],
  },
  relatorio_diario_ativo: {
    grupo: "operacao",
    chave: "ligado",
    titulo: "Ativar relatório diário",
    limites: null,
  },
  relatorio_diario_hora: {
    grupo: "operacao",
    chave: "hora",
    titulo: "Hora do relatório diário",
    limites: [0, 23],
  },
  abandono_horas: {
    grupo: "atrito",
    chave: "abandono_horas",
    titulo: "Abandono no indicador de atrito em horas",
    limites: [1, 2160],
  },
  alerta_gasto_ia_percentual: {
    grupo: "orcamento",
    chave: "alarm_threshold_pct",
    titulo: "Alerta de orçamento de IA em %",
    limites: [50, 99],
  },
  espera_ativa: {
    grupo: "espera",
    chave: "ativa",
    titulo: "Ofertar vagas na lista de espera",
    limites: null,
  },
  espera_maximo_minutos: {
    grupo: "espera",
    chave: "prazo_maximo_minutos",
    titulo: "Prazo máximo da oferta em minutos",
    limites: [1, 1440],
  },
  espera_minimo_minutos: {
    grupo: "espera",
    chave: "prazo_minimo_minutos",
    titulo: "Prazo mínimo da oferta em minutos",
    limites: [1, 1440],
  },
  espera_margem_minutos: {
    grupo: "espera",
    chave: "margem_antes_minutos",
    titulo: "Margem antes da vaga em minutos",
    limites: [0, 1440],
  },
} as const;
export type Campo = keyof typeof campos;
export type Grupo = keyof typeof telasDosAjustes;
const campo = z.enum(Object.keys(campos) as [Campo, ...Campo[]]);
export function fusoValido(s: string) {
  if (s !== "UTC" && !/^[A-Za-z_]+(?:\/[A-Za-z_+-]+){1,2}$/.test(s)) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: s });
    return true;
  } catch {
    return false;
  }
}
const valor = z.union([z.number().int(), z.boolean(), z.string().min(1).max(120)]);
export const consultaDePreferencias = z.strictObject({
  grupos: z
    .array(z.enum(Object.keys(telasDosAjustes) as [Grupo, ...Grupo[]]))
    .min(1)
    .max(9),
});
const mudanca = z.strictObject({ campo, valor }).refine((m) => {
  if (m.campo === "fuso_da_empresa") return typeof m.valor === "string" && fusoValido(m.valor);
  if (m.campo === "idioma_padrao") return IDIOMAS.some((i) => i === m.valor);
  if (m.campo === "nome_de_exibicao")
    return typeof m.valor === "string" && m.valor === m.valor.trim() && !/\p{C}/u.test(m.valor);
  const l = campos[m.campo].limites;
  return l
    ? typeof m.valor === "number" && m.valor >= l[0] && m.valor <= l[1]
    : typeof m.valor === "boolean";
});
export const pedidoDeAjustes = z
  .strictObject({ alteracoes: z.array(mudanca).min(1).max(Object.keys(campos).length) })
  .refine((p) => new Set(p.alteracoes.map((m) => m.campo)).size === p.alteracoes.length);
export const passoDeAjuste = z
  .strictObject({
    tipo: z.literal("ajuste"),
    id: z.uuid(),
    instante: z.iso.datetime(),
    grupo: consultaDePreferencias.shape.grupos.element,
    esperado: z.string(),
    base: z.string().min(1),
    alteracoes: z
      .array(mudanca.safeExtend({ anterior: valor.nullable() }))
      .min(1)
      .max(Object.keys(campos).length),
  })
  .refine((p) => p.alteracoes.every((m) => campos[m.campo].grupo === p.grupo));
export type Ajuste = z.infer<typeof passoDeAjuste>;
export type PedidoDeAjustes = z.infer<typeof pedidoDeAjustes>;
