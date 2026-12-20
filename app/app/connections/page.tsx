import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { supportWriteError } from "@/lib/impersonate/support";
import { ConexoesShell } from "@/components/connections/ConexoesShell";
import { ROTULO_DO_CANAL as ROTULO_DO_ROBO } from "@/lib/channels/bot/connect";
import { ROTULO_DO_CANAL as ROTULO_DO_EMAIL } from "@/lib/channels/email/connect";
import { canalGraphParceiroLigado, GRAPH_PARTNER_LABEL } from "@/lib/channels/graph-parceiro/credentials";
import { lerConfiguracaoDoAceiteDoRiscoNoQr } from "@/lib/instalacao/aceite-do-risco-no-qr-servidor";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { chatNoSiteLigado } from "@/lib/channels/webchat/modulo";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Conexões" };

export default async function ConnectionsPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (!(user.is_platform_admin && !user.support) && ROLE_RANK[activeOrg.role] < ROLE_RANK.admin) {
    redirect("/403");
  }
  const idioma = user.idioma;

  const key = process.env.WAHA_API_KEY;
  const wahaConfigured = Boolean(
    process.env.WAHA_API_BASE_URL && key && key !== "dev_plaintext_change_me",
  );
  const wacallsConfigured = Boolean(process.env.WACALLS_API_BASE_URL);
  // Doc 216 (A): o robô de mensagens é módulo opcional, ligado em /admin/sistema.
  const admin = createAdminClient();
  // O SMS (#4415, PR #4574) é módulo `canal_sms`, com a mesma régua do chat no site:
  // instalação + desligamento por organização, igual às rotas de `/api/v1/channels/sms`.
  const [roboLigado, smsLigado] = await Promise.all([
    moduloLigado(admin, "canal_bot"),
    moduloLigado(admin, "canal_sms", activeOrg.orgId),
  ]);
  // O chat no site (F2) usa a MESMA régua das rotas: instalação + desligamento por organização.
  // Sem o recorte por organização, a aba aparecia numa empresa que a própria API recusa (404).
  const chatLigado = await chatNoSiteLigado(admin, activeOrg.orgId);
  const aceiteDoRiscoNoQr = await lerConfiguracaoDoAceiteDoRiscoNoQr(admin);

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{traduzir("Conexões", idioma)}</h1>
        <p className="text-sm text-muted-foreground">
          {traduzir(
            "Por onde seu negócio fala com o cliente. Conecte números por QR ou o número oficial da Meta, e acompanhe a saúde de cada um.",
            idioma,
          )}
        </p>
      </header>
      <ConexoesShell
        wahaConfigured={wahaConfigured}
        wacallsConfigured={wacallsConfigured}
        podeCriarAgenteDeVoz={
          ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin && !supportWriteError(user.support, activeOrg.orgId)
        }
        graphParceiro={canalGraphParceiroLigado() ? { label: GRAPH_PARTNER_LABEL } : null}
        bot={roboLigado ? { label: ROTULO_DO_ROBO } : null}
        sms={smsLigado}
        chat={chatLigado ? { label: traduzir("Chat no site", idioma) } : null}
        email={{ label: traduzir(ROTULO_DO_EMAIL, idioma) }}
        aceiteDoRiscoNoQr={aceiteDoRiscoNoQr}
      />
    </div>
  );
}
