"use server";

/**
 * LIGAR E DESLIGAR "E-MAIL INFORMADO PELO CLIENTE ENTRA SOZINHO NA FICHA SEM
 * E-MAIL" — o espelho de `definirTelefoneDeFichaVazia`, com chave própria
 * (`organizations.settings.crm.email_de_ficha_vazia`).
 *
 * DESLIGADA (o padrão de toda organização, e de quem atualizar o produto): o
 * e-mail que o cliente diz na conversa vira PROPOSTA e espera uma pessoa.
 * LIGADA: um e-mail válido e uma ficha SEM e-mail são gravados NA HORA — só
 * nesse caso, só nesse campo, com a trava `email is null` dentro do UPDATE e
 * com rastro na timeline e na auditoria.
 *
 * ⚠️ SERVICE ROLE COM `organization_id` DE FONTE CONFIÁVEL, como a action do
 * telefone: pela sessão de um admin de tenant, o UPDATE em `organizations` casa
 * ZERO linhas e devolve sucesso. O id vem de `resolveActiveOrg`, nunca de
 * argumento.
 *
 * ⚠️ A gravação é ler-mesclar-gravar no jsonb, sem migration: `settings` é
 * COMPARTILHADO, então a mescla preserva as outras chaves — inclusive
 * `crm.telefone_de_ficha_vazia`, que é independente desta.
 *
 * ⚠️ E O GRAVAR CONFERE O QUE FOI LIDO, como `definirNomeInformado`: o UPDATE
 * só casa a linha se `settings` ainda é o jsonb da leitura. Sem isso, duas
 * opções salvas ao mesmo tempo (esta e a do telefone, que moram no mesmo
 * objeto) se atropelariam, e a que gravasse por último apagaria a outra sem
 * erro nenhum. Perdeu a corrida: nada é gravado, nada é auditado, e a tela
 * pede para recarregar.
 *
 * O gate é `admin`, o mesmo da action do telefone: a decisão muda o que o
 * SISTEMA grava na ficha de um cliente sem ninguém conferir.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { supportWriteError } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export type ResultadoEmailDeFichaVazia =
  | { ok: true; ligado: boolean }
  | {
      ok: false;
      error:
        | "validation_failed"
        | "unauthenticated"
        | "forbidden_role"
        | "forbidden_tenant"
        | "mfa_required"
        | "configuracao_mudou"
        | "erro_ao_gravar";
    };

export async function definirEmailDeFichaVazia(
  ligar: boolean,
): Promise<ResultadoEmailDeFichaVazia> {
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
  if (erroLeitura || !atual) return { ok: false, error: "erro_ao_gravar" };

  const settings = (atual.settings ?? {}) as Record<string, unknown>;
  const crm = (settings.crm ?? {}) as Record<string, unknown>;
  const novo = { ...settings, crm: { ...crm, email_de_ficha_vazia: entrada.data } };

  const { data: salva, error } = await admin
    .from("organizations")
    .update({ settings: novo })
    .eq("id", org.orgId)
    // A trava: só grava por cima do MESMO jsonb que foi lido.
    .eq("settings", JSON.stringify(settings))
    .select("id")
    .maybeSingle();
  if (!error && !salva) return { ok: false, error: "configuracao_mudou" };
  if (error) {
    logger.error("[email-de-ficha-vazia] a gravação da opção falhou", {
      organization_id: org.orgId,
      code: error.code,
      error: error.message,
    });
    return { ok: false, error: "erro_ao_gravar" };
  }

  await audit({
    action: "crm.email_de_ficha_vazia_alterado",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "organization",
    resourceId: org.orgId,
    // O `crm` anterior NÃO vai para o metadata: ele carrega as outras chaves de
    // CRM da organização, e audit é lido por quem audita, não por quem opera a
    // tela. O que importa aqui é o booleano que mudou.
    metadata: { ligado: entrada.data },
  });

  revalidatePath("/app/settings/atendimento");
  // O layout monta o `ActiveOrg`; sem invalidar, a mudança só apareceria no
  // próximo recarregamento completo — a mesma razão da action do telefone.
  revalidatePath("/app", "layout");

  return { ok: true, ligado: entrada.data };
}
