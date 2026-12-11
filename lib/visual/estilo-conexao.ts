const estilosConexao = ["angular", "suave", "fluida"] as const;
export type EstiloConexao = (typeof estilosConexao)[number];

export const nomesEstiloConexao: Record<EstiloConexao, string> = {
  angular: "Angular (atual)",
  suave: "Curva suave",
  fluida: "Curva fluida",
};

export function proximoEstiloConexao(atual: EstiloConexao): EstiloConexao {
  return estilosConexao[(estilosConexao.indexOf(atual) + 1) % estilosConexao.length]!;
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
