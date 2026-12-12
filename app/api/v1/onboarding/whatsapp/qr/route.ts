import { loadOnboardingChannel } from "@/lib/channels/onboarding-session";
import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { mfaEmDivida } from "@/lib/auth/server";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { comIdDaRequisicao } from "@/lib/api/wrappers";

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
      "content-type": ct,
      "cache-control": "no-store, max-age=0",
    },
  }), req);
}
