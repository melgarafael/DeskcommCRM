import { randomUUID } from "node:crypto";
import { z } from "zod";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { requireRole } from "@/lib/auth/require-role";
import { mfaEmDivida } from "@/lib/auth/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  aceiteDoRiscoRegistrado,
  lerConfiguracaoDoAceiteDoRiscoNoQr,
} from "@/lib/instalacao/aceite-do-risco-no-qr-servidor";

export const dynamic = "force-dynamic";

const input = z
  .object({
    /** Versão (SHA-256) do texto que a pessoa viu na tela antes de aceitar. */
    texto_hash: z.string().regex(/^[a-f0-9]{64}$/i),
  })
  .strict();

/**
 * POST /api/v1/channel-sessions/[id]/qr-risk-acceptance — registra que a pessoa
 * leu e aceitou o aviso de risco da instalação para esta sessão.
 *
 * A rota não confia no texto que o cliente diz ter lido: relê o aviso publicado
 * em `platform_config`, confere o hash que a tela exibiu contra o atual e grava
 * o TEXTO DO SERVIDOR no `api_audit_log` via `audit()`. É esse registro que as
 * rotas do QR e do código de pareamento procuram antes de deixar parear.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const headers = { "Cache-Control": "no-store, max-age=0" };
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const authz = await requireRole("admin", {
    requestId,
    resource: "channel_sessions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  if (await mfaEmDivida())
    return fail("mfa_required", "Confirme a verificação em duas etapas.", 403, {
      requestId,
      headers,
    });
  const t = (text: string) => traduzir(text, authz.user.idioma);

  const path = z.object({ id: z.string().uuid() }).safeParse(await params);
  const body = input.safeParse(await req.json().catch(() => null));
  if (!path.success || !body.success)
    return fail("validation_error", t("Não foi possível validar o aceite. Tente novamente."), 400, {
      requestId,
      headers,
    });

  const admin = createAdminClient();
  const configuracao = await lerConfiguracaoDoAceiteDoRiscoNoQr(admin);
  // Sem leitura, "esta instalação não exige" seria um palpite dito como fato.
  if (!configuracao.lida)
    return fail("unavailable", t("Não foi possível conferir se esta instalação exige o aceite do risco. Tente novamente em instantes."), 503, { requestId, headers });
  if (!configuracao.exigir)
    return fail(
      "qr_risk_not_required",
      t("Esta instalação não exige aceite de risco no pareamento por QR Code."),
      409,
      { requestId, headers },
    );
  if (body.data.texto_hash.toLowerCase() !== configuracao.textoHash)
    return fail(
      "qr_risk_text_changed",
      t("O aviso de risco mudou. Recarregue a tela para ler a versão atual e aceitar de novo."),
      409,
      { requestId, headers, details: { texto_hash: configuracao.textoHash } },
    );

  const supabase = await createClient();
  const { data: sessao, error: erroDaSessao } = await supabase
    .from("channel_sessions")
    .select("id")
    .eq("organization_id", authz.org.orgId)
    .eq("id", path.data.id)
    .maybeSingle();
  if (erroDaSessao)
    return fail(
      "pairing_unavailable",
      t("Não foi possível conferir o canal agora. Tente novamente."),
      503,
      { requestId, headers },
    );
  if (!sessao)
    return fail("not_found", t("Canal não encontrado."), 404, { requestId, headers });

  await audit({
    action: "channel.qr_risk_accepted",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "channel_session",
    resourceId: path.data.id,
    metadata: {
      texto_aceito: configuracao.texto,
      texto_hash: configuracao.textoHash,
      channel_session_id: path.data.id,
    },
    requestId,
  });

  // `audit()` engole falha de escrita. Sem esta releitura, a tela mostraria o
  // QR e a rota do QR recusaria em seguida; aqui o erro aparece no próprio ato
  // de aceitar, com a mesma prova que a trava vai consultar.
  const gravado = await aceiteDoRiscoRegistrado(admin, {
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    sessaoId: path.data.id,
    textoHash: configuracao.textoHash,
  });
  if (!gravado)
    return fail(
      "audit_failed",
      t("Não foi possível registrar o aceite. Tente novamente."),
      500,
      { requestId, headers },
    );

  return ok({ registrado: true, texto_hash: configuracao.textoHash }, { requestId, headers });
}
