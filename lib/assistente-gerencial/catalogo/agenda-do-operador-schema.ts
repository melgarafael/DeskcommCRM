import { z } from "zod";

const instante = z.iso.datetime({ offset: true });
const titulo = z.string().trim().min(1).max(200);
const pessoa = z.strictObject({
  nome: titulo.min(2),
  email: z.email().max(254).nullable(),
  telefone: z
    .string()
    .regex(/^\+[1-9]\d{7,14}$/)
    .nullable(),
});
const situacao = z.enum(["confirmar", "compareceu", "faltou"]);
const alvo = { titulo, inicio_atual: instante.nullable() };
export const leituraAgenda = z.discriminatedUnion("area", [
  z.strictObject({ area: z.literal("compromisso"), ...alvo }),
  z.strictObject({ area: z.literal("disponibilidade"), ...alvo, de: instante, ate: instante }),
  z.strictObject({
    area: z.literal("agenda_pessoal"),
    provedor: z.enum(["google_calendar", "microsoft_calendar"]),
  }),
  z.strictObject({ area: z.literal("conexao"), nome: titulo }),
  z.strictObject({
    area: z.literal("tipo"),
    nome: titulo,
    periodo: z.strictObject({ de: instante, ate: instante }).nullable(),
  }),
  z.strictObject({
    area: z.literal("agenda_profissional"),
    nome: titulo,
    responsavel: titulo,
    de: instante,
    ate: instante,
  }),
  z.strictObject({ area: z.literal("agenda_contato"), pessoa, de: instante, ate: instante }),
  z.strictObject({ area: z.literal("tipos_ativos") }),
  z.strictObject({ area: z.literal("telefonia") }),
]);
export const pedidoAgenda = z.discriminatedUnion("acao", [
  z.strictObject({ acao: situacao, ...alvo }),
  z.strictObject({ acao: z.literal("remarcar"), ...alvo, novo_inicio: instante }),
  z.strictObject({
    acao: z.literal("cancelar"),
    ...alvo,
    motivo: z.string().trim().min(3).max(500),
  }),
]);
export const passoAgenda = z.strictObject({
  tipo: z.literal("compromisso"),
  id: z.uuid(),
  operacao: z.uuid(),
  revisao: z.number().int().positive(),
  titulo,
  inicio: instante,
  fim: instante,
  fuso: z.string(),
  dono: z.uuid(),
  responsavel: z.string(),
  alteracao: z.discriminatedUnion("acao", [
    z.strictObject({ acao: situacao }),
    z.strictObject({ acao: z.literal("remarcar"), inicio: instante, fim: instante }),
    z.strictObject({ acao: z.literal("cancelar"), motivo: z.string().trim().min(3).max(500) }),
  ]),
});
export const passoResponsavel = z.strictObject({
  tipo: z.literal("responsavel_do_tipo"),
  id: z.uuid(),
  operacao: z.uuid(),
  versao: z.string(),
  nome: titulo,
  anteriorId: z.uuid().nullable(),
  anterior: z.string().nullable(),
  novoId: z.uuid(),
  novo: z.string(),
});
export type PassoResponsavel = z.infer<typeof passoResponsavel>;
export type PassoAgenda = z.infer<typeof passoAgenda>;
