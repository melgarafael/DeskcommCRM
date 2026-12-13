/**
 * PUT /api/v1/painel-comercial/config — salva a configuração do painel comercial.
 *
 * Só `manager`+, só com a capacidade ligada. O corpo é a configuração inteira
 * do painel (campanhas do 3C, papel mínimo, filas); o que é do servidor — peso
 * travado em 1, início do ciclo, marco de retorno de ausência — é decidido em
 * `configParaGravar`. A gravação é atômica e só na chave do painel
 * (`mudarConfigDoPainel`), e `enabled` nunca passa por aqui.
 *
 * Fronteira de confiança: todo funil precisa ser desta organização (quem ficou
 * de fora é nomeado no 422). Os corretores são pessoas da fila, não usuários.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { portaDaAplicacao } from "@/lib/db";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { configParaGravar, configSchema, problemasDaConfig } from "@/lib/painel-comercial/config";
import { funisDaOrganizacao, mudarConfigDoPainel } from "@/lib/painel-comercial/config-servidor";
import { portaDaRota } from "@/lib/painel-comercial/porta";

export const dynamic = "force-dynamic";

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDaRota(requestId, { configurar: true });
  if (!porta.ok) return porta.response;
  const { t, org, user } = porta;

  const lido = configSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail("validation_failed", t("Corpo inválido."), 422, {
      requestId,
      details: { issues: lido.error.issues },
    });
  }
  const enviada = lido.data;

  const problemas = problemasDaConfig(enviada);
  if (problemas.length) {
    return fail("validation_failed", t("A configuração tem filas, funis ou membros repetidos."), 422, {
      requestId,
      details: { problemas },
    });
  }

  const funisDaOrg = new Set((await funisDaOrganizacao(portaDaAplicacao(), org.orgId)).map((f) => f.id));
  const funisDeFora = enviada.filas
    .flatMap((f) => f.empreendimentos.map((e) => e.pipeline_id))
    .filter((p) => !funisDaOrg.has(p));
  if (funisDeFora.length) {
    return fail("validation_failed", t("Há funil que não é desta organização."), 422, {
      requestId,
      details: { funis: funisDeFora },
    });
  }

  try {
    const agora = new Date();
    const gravada = await mudarConfigDoPainel(getRequestPool(), org.orgId, (atual) =>
      configParaGravar(enviada, atual, agora),
    );
    void audit({
      action: "painel_comercial.config_updated",
      actorUserId: user.id,
      organizationId: org.orgId,
      resourceType: "organizations",
      resourceId: org.orgId,
      requestId,
      metadata: {
        campanhas_3c: gravada.campanhas_3c,
        papel_minimo: gravada.papel_minimo,
        filas: gravada.filas.map((f) => ({ id: f.id, membros: f.membros.length, funis: f.empreendimentos.length })),
      },
    });
    return ok(gravada, { requestId });
  } catch (erro) {
    logger.error("painel_comercial.config_falhou", {
      organization_id: org.orgId,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t("Não foi possível salvar. Tente novamente."), 500, { requestId });
  }
}
