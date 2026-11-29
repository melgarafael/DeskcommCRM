import { z } from "zod";

/** Apenas apresentação; nenhuma opção altera o sentido ou a execução da aresta. */
export const estiloConexaoSchema = z.enum(["angular", "suave", "fluida"]);
export type EstiloConexao = z.infer<typeof estiloConexaoSchema>;

export const estilosConexao: ReadonlyArray<{ id: EstiloConexao; nome: string }> = [
  { id: "angular", nome: "Angular (atual)" },
  { id: "suave", nome: "Curva suave" },
  { id: "fluida", nome: "Curva fluida" },
];

export function proximoEstiloConexao(atual: EstiloConexao): EstiloConexao {
  const indice = estilosConexao.findIndex((opcao) => opcao.id === atual);
  return estilosConexao[(indice + 1) % estilosConexao.length]!.id;
}

export function raioDaConexao(estilo: EstiloConexao): number {
  return estilo === "angular" ? 5 : estilo === "suave" ? 20 : 48;
}

export function visualDaConexao(estilo: EstiloConexao = "angular") {
  // Os canvases ligam saídas inferiores a entradas superiores, mesmo quando
  // os nós estão lado a lado. Bezier cria arcos para trás nessa disposição.
  // O mesmo roteamento ortogonal preserva as pontas e varia só a suavidade.
  return { type: "smoothstep" as const, pathOptions: { borderRadius: raioDaConexao(estilo) } };
}
