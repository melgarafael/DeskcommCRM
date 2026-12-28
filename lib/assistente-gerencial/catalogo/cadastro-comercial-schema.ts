import { z } from "zod";
import { produtoCreateSchema } from "@/lib/schemas/produtos";

import type { NucleoDoBriefing } from "@/lib/propostas/briefing-universal";

const resposta = z.string().trim().min(1).max(1000);
export const documentoDaProposta = z
  .strictObject({
    referencia: z.uuid().nullable(),
    pagamento: resposta.max(500).nullable(),
    escopo: resposta.nullable(),
    prazo_dias_uteis: z.number().int().min(1).max(365).nullable(),
    campos: z.array(z.strictObject({ campo: z.string().min(1).max(160), valor: resposta })).max(40),
    nucleo: z
      .strictObject({
        objetivo: resposta,
        entregas: resposta,
        o_que_o_cliente_tem: resposta,
        responsabilidades: resposta,
        prazo: resposta,
        decisao_e_orcamento: resposta,
        referencia: resposta,
      } satisfies Record<keyof NucleoDoBriefing, typeof resposta>)
      .nullable(),
  })
  .nullable()
  .optional();

const titulo = z.string().trim().min(1).max(160);
// O JSONB muda a ordem das chaves. O mesmo público precisa manter a assinatura após a releitura.
const motivosDaLista = z.record(z.string(), z.number().int().nonnegative()).transform((contagens) =>
  Object.fromEntries(
    Object.keys(contagens)
      .sort()
      .map((motivo) => [motivo, contagens[motivo]!]),
  ),
);
const etiquetas = z.array(z.string().trim().min(1).max(40)).max(10);
export const cadastroComercial = z.discriminatedUnion("tipo", [
  z.strictObject({
    tipo: z.literal("empresa"),
    nome: titulo,
    cnpj: z.string().trim().max(32).nullable(),
  }),
  z.strictObject({
    tipo: z.literal("produto"),
    nome: produtoCreateSchema.shape.nome,
    codigo: produtoCreateSchema.shape.codigo,
    preco_cents: z.number().int().nonnegative().max(2147483647),
    estoque: z.number().int().nonnegative().max(2147483647).nullable(),
  }),
  z.strictObject({
    tipo: z.literal("proposta"),
    documento: documentoDaProposta,
    nome: titulo,
    pessoa: z.string().trim().min(1).max(200).nullable().optional(),
    negocio: z.string().trim().min(1).max(200),
    validade: z.iso.date(),
    condicoes: z.string().trim().max(2000).nullable(),
    itens: z
      .array(
        z.strictObject({
          codigo_produto: produtoCreateSchema.shape.codigo.nullable(),
          descricao: z.string().trim().min(1).max(300),
          quantidade: z.number().int().positive().max(10000),
          preco_unitario_cents: z.number().int().nonnegative().max(2147483647),
        }),
      )
      .min(1)
      .max(15),
  }),
  z.strictObject({
    tipo: z.literal("campanha"),
    nome: titulo,
    conexao: titulo.nullable(),
    canal: z.enum(["whatsapp", "email"]),
    assunto: titulo.nullable(),
    mensagem: z.string().trim().min(1).max(4096),
    incluir_etiquetas: etiquetas.min(1),
    excluir_etiquetas: etiquetas,
    base_legal: z.enum(["consent", "legitimate_interest"]),
    referencia_lia: titulo.nullable(),
  }),
]);
export const passoCadastro = z.strictObject({
  tipo: z.literal("cadastro_comercial"),
  id: z.uuid(),
  cadastro: cadastroComercial,
  modelo: z
    .strictObject({
      slug: z.string().min(1).max(100),
      nome: z.string(),
      versao: z.number().int(),
      assinatura: z.string().length(64),
    })
    .optional(),
  destinatario: z.strictObject({ id: z.uuid(), nome: z.string() }).optional(),
  do_catalogo: z.literal(true).optional(),
  produtos: z.array(z.uuid().nullable()).max(15),
  moeda: z.string().nullable(),
  vinculo: z.uuid().nullable(),
  publico: z
    .strictObject({
      total: z.number().int(),
      elegiveis: z.number().int(),
      excluidos: z.number().int(),
      motivos: motivosDaLista,
      truncado: z.boolean(),
    })
    .nullable(),
});
export const selecionarProspeccao = z.strictObject({
  lista: z.string().trim().min(1).max(160),
  empresas: z.array(z.string().trim().min(1).max(200)).min(1).max(12),
  selecionar: z.boolean(),
});
export const passoDeProspeccao = z.strictObject({
  tipo: z.literal("selecao_prospeccao"),
  operacao: z.uuid(),
  id: z.uuid(),
  listaId: z.uuid(),
  lista: z.string(),
  empresa: z.string(),
  versao: z.string(),
  selecionar: z.boolean(),
});
export type PassoProspeccao = z.infer<typeof passoDeProspeccao>;
export const acaoCampanha = z.enum(["preparar", "iniciar"]);
export const passoAcaoCampanha = z.strictObject({
  tipo: z.literal("acao_campanha"),
  acao: acaoCampanha,
  id: z.uuid(),
  operacao: z.uuid(),
  versao: z.string(),
  nome: z.string(),
  canal: z.string(),
  mensagem: z.string(),
  assunto: z.string().nullable(),
  baseLegal: z.string(),
  referencia: z.string().nullable(),
  incluir: z.array(z.string()),
  excluir: z.array(z.string()),
  total: z.number().int(),
  elegiveis: z.number().int(),
  excluidos: z.number().int(),
  motivos: motivosDaLista,
  amostra: z.array(z.string()),
  assinaturaDoPublico: z.string().nullable(),
});
export type PassoAcaoCampanha = z.infer<typeof passoAcaoCampanha>;
export type Cadastro = z.infer<typeof cadastroComercial>;
export type PassoCadastro = z.infer<typeof passoCadastro>;
export const telasComerciais = {
  empresa: "/app/companies",
  produto: "/app/products",
  proposta: "/app/proposals",
  campanha: "/app/campaigns",
} as const;
