/**
 * Os CAMPOS do material da empresa — a régua que o cadastro (`POST
 * /api/v1/materiais`) e a edição (`PATCH /api/v1/materiais/:id`) compartilham.
 *
 * Moram aqui, e não em cada rota, porque um limite diferente nas duas portas
 * deixaria cadastrar um material que depois não pode ser salvo. A régua do
 * ARQUIVO (tipo e tamanho) continua em `materiais.ts`, que é puro; este módulo
 * traz Zod e consulta banco.
 */
import { z } from "zod";

import type { createAdminClient } from "@/lib/supabase/admin";

/** O mesmo teto da descrição da ferramenta: `quando_enviar` é frase, não parágrafo. */
const QUANDO_ENVIAR_MAXIMO = 140;

/** O CHECK da tabela: 1..200 caracteres depois do `btrim`. */
const NOME_MAXIMO = 200;

export const nomeSchema = z.string().trim().min(1).max(NOME_MAXIMO);
export const quandoEnviarSchema = z.string().trim().max(QUANDO_ENVIAR_MAXIMO);
export const agentesSchema = z.array(z.string().uuid()).max(50);

/**
 * Todos estes agentes são DESTA organização?
 *
 * Confere antes de escrever: o trigger da 9222 recusaria o vínculo com agente de
 * outra empresa, mas a recusa chegaria como 500 sem nome. `erro` separa "não
 * consegui perguntar" de "não são" — são respostas diferentes para quem opera.
 */
export async function conferirAgentesDaOrganizacao(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  agentes: readonly string[],
): Promise<{ ok: true } | { ok: false; erro: string | null }> {
  if (agentes.length === 0) return { ok: true };
  const { data, error } = await admin
    .from("ai_agents")
    .select("id")
    .eq("organization_id", orgId)
    .in("id", [...agentes]);
  if (error) return { ok: false, erro: error.message };
  const achados = new Set((data ?? []).map((a: { id: string }) => a.id));
  return agentes.every((id) => achados.has(id)) ? { ok: true } : { ok: false, erro: null };
}
