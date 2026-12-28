import { z } from "zod";
import { parte } from "./modelos-schema";
import { alvoDoNegocio } from "../catalogo/responsavel-do-negocio-schema";
const pedido = alvoDoNegocio
  .omit({ regra: true })
  .extend({ modelo: z.string().trim().min(1).max(180) });
export const pedidoDeAplicacao = z.strictObject({ aplicacoes: z.array(pedido).min(1).max(12) });
export type PedidoDeAplicacao = z.infer<typeof pedidoDeAplicacao>;
export const aplicarModelo = z.strictObject({
  tipo: z.literal("aplicar_modelo"),
  id: z.uuid(),
  instante: z.iso.datetime(),
  base: z.string().length(64),
  modelo: z.string().trim().min(1).max(64),
  nome: z.string(),
  negocio: z.uuid(),
  titulo: z.string(),
  contatoId: z.uuid(),
  pessoa: z.string(),
  dono: z.uuid(),
  vendedor: z.string(),
  versao: z.string(),
  tarefas: z.array(parte.extend({ descricao: z.string().nullable() })).min(1),
});
export type Aplicacao = z.infer<typeof aplicarModelo>;
