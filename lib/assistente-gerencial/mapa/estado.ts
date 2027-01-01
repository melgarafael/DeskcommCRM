import type { Edge, Node } from "@xyflow/react";
import type { BlocoStudio } from "../studio/blocos";

/** Apenas conteúdo visual: NUNCA converter estes nós em ações executáveis do CRM. */
export type TomTopico = "neutro" | "destaque" | "suave" | "informacao";
export type FormaTopico = "cartao" | "arredondado" | "capsula";
export type TamanhoTopico = "normal" | "grande";
export type TopicoMental = Node<
  {
    label: string;
    nota?: string;
    tom?: TomTopico;
    forma?: FormaTopico;
    tamanho?: TamanhoTopico;
    bloco?: BlocoStudio;
  },
  "topico"
>;

export type GrafoMental = { nodes: TopicoMental[]; edges: Edge[] };

export function criarTopicoCentral(label = "Ideia central"): TopicoMental {
  return {
    id: "topico-central",
    type: "topico",
    position: { x: 300, y: 200 },
    data: { label },
  };
}
