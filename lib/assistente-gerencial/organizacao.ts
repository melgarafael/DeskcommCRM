import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { tool } from "@/lib/agent-engine/edge/llm/run-model-call";
import { requireRole } from "@/lib/auth/require-role";
import { env } from "@/lib/env";
import { resumoDoOnboarding, proximoPasso } from "@/lib/onboarding/passos";
import { onboardingStateSchema } from "@/lib/schemas/onboarding";

export function organizacaoDaConversa(
  db: SupabaseClient,
  orgId: string,
  userId: string,
  requestId: string,
) {
  const fontes = new Set<string>();
  return {
    fontes,
    ferramentas: {
      consultar_equipe: tool({
        description:
          "Confere quantos vínculos da equipe estão aceitos, revogados ou sem aceite na organização ativa. Não inclui convites avulsos.",
        inputSchema: z.strictObject({}),
        execute: async () => {
          const a = await requireRole("manager", { resource: "team", requestId });
          if (!a.ok || a.org.orgId !== orgId || a.user.id !== userId)
            return { estado: "acesso_restrito" };
          const base = () =>
            db
              .from("user_organizations")
              .select("user_id", { head: true, count: "exact" })
              .eq("organization_id", orgId);
          const [ativos, semAceite, revogados] = await Promise.all([
            base().is("revoked_at", null).not("accepted_at", "is", null),
            base().is("revoked_at", null).is("accepted_at", null),
            base().not("revoked_at", "is", null),
          ]);
          if ([ativos, semAceite, revogados].some((r) => r.error || r.count === null))
            return { estado: "indisponivel" };
          fontes.add("equipe");
          return {
            estado: "verificado",
            aceitos: ativos.count,
            sem_aceite: semAceite.count,
            revogados: revogados.count,
          };
        },
      }),
      consultar_implantacao: tool({
        description:
          "Lê os passos registrados no primeiro acesso desta empresa e o próximo passo do assistente de configuração. Passo concluído no primeiro acesso é um registro histórico. Para saber se algo funciona hoje, consulte o recurso.",
        inputSchema: z.strictObject({}),
        execute: async () => {
          const a = await requireRole("admin", { resource: "organizations", requestId });
          if (!a.ok || a.org.orgId !== orgId || a.user.id !== userId)
            return { estado: "acesso_restrito" };
          const { data, error } = await db
            .from("organizations")
            .select("onboarding_state,onboarded_at")
            .eq("id", orgId)
            .maybeSingle();
          if (error || !data) return { estado: "indisponivel" };
          const estado = onboardingStateSchema.safeParse(data.onboarding_state ?? {});
          if (!estado.success) return { estado: "estado_de_implantacao_incompativel" };
          const contexto = { lojaLigada: env.NUVEMSHOP_ENABLED };
          const seguinte = proximoPasso(estado.data, contexto);
          fontes.add("primeiro_acesso");
          return {
            estado: "verificado",
            encerrado_em: data.onboarded_at,
            etapas: resumoDoOnboarding(estado.data, contexto),
            proxima_tela: data.onboarded_at
              ? null
              : seguinte
                ? `/onboarding/${seguinte.segmento}`
                : "/onboarding/done",
          };
        },
      }),
    },
  };
}
