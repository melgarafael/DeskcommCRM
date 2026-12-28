import { LIMITES_DO_PLANO as limites } from "@/lib/tarefas/limites-do-plano";
import { PRIORIDADES_DA_TAREFA } from "@/lib/tarefas/tipos";
import { z } from "zod";
export const parte = z.strictObject({
  titulo: z.string().trim().min(1).max(limites.tituloDoPasso),
  vence_em_dias: z.number().int().min(0).max(limites.venceEmDias),
  prioridade: z.enum(PRIORIDADES_DA_TAREFA),
});
const modelo = z.strictObject({
  nome: z.string().trim().min(1).max(limites.nome),
  passos: z.array(parte).min(1).max(limites.passos),
});
export const pedidoDeModelos = z.strictObject({ modelos: z.array(modelo).min(1).max(12) });
export const modelosDeTarefas = z.strictObject({
  tipo: z.literal("modelos_de_tarefas"),
  id: z.uuid(),
  instante: z.iso.datetime(),
  base: z.string().length(64),
  esperado: z.string().length(64),
  modelos: z
    .array(modelo.extend({ id: z.uuid() }))
    .min(1)
    .max(12),
});
export type Modelos = z.infer<typeof modelosDeTarefas>;
export type PedidoDeModelos = z.infer<typeof pedidoDeModelos>;
