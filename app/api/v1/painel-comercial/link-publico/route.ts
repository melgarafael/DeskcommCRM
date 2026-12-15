/**
 * /api/v1/painel-comercial/link-publico — o link do painel para TV, sem login.
 *
 *  - POST gera um link novo. Havendo um, TROCA: o hash gravado muda e a chave
 *    anterior para de abrir na hora. A chave em texto sai SÓ nesta resposta
 *    (`Cache-Control: no-store`); o banco guarda o hash SHA-256.
 *  - DELETE revoga: apaga a entrada. Revogar sem link é sucesso (`havia: false`).
 *
 * Porta: a da configuração do painel (`portaDaRota({ configurar: true })`:
 * capacidade ligada, `manager`+) e, por cima, ADMIN da área pela régua única do
 * projeto (`podeAdministrarEmpresa`): o link expõe os números sem senha, então
 * gerente configura o painel mas não abre a porta. Escrita negada a quem entra
 * pelo suporte. A auditoria registra gerar e revogar, nunca a chave nem o hash.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { caminhoDoPainelPublico, novoLinkPublico } from "@/lib/painel-comercial/link-publico";
import { gravarLinkPublico } from "@/lib/painel-comercial/link-publico-servidor";
import { portaDaRota } from "@/lib/painel-comercial/porta";

export const dynamic = "force-dynamic";

const SEM_CACHE = { "Cache-Control": "no-store" };

/** A porta da configuração do painel + admin da área. */
async function portaDoLink(requestId: string) {
  const porta = await portaDaRota(requestId, { configurar: true });
  if (porta.ok && !podeAdministrarEmpresa(porta.user, porta.org)) {
    return {
      ok: false as const,
      response: fail("forbidden", porta.t("Só um administrador da área gera ou revoga o link para TV."), 403, { requestId }),
    };
  }
  return porta;
}

export async function POST(): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDoLink(requestId);
  if (!porta.ok) return porta.response;
  const { t, org, user } = porta;

  try {
    const { chave, link } = novoLinkPublico(user.id, new Date());
    const { havia } = await gravarLinkPublico(getRequestPool(), org.orgId, link);
    void audit({
      action: "painel_comercial.public_link_created",
      actorUserId: user.id,
      organizationId: org.orgId,
      resourceType: "organizations",
      resourceId: org.orgId,
      requestId,
      metadata: { substituiu_anterior: havia },
    });
    return ok(
      { chave, caminho: caminhoDoPainelPublico(chave), criado_em: link.criado_em },
      { requestId, status: 201, headers: SEM_CACHE },
    );
  } catch (erro) {
    logger.error("painel_comercial.link_publico_falhou", {
      organization_id: org.orgId,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t("Não foi possível gerar o link. Tente novamente."), 500, { requestId });
  }
}

export async function DELETE(): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDoLink(requestId);
  if (!porta.ok) return porta.response;
  const { t, org, user } = porta;

  try {
    const { havia } = await gravarLinkPublico(getRequestPool(), org.orgId, null);
    if (havia) {
      void audit({
        action: "painel_comercial.public_link_revoked",
        actorUserId: user.id,
        organizationId: org.orgId,
        resourceType: "organizations",
        resourceId: org.orgId,
        requestId,
      });
    }
    return ok({ havia }, { requestId, headers: SEM_CACHE });
  } catch (erro) {
    logger.error("painel_comercial.link_publico_falhou", {
      organization_id: org.orgId,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t("Não foi possível revogar o link. Tente novamente."), 500, { requestId });
  }
}
