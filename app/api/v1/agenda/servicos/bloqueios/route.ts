/**
 * O QUE JÁ TRAVA O SERVIÇO — a leitura que a grade da Agenda desenha.
 *
 * ─── Por que uma rota, e não a grade lendo as tabelas ───────────────────────
 *
 * Porque a pergunta "este serviço está fora?" tem UM dono no produto, e ele é do
 * banco: `fn_agenda_bloqueios_do_servico` (migration 5852). Ela junta o bloqueio
 * de serviço, o de recurso e o ocupado das "Agendas que bloqueiam este serviço",
 * e este último sai de `fn_calendar_service_busy_ranges` — a MESMA função que
 * responde `busy` para o motor de disponibilidade. A grade não refaz a conta:
 * ela posiciona o que a rota devolveu, como já faz com `/excecoes` e com
 * `/horarios-livres`.
 *
 * ─── O recorte é `de`/`ate` em instantes ────────────────────────────────────
 *
 * Ao contrário de `/excecoes` (que filtra por `exception_date`, dia de parede da
 * jornada de cada pessoa), bloqueio e evento externo são instantes. O recorte é
 * o mesmo que a grade busca para os compromissos e é INTERSEÇÃO de intervalos,
 * como no motor: o aparelho que ficou fora de ontem para hoje aparece no dia em
 * que ele OCUPA, não só no dia em que começou.
 *
 * ─── A sessão é quem lê, e a guarda é da função ─────────────────────────────
 *
 * `requireRole("viewer")` é a borda de autenticação; o recorte de organização é
 * o `p_org` da RPC, que recusa quem não é membro (`service_forbidden`, 42501) —
 * a mesma guarda de `fn_calendar_service_read`. Nenhum `createAdminClient` aqui:
 * o admin contornaria a RLS que a própria função já fecha.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { bloqueiosDaGrade } from "@/lib/agenda/bloqueios-na-grade";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * `de` e `ate` são OBRIGATÓRIOS e vêm em par.
 *
 * Sem janela a resposta seria a agenda de bloqueios inteira — a lista cresce com
 * o tempo e não é isso que a grade pergunta. O `offset: true` é o mesmo do
 * `/horarios-livres`: data sem fuso é ambígua e aqui o recorte é de instantes.
 */
const recorteSchema = z
  .object({
    de: z.iso.datetime({ offset: true }),
    ate: z.iso.datetime({ offset: true }),
  })
  .refine((v) => new Date(v.ate).getTime() > new Date(v.de).getTime(), {
    message: "O fim do período precisa ser depois do começo.",
    path: ["ate"],
  });

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const auth = await requireRole("viewer", { requestId, resource: "agenda" });
  if (!auth.ok) return auth.response;
  const t = (texto: string) => traduzir(texto, auth.user.idioma);

  const url = new URL(req.url);
  const recorte = recorteSchema.safeParse({
    de: url.searchParams.get("de"),
    ate: url.searchParams.get("ate"),
  });
  if (!recorte.success) {
    return fail(
      "validation_failed",
      t(recorte.error.issues[0]?.message ?? "Consulta inválida."),
      422,
      {
        requestId,
      },
    );
  }

  const db = await createClient();
  const { data, error } = await db.rpc("fn_agenda_bloqueios_do_servico", {
    p_org: auth.org.orgId,
    p_de: recorte.data.de,
    p_ate: recorte.data.ate,
  });

  if (error) {
    // 42501 é a guarda da função dizendo que este usuário não é desta
    // organização. Vira 403 — e não uma lista vazia, que a tela leria como
    // "nada bloqueado" e desenharia o dia livre.
    if (error.code === "42501") {
      return fail("forbidden", t("Seu acesso não permite ver esta agenda."), 403, { requestId });
    }
    return fail("internal_error", t("Não foi possível ler os bloqueios da agenda."), 500, {
      requestId,
    });
  }

  try {
    return ok(bloqueiosDaGrade(data), { requestId });
  } catch {
    return fail("internal_error", t("Não foi possível ler os bloqueios da agenda."), 500, {
      requestId,
    });
  }
}
