import { LIMITE_IMPLANTACAO } from "./janelas-do-plano";
import { z } from "zod";
import { TETO_TOOLS_POR_AGENTE } from "@/lib/mcp/tools/selecao-por-pacote";
const nomeDoFunilOuEtapa = z.string().trim().min(1).max(200);
const titulo = z.string().trim().min(2).max(80);
const etiqueta = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[^{}]+$/);
export const recursoDaEmpresa = z.discriminatedUnion("recurso", [
  z.strictObject({
    recurso: z.literal("funil"),
    nome: titulo,
    etapas_abertas: z.array(titulo).min(1).max(20).nullable(),
  }),
  z.strictObject({
    recurso: z.literal("material"),
    nome: titulo,
    itens: z
      .array(
        z.strictObject({
          pergunta: z.string().trim().min(1).max(300),
          resposta: z.string().trim().min(1).max(1200),
        }),
      )
      .min(1)
      .max(10)
      .nullable(),
  }),
  z.strictObject({
    recurso: z.literal("agente"),
    materiais: z.array(titulo).max(10),
    nome: titulo,
    instrucoes: z.string().trim().min(20).max(2000).nullable(),
    fluxo: titulo.nullable(),
    funil: z.string().trim().min(1).max(200).nullable().optional(),
    ferramentas: z.array(z.string().min(1).max(120)).max(TETO_TOOLS_POR_AGENTE).optional(),
  }),
  z.strictObject({
    recurso: z.literal("fluxo"),
    nome: titulo,
    etapas: z
      .array(
        z.discriminatedUnion("acao", [
          z.strictObject({
            acao: z.literal("mensagem"),
            espera_minutos: z.number().int().min(5).max(129600),
            texto: z.string().trim().min(2).max(600),
          }),
          z.strictObject({
            acao: z.literal("lembrete"),
            espera_minutos: z.number().int().min(5).max(129600),
            texto: titulo,
            vence_em_dias: z.number().int().min(0).max(365),
          }),
        ]),
      )
      .min(1)
      .max(4)
      .nullable(),
  }),
  z.strictObject({
    recurso: z.literal("automacao"),
    nome: titulo,
    evento: z.enum([
      "lead.created",
      "lead.won",
      "lead.lost",
      "lead.stage_changed",
      "contact.tag_added",
    ]),
    etiqueta: etiqueta.nullable(),
    recorte: z
      .strictObject({ funil: nomeDoFunilOuEtapa, etapa: nomeDoFunilOuEtapa.nullable() })
      .nullable(),
    efeito: z.discriminatedUnion("acao", [
      z.strictObject({ acao: z.literal("etiquetar"), etiqueta }),
      z.strictObject({
        acao: z.literal("tarefa"),
        titulo,
        vence_em_dias: z.number().int().min(0).max(365),
      }),

      z.strictObject({ acao: z.literal("iniciar"), fluxo: titulo }),
    ]),
  }),
]);

export const pedidoDeImplantacao = z.strictObject({
  recursos: z.array(recursoDaEmpresa).min(1).max(LIMITE_IMPLANTACAO),
});
export type Recurso = z.infer<typeof recursoDaEmpresa>;
const id = z.uuid();
const alvo = z.strictObject({ id, nome: z.string() });
export const passoDeImplantacao = z.strictObject({
  tipo: z.literal("implantacao"),
  id,
  conteudo: recursoDaEmpresa,
  modo: z.enum(["criar", "usar", "vincular"]),
  anterior: z.string().nullable(),
  exclusoes_simuladas: z.number().int().min(1).max(4).optional(),
  fluxo_id: id.nullable(),
  materiais: z.array(id),
  destino: z.strictObject({ funil: alvo, etapa: alvo.nullable() }).nullable(),
  etapas: z.array(
    z.strictObject({
      id,
      name: z.string(),
      slug: z.string(),
      is_won: z.boolean(),
      is_lost: z.boolean(),
    }),
  ),
});
export type PassoEmpresa = z.infer<typeof passoDeImplantacao>;
