"use server";

/**
 * Se a anotação do agente na memória da empresa espera a aprovação de uma pessoa
 * antes de valer (`settings.memoria_da_ia.aprovar_anotacoes_do_agente`; leitura e
 * padrão em `lib/schemas/settings.ts`).
 *
 * É a ÚNICA porta que grava a chave (`tests/unit/memoria-aprovacao-uma-porta-so.test.ts`),
 * e pede uma pessoa com sessão de administrador da empresa: nenhuma rota de API,
 * ferramenta MCP ou agente a alcança. A troca vale para as próximas anotações; as
 * que já existem não mudam de estado.
 *
 * `settings` é um jsonb com vários donos: a escrita só casa se a linha ainda for a
 * que foi lida (`updated_at`), e senão relê e tenta de novo.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ErroLimiteDoPeso } from "@/app/actions/settings/definirLimiteDoPesoDaMemoria";
import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { supportWriteError } from "@/lib/impersonate/support";
import { aprovarAnotacoesDoAgente } from "@/lib/schemas/settings";
import { createAdminClient } from "@/lib/supabase/admin";

export type RespostaAprovacaoDasAnotacoes =
  | { ok: true; ligada: boolean; mudou: boolean }
  | { ok: false; erro: ErroLimiteDoPeso };

const TENTATIVAS = 3;

export async function definirAprovacaoDasAnotacoes(
  ligada: boolean,
): Promise<RespostaAprovacaoDasAnotacoes> {
  // Server Action é endpoint público: o tipo do parâmetro não chega ao servidor.
  const entrada = z.boolean().safeParse(ligada);
  if (!entrada.success) return { ok: false, erro: "invalido" };

  const user = await loadAuthUser();
  if (!user) return { ok: false, erro: "sessao" };
  if (supportWriteError(user.support)) return { ok: false, erro: "somente_leitura" };
  const org = await resolveActiveOrg(user);
  if (!org) return { ok: false, erro: "sem_empresa" };
  if (org.role !== "admin") return { ok: false, erro: "sem_permissao" };
  if (await mfaEmDivida()) return { ok: false, erro: "mfa" };

  const admin = createAdminClient();
  for (let tentativa = 0; tentativa < TENTATIVAS; tentativa += 1) {
    const { data: atual, error: erroLeitura } = await admin
      .from("organizations")
      .select("settings, updated_at")
      .eq("id", org.orgId)
      .maybeSingle();
    if (erroLeitura || !atual) return { ok: false, erro: "falha" };

    const settings = (atual.settings ?? {}) as Record<string, unknown>;
    const anterior = aprovarAnotacoesDoAgente(settings);
    if (anterior === entrada.data) return { ok: true, ligada: anterior, mudou: false };

    const memoria = (settings.memoria_da_ia ?? {}) as Record<string, unknown>;
    const novo = {
      ...settings,
      memoria_da_ia: { ...memoria, aprovar_anotacoes_do_agente: entrada.data },
    };
    const { data: gravadas, error } = await admin
      .from("organizations")
      .update({ settings: novo })
      .eq("id", org.orgId)
      .eq("updated_at", atual.updated_at)
      .select("id");
    if (error) return { ok: false, erro: "falha" };
    if ((gravadas ?? []).length !== 1) continue;

    await audit({
      action: "ai.org_memory_note_approval_updated",
      actorUserId: user.id,
      organizationId: org.orgId,
      resourceType: "organization",
      resourceId: org.orgId,
      metadata: { anterior, novo: entrada.data },
    });
    revalidatePath("/app/ai/memory");
    return { ok: true, ligada: entrada.data, mudou: true };
  }
  return { ok: false, erro: "falha" };
}
