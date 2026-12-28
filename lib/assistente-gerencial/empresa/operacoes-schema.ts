import { acoesInternas, destinosInternos } from "./internas-schema";
import { DENSIDADES } from "@/lib/aparencia/ajustes";
import { TODOS_OS_TIPOS_DE_LINK } from "@/lib/leads/tipos-por-organizacao";
import { z } from "zod";
import { TIPOS_DE_SERVICO, UNIDADES_DE_COBRANCA } from "@/lib/catalogo/servicos";
const nome = z
  .string()
  .trim()
  .min(2)
  .max(140)
  .regex(/^[^\p{C}]+$/u);
const moeda = z.string().regex(/^[A-Z]{3}$/);
const papel = z.enum(["viewer", "agent", "ai_operator", "manager"]);
const valor = z.number().int().min(1).max(999999999);
const lote = z
  .string()
  .trim()
  .min(3)
  .max(52)
  .regex(/^[a-zA-Z0-9_-]+$/);
const comandoDeEquipe = z.strictObject({
  acao: z.literal("acesso_da_equipe"),
  pessoa: nome,
  operacao: z.enum(["revogar", "reativar"]),
});

const marca = z.strictObject({
  acao: z.literal("ajustar_marca"),
  campo: z.enum(["app_name", "accent_hex", "accent_dark_hex"]),
  valor: nome.max(120).nullable(),
});
const passoCadencia = z.discriminatedUnion("tipo", [
  z.strictObject({
    tipo: z.literal("email"),
    assunto: z.string().trim().min(1).max(200),
    corpo: z.string().trim().min(1).max(4000),
    mesma_conversa: z.boolean(),
  }),
  z.strictObject({ tipo: z.literal("espera"), dias_uteis: z.number().int().min(1).max(365) }),
  z.strictObject({
    tipo: z.literal("tarefa"),
    titulo: nome,
    prazo_dias: z.number().int().min(0).max(365),
  }),
]);
const cadencia = z.strictObject({
  acao: z.literal("criar_cadencia"),
  nome,
  passos: z.array(passoCadencia).min(1).max(12),
});
export const tarefasNativas = z.discriminatedUnion("acao", [
  ...acoesInternas,
  comandoDeEquipe,
  z.strictObject({
    acao: z.literal("estado_alerta"),
    titulo: nome,
    operacao: z.enum(["ciente", "resolver", "reabrir"]),
  }),
  z.strictObject({
    acao: z.literal("criar_modelo_proposta"),
    nome: nome.max(80),
    secoes: z
      .array(z.strictObject({ titulo: nome.max(120), texto: z.string().trim().min(1).max(1600) }))
      .min(1)
      .max(8),
  }),
  z.strictObject({
    acao: z.literal("cadastrar_pessoa"),
    nome,
    empresa: nome,
    cargo: nome.nullable(),
    departamento: nome.nullable(),
    decide: z.boolean(),
  }),
  z.strictObject({ acao: z.literal("densidade_da_tela"), densidade: z.enum(DENSIDADES) }),
  z.strictObject({
    acao: z.literal("meus_lembretes"),
    minutos: z.union([z.literal(15), z.literal(60), z.literal(1440)]),
  }),
  z.strictObject({
    acao: z.literal("tipos_de_link"),
    tipos: z
      .array(z.enum(TODOS_OS_TIPOS_DE_LINK))
      .min(1)
      .max(TODOS_OS_TIPOS_DE_LINK.length)
      .refine((t) => new Set(t).size === t.length),
  }),
  z.strictObject({
    acao: z.literal("prazo_de_etapa_parada"),
    regra: nome,
    dias: z.number().int().min(1).max(3650),
  }),
  marca,
  cadencia,
  z.strictObject({
    acao: z.literal("importar_empresas"),
    lote,
    empresas: z
      .array(z.strictObject({ nome, cnpj: z.string().regex(/^[0-9A-Z]{12}[0-9]{2}$/) }))
      .min(1)
      .max(25),
  }),
  z.strictObject({ acao: z.literal("desfazer_importacao"), lote }),
  z.strictObject({
    acao: z.literal("criar_etapa"),
    funil: nome,
    nome: nome.max(80),
    horas: z.number().int().min(1).max(8760).nullable(),
  }),
  z.strictObject({
    acao: z.literal("registrar_venda"),
    negocio: nome,
    valor_centavos: valor,
    moeda,
    dia: z.iso.date(),
  }),
  z.strictObject({ acao: z.literal("alterar_papel"), pessoa: nome, papel }),
  z.strictObject({
    acao: z.literal("cadastrar_servico"),
    nome: nome,
    codigo: nome.max(60),
    valor_centavos: valor,
    moeda,
    tipo: z.enum(TIPOS_DE_SERVICO),
    unidade: z.enum(UNIDADES_DE_COBRANCA),
    prazo_dias_uteis: z.number().int().min(1).max(3650).nullable(),
  }),
]);
export type TarefaNativa = z.infer<typeof tarefasNativas>;
export const pedidoNativo = z.strictObject({ operacoes: z.array(tarefasNativas).min(1).max(12) });
export const passoNativo = z.strictObject({
  tipo: z.literal("operacao_empresa"),
  id: z.uuid(),
  instante: z.iso.datetime(),
  pedido: tarefasNativas,
  alvo: z.uuid(),
  anterior: papel.nullable(),
  resultado_esperado: z.string().length(64).optional(),
  valor_anterior: z.string().max(120).nullable().optional(),
  quantidade: z.number().int().min(1).max(25).optional(),
  afetadas: z.array(nome).max(25).optional(),
  base: z.string().length(64),
});
export type PassoNativo = z.infer<typeof passoNativo>;
export const destinosNativos: Record<TarefaNativa["acao"], string> = {
  ...destinosInternos,
  estado_alerta: "/app/ai/inbox",
  criar_modelo_proposta: "/app/settings/tenant/proposals/modelos",
  cadastrar_pessoa: "/app/people",
  criar_etapa: "/app/settings/tenant/pipelines",
  registrar_venda: "/app/vendas",
  importar_empresas: "/app/imports",
  desfazer_importacao: "/app/imports",
  alterar_papel: "/app/team",
  cadastrar_servico: "/app/servicos",
  criar_cadencia: "/app/cadencias",
  ajustar_marca: "/app/settings/marca",
  tipos_de_link: "/app/settings/links-de-contato",
  densidade_da_tela: "/app/settings/aparencia",
  meus_lembretes: "/app/settings/notifications",
  prazo_de_etapa_parada: "/app/settings/followup-por-etapa",
  acesso_da_equipe: "/app/team",
};
