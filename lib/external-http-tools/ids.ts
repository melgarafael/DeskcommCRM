/**
 * O id de uma ferramenta HTTP externa dentro de `ai_agent_versions.tool_ids`:
 * `http_externo:<slug>`.
 *
 * Prefixo próprio pelo mesmo motivo do `mcp_externo:` (`lib/mcp/servidor-externo/ids.ts`):
 * `tool_ids` é validado contra o catálogo compilado em quatro pontos, e um id
 * novo sem marca seria recusado ali. A escolha é SEMPRE explícita — a ferramenta
 * não entra no turno por pacote nem por padrão.
 */
export const PREFIXO_TOOL_ID_HTTP_EXTERNO = "http_externo:";

const SLUG = /^[a-z][a-z0-9_]{1,47}$/;

export function toolIdHttpExterno(slug: string): string {
  return `${PREFIXO_TOOL_ID_HTTP_EXTERNO}${slug}`;
}

/** O slug contido no id, ou `null` quando não é escolha de ferramenta HTTP. */
export function lerToolIdHttpExterno(id: string): string | null {
  if (!id.startsWith(PREFIXO_TOOL_ID_HTTP_EXTERNO)) return null;
  const slug = id.slice(PREFIXO_TOOL_ID_HTTP_EXTERNO.length);
  return SLUG.test(slug) ? slug : null;
}

export function ehToolIdHttpExterno(id: string): boolean {
  return lerToolIdHttpExterno(id) !== null;
}

/** Os slugs escolhidos, na ordem do array e sem duplicatas. */
export function escolhasHttpExternas(toolIds: readonly string[]): string[] {
  const vistos = new Set<string>();
  for (const id of toolIds) {
    const slug = lerToolIdHttpExterno(id);
    if (slug !== null) vistos.add(slug);
  }
  return [...vistos];
}
