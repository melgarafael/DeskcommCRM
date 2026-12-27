import { z } from "zod";

const periodo = z.union([z.literal(7), z.literal(30), z.literal(90)]);
export const blocoDisponivelSchema = z.discriminatedUnion("tipo", [
  z.strictObject({
    tipo: z.literal("indicadores"),
    metrica: z.enum(["total", "abertos", "ganhos", "perdidos"]),
    periodo,
  }),
  z.strictObject({
    tipo: z.literal("oportunidades"),
    status: z.enum(["open", "won", "lost"]),
    periodo,
    etapaId: z.uuid().optional(),
    responsavelId: z.uuid().optional(),
    semAtualizacaoDias: z.union([z.literal(7), z.literal(14), z.literal(30)]).optional(),
  }),
  z.strictObject({
    tipo: z.literal("meta_ads"),
    periodo,
    contaId: z
      .string()
      .regex(/^act_\d+$/)
      .optional(),
    campanhaId: z.string().max(100).optional(),
  }),
  z.strictObject({
    tipo: z.literal("plano"),
    objetivo: z.string().max(140),
    etapas: z.array(z.string().trim().min(1).max(160)).max(8),
    prioridade: z.enum(["baixa", "normal", "alta"]),
    status: z.enum(["planejado", "em_andamento", "concluido"]),
    responsavel: z.string().max(100).optional(),
    prazo: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    observacoes: z.string().max(500).optional(),
  }),
]);

// Os espaços salvos preservam blocos antigos, mesmo fora dos menus e das propostas da IA.
export const blocoStudioSchema = z.discriminatedUnion("tipo", [
  ...blocoDisponivelSchema.options,
  z.strictObject({ tipo: z.literal("google_ads"), periodo }),
]);
export type BlocoStudio = z.infer<typeof blocoStudioSchema>;
export type TipoBlocoStudio = z.infer<typeof blocoDisponivelSchema>["tipo"];

export const bibliotecaStudio: ReadonlyArray<{
  tipo: TipoBlocoStudio;
  categoria: string;
  nome: string;
  descricao: string;
}> = [
  {
    tipo: "indicadores",
    categoria: "Dados",
    nome: "Indicador CRM",
    descricao: "Contagem real de oportunidades",
  },
  {
    tipo: "oportunidades",
    categoria: "CRM",
    nome: "Oportunidades",
    descricao: "Negócios com acesso autorizado",
  },
  {
    tipo: "meta_ads",
    categoria: "Marketing",
    nome: "Meta Ads",
    descricao: "Leitura de campanhas, se conectado",
  },
  {
    tipo: "plano",
    categoria: "Planejamento",
    nome: "Plano de ação",
    descricao: "Plano salvo com o espaço, sem criar tarefas no CRM",
  },
];

export function blocoInicial(
  tipo: TipoBlocoStudio,
  objetivoPlano = "Novo plano de ação",
): BlocoStudio {
  switch (tipo) {
    case "indicadores":
      return { tipo, metrica: "abertos", periodo: 30 };
    case "oportunidades":
      return { tipo, status: "open", periodo: 30 };
    case "meta_ads":
      return { tipo, periodo: 30 };
    case "plano":
      return {
        tipo,
        objetivo: objetivoPlano,
        etapas: [],
        prioridade: "normal",
        status: "planejado",
      };
  }
}
