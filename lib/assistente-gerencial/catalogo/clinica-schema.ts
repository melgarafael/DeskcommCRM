import { z } from "zod";

const codigo = z.number().int().positive();
const provedor = z.enum(["amigo", "feegow"]);
const nome = z.string().trim().min(1).max(200);
const selecao = z.strictObject({
  provedor,
  data: z.iso.date(),
  local: z.number().int().nonnegative(),
  profissional: codigo,
  procedimento: codigo,
  especialidade: codigo.nullable(),
});
export const consultaClinica = z.discriminatedUnion("acao", [
  z.strictObject({ acao: z.literal("situacao"), provedor }),
  z.strictObject({
    acao: z.literal("catalogo"),
    provedor,
    especialidade: codigo.nullable(),
    profissional: codigo.nullable(),
    local: z.number().int().nonnegative().nullable(),
  }),
  selecao.extend({ acao: z.literal("vagas") }),
]);
export type ConsultaClinica = z.infer<typeof consultaClinica>;
export type SelecaoClinica = z.infer<typeof selecao>;
export const pedidoClinico = z.strictObject({ vaga: z.uuid(), contato: nome, paciente: nome });
export const vagaClinica = z.strictObject({
  selecao,
  conexao: z.uuid(),
  fuso: nome,
  unidade: z.number().int().nonnegative(),
  local: nome,
  profissional: nome,
  procedimento: nome,
  especialidade: nome.nullable(),
  valor: z.number().int().nonnegative().nullable(),
  hora: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/),
});
export type VagaClinica = z.infer<typeof vagaClinica>;
export const passoClinico = z.strictObject({
  tipo: z.literal("reserva_clinica"),
  operacao: z.uuid(),
  vaga: vagaClinica,
  fichaClinica: z.uuid(),
  responsavel: nome,
  paciente: nome,
  vinculo: z.uuid(),
});
export type PassoClinico = z.infer<typeof passoClinico>;

// Separar os filtros evita que um provedor ignore parte do pedido do outro.
const periodo = { inicio: z.iso.date(), fim: z.iso.date() };
const pessoa = { contato: nome, paciente: nome };
const filtroConvenio = { plano: codigo.nullable(), produto: codigo.nullable() };
const amigo = z.literal("amigo");
const feegow = z.literal("feegow");
export const leiturasDaClinica = [
  z.strictObject({
    acao: z.enum(["aniversariantes_amigo", "agenda_geral_amigo"]),
    provedor: amigo,
  }),
  z.strictObject({
    acao: z.literal("convenios"),
    provedor,
    local: codigo.nullable(),
    profissional: codigo.nullable(),
  }),
  z.strictObject({
    acao: z.literal("planos"),
    provedor,
    convenio: codigo.nullable(),
    local: codigo.nullable(),
    profissional: codigo.nullable(),
    procedimento: codigo.nullable(),
  }),
  z.strictObject({ acao: z.literal("produtos"), provedor: amigo, plano: codigo }),
  z.strictObject({
    acao: z.literal("especialidades"),
    provedor: amigo,
    local: codigo.nullable(),
    plano: codigo.nullable(),
  }),
  z.strictObject({
    acao: z.literal("profissionais_amigo"),
    provedor: amigo,
    local: codigo,
    procedimento: codigo.nullable(),
    especialidade: nome.nullable(),
    ...filtroConvenio,
  }),
  z.strictObject({
    acao: z.literal("calendario_amigo"),
    provedor: amigo,
    local: codigo,
    procedimento: codigo,
    ...periodo,
    ...filtroConvenio,
  }),
  z.strictObject({ acao: z.literal("unidades"), provedor: feegow }),
  z.strictObject({
    acao: z.literal("profissionais_feegow"),
    provedor: feegow,
    especialidade: codigo,
    ...periodo,
  }),
  z.strictObject({
    acao: z.literal("calendario_feegow"),
    provedor: feegow,
    especialidade: codigo,
    profissional: codigo,
    procedimento: codigo,
    local: codigo,
    ...periodo,
  }),
  z.strictObject({ acao: z.literal("buscar_paciente"), provedor: amigo, ...pessoa }),
  z.strictObject({ acao: z.literal("cadastro_paciente"), provedor: feegow, contato: nome }),
  z.strictObject({ acao: z.literal("medicos_amigo"), provedor: amigo, ...pessoa }),
  z.strictObject({
    acao: z.literal("medicos_feegow"),
    provedor: feegow,
    contato: nome,
    ...periodo,
  }),
  z.strictObject({ acao: z.literal("consultas_paciente"), provedor, ...pessoa, ...periodo }),
] as const;
export type LeituraDaClinica = z.infer<(typeof leiturasDaClinica)[number]>;

export const pedidoAmigo = z.discriminatedUnion("acao", [
  z.strictObject({ acao: z.enum(["cadastrar_paciente", "vincular_paciente"]), ...pessoa }),
  z.strictObject({ acao: z.literal("alterar_paciente"), ...pessoa, novo_nome: nome }),
  z.strictObject({ acao: z.enum(["confirmar_consulta", "cancelar_consulta"]), consulta: z.uuid() }),
  z.strictObject({ acao: z.literal("remarcar_consulta"), consulta: z.uuid(), vaga: z.uuid() }),
]);
export type PedidoAmigo = z.infer<typeof pedidoAmigo>;
export const passoAmigo = z.strictObject({
  tipo: z.literal("alteracao_amigo"),
  acao: z.enum([
    "cadastrar_paciente",
    "vincular_paciente",
    "alterar_paciente",
    "confirmar_consulta",
    "cancelar_consulta",
    "remarcar_consulta",
  ]),
  operacao: z.uuid(),
  conexao: z.uuid(),
  fichaClinica: z.uuid(),
  assinaturaFicha: z.uuid(),
  responsavel: nome,
  paciente: nome,
  identidade: z.uuid().nullable(),
  novoNome: nome.nullable(),
  fuso: nome,
  consulta: z
    .strictObject({
      agenda: z.uuid(),
      inicio: z.iso.datetime(),
      versao: z.uuid(),
      profissional: nome,
      local: nome,
    })
    .nullable(),
  vaga: vagaClinica.nullable(),
});
export type PassoAmigo = z.infer<typeof passoAmigo>;
