/**
 * POST /api/v1/voice/ligacao-feita-nao-atendida
 *
 * Um sistema de voz de FORA do CRM avisa que a ligação que ele FEZ para um
 * contato terminou sem atendimento. A rota acha o contato pelo telefone e
 * publica `voice_call.outbound_unanswered`, o gatilho de automação "Quando uma
 * ligação feita não for atendida" — o que deixa a organização mandar um
 * "tentamos te ligar" por mensagem, criar tarefa ou mover o negócio.
 *
 * ─── Por que esta porta, e por que aqui ──────────────────────────────────────
 *
 * O `voice_call.missed` nasce do worker de voz do próprio CRM, que vê a ligação
 * RECEBIDA morrer tocando. A ligação feita por um sistema de voz externo não
 * passa por nenhum worker do CRM: o único jeito de o CRM saber é o sistema de
 * voz contar. A porta fica sob `/api/v1/voice`, que é a família da voz e está
 * fora das áreas de módulo por desenho (`lib/auth/portas-de-token/areas.ts`):
 * token de módulo não chega aqui, token de servidor da organização sim.
 *
 * ─── Quem pode chamar ───────────────────────────────────────────────────────
 *
 * Só token de servidor (`dsk_…`, escopo `mcp:write`). A sessão do navegador é
 * recusada: ninguém na tela "faz uma ligação que não foi atendida", e aceitar a
 * sessão deixaria qualquer atendente disparar a automação de um contato à mão.
 * A organização vem do token, nunca do corpo.
 *
 * ─── O que a rota NÃO faz ───────────────────────────────────────────────────
 *
 * - Não cria contato. Número sem ficha na organização responde 404 e nada é
 *   publicado: uma automação para quem o CRM não conhece não teria para quem
 *   mandar. Contato pessoal responde o mesmo 404, com o mesmo texto: token não
 *   é pessoa, e a diferença diria qual ficha é pessoal
 *   (`lib/api/recurso-pessoal.ts`).
 * - Não publica para contato bloqueado (a mesma recusa da ligação recebida em
 *   `lib/voip/resolve-caller.ts`). Responde 200 com `publicado: false` e o
 *   motivo, para o sistema de voz não tentar de novo.
 * - Não leva o telefone para o evento: o payload tem o contato e o `call_id`.
 *
 * O mesmo `call_id` avisado duas vezes publica uma vez só (índice único da
 * migration 9824) e responde igual nas duas, com `ja_publicado: true` na
 * segunda.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ApiError } from "@/lib/api/types";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { encontrarContatoPorTelefoneComBloqueio } from "@/lib/channels/contato-por-telefone";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { validateRequest } from "@/lib/schemas";
import { ligacaoFeitaNaoAtendidaSchema } from "@/lib/schemas/calls";
import { createAdminClient } from "@/lib/supabase/admin";
import { publicarLigacaoFeitaNaoAtendida } from "@/lib/voip/evento-de-ligacao-feita-nao-atendida";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();

  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "voice_calls",
    role: "agent",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);

  if (authz.via !== "token") {
    return fail(
      "forbidden",
      t("Esta porta é do sistema de voz: use um token de servidor da organização."),
      403,
      { requestId },
    );
  }
  // Rota que aceita Bearer (PUBLIC_PATHS): o teto de escrita do token é o
  // único estrangulamento que ela tem.
  const teto = await tetoDeEscritaDoToken(authz, "voice.outbound_unanswered", requestId);
  if (teto) return teto;

  let input;
  try {
    input = await validateRequest(ligacaoFeitaNaoAtendidaSchema, req);
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }

  const admin = createAdminClient();
  const contato = await encontrarContatoPorTelefoneComBloqueio(admin, authz.organizationId, input.phone_e164);
  // Contato pessoal responde o MESMO 404 de número sem ficha: token não é
  // pessoa, e uma resposta diferente diria qual ficha é pessoal
  // (`lib/api/recurso-pessoal.ts`).
  if (!contato || contato.is_personal) {
    return fail("not_found", t("Contato não encontrado."), 404, { requestId });
  }
  if (contato.is_blocked) {
    return ok({ publicado: false, motivo: "contato_bloqueado", contact_id: contato.id }, { requestId });
  }

  const resultado = await publicarLigacaoFeitaNaoAtendida(admin, {
    organizationId: authz.organizationId,
    contactId: contato.id,
    callId: input.call_id,
    endedAt: input.ended_at,
  });
  if (resultado === "falhou") {
    return fail("internal_error", t("Não foi possível registrar a ligação não atendida."), 500, { requestId });
  }

  if (resultado === "publicado") {
    void audit({
      action: "voice.outbound_unanswered_reported",
      actorApiTokenId: authz.apiTokenId ?? null,
      organizationId: authz.organizationId,
      resourceType: "contact",
      resourceId: contato.id,
      requestId,
      bypassedRls: true,
      metadata: { call_id: input.call_id },
    });
  }

  return ok(
    {
      publicado: true,
      ja_publicado: resultado === "ja_publicado",
      contact_id: contato.id,
    },
    { requestId },
  );
}
