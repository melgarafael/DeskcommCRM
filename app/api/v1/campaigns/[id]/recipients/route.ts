/**
 * GET /api/v1/campaigns/:id/recipients — quem recebeu, quem não, e por quê.
 *
 * Paginação keyset server-side: uma campanha de 5.000 não vira 5.000 linhas no
 * browser. O telefone NÃO volta nesta lista — quem opera reconhece a pessoa pelo
 * nome, e devolver o número de todo mundo numa tela de acompanhamento espalha
 * PII sem finalidade. O detalhe do contato tem tela própria.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import type { SupabaseClient } from "@supabase/supabase-js";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import {
  codificarCursor,
  decodificarCursor,
  listarDestinatariosSchema,
} from "@/lib/campanhas/schemas";
import {
  codigoDaFalhaDoDestinatario,
  codigoDaPlataforma,
  fraseDaFalha,
} from "@/lib/channels/erro-da-plataforma";
import { campanhasQuePrendem } from "@/lib/campanhas/consulta-de-audiencia";
import {
  legendaDaCampanhaQuePrende,
  TEXTO_DA_EXCLUSAO,
  type CampanhaQuePrende,
} from "@/lib/campanhas/tipos";
import { semLinhasPessoais } from "@/lib/inbox/contato-e-pessoal";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

// Sem o embed de `contacts`: o ramo do token junta o nome em consulta própria
// (ver `juntarContatos`). A sessão segue com o embed, como sempre foi.
const COLUNAS_SEM_CONTATO =
  "id, contact_id, channel_session_id, status, eligibility_status, exclusion_reason, sent_at, delivered_at, " +
  "read_at, replied_at, opted_out_at, last_error_code, last_error_detail, created_at";
const COLUNAS = `${COLUNAS_SEM_CONTATO}, contacts(name, display_name)`;

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "campaigns",
    role: "manager",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "campaigns_destinatarios", requestId);
  if (teto) return teto;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);
  const org = { orgId: authz.organizationId };
  const { id } = await ctx.params;

  const params = Object.fromEntries(new URL(req.url).searchParams.entries());
  const parsed = listarDestinatariosSchema.safeParse(params);
  if (!parsed.success) {
    return fail("validation_failed", t("Query inválida."), 422, { requestId });
  }
  const q = parsed.data;

  const supabase = authz.supabase;
  let query = supabase
    .from("campaign_recipients")
    .select(authz.via === "token" ? COLUNAS_SEM_CONTATO : COLUNAS)
    .eq("organization_id", org.orgId)
    .eq("campaign_id", id)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(q.limit + 1);

  if (q.status) query = query.eq("status", q.status);
  if (q.cursor) {
    const c = decodificarCursor(q.cursor);
    if (!c) return fail("invalid_cursor", t("Cursor inválido."), 400, { requestId });
    query = query.or(
      `created_at.gt.${c.created_at},and(created_at.eq.${c.created_at},id.gt.${c.id})`,
    );
  }

  const { data, error } = await query;
  if (error) return fail("internal_error", error.message, 500, { requestId });

  const brutas = (data ?? []) as unknown as Array<Record<string, unknown>>;
  const temMais = brutas.length > q.limit;
  let pagina = temMais ? brutas.slice(0, q.limit) : brutas;
  const ultima = pagina[pagina.length - 1] as { created_at: string; id: string } | undefined;
  if (authz.via === "token") {
    // O cursor é o da página lida; a linha de contato pessoal não sai.
    const comuns = await semLinhasPessoais(org.orgId, pagina, { contact_id: "contacts" });
    const juntadas = await juntarContatos(supabase, org.orgId, comuns);
    if (!juntadas.ok) return fail("internal_error", juntadas.erro, 500, { requestId });
    pagina = juntadas.linhas;
  }

  // "Já está em outra campanha" mandava o operador adivinhar QUAL campanha
  // prende o contato — e a saída dele era duplicar de novo. A conta é a mesma da
  // preparação (`campanhasQuePrendem`), aqui limitada aos contatos desta página e
  // feita só quando alguma linha saiu por esse motivo.
  const presos = pagina.some((l) => l.exclusion_reason === "ja_em_campanha")
    ? await campanhasQuePrendem(supabase, org.orgId, {
        exceto: id,
        contactIds: pagina
          .filter((l) => l.exclusion_reason === "ja_em_campanha")
          .map((l) => String(l.contact_id)),
      })
    : new Map<string, CampanhaQuePrende>();

  return ok(
    pagina.map((l) => ({
      ...l,
      legenda_da_exclusao: legenda(l.exclusion_reason, l.contact_id, presos, t),
      // A falha em frase, quando a plataforma disse por quê (131050, 131049…):
      // "falhou" sozinho não diz se tentar de novo adianta.
      motivo_da_falha:
        l.status === "failed"
          ? fraseDaFalha(
              codigoDaPlataforma(
                l.last_error_code as string | null,
                l.last_error_detail as string | null,
              ),
              l.last_error_detail as string | null,
            )
          : null,
      // O código AO LADO da frase (aditivo, #5386): a tela da campanha decide o
      // que oferecer — no modo de teste do canal, o caminho para liberar — sem
      // reinterpretar o texto. `motivo_da_falha` segue com a mesma frase de
      // antes para os outros consumidores do payload.
      codigo_da_falha:
        l.status === "failed"
          ? codigoDaFalhaDoDestinatario(
              l.last_error_code as string | null,
              l.last_error_detail as string | null,
            )
          : null,
    })),
    {
      requestId,
      meta: { cursor: temMais && ultima ? codificarCursor(ultima) : null, has_more: temMais },
    },
  );
}

/**
 * O nome do contato para o ramo do token, sem embed: uma consulta à própria
 * `contacts`, filtrada pela organização, e o mesmo formato que o embed devolvia
 * (`{ name, display_name }` ou `null`).
 */
async function juntarContatos(
  db: SupabaseClient,
  organizationId: string,
  linhas: Array<Record<string, unknown>>,
): Promise<{ ok: true; linhas: Array<Record<string, unknown>> } | { ok: false; erro: string }> {
  const ids = [
    ...new Set(linhas.map((l) => l.contact_id).filter((v): v is string => typeof v === "string")),
  ];
  const porId = new Map<string, { name: string | null; display_name: string | null }>();
  if (ids.length > 0) {
    const { data, error } = await db
      .from("contacts")
      .select("id, name, display_name")
      .eq("organization_id", organizationId)
      .in("id", ids);
    if (error) return { ok: false, erro: error.message };
    for (const c of (data ?? []) as Array<{ id: string; name: string | null; display_name: string | null }>) {
      porId.set(c.id, { name: c.name, display_name: c.display_name });
    }
  }
  return {
    ok: true,
    linhas: linhas.map((l) => ({ ...l, contacts: porId.get(String(l.contact_id)) ?? null })),
  };
}

function legenda(
  motivo: unknown,
  contactId: unknown,
  presos: ReadonlyMap<string, CampanhaQuePrende>,
  t: (texto: string) => string,
): string | null {
  if (typeof motivo !== "string") return null;
  if (motivo === "ja_em_campanha") {
    const prende = presos.get(String(contactId));
    // Sem a campanha nomeada (linha antiga de outra organização, leitura que
    // falhou), a frase genérica sai — e ela já diz que pausada também conta.
    if (prende) return legendaDaCampanhaQuePrende(prende, t);
  }
  return (TEXTO_DA_EXCLUSAO as Record<string, string>)[motivo] ?? motivo;
}
