/** Visão mínima de tópicos para IA e detecção de conflitos de edição. */
import { z } from "zod";
import type { GrafoMental, TopicoMental } from "./estado";
import { blocoStudioSchema } from "../studio/blocos";
import { nomesEstiloConexao, type EstiloConexao } from "@/lib/visual/estilo-conexao";

export const estiloConexaoSchema = z.enum(Object.keys(nomesEstiloConexao) as EstiloConexao[]);

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const texto = z.string().trim().min(1).max(140);
const tom = z.enum(["neutro", "destaque", "suave", "informacao"]);
const forma = z.enum(["cartao", "arredondado", "capsula"]);
const tamanho = z.enum(["normal", "grande"]);
const posicao = z.number().finite().min(-15000).max(15000);
const dados = z.strictObject({
  label: texto,
  nota: z.string().max(800).optional(),
  tom: tom.optional(),
  forma: forma.optional(),
  tamanho: tamanho.optional(),
  bloco: blocoStudioSchema.optional(),
});

/** Projeção pequena e segura do grafo: não aceita campos arbitrários do React Flow. */
export const mapaParaIaSchema = z
  .strictObject({
    nodes: z
      .array(
        z.strictObject({ id, position: z.strictObject({ x: posicao, y: posicao }), data: dados }),
      )
      .max(60),
    edges: z
      .array(
        z.strictObject({
          source: id,
          target: id,
          visual_style: estiloConexaoSchema.optional(),
          sourceHandle: z
            .enum([
              "saida-direita",
              "saida-superior",
              "saida-inferior",
              "saida-inferior-esquerda",
              "saida-inferior-direita",
            ])
            .optional(),
          targetHandle: z.enum(["entrada-esquerda", "entrada-inferior"]).optional(),
        }),
      )
      .max(120),
  })
  .superRefine((grafo, ctx) => {
    const ids = new Set(grafo.nodes.map((no) => no.id));
    if (ids.size !== grafo.nodes.length)
      ctx.addIssue({ code: "custom", message: "IDs de tópicos duplicados" });
    const chaves = new Set<string>();
    for (const e of grafo.edges) {
      if (!ids.has(e.source) || !ids.has(e.target) || e.source === e.target)
        ctx.addIssue({ code: "custom", message: "Conexão inválida" });
      const chave = `${e.source}:${e.target}`;
      if (chaves.has(chave)) ctx.addIssue({ code: "custom", message: "Conexão duplicada" });
      chaves.add(chave);
    }
  });

export type MapaParaIa = z.infer<typeof mapaParaIaSchema>;

/** Mesmo snapshot é usado no cliente para detectar alterações durante a resposta. */
export function projetarMapa(grafo: GrafoMental): MapaParaIa {
  return {
    nodes: grafo.nodes.map((no) => ({
      id: no.id,
      position: { x: no.position.x, y: no.position.y },
      data: {
        label: no.data.label,
        ...(no.data.nota !== undefined ? { nota: no.data.nota } : {}),
        ...(no.data.tom !== undefined ? { tom: no.data.tom } : {}),
        ...(no.data.forma !== undefined ? { forma: no.data.forma } : {}),
        ...(no.data.tamanho !== undefined ? { tamanho: no.data.tamanho } : {}),
        ...(no.data.bloco !== undefined ? { bloco: no.data.bloco } : {}),
      },
    })),
    edges: grafo.edges.map((e) => ({
      source: e.source,
      target: e.target,
      ...(e.data?.visual_style ? { visual_style: e.data.visual_style as EstiloConexao } : {}),
      ...(e.sourceHandle === "saida-direita" ||
      e.sourceHandle === "saida-superior" ||
      e.sourceHandle === "saida-inferior" ||
      e.sourceHandle === "saida-inferior-esquerda" ||
      e.sourceHandle === "saida-inferior-direita"
        ? { sourceHandle: e.sourceHandle }
        : {}),
      ...(e.targetHandle === "entrada-esquerda" || e.targetHandle === "entrada-inferior"
        ? { targetHandle: e.targetHandle }
        : {}),
    })),
  };
}

export function reconstruirMapa(entrada: MapaParaIa): GrafoMental {
  return {
    nodes: entrada.nodes.map((n): TopicoMental => ({
      id: n.id,
      type: "topico",
      position: n.position,
      data: n.data,
    })),
    edges: entrada.edges.map((e) => ({
      id: `mapa-${e.source}-${e.target}`,
      source: e.source,
      target: e.target,
      type: "smoothstep",
      ...(e.visual_style ? { data: { visual_style: e.visual_style } } : {}),
      ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
      ...(e.targetHandle ? { targetHandle: e.targetHandle } : {}),
    })),
  };
}
