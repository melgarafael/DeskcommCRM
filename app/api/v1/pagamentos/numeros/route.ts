/**
 * GET /api/v1/pagamentos/numeros — os cinco números do período, no total, por pessoa
 * e por agente de IA. A sessão escolhe as linhas, como na lista: quem vê só as
 * conversas dele vê os números dele.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { TABELA_DE_COBRANCAS } from "@/lib/pagamentos/cobranca";
import { contasDeTeste } from "@/lib/pagamentos/conta";
import { COLUNAS_DOS_NUMEROS, calcularNumeros, type LinhaDosNumeros } from "@/lib/pagamentos/numeros";
import { lerPaginado } from "@/lib/supabase/pagina";
import { createClient } from "@/lib/supabase/server";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

import { portaoDosPagamentos } from "../_portao";

export const dynamic = "force-dynamic";

const filtro = z.object({ dias: z.coerce.number().int().min(1).max(366).default(30) });

export async function GET(req: NextRequest) {
  const p = await portaoDosPagamentos("viewer");
  if (!p.ok) return p.response;
  const { admin, organizationId, requestId, t } = p;
  const f = filtro.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!f.success) return fail("validation_failed", t("Pedido inválido."), 400, { requestId });
  try {
    const sessao = await createClient();
    const teste = await contasDeTeste(admin, organizationId);
    const desde = new Date(Date.now() - f.data.dias * 86_400_000).toISOString();
    const { linhas, truncado, erro } = await lerPaginado<LinhaDosNumeros>((inicio, fim, contar) => {
      const busca = sessao
        .from(TABELA_DE_COBRANCAS)
        .select(COLUNAS_DOS_NUMEROS, contar ? { count: "exact" } : {})
        .eq("organization_id", organizationId)
        .gte("created_at", desde)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(inicio, fim);
      return (teste.length > 0 ? busca.or(`gateway_id.is.null,gateway_id.not.in.(${teste.join(",")})`) : busca) as unknown as PromiseLike<{
        data: LinhaDosNumeros[] | null;
        error: { message: string } | null;
        count: number | null;
      }>;
    });
    if (erro) throw new Error("números ilegíveis");
    const { total, pessoas, agentes } = calcularNumeros(linhas);

    const nomes = await nomesDosAtendentes(organizationId, pessoas.map((g) => g.id));
    const { data: ias, error: erroDasIas } = agentes.length
      ? await admin.from("ai_agents").select("id, name").eq("organization_id", organizationId).in("id", agentes.map((g) => g.id))
      : { data: [], error: null };
    if (erroDasIas) throw new Error(`agentes ilegíveis (${erroDasIas.code})`);
    const nomeDaIa = new Map((ias ?? []).map((a) => [a.id as string, a.name as string]));
    return ok(
      {
        truncado,
        total,
        pessoas: pessoas.map((g) => {
          const full_name = nomes.get(g.id) ?? null;
          return { ...g, nome: rotuloDoMembro({ full_name, email: null, user_id: g.id }, t) };
        }),
        agentes: agentes.map((g) => ({ ...g, nome: nomeDaIa.get(g.id) ?? t("Agente apagado") })),
      },
      { requestId, headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    return p.falhou(e);
  }
}
