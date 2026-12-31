import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/lgpd/requests/[id]/refuse
 *
 * Recusa um pedido LGPD que nada executou ainda (#6680): o pedido que não é
 * desta organização, ou que não procede, deixa de ter só a saída destrutiva
 * (aprovar) ou o alarme de prazo para sempre. Status → `refused`, terminal:
 * o aviso de prazo para e os workers o pulam.
 *
 * Quem pode recusar é quem pode aprovar (mesmo gate da rota de aprovação). A
 * organização vem da sessão; o corpo traz só o motivo, que vai para a
 * auditoria `lgpd.request_refused`.
 *
 * Só recusa o que `podeSerRecusado` aceita — `received` sem nenhuma passada
 * do worker (`attempts = 0`), ou o `pending_review` da trava da reinstalação
 * recente que parou antes de qualquer efeito (`execucao_iniciada_em is null`)
 * na única passada que teve (`attempts = 1`) — nunca um pedido já executado,
 * nem em parte, e nunca com aprovação manual.
 * Fora disso, 409.
 *
 * ─── O AVISO AO TITULAR (#6739) ────────────────────────────────────────────
 *
 * Depois de a recusa estar gravada, o titular é avisado com o motivo, pelo
 * mesmo contrato do art. 12.º (`sendAvisoArt12`, desfecho `recusa`). A recusa
 * NUNCA volta atrás por causa do aviso: sem e-mail do titular ou com falha no
 * envio, a resposta segue 200 e diz o que aconteceu, e a auditoria registra a
 * ausência/falha (`lgpd.refusal_notice_not_sent`). Quando o aviso sai, fica o
 * marcador em `request_payload.aviso_recusa` e a auditoria
 * `lgpd.refusal_notice_sent` (motivo só em hash, como no art. 12.º).
 *
 * Organização no Brasil recebe o aviso pela LGPD (art. 18, § 4º), em texto
 * pt-BR próprio e sem prazo de um mês nem prorrogação
 * (`lib/lgpd/aviso-de-recusa-lgpd.ts`, doc 569 B); fora do Brasil, o do art.
 * 12.º. O resto dos avisos do art. 12.º segue só fora do Brasil (doc 154).
 */
import { createHash, randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { marcaDaSaida } from "@/lib/branding/saida";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  dentroDoPrazoDeUmMes,
  prazoDeUmMes,
  sendAvisoArt12,
} from "@/lib/lgpd/avisos-do-artigo-12";
import { sendAvisoDeRecusaLgpd } from "@/lib/lgpd/aviso-de-recusa-lgpd";
import { podeSerRecusado, RECUSAVEL, RECUSAVEL_NA_TRAVA } from "@/lib/lgpd/types";
import { PAIS_PADRAO, perfilDaOrganizacao } from "@/lib/legal/perfil-do-pais";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  refused_reason: z.string().trim().min(10).max(500),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();

  const authz = await requireRole("admin", {
    requestId,
    resource: "lgpd_requests",
    allowPlatformAdmin: true,
    permiteOrgSuspensa: true,
  });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = bodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail("validation_failed", t("Parâmetros inválidos."), 422, {
      details: parsed.error.flatten(),
      requestId,
    });
  }
  const { refused_reason } = parsed.data;

  const { id } = await params;
  const admin = createAdminClient();

  const { data: pedido, error: leituraErr } = await admin
    .from("lgpd_requests")
    .select("id, request_type, status, attempts, error_message, execucao_iniciada_em, request_payload, contact_id, received_at")
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (leituraErr) {
    return fail("internal_error", leituraErr.message, 500, { requestId });
  }
  if (!pedido) {
    return fail("not_found", t("Solicitação não encontrada."), 404, { requestId });
  }
  if (!podeSerRecusado(pedido)) {
    return fail("conflict", t("Esta solicitação já foi executada ou está em andamento e não pode ser recusada."), 409, {
      requestId,
    });
  }

  // O MESMO fato do `podeSerRecusado`, agora no banco. O ramo é escolhido
  // pelo que foi lido, mas CADA `where` refaz todas as condições do ramo: se o
  // worker assumiu o pedido nesse meio-tempo (o claim soma 1 a `attempts`), se
  // a aprovação o levou a `processing`, se o payload ganhou `aprovacao_manual`
  // ou se a marca `execucao_iniciada_em` apareceu, nenhuma linha casa.
  //
  // A marca de execução e a aprovação manual vão no where da recusa, não só
  // na memória: `request_payload` sem `aprovacao_manual: true` é o operador
  // JSONB `not cs` (o payload que não contém o par booleano true), e a coluna
  // é `is null`. O payload de uma escrita concorrente que não contém o par
  // (ausente ou `false`) continua passando, exatamente como o predicado em
  // memória (`=== true`).
  //
  // O `request_payload` volta do PRÓPRIO update: é o payload como está na hora
  // em que a recusa é gravada, e não o da leitura acima. Uma `/art12` que
  // gravou o marcador dela entre a leitura e este update aparece aqui — a
  // guarda `ja_avisado` e a gravação de `aviso_recusa` decidem por ele.
  const recusa = admin
    .from("lgpd_requests")
    .update({ status: "refused", completed_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("id", id)
    .not("request_payload", "cs", JSON.stringify({ aprovacao_manual: true }));
  const recusaComWhere =
    pedido.status === RECUSAVEL.status
      ? recusa.eq("status", RECUSAVEL.status).eq("attempts", RECUSAVEL.attempts)
      : recusa
          .eq("status", RECUSAVEL_NA_TRAVA.status)
          .eq("request_type", RECUSAVEL_NA_TRAVA.request_type)
          .eq("error_message", RECUSAVEL_NA_TRAVA.error_message)
          .eq("attempts", RECUSAVEL_NA_TRAVA.attempts)
          .is("execucao_iniciada_em", null);
  const { data: recusado, error: gravacaoErr } = await recusaComWhere.select("id, request_payload");
  if (gravacaoErr) {
    return fail("internal_error", gravacaoErr.message, 500, { requestId });
  }
  if (!recusado?.length) {
    return fail("conflict", t("Solicitação mudou de status durante a recusa."), 409, { requestId });
  }

  void audit({
    action: "lgpd.request_refused",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "lgpd_request",
    resourceId: id,
    requestId,
    metadata: {
      refused_reason,
      request_type: pedido.request_type,
      status_anterior: pedido.status,
    },
  });

  // ─── O AVISO AO TITULAR, DEPOIS DA RECUSA GRAVADA (#6739) ─────────────────
  //
  // Nada daqui para baixo desfaz a recusa: o pedido JÁ está `refused`. O que
  // a resposta carrega é só o estado do envio (`aviso`). O motivo vai para a
  // auditoria do aviso apenas em hash — o texto completo fica só na auditoria
  // de quem recusou (`lgpd.request_refused`).
  const motivoHash = createHash("sha256").update(refused_reason).digest("hex").slice(0, 12);

  const perfil = await perfilDaOrganizacao(admin, orgId);
  // No Brasil, o aviso é o da LGPD (art. 18, § 4º), sem o prazo de um mês do art. 12.º.
  const noBrasil = perfil.codigo === PAIS_PADRAO;

  // Depois de `refused`, ninguém mais escreve neste payload: a `/art12` só grava
  // em pedido aberto, o alarme de prazo e os workers filtram pelo status que
  // leram, e a aprovação não alcança pedido recusado. Por isso o payload que o
  // update devolveu é a base certa para a guarda e para a mesclagem abaixo — e
  // o marcador `art12` (a única cópia do motivo por extenso daquele aviso)
  // atravessa a gravação de `aviso_recusa` intacto.
  //
  // O que esta rota NÃO fecha: a `/art12` manda o e-mail ANTES de gravar o
  // marcador. Uma recusa que caia entre esse envio e essa gravação não vê o
  // marcador e avisa de novo (e a `/art12`, achando o pedido já `refused`, não
  // grava mais nada). A janela é da `/art12` e fica declarada no #6749.
  const payload = (recusado[0]?.request_payload ?? {}) as Record<string, unknown>;

  // A rota `/art12` também manda o aviso de recusa, e o pedido continua
  // `received` depois dele (ela não muda o status). Se ela já avisou, o
  // titular não recebe o segundo e-mail: mesma guarda dela (`kind`/`avisados`).
  // `avisados` importa sozinho: recusar e depois prorrogar pela `/art12` deixa
  // `kind = "extension"` com a recusa só na lista.
  const art12 = (payload["art12"] ?? null) as
    | { kind?: string; avisados?: string[] }
    | null;
  if (art12 && (art12.kind === "refusal" || (art12.avisados ?? []).includes("refusal"))) {
    void audit({
      action: "lgpd.refusal_notice_not_sent",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "lgpd_request",
      resourceId: id,
      requestId,
      metadata: {
        causa: "ja_avisado",
        motivo_hash: motivoHash,
        request_type: pedido.request_type,
      },
    });
    return ok(
      { request_id: id, status: "refused", aviso: { enviado: false, causa: "ja_avisado" } },
      { requestId },
    );
  }

  let emailTitular: string | null = null;
  if (pedido.contact_id) {
    const { data: contato } = await admin
      .from("contacts")
      .select("email")
      .eq("organization_id", orgId)
      .eq("id", pedido.contact_id)
      .maybeSingle();
    emailTitular = ((contato as { email?: string | null } | null)?.email ?? "").trim() || null;
  }
  const emailNoPayload = payload["email"];
  if (!emailTitular && typeof emailNoPayload === "string") {
    emailTitular = emailNoPayload.trim() || null;
  }

  if (!emailTitular) {
    void audit({
      action: "lgpd.refusal_notice_not_sent",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "lgpd_request",
      resourceId: id,
      requestId,
      metadata: {
        causa: "sem_email",
        motivo_hash: motivoHash,
        request_type: pedido.request_type,
      },
    });
    return ok(
      { request_id: id, status: "refused", aviso: { enviado: false, causa: "sem_email" } },
      { requestId },
    );
  }

  const recebidoEm = new Date(pedido.received_at);
  const agora = new Date();
  const prazo = prazoDeUmMes(recebidoEm);
  let messageId: string;
  try {
    const marca = await marcaDaSaida(orgId, { semMemo: true });
    ({ messageId } = noBrasil
      ? await sendAvisoDeRecusaLgpd({ requestId: id, marca, motivo: refused_reason, recebidoEm }, emailTitular)
      : await sendAvisoArt12(
          {
            desfecho: "recusa",
            requestId: id,
            marca,
            perfil,
            motivo: refused_reason,
            prazoDeUmMes: prazo,
            recebidoEm,
            agora,
          },
          emailTitular,
        ));
  } catch (err) {
    const causa =
      err instanceof Error && err.name === "EmailNotConfigured"
        ? "email_nao_configurado"
        : "falha_envio";
    void audit({
      action: "lgpd.refusal_notice_not_sent",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "lgpd_request",
      resourceId: id,
      requestId,
      metadata: {
        causa,
        motivo_hash: motivoHash,
        request_type: pedido.request_type,
      },
    });
    return ok(
      { request_id: id, status: "refused", aviso: { enviado: false, causa } },
      { requestId },
    );
  }

  // O prazo de um mês é do art. 12.º: no Brasil o marcador não o afirma nem o nega.
  const marcaAviso = {
    desfecho: "recusa",
    lei: noBrasil ? "lgpd" : "rgpd",
    sent_at: agora.toISOString(),
    dentro_do_prazo: noBrasil ? undefined : dentroDoPrazoDeUmMes(recebidoEm, agora),
    motivo_hash: motivoHash,
  };
  const { data: gravou, error: marcadorErr } = await admin
    .from("lgpd_requests")
    .update({ request_payload: { ...payload, aviso_recusa: marcaAviso } })
    .eq("organization_id", orgId)
    .eq("id", id)
    .eq("status", "refused")
    .select("id");
  const marcadorGravado = !marcadorErr && Boolean(gravou?.length);

  void audit({
    action: "lgpd.refusal_notice_sent",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "lgpd_request",
    resourceId: id,
    requestId,
    metadata: {
      motivo_hash: motivoHash,
      request_type: pedido.request_type,
      lei: marcaAviso.lei,
      dentro_do_prazo: marcaAviso.dentro_do_prazo,
      marcador_gravado: marcadorGravado,
      message_id: messageId,
    },
  });

  return ok(
    {
      request_id: id,
      status: "refused",
      aviso: { enviado: true, marcador_gravado: marcadorGravado },
    },
    { requestId },
  );
}
