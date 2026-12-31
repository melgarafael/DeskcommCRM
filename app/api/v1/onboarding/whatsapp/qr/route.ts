import { loadOnboardingChannel } from "@/lib/channels/onboarding-session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { aceiteDoRiscoRegistrado, lerConfiguracaoDoAceiteDoRiscoNoQr } from "@/lib/instalacao/aceite-do-risco-no-qr-servidor";
import { NextResponse } from "next/server";
import { mfaEmDivida } from "@/lib/auth/server";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { comIdDaRequisicao, fail } from "@/lib/api/wrappers";
import { cabecalhosDoArquivo } from "@/lib/messaging/media/midia-no-navegador";
import { traduzir } from "@/lib/i18n/dicionario";

/**
 * Proxy WAHA's QR endpoint so the browser can <img src="..." /> without
 * exposing the API key.
 *
 * WAHA exposes: GET /api/{session}/auth/qr?format=image → image/png bytes.
 *
 * ─── Quem pode ler o QR ─────────────────────────────────────────────────────
 * A imagem é o segredo do pareamento, e lê-la é ato de administração. Por isso
 * esta rota segue a mesma régua das irmãs — `.../whatsapp/session` (POST),
 * `.../pairing-code` e `.../reconnect`: acompanhamento com escrita, `admin` e,
 * de quem tem segundo fator, a prova na sessão.
 */
export async function GET(req: Request) {
  const semEscrita = await requireSupportWrite();
  if (semEscrita) return semEscrita;
  const auth = await requireRole("admin", { resource: "onboarding_whatsapp_qr" });
  if (!auth.ok) return auth.response;
  if (await mfaEmDivida()) {
    return comIdDaRequisicao(
      new NextResponse(null, { status: 403, headers: { "x-mfa": "required" } }),
      req,
    );
  }
  const activeOrg = auth.org;

  const baseUrl = process.env.WAHA_API_BASE_URL;
  const apiKey = process.env.WAHA_API_KEY;
  if (!baseUrl || !apiKey || apiKey === "dev_plaintext_change_me") {
    return comIdDaRequisicao(new NextResponse(null, { status: 503 }), req);
  }

  const channel = await loadOnboardingChannel(await createClient(), activeOrg.orgId);
  if (!channel || channel.archived_at) return comIdDaRequisicao(new NextResponse(null, { status: 404 }), req);

  // Aceite do risco (#6286): o onboarding tem porta própria para o QR e usa a
  // mesma trava das rotas de Conexões. Sem o registro de auditoria desta pessoa
  // para a sessão do onboarding e a versão atual do texto, a imagem não sai.
  // Configuração que não pôde ser lida fecha (503), nunca libera.
  const admin = createAdminClient();
  const configuracaoDoAceite = await lerConfiguracaoDoAceiteDoRiscoNoQr(admin);
  if (!configuracaoDoAceite.lida) {
    return fail("unavailable", traduzir("Não foi possível conferir se esta instalação exige o aceite do risco. Tente novamente em instantes.", auth.user.idioma), 503, {
      requestId: req.headers.get("x-request-id") ?? undefined,
      headers: { "cache-control": "no-store, max-age=0" },
    });
  }
  if (configuracaoDoAceite.exigir) {
    const aceitou = await aceiteDoRiscoRegistrado(admin, {
      organizationId: activeOrg.orgId,
      actorUserId: auth.user.id,
      sessaoId: channel.id,
      textoHash: configuracaoDoAceite.textoHash,
    });
    if (!aceitou)
      return comIdDaRequisicao(
        NextResponse.json(
          {
            error: {
              code: "qr_risk_acceptance_required",
              message: traduzir("É preciso aceitar o aviso de risco antes de mostrar o QR Code.", auth.user.idioma),
            },
          },
          { status: 409, headers: { "x-channel-state": "qr_risk_acceptance_required" } },
        ),
        req,
      );
  }

  const sessionName = channel.waha_session_name;
  const upstream = await fetch(
    `${baseUrl}/api/${encodeURIComponent(sessionName)}/auth/qr?format=image`,
    { headers: { "X-Api-Key": apiKey }, cache: "no-store" },
  );
  if (!upstream.ok) {
    return comIdDaRequisicao(new NextResponse(null, {
      status: upstream.status,
      headers: { "x-waha-status": String(upstream.status) },
    }), req);
  }

  const ct = upstream.headers.get("content-type") ?? "image/png";
  const buf = await upstream.arrayBuffer();
  return comIdDaRequisicao(new NextResponse(buf, {
    status: 200,
    headers: {
      ...cabecalhosDoArquivo(ct),
      "cache-control": "no-store, max-age=0",
    },
  }), req);
}
