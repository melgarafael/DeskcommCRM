import { z } from "zod";
import { PRIORIDADES_DA_TAREFA, SITUACOES_DA_TAREFA } from "@/lib/tarefas/tipos";

const titulo = z.string().trim().min(1).max(255);
const prioridade = z.enum(PRIORIDADES_DA_TAREFA);
const situacao = z.enum(SITUACOES_DA_TAREFA);
const nome = z.string().trim().min(1).max(255);
export const consultaTarefas = z.strictObject({
  titulo: titulo.nullable(),
  de: z.enum(["minhas", "equipe", "sem_responsavel", "pessoa"]),
  pessoa: nome.nullable(),
  situacao: z.enum(["todas", "abertas", "atrasadas", ...SITUACOES_DA_TAREFA]),
});
export const ajusteTarefa = z.strictObject({
  tipo: z.literal("editar_tarefa"),
  referencia: z.uuid(),
  novo_titulo: titulo.nullable(),
  situacao: situacao.nullable(),
  prioridade: prioridade.nullable(),
  atribuir: z
    .discriminatedUnion("para", [
      z.strictObject({ para: z.literal("pessoa"), nome }),
      z.strictObject({ para: z.literal("mim") }),
      z.strictObject({ para: z.literal("ninguem") }),
    ])
    .nullable(),
  prazo: z
    .discriminatedUnion("acao", [
      z.strictObject({ acao: z.literal("remover") }),
      z.strictObject({
        acao: z.literal("definir"),
        dia: z.iso.date(),
        hora: z.iso.time({ precision: -1 }),
      }),
    ])
    .nullable(),
});
const campos = z.strictObject({
  titulo,
  situacao,
  prioridade,
  prazo: z.iso.datetime().nullable(),
  responsavel: z.strictObject({ id: z.uuid(), nome }).nullable(),
});
export const passoEditarTarefa = z.strictObject({
  tipo: z.literal("editar_tarefa"),
  id: z.uuid(),
  operacao: z.uuid(),
  versao: z.string(),
  fichaId: z.uuid().nullable(),
  pessoa: nome.nullable(),
  negocioId: z.uuid().nullable(),
  negocio: titulo.nullable(),
  antes: campos,
  depois: campos,
});
export type PassoEditarTarefa = z.infer<typeof passoEditarTarefa>;
export type AjusteTarefa = z.infer<typeof ajusteTarefa>;
