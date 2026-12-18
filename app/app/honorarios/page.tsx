import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { moduloDaEmpresaLigado } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";

import { Honorarios } from "./_client";

export const dynamic = "force-dynamic";

/**
 * HONORÁRIOS — módulo opcional (ADR-0002): contrato de cobrança do caso (fixo,
 * êxito ou misto) e o calendário de parcelas que dele decorre.
 *
 * `viewer` lê; criar contrato e parcela, e marcar parcela como paga, exige
 * `manager`+ — dinheiro não é coisa que `agent` configure, mesma régua do
 * catálogo financeiro e da migration 0480.
 */
export default async function Page() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  // #5178 — o nível da EMPRESA, abaixo do teto da instalação. Até aqui esta tela
  // era a única das três sem portão nenhum: abria mesmo sem o módulo instalado e
  // estourava no primeiro fetch. Desligado na empresa = 404, como o módulo que a
  // instalação não tem.
  if (!(await moduloDaEmpresaLigado(createAdminClient(), org.orgId, "honorarios"))) notFound();

  const t = (texto: string) => traduzir(texto, user.idioma);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t("Honorários")}</h1>
        <p className="text-sm text-text-muted">
          {t("O modelo de cobrança de cada caso e o calendário de parcelas.")}
        </p>
      </div>
      <Honorarios podeGerenciar={ROLE_RANK[org.role] >= ROLE_RANK.manager} />
    </div>
  );
}
