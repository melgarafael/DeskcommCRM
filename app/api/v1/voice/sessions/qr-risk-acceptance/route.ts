import { randomUUID } from "node:crypto";
import { z } from "zod";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { requireRole } from "@/lib/auth/require-role";
import { mfaEmDivida } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  ACEITE_DO_RISCO_NO_QR_DA_VOZ,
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
 * POST /api/v1/voice/sessions/qr-risk-acceptance — registra que a pessoa leu e
 * aceitou o aviso de risco da instalação antes de parear a chamada de voz.
 *
 * O pareamento de voz entra na mesma exigência do QR Code (#6386): também
 * vincula um segundo aparelho ao mesmo número. A rota não confia no texto que
 * o cliente diz ter lido: relê o aviso publicado em `platform_config`, confere
 * o hash que a tela exibiu contra o atual e grava o TEXTO DO SERVIDOR no
 * `api_audit_log` como `voice.qr_risk_accepted`, com recurso `organization` —
 * o aceite antecede a sessão de voz, que o primeiro pareamento ainda vai criar.
 * É esse registro que `POST /api/v1/voice/sessions/pair` procura antes de
 * chamar o WaCalls.
 */
export async function POST(req: Request): Promise<Response> {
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

  const body = input.safeParse(await req.json().catch(() => null));
  if (!body.success)
    return fail("validation_error", t("Não foi possível validar o aceite. Tente novamente."), 400, {
      requestId,
      headers,
    });

  const admin = createAdminClient();
  const configuracao = await lerConfiguracaoDoAceiteDoRiscoNoQr(admin);
  // Sem leitura, "esta instalação não exige" seria um palpite dito como fato.
  if (!configuracao.lida)
    return fail(
      "unavailable",
      t("Não foi possível conferir se esta instalação exige o aceite do risco. Tente novamente em instantes."),
      503,
      { requestId, headers },
    );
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

  await audit({
    action: ACEITE_DO_RISCO_NO_QR_DA_VOZ.action,
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: ACEITE_DO_RISCO_NO_QR_DA_VOZ.resourceType,
    resourceId: authz.org.orgId,
    metadata: {
      texto_aceito: configuracao.texto,
      texto_hash: configuracao.textoHash,
      organization_id: authz.org.orgId,
    },
    requestId,
  });

  // `audit()` engole falha de escrita. Sem esta releitura, a tela liberaria o
  // pareamento e a rota do pair recusaria em seguida; aqui o erro aparece no
  // próprio ato de aceitar, com a mesma prova que a trava vai consultar.
  const gravado = await aceiteDoRiscoRegistrado(admin, {
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: ACEITE_DO_RISCO_NO_QR_DA_VOZ.action,
    resourceType: ACEITE_DO_RISCO_NO_QR_DA_VOZ.resourceType,
    resourceId: authz.org.orgId,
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
