import { z } from "zod";
const nome = z
  .string()
  .trim()
  .min(2)
  .max(120)
  .regex(/^[^\p{C}]+$/u);
const hora = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const moeda = z.string().regex(/^[A-Z]{3}$/);
const item = z.strictObject({
  descricao: nome,
  quantidade: z.number().int().min(1).max(999),
  unitario_centavos: z.number().int().positive().max(100000000),
});
export const valorDaComanda = (itens: z.infer<typeof item>[]) =>
  itens.reduce((s, i) => s + i.quantidade * i.unitario_centavos, 0);
const fila = { contato: nome, servico: nome };
export const acoesInternas = [
  z.strictObject({ acao: z.literal("unir_fichas"), contato: nome, duplicada: nome }),
  z.strictObject({ acao: z.literal("registrar_recusa_de_ofertas"), contato: nome }),
  z.strictObject({
    acao: z.literal("alterar_secao_proposta"),
    nome: nome.max(80),
    secao: nome,
    texto: z.string().trim().min(1).max(1600),
  }),
  z.strictObject({ acao: z.literal("meu_idioma"), idioma: z.string().trim().min(2).max(12) }),
  z.strictObject({
    acao: z.literal("etiqueta_em_lote"),
    retomar: z.literal(true).optional(),
    etiqueta: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .transform((x) => x.toLowerCase()),
    operacao: z.enum(["adicionar", "remover"]),
    contatos: z
      .array(nome)
      .min(2)
      .max(25)
      .refine((v) => new Set(v.map((n) => n.normalize("NFC").toLowerCase())).size === v.length),
  }),
  z.strictObject({
    acao: z.literal("entrar_na_espera"),
    ...fila,
    confirmacao: z.string().trim().min(5).max(160),
  }),
  z.strictObject({ acao: z.literal("sair_da_espera"), ...fila }),
  z.strictObject({
    acao: z.literal("abrir_comanda"),
    retomar: z.literal(true).optional(),
    contato: nome,
    moeda,
    itens: z
      .array(item)
      .min(1)
      .max(12)
      .refine((v) => valorDaComanda(v) <= 2147483647),
  }),
  z.strictObject({
    acao: z.literal("contrato_fixo"),
    negocio: nome,
    moeda,
    valor_centavos: z.number().int().positive().max(999999999),
  }),
  z.strictObject({
    acao: z.literal("parcelas_de_honorarios"),
    retomar: z.literal(true).optional(),
    negocio: nome,
    moeda,
    parcelas: z
      .array(
        z.strictObject({
          vencimento: z.iso.date(),
          valor_centavos: z.number().int().positive().max(999999999),
        }),
      )
      .min(1)
      .max(24)
      .refine((v) => v.every((x, i) => !i || x.vencimento > v[i - 1]!.vencimento)),
  }),
  z.strictObject({ acao: z.literal("horarios_do_hotel"), hotel: nome, entrada: hora, saida: hora }),
  z.strictObject({
    acao: z.literal("situacao_da_ouvidoria"),
    protocolo: z.string().regex(/^OUV-[0-9]{8}-[0-9A-F]{8}$/),
    situacao: z.enum(["em_analise", "concluida"]),
  }),
  z.strictObject({
    acao: z.literal("roteiro_de_atendimento"),
    nome: nome.max(80),
    perguntas: z.array(z.string().trim().min(2).max(400)).min(1).max(16),
  }),
  z.strictObject({
    acao: z.literal("alterar_pergunta"),
    nome: nome.max(80),
    atual: z.string().trim().min(2).max(400),
    nova: z.string().trim().min(2).max(400),
  }),
  z.strictObject({
    acao: z.literal("editar_habilidade"),
    nome: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,79}$/),
    instrucao: z.string().trim().min(5).max(4000),
  }),
] as const;
export type Interna = z.infer<(typeof acoesInternas)[number]>;
export const destinosInternos = {
  meu_idioma: "/app/settings/profile",
  alterar_secao_proposta: "/app/settings/tenant/proposals/modelos",
  unir_fichas: "/app/contacts",
  registrar_recusa_de_ofertas: "/app/contacts",
  etiqueta_em_lote: "/app/contacts",
  entrar_na_espera: "/app/agenda/lista-de-espera",
  sair_da_espera: "/app/agenda/lista-de-espera",
  abrir_comanda: "/app/comandas",
  contrato_fixo: "/app/honorarios",
  parcelas_de_honorarios: "/app/honorarios",
  horarios_do_hotel: "/app/hotelaria/hoteis",
  situacao_da_ouvidoria: "/app/ouvidoria",
  roteiro_de_atendimento: "/app/ai/atendimento",
  alterar_pergunta: "/app/ai/atendimento",
  editar_habilidade: "/app/ai/skills",
} satisfies Record<Interna["acao"], string>;
export function interna(q: { acao: string }): q is Interna {
  return Object.hasOwn(destinosInternos, q.acao);
}
