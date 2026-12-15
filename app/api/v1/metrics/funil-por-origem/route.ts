/**
 * GET /api/v1/metrics/funil-por-origem — o funil por origem (gap G7).
 *
 * O relatório de funil (`/metrics/funil`) responde "de que origem vêm os que
 * fecham", mas a pergunta de CAPTAÇÃO por canal não saía de lugar nenhum: dos
 * que entraram pelo FORMULÁRIO e dos que entraram pelo WHATSAPP, quantos se
 * qualificaram, quantos ficaram desqualificados e quantos chegaram até marcar
 * um agendamento. A conta é `lib/metrics/funil-por-origem.ts`; aqui só se lê e
 * se monta — nenhuma tabela nova, sem SQL de produção.
 *
 * Sessão OU token de servidor `dsk_…` com `mcp:read` (Spec 33). Pelo token não
 * há RLS por atendente: o cliente é o de serviço e a organização vem da LINHA do
 * token, e cada leitura filtra `organization_id` à mão; como o token vê a
 * organização inteira, ele exige papel `manager`. Read-only ⇒ sem audit.
 *
 * O agendamento sai do SLUG da etapa atual do lead, e não de
 * `calendar_appointments` (ver a regra 3 do cabeçalho do módulo): ler a tabela
 * de compromissos exigiria casar compromisso→contato→lead, e a régua do
 * produto é a etapa de agendamento que `appointment-stage-move.ts` mapeia.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import {
  montarFunilPorOrigem,
  type LeadDoFunil,
} from "@/lib/metrics/funil-por-origem";
import { lerPaginado } from "@/lib/supabase/pagina";

export const dynamic = "force-dynamic";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

const querySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});

interface LeadCru {
  id: string;
  source: string;
  status: string;
  custom_fields: unknown;
  stage_id: string;
  created_at: string;
  closed_at: string | null;
}

interface EtapaCru {
  id: string;
  slug: string;
}

/** `classificacao_inicial_status` lida do jsonb, sem confiar na forma. */
function lerClassificacao(campos: unknown): string | null {
  const meta = campos && typeof campos === "object" ? (campos as { classificacao_inicial_status?: unknown }) : {};
  const valor = meta.classificacao_inicial_status;
  return typeof valor === "string" && valor.trim() !== "" ? valor : null;
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  // Piso `agent` (vê os próprios); a RLS garante o escopo de cada linha. O
  // token vê a organização inteira, então exige `manager` — igual à rota irmã.
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "metrics",
    role: "agent",
    scope: "mcp:read",
    tokenRole: "manager",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "metrics", requestId);
  if (teto) return teto;

  const url = new URL(req.url);
  const parsed = querySchema.safeParse({
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
  });
  if (!parsed.success) {
    return fail("validation_failed", "Query inválida.", 422, {
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
      requestId,
    });
  }

  const to = parsed.data.to ? new Date(parsed.data.to) : new Date();
  const from = parsed.data.from
    ? new Date(parsed.data.from)
    : new Date(to.getTime() - THIRTY_DAYS_MS);
  if (from.getTime() >= to.getTime()) {
    return fail("validation_failed", "Janela inválida: 'from' deve ser anterior a 'to'.", 422, {
      requestId,
    });
  }
  const de = from.toISOString();
  const ate = to.toISOString();

  const supabase = authz.supabase;
  const orgId = authz.organizationId;

  // Base do relatório: negócios CRIADOS OU ENCERRADOS na janela, lidos em dois
  // filtros e unidos por id — a mesma base declarada da rota irmã, sem `.or()`
  // de dois predicados compostos. Cada leitura é paginada e ordenada pela
  // coluna da própria janela + `id` (doutrina de `pagina.ts`).
  const [criados, encerrados, etapasRes] = await Promise.all([
    lerPaginado<LeadCru>((inicio, fim, contar) =>
      supabase
        .from("crm_leads")
        .select("id, source, status, custom_fields, stage_id, created_at, closed_at", {
          count: contar ? "exact" : undefined,
        })
        .eq("organization_id", orgId)
        .gte("created_at", de)
        .lt("created_at", ate)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(inicio, fim),
    ),
    lerPaginado<LeadCru>((inicio, fim, contar) =>
      supabase
        .from("crm_leads")
        .select("id, source, status, custom_fields, stage_id, created_at, closed_at", {
          count: contar ? "exact" : undefined,
        })
        .eq("organization_id", orgId)
        .gte("closed_at", de)
        .lt("closed_at", ate)
        .order("closed_at", { ascending: false })
        .order("id", { ascending: false })
        .range(inicio, fim),
    ),
    supabase.from("crm_stages").select("id, slug").eq("organization_id", orgId),
  ]);

  // O detalhe de falha é dado da máquina (nome da tabela + mensagem do
  // erro), não prosa de tela: `app/api` fica fora da varredura de
  // i18n, então a mensagem é literal — a mesma regra da rota de campanha
  // (G6), que não traduz o `fail` interno.
  for (const [nome, erro] of [
    ["crm_leads: criados", criados.erro],
    ["crm_leads: encerrados", encerrados.erro],
  ]) {
    if (erro) return fail("internal_error", `${nome}: ${erro}`, 500, { requestId });
  }
  if (etapasRes.error) {
    return fail("internal_error", `crm_stages: ${etapasRes.error.message}`, 500, { requestId });
  }

  const slugDaEtapa = new Map(
    ((etapasRes.data ?? []) as EtapaCru[]).map((e) => [e.id, e.slug]),
  );

  // União por id: o mesmo negócio pode ter nascido E encerrado na janela.
  const porId = new Map<string, LeadCru>();
  for (const l of [...criados.linhas, ...encerrados.linhas]) porId.set(l.id, l);

  const leads: LeadDoFunil[] = [...porId.values()].map((l) => ({
    source: l.source ?? "",
    status: l.status === "won" || l.status === "lost" ? l.status : "open",
    classificacao: lerClassificacao(l.custom_fields),
    etapa_slug: slugDaEtapa.get(l.stage_id) ?? "",
  }));

  const relatorio = montarFunilPorOrigem(leads);

  const truncado = criados.truncado || encerrados.truncado;

  return ok(
    {
      ...relatorio,
      janela: { from: de, to: ate },
      /**
       * Página de leitura cortada em 1.000: as contagens e a taxa ficam
       * incompletas quando o `true` sai. A tela avisa em vez de fingir.
       */
      truncado: truncado || null,
    },
    { requestId },
  );
}
