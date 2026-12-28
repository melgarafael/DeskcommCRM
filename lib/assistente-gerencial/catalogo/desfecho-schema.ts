import { z } from "zod";

const nota = z.string().trim().min(1).max(2000);
export const pedidoDesfecho = z.discriminatedUnion("acao", [
  z.strictObject({ acao: z.enum(["encerrar_conversa", "reabrir_conversa"]), conversa: z.uuid() }),
  z.strictObject({ acao: z.literal("encerrar_caso"), conversa: z.uuid(), caso: z.uuid(), nota }),
]);
export const passoDesfecho = z.strictObject({
  tipo: z.literal("desfecho"),
  operacao: z.uuid(),
  id: z.uuid(),
  fichaId: z.uuid(),
  pessoa: z.string(),
  canal: z.string(),
  versao: z.string(),
  revisao: z.number().int().positive(),
  estado: z.string(),
  ultimaEntrada: z.string().nullable(),
  dono: z.uuid().nullable(),
  setor: z.uuid().nullable(),
  efeito: z.discriminatedUnion("acao", [
    z.strictObject({ acao: z.enum(["encerrar_conversa", "reabrir_conversa"]) }),
    z.strictObject({
      acao: z.literal("encerrar_caso"),
      caso: z.uuid(),
      titulo: z.string(),
      versao: z.string(),
      nota,
    }),
  ]),
});
export type Desfecho = z.infer<typeof passoDesfecho>;
