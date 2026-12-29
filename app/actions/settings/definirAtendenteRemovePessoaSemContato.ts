"use server";

/**
 * LIGAR E DESLIGAR "ATENDENTE PODE REMOVER A PESSOA QUE FICOU SEM CONTATO" — a
 * opção por organização do doc 544 (opção B), pedida no #6399.
 *
 * DESLIGADA (o padrão de toda organização, e de quem atualizar o produto): vale
 * a regra do doc 353, "apagar segue com o Gerente". O atendente que exclui o
 * último contato de uma pessoa exclui só o contato; a pessoa fica, e quem a
 * remove é o gerente ou o administrador. LIGADA: o atendente leva a pessoa junto
 * nesse caso, como o gerente já leva, e com isso ganha, na prática, o poder de
 * excluir pessoas da organização (o texto da opção na tela diz isso; o porquê
 * está no cabeçalho de `lib/crm-b2b/pessoa-vazia.ts`, que é quem aplica).
 *
 * ⚠️ SERVICE ROLE COM `organization_id` DE FONTE CONFIÁVEL, como
 * `definirDuplicadosPorNome`: pela sessão de um admin de tenant o UPDATE em
 * `organizations` casa ZERO linhas e devolve sucesso. O id vem de
 * `resolveActiveOrg`, nunca de argumento.
 *
 * ⚠️ SEM MIGRATION: `settings` é jsonb e a chave é um booleano de `settings.crm`,
 * como as vizinhas. A gravação é ler-mesclar-gravar.
 *
 * O gate é `admin`: a opção muda o que o papel de atendente pode fazer.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { supportWriteError } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export type ResultadoAtendenteRemovePessoaSemContato =
  | { ok: true; ligado: boolean }
  | {
      ok: false;
      error:
        | "validation_failed"
        | "unauthenticated"
        | "forbidden_role"
        | "forbidden_tenant"
        | "mfa_required"
        | "erro_ao_gravar";
    };

export async function definirAtendenteRemovePessoaSemContato(
  ligar: boolean,
): Promise<ResultadoAtendenteRemovePessoaSemContato> {
  // Server Action é endpoint público: o tipo do parâmetro não chega ao servidor.
  const entrada = z.boolean().safeParse(ligar);
  if (!entrada.success) return { ok: false, error: "validation_failed" };

  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "unauthenticated" };
  if (supportWriteError(user.support)) return { ok: false, error: "forbidden_role" };
  const org = await resolveActiveOrg(user);
  if (!org) return { ok: false, error: "forbidden_tenant" };
  if (!podeAdministrarEmpresa(user, org)) return { ok: false, error: "forbidden_role" };
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const admin = createAdminClient();
  const { data: atual, error: erroLeitura } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", org.orgId)
    .maybeSingle();
  if (erroLeitura) return { ok: false, error: "erro_ao_gravar" };

  const settings = (atual?.settings ?? {}) as Record<string, unknown>;
  const crm = (settings.crm ?? {}) as Record<string, unknown>;
  const novo = { ...settings, crm: { ...crm, atendente_remove_pessoa_sem_contato: entrada.data } };

  const { error } = await admin.from("organizations").update({ settings: novo }).eq("id", org.orgId);
  if (error) {
    logger.error("[atendente-remove-pessoa-sem-contato] a gravação da opção falhou", {
      organization_id: org.orgId,
      code: error.code,
      error: error.message,
    });
    return { ok: false, error: "erro_ao_gravar" };
  }

  await audit({
    action: "crm.atendente_remove_pessoa_sem_contato_alterado",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "organization",
    resourceId: org.orgId,
    // Só o booleano que mudou: o `crm` anterior carrega as outras regras.
    metadata: { ligado: entrada.data },
  });

  revalidatePath("/app/settings/atendimento");

  return { ok: true, ligado: entrada.data };
}
