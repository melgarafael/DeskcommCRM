import "server-only";
import { randomUUID } from "node:crypto";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { montarRevisao } from "./plano";
import { Impedimento, type ContextoPlano } from "./preparar-plano";
import { prepararEtapa } from "./etapa-do-funil";
import { prepararVersao } from "./versao-do-agente";
import type { Etapa, Versao } from "./mudancas-schema";
export async function proporMudanca(c: ContextoPlano, pedido: Etapa["pedido"] | Versao["pedido"]) {
  if (!(await catalogoDoOperador(c)).some((x) => x.id === pedido.acao))
    throw new Impedimento("Sem permissão para esta operação.");
  const passo =
    "funil" in pedido ? await prepararEtapa(c, pedido) : await prepararVersao(c, pedido);
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    fuso: "UTC",
    publico: null,
    vence: new Date(Date.now() + 900000).toISOString(),
    passos: [passo],
    conferidos: [],
  });
}
