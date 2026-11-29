import { z } from "zod";
import { mapaParaIaSchema } from "@/lib/assistente-gerencial/mapa/projecao";
import { estiloConexaoSchema } from "@/lib/visual/estilo-conexao";

export const espacoStudioSchema = z.strictObject({
  name: z.string().trim().min(1).max(140),
  graph: mapaParaIaSchema,
  viewport: z.strictObject({
    x: z.number().finite(),
    y: z.number().finite(),
    zoom: z.number().finite().min(0.25).max(2),
  }),
  connection_style: estiloConexaoSchema,
});
export type EspacoStudioEntrada = z.infer<typeof espacoStudioSchema>;
export type EspacoStudioSalvo = EspacoStudioEntrada & {
  id: string;
  created_at: string;
  updated_at: string;
};
