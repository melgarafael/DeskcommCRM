import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/channel-sessions/[id]/proxy/teste — a PROVA da saída pelo proxy
 * deste número (#4916, F3), com a cidade do IP (F5).
 *
 * O #5829 (F1/F4) garante que o proxy está CONFIGURADO na sessão. Esta rota
 * responde outra pergunta: o tráfego realmente sai por ele? Ela mede o IP de
 * saída com e sem o proxy — pela régua única do número → empresa — e reprova
 * quando os dois são o mesmo IP (proxy configurado, mas não usado). O resultado
 * medido (IP, cidade/UF/país, instante) é guardado no `metadata` do canal, e é
 * de lá que o cartão lê: nenhuma geolocalização roda no caminho quente.
 *
 * Não grava configuração nenhuma — o proxy em si continua sendo trocado pelo
 * PATCH. Aqui só se mede e se guarda a MEDIÇÃO; o teste que passa grava no
 * canal e usa a credencial guardada, então entra na auditoria
 * (`channel.proxy_tested`, sem a senha).
 *
 * Admin only, como o cartão em que a tela vive; organization_id vem da sessão.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { testarSaidaDoCanal, type MotivoDaSaida } from "@/lib/channels/saida-pelo-proxy";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

/**
 * Uma frase por motivo, em pt-BR. A tela traduz o MOTIVO (código), não a frase:
 * o texto de tela mora no dicionário, com espanhol, e este aqui é o que um
 * consumidor de API lê.
 */
const FRASE_DO_MOTIVO: Record<MotivoDaSaida, string> = {
  sem_proxy: "Este número não tem proxy de saída configurado, nem próprio nem padrão da empresa.",
  esquema_nao_testavel: "Só é possível testar proxy http ou https.",
  identidade_indisponivel: "Não foi possível medir a saída: a instalação não alcançou o serviço de eco de IP.",
  proxy_indisponivel: "O proxy não respondeu.",
  proxy_recusou: "O proxy recusou a credencial.",
  resposta_invalida: "O proxy respondeu algo que não é um endereço de saída.",
  nao_passou_pelo_proxy: "O tráfego não saiu pelo proxy: o IP observado é o desta instalação.",
  destino_recusado: "O proxy de saída configurado para este número não pôde ser usado. Confira o endereço em Conexões.",
};

export async function POST(_req: NextRequest, { params }: Context): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: true });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", "Canal inválido.", 422, { requestId });

  const resultado = await testarSaidaDoCanal(createAdminClient(), auth.org.orgId, id);
  if (!resultado) return fail("not_found", "Canal não encontrado.", 404, { requestId });
  if (!resultado.ok) {
    return fail("proxy_nao_provado", FRASE_DO_MOTIVO[resultado.motivo], 422, {
      requestId,
      details: {
        motivo: resultado.motivo,
        ip_direto: resultado.ipDireto,
        ip_observado: resultado.ipObservado,
      },
    });
  }
  void audit({
    action: "channel.proxy_tested",
    actorUserId: auth.user.id,
    organizationId: auth.org.orgId,
    resourceType: "channel_session",
    resourceId: id,
    requestId,
    // O endereço não é segredo; a senha não entra aqui em nenhuma hipótese.
    metadata: { servidor: resultado.servidor, esquema: resultado.scheme, ip: resultado.ip },
  });
  return ok(resultado, { requestId });
}
