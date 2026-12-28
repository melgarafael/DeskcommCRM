import { z } from "zod";
const conversa = z.union([z.uuid(), z.literal("selecionada")]);
const texto = z.string().trim().min(1);
const nome = texto.max(200);
const lista = {
  pessoa: nome.nullable(),
  situacao: z
    .string()
    .trim()
    .regex(/^[a-z_]{2,50}$/)
    .nullable(),
};
const nota = texto.max(2000);
const valores = z
  .array(z.strictObject({ chave: z.string().regex(/^[a-z_]{1,40}$/), valor: texto.max(500) }))
  .max(20);
export const consultaAtendimento = z.discriminatedUnion("fonte", [
  z.strictObject({ fonte: z.enum(["listar", "contar"]), ...lista }),
  z.strictObject({
    fonte: z.enum(["conversa", "turnos_da_ia", "historico", "casos_da_conversa"]),
    conversa,
  }),
  z.strictObject({ fonte: z.literal("caso"), conversa, caso: z.uuid() }),
  z.strictObject({ fonte: z.enum(["fila", "disponiveis", "respostas"]) }),
  z.strictObject({ fonte: z.literal("preencher"), conversa, modelo: z.uuid(), valores }),
]);
export const pedidoAtendimento = z.discriminatedUnion("acao", [
  z.strictObject({
    acao: z.literal("rascunho_inbox"),
    conversa,
    texto: texto.max(4096).nullable(),
    preenchimento: z.uuid().nullable(),
  }),
  z.strictObject({ acao: z.literal("arquivo_inbox"), conversa }),
  z.strictObject({
    acao: z.enum(["anotar_caso", "resolver_caso"]),
    conversa,
    caso: z.uuid(),
    nota,
  }),
]);
export const passoInbox = z.strictObject({
  tipo: z.literal("apoio_inbox"),
  id: z.uuid(),
  operacao: z.uuid(),
  contatoId: z.uuid(),
  pessoa: texto,
  canal: texto,
  versao: texto,
  revisao: z.number().int(),
  entrada: z.string().nullable(),
  efeito: z.discriminatedUnion("acao", [
    z.strictObject({
      acao: z.literal("rascunho_inbox"),
      texto: texto.max(4096),
      modelo: z.strictObject({ id: z.uuid(), titulo: texto, versao: z.uuid(), valores }).nullable(),
    }),
    z.strictObject({ acao: z.literal("arquivo_inbox") }),
    z.strictObject({
      acao: z.enum(["anotar_caso", "resolver_caso"]),
      caso: z.uuid(),
      titulo: texto,
      estado: texto,
      versao: texto,
      ultimo: z.uuid().nullable(),
      nota,
    }),
  ]),
});
export type PassoInbox = z.infer<typeof passoInbox>;
export type ConsultaAtendimento = z.infer<typeof consultaAtendimento>;
export type PedidoAtendimento = z.infer<typeof pedidoAtendimento>;
