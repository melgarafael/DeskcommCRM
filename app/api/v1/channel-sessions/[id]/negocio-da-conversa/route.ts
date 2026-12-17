import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import {
  COLUNA_DA_CHAVE,
  COLUNA_DO_MODO_DO_CELULAR,
  lerOpcoesDoCanal,
  salvarModoDoCelularDoCanal,
  salvarNegocioDoCanal,
} from "@/lib/channels/negocio-da-conversa";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

/**
 * As opções por conexão: as conversas novas deste número criam negócio no
 * funil (#4670) e, quando quem fala primeiro é o operador pelo celular, o card
 * nasce na hora ou só quando o contato responder (#6462)?
 *
 * Os padrões são os do banco (`not null default true` e `not null default
 * 'na_hora'`, migrations 9459 e 9747): a rota não decide nada quando a coluna
 * não veio — só a ausência de leitura vira erro.
 *
 * Mesma porta de admin da tela de conexões (`ai-access`, `acervo`): leitura para
 * admin (o `allowPlatformAdmin: "leitura"` do suporte), escrita auditada. O
 * `organization_id` sai da sessão, nunca do corpo, e vai no filtro da leitura e
 * da gravação — é o que impede uma organização de ler ou escrever a chave de
 * outra.
 */
export async function GET(_req: NextRequest, { params }: Context): Promise<Response> {
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: "leitura" });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", "Canal inválido.", 422, { requestId });
  const opcoes = await lerOpcoesDoCanal(createAdminClient(), auth.org.orgId, id);
  if (opcoes === null) return fail("not_found", "Canal não encontrado.", 404, { requestId });
  return ok(
    {
      [COLUNA_DA_CHAVE]: opcoes.ligado,
      [COLUNA_DO_MODO_DO_CELULAR]: opcoes.modoDoCelular,
    },
    { requestId },
  );
}

export async function PATCH(req: NextRequest, { params }: Context): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: true });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", "Canal inválido.", 422, { requestId });
  // As chaves são literais aqui (e não as constantes) para o zod dar o tipo
  // exato: com chave computada o `noUncheckedIndexedAccess` devolveria valor
  // opcional, e "ausente" não existe depois do `safeParse`.
  const parsed = z
    .object({
      conversa_nova_cria_negocio: z.boolean().optional(),
      conversa_pelo_celular_cria_negocio: z.enum(["na_hora", "quando_responder"]).optional(),
    })
    .refine(
      (corpo) =>
        corpo.conversa_nova_cria_negocio !== undefined ||
        corpo.conversa_pelo_celular_cria_negocio !== undefined,
      { message: "Informe ao menos uma opção da conexão." },
    )
    .safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail(
      "validation_failed",
      "Informe se as conversas novas deste número devem criar negócio no funil e quando a conversa iniciada pelo celular cria o card.",
      422,
      { requestId },
    );

  const db = createAdminClient();
  const auditoria: Record<string, unknown> = {};
  const resposta: Record<string, unknown> = {};

  if (parsed.data.conversa_nova_cria_negocio !== undefined) {
    const salvo = await salvarNegocioDoCanal(db, auth.org.orgId, id, parsed.data.conversa_nova_cria_negocio);
    if (salvo === null) return fail("not_found", "Canal não encontrado.", 404, { requestId });
    auditoria[COLUNA_DA_CHAVE] = salvo;
    resposta[COLUNA_DA_CHAVE] = salvo;
  }

  if (parsed.data.conversa_pelo_celular_cria_negocio !== undefined) {
    const salvo = await salvarModoDoCelularDoCanal(
      db,
      auth.org.orgId,
      id,
      parsed.data.conversa_pelo_celular_cria_negocio,
    );
    if (salvo === null) return fail("not_found", "Canal não encontrado.", 404, { requestId });
    auditoria[COLUNA_DO_MODO_DO_CELULAR] = salvo;
    resposta[COLUNA_DO_MODO_DO_CELULAR] = salvo;
  }

  void audit({
    action: "channel.negocio_da_conversa_updated",
    actorUserId: auth.user.id,
    organizationId: auth.org.orgId,
    resourceType: "channel_session",
    resourceId: id,
    requestId,
    // O valor novo E o anterior ficam no registro? Não: o anterior exigiria uma
    // leitura a mais só para a trilha. O que a auditoria precisa responder é
    // "quem desligou a criação neste número e quando" — e é isso que fica.
    metadata: auditoria,
  });
  return ok(resposta, { requestId });
}
