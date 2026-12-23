/**
 * Épico Operação Visível (F1) — central de avisos do agente.
 * GET → agent_inbox_items da org (default: abertos). Abertos: os mais graves
 * primeiro e, entre iguais, os mais recentes; resolvidos/todos: mais recente
 * primeiro (é histórico, não fila).
 * Itens de plataforma (organization_id null) são do operador do sistema, não
 * do tenant — nunca entram aqui.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { avisoVisivelPara, PAPEL_MINIMO_DA_CENTRAL, resolverDestinosDosAvisos } from "@/lib/ai/inbox-destino";
import { resolverNegocioDosAvisos } from "@/lib/ai/inbox-negocio";
import { anexarLinkDePagamento } from "@/lib/cobranca/central";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

/** Ordem da fila aberta: a camada de cima sai inteira antes da seguinte. */
const GRAVIDADES = ["critical", "warn", "info"] as const;

const querySchema = z.object({
  status: z.enum(["open", "ack", "resolved", "all"]).default("open"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole(PAPEL_MINIMO_DA_CENTRAL, { requestId, resource: "agent_inbox_items" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org } = authz;
  // Aviso com destinatário (0689) só aparece para ele — na lista E no sino.
  const visivel = avisoVisivelPara(authz.user.id);

  const parsed = querySchema.safeParse(
    Object.fromEntries(new URL(req.url).searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }
  const { status, limit } = parsed.data;

  // A sessão lê: o aviso de um cliente segue a visibilidade do que aponta (`fn_aviso_ao_alcance`).
  const leitor = await createClient();
  const buscar = (severity?: (typeof GRAVIDADES)[number]) => {
    let query = leitor
      .from("agent_inbox_items")
      .select("id, kind, severity, title, body, ref_kind, ref_id, negocios, status, created_at")
      .eq("organization_id", org.orgId)
      .or(visivel)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (status !== "all") query = query.eq("status", status);
    if (severity) query = query.eq("severity", severity);
    return query;
  };
  // Ordenar em memória os N mais recentes esconderia um crítico mais antigo
  // que não coube nos N: a fila aberta é buscada POR CAMADA de gravidade.
  // ponytail: até 3×limit linhas lidas para devolver `limit`; consulta
  // sequencial que para quando enche, se um dia pesar.
  const resultados = await Promise.all(
    status === "open" ? GRAVIDADES.map((g) => buscar(g)) : [buscar()],
  );
  if (resultados.some((r) => r.error)) {
    return fail("internal_error", t("Falha ao carregar os avisos."), 500, { requestId });
  }
  const data = resultados.flatMap((r) => r.data ?? []).slice(0, limit);

  const { count: openCount, error: erroDaContagem } = await leitor
    .from("agent_inbox_items")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", org.orgId)
    .or(visivel)
    .eq("status", "open");
  // Contagem que falhou não é zero aviso.
  if (erroDaContagem) {
    return fail("internal_error", t("Falha ao carregar os avisos."), 500, { requestId });
  }

  // O idioma é o de QUEM LÊ: o título do aviso de negócio parado é montado aqui,
  // com o nome do negócio resolvido ao vivo (o aviso não guarda nome — #5238).
  const comDestino = await resolverDestinosDosAvisos(leitor, org.orgId, org.role, data, authz.user.idioma);
  // #5351: a tarefa e a conversa do negócio são traduzidas aqui, no lote, para
  // que a tela agrupe avisos E tarefas do mesmo negócio. A lista continua 1:1
  // com `agent_inbox_items` — o sino e o som leem esta mesma resposta.
  const comNegocio = await resolverNegocioDosAvisos(leitor, org.orgId, comDestino);
  const items = await anexarLinkDePagamento(createAdminClient(), org.orgId, org.role, comNegocio);
  return ok({ items, open_count: openCount ?? 0 }, { requestId });
}
