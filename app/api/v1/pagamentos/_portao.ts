/**
 * O portão das rotas de pagamentos: papel, módulo `link_de_pagamento` ligado
 * para a empresa e suporte só leitura. O segundo fator de quem tem um já é
 * cobrado por `requireRole`.
 */
import { randomUUID } from "node:crypto";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export async function portaoDosPagamentos(papel: "viewer" | "agent" | "manager" | "admin", escreve: boolean) {
  const requestId = randomUUID();
  if (escreve) {
    const suporte = await requireSupportWrite();
    if (suporte) return { ok: false, response: suporte } as const;
  }
  const authz = await requireRole(papel, { requestId, resource: "pagamentos" });
  if (!authz.ok) return { ok: false, response: authz.response } as const;
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "link_de_pagamento", authz.org.orgId))) {
    return { ok: false, response: fail("not_found", "Not found", 404, { requestId }) } as const;
  }
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  /** Banco fora ou resposta inesperada: 500 explicado, sem o conteúdo do erro. */
  const falhou = (e: unknown) => {
    logger.error("pagamentos.rota_falhou", { organization_id: authz.org.orgId, erro: e instanceof Error ? e.message : "desconhecido" });
    return fail("internal_error", t("Não foi possível concluir agora. Confira se já foi feito antes de tentar de novo."), 500, { requestId });
  };
  return { ok: true, requestId, admin, organizationId: authz.org.orgId, user: authz.user, papel: authz.org.role, t, falhou } as const;
}
