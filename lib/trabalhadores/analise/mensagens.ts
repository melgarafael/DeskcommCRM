import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { ModoDeLeitura } from "../contratos";
import { ler, type TarefaDaAnalise } from "./banco";

/**
 * O que conta como fala que chegou ao outro lado: sem reação, aviso do sistema, histórico importado nem
 * mensagem que não saiu. A ordem é `(created_at, id)`: `sent_at` vem do canal e chega fora de ordem.
 */
export function mensagensLegiveis(admin: SupabaseClient, orgId: string, colunas: string, contarTudo = false) {
  return admin
    .from("messages")
    .select(colunas, contarTudo ? { count: "exact" } : undefined)
    .eq("organization_id", orgId)
    .not("type", "in", "(reaction,system)")
    .not("status", "in", "(queued,sending,failed)")
    .or("metadata->>historico_importado.is.null,metadata->>historico_importado.neq.true");
}

/** Só as que esta tarefa pode ler: até o corte e, fora da leitura contínua, enviadas dentro do período. */
export function mensagensDaTarefa(admin: SupabaseClient, orgId: string, tarefa: TarefaDaAnalise, colunas: string, contarTudo = false) {
  const consulta = mensagensLegiveis(admin, orgId, colunas, contarTudo).lt("created_at", tarefa.corte_em);
  return tarefa.modo_de_leitura === "continua"
    ? consulta
    : consulta.gte("sent_at", tarefa.periodo_inicio).lt("sent_at", tarefa.periodo_fim);
}

/** Os limites de cima de `mensagensDaTarefa`, ao contrário: a mensagem veio depois do que a tarefa podia ler. */
export const veioDepoisDe = (
  tarefa: { corte_em: string; periodo_fim: string; modo_de_leitura: ModoDeLeitura }, m: { created_at: string; sent_at: string },
): boolean => m.created_at >= tarefa.corte_em || (tarefa.modo_de_leitura !== "continua" && m.sent_at >= tarefa.periodo_fim);

/** Posição de uma mensagem. O carimbo fica como texto do banco: `Date` perderia os microssegundos. */
export interface Ponto {
  created_at: string;
  id: string;
}
export const vemDepois = (a: Ponto, b: Ponto): boolean =>
  a.created_at === b.created_at ? a.id > b.id : a.created_at > b.created_at;
export async function pontosDe(admin: SupabaseClient, orgId: string, ids: readonly string[]): Promise<Map<string, Ponto>> {
  const unicos = [...new Set(ids)];
  const pontos = new Map<string, Ponto>();
  for (let i = 0; i < unicos.length; i += 100) {
    const linhas = await ler<Ponto[]>(
      "pontos da leitura",
      admin.from("messages").select("id, created_at").eq("organization_id", orgId).in("id", unicos.slice(i, i + 100)),
    );
    for (const l of linhas) pontos.set(l.id, l);
  }
  return pontos;
}
/** Literal do PostgREST para "depois deste ponto". */
export const depoisDe = (p: Ponto): string => `created_at.gt.${p.created_at},and(created_at.eq.${p.created_at},id.gt.${p.id})`;

export const ID_ZERO = "00000000-0000-0000-0000-000000000000";
/** Quanto se relê antes do marco: pega edição, apagamento e o que chegou ao banco fora de ordem. */
export const SOBREPOSICAO_MS = 10 * 60_000;
export const antesDoMarco = (criadaEm: string): string => new Date(Date.parse(criadaEm) - SOBREPOSICAO_MS).toISOString();

export interface Vista extends Ponto {
  edited_at: string | null;
  revoked_at: string | null;
}
/** Resumo do que já foi visto na sobreposição. Mudança posterior a `vistaEm` não conta como vista. */
export function impressaoDe(vistas: readonly Vista[], vistaEm: string | null): string {
  const ate = vistaEm === null ? Infinity : Date.parse(vistaEm);
  const visto = (em: string | null) => (em !== null && Date.parse(em) <= ate ? String(Date.parse(em)) : "");
  const partes = [...vistas]
    .sort((a, b) => (vemDepois(a, b) ? 1 : -1))
    .map((m) => `${m.id}|${visto(m.edited_at)}|${visto(m.revoked_at)}`);
  return createHash("sha256").update(partes.join("\n")).digest("hex");
}
