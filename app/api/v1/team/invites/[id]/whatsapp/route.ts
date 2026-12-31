/**
 * POST /api/v1/team/invites/[id]/whatsapp — manda o convite em aberto pelo
 * WhatsApp de um número já conectado (#5714).
 *
 * ## O que a tela pede e o que esta rota faz
 *
 * O admin escolhe a conexão e digita o telefone; a mensagem sai com o
 * `accept_url` do convite. É a saída 2 da issue, a menor que resolve o problema
 * de verdade: a entrada de um usuário novo deixa de depender do e-mail, que é
 * justamente o que falha na instalação em que o SMTP é do cliente.
 *
 * ## Por que a resposta é 200 mesmo quando o convite NÃO sai
 *
 * Pelo mesmo motivo da rota do aviso de teste (`agenda/aviso/teste`): o canal
 * arquivado, o número em teto diário e o telefone que não é WhatsApp não são
 * erro de quem clicou — são o estado do mundo, e "o envio rodou e não saiu
 * porque a conexão está desconectada" é a resposta que o botão pediu. A frase
 * vem pronta (`fraseDaRecusa`), no idioma de quem clicou; a tela só a mostra.
 *
 * Só o que É erro do pedido vira `fail()`: papel insuficiente (403), convite
 * inexistente (404), corpo inválido (400) e o balde de três por hora (429).
 *
 * ## O telefone NÃO é gravado em `team_invites`
 *
 * A tabela não tem coluna de telefone. Persistir o número é uma migração, e a
 * fatia que já funciona ponta a ponta é esta: escolher número, digitar telefone,
 * mandar. Fica declarado no PR como passo seguinte.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { NextRequest } from "next/server";

import { criarPacingDoCanal } from "@/lib/agent-engine/pacing/ledger-supabase";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { env } from "@/lib/env";
import { createSupabaseAvisoDb, mascara } from "@/lib/escalacao/aviso-ao-suporte";
import { criarTransporteDoAviso } from "@/lib/escalacao/aviso-ao-suporte.handler";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ConviteDeTime } from "@/lib/team/convites";
import {
  enviarConvitePeloWhatsapp,
  fraseDaRecusa,
} from "@/lib/team/convite-por-whatsapp";

export const dynamic = "force-dynamic";

/**
 * Três envios por hora, por organização — o mesmo balde do teste do aviso de
 * agenda, e pela mesma razão: cada clique gasta uma mensagem do número do
 * cliente. O teto DIÁRIO do número é outro e é medido pelo `pacing_ledger`; este
 * aqui só impede que um clique repetido queime a cota em segundos.
 */
const ENVIOS_POR_HORA = 3;
const JANELA_SEGUNDOS = 3600;
const RECURSO = "team";

const corpo = z
  .object({
    channel_session_id: z.string().uuid(),
    telefone: z
      .string()
      .trim()
      .regex(/^\+[1-9][0-9]{7,14}$/),
  })
  .strict();

/** As colunas que o convite e o token precisam — as mesmas do reenvio. */
const COLUNAS_DO_CONVITE =
  "id, organization_id, email, role, interface_settings, invited_by, inviter_name, email_dispatched, created_at, last_sent_at, resend_count, expires_at, accepted_at, revoked_at";

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  // PRIMEIRO passo: esta rota gasta uma mensagem do número do cliente.
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;

  const authz = await requireRole("admin", { requestId, resource: RECURSO });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  if (!z.string().uuid().safeParse(id).success) {
    return fail("invalid_request", t("Convite inválido."), 400, { requestId });
  }

  let bruto: unknown;
  try {
    bruto = await req.json();
  } catch {
    return fail("invalid_request", t("Body inválido."), 400, { requestId });
  }
  const parsed = corpo.safeParse(bruto);
  if (!parsed.success) {
    return fail("validation_failed", t("Body inválido."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }
  const { channel_session_id: channelSessionId, telefone } = parsed.data;

  const balde = await checkRateLimit(
    `convite-whatsapp:${orgId}`,
    ENVIOS_POR_HORA,
    JANELA_SEGUNDOS,
  );
  if (!balde.allowed) {
    return fail(
      "rate_limited",
      t("Você já mandou três convites nesta hora. Espere um pouco antes do próximo."),
      429,
      {
        requestId,
        headers: {
          "Retry-After": String(JANELA_SEGUNDOS),
          "X-RateLimit-Limit": String(balde.limit),
          "X-RateLimit-Remaining": String(Math.max(0, balde.limit - balde.count)),
        },
      },
    );
  }

  // Service role porque `last_sent_at`/`expires_at`/`interface_settings` são a
  // matéria-prima do token; a organização vem da SESSÃO e o filtro é aplicado
  // aqui, nunca a partir do path.
  const admin = createAdminClient();
  const { data: row, error: readErr } = await admin
    .from("team_invites")
    .select(COLUNAS_DO_CONVITE)
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (readErr) return fail("internal_error", readErr.message, 500, { requestId });
  if (!row) return fail("not_found", t("Convite não encontrado."), 404, { requestId });

  const invite = row as ConviteDeTime;
  const resultado = await enviarConvitePeloWhatsapp(
    {
      db: createSupabaseAvisoDb(admin),
      transporte: await criarTransporteDoAviso(admin),
      pacing: await criarPacingDoCanal(admin),
      clock: () => new Date(),
      urlPublica: env.NEXT_PUBLIC_APP_URL,
    },
    {
      organizationId: orgId,
      organizationName: authz.org.name,
      channelSessionId,
      telefone,
      invite,
    },
  );

  // Auditado nos dois desfechos, sem o texto e com o número MASCARADO: a
  // trilha responde "quem mandou este convite por WhatsApp, por qual número e o
  // que aconteceu", sem guardar o celular de quem foi convidado.
  void audit({
    action: "member.invite_whatsapp_sent",
    organizationId: orgId,
    actorUserId: authz.user.id,
    resourceType: "membership",
    resourceId: invite.id,
    requestId,
    metadata: {
      destino_mascarado: mascara(telefone),
      canal: channelSessionId,
      email: invite.email,
      enviado: resultado.enviado,
      ...(resultado.enviado ? {} : { motivo: resultado.codigo }),
    },
  });

  return ok(
    {
      ...resultado,
      mensagem: resultado.enviado
        ? t("Convite enviado pelo WhatsApp.")
        : fraseDaRecusa(resultado.codigo, authz.user.idioma),
    },
    { requestId },
  );
}
