/**
 * Quais ferramentas do turno são LEITURA de um servidor MCP externo (#2147).
 *
 * A prévia (teste do agente e rascunho do modo assistido, `preview.ts`) só
 * reconhece o catálogo compilado; a remota chega com o nome que o servidor
 * anuncia. Decidir pelo NOME — ou só pela marca `mcp_externo:leitura:<nome>`
 * do `tool_ids` — deixaria passar uma remota que o servidor não declarou
 * `readOnlyHint`, ou uma ferramenta nativa com o mesmo nome. Por isso a marca
 * vai no OBJETO que `pickToolsFromMcp` montou, e só quando a definição saiu com
 * `category: "read"` (as duas metades de `lib/mcp/tools/externo.ts` — a marca
 * do administrador E `declarouSomenteLeitura`, de `./chamada.ts`).
 *
 * A marca é por IDENTIDADE: uma cópia do objeto (`{ ...ferramenta }`) não está
 * no conjunto e continua recusada, e a política só a consulta quando o nome não
 * existe no catálogo nativo (`!catalog`). #4317 usa o mesmo contrato no laço dos
 * servidores MCP do PRÓPRIO agente (migration 9095).
 */
const leituras = new WeakSet<object>();

export function marcarLeituraRemota<T extends object>(ferramenta: T): T {
  leituras.add(ferramenta);
  return ferramenta;
}

export function ehLeituraRemota(ferramenta: unknown): boolean {
  return typeof ferramenta === "object" && ferramenta !== null && leituras.has(ferramenta);
}

/**
 * As leituras que o administrador marcou como "Resposta pronta". Mesmo contrato, por identidade:
 * o turno acha a ferramenta pela marca, nunca pelo nome que um servidor de terceiro anuncia.
 */
const respostasProntas = new WeakSet<object>();

export function marcarRespostaPronta<T extends object>(ferramenta: T): T {
  respostasProntas.add(ferramenta);
  return ferramenta;
}

export function ehRespostaPronta(ferramenta: unknown): boolean {
  return typeof ferramenta === "object" && ferramenta !== null && respostasProntas.has(ferramenta);
}
