/**
 * GET/POST /api/v1/cron/catalog-bling-sync — o catálogo da revenda se
 * atualiza a partir do Bling (#5217).
 *
 * ─── O que este cron faz ────────────────────────────────────────────────────
 *
 * Para cada organização com conexão ATIVA em `bling_credentials`, o conector
 * (`lib/integracoes/bling/sincronizar.ts`) renova o token se preciso, lê os
 * produtos pela API v3, traduz para os registros do feed e aplica pelo MESMO
 * caminho de `catalog-feed-sync`: cria o novo, atualiza preço/estoque do que
 * mudou e desativa o que saiu do ERP. Uma falha numa organização não desfaz as
 * outras, e nada é apagado.
 *
 * ─── Por que um cron novo, e não um pedaço do cron do feed ──────────────────
 *
 * O cron do feed percorre `catalog_feed_sources`; o conector tem outra origem
 * (API autenticada) e outra credencial. Manter as duas rodadas separadas evita
 * que uma fonte quebrada impeça a outra de sincronizar, e deixa o resumo de
 * cada uma no seu próprio registro. A regra de mesclar, criar, desativar e
 * travar é a mesma — `planejarRodada`/`aplicarPlano` —, não uma cópia.
 *
 * ─── Sem portão de piso ocioso nesta fatia ──────────────────────────────────
 *
 * A cadência é de 2 em 2 horas e a batida faz UMA leitura indexada por conexão
 * (o `select` de ids ativos). O portão `recursoOcioso("catalogo_do_feed")`
 * olha as fontes de feed, não as conexões do Bling; acrescentar o predicado
 * novo ao portão global fica para quando o módulo Bling tiver chave própria no
 * catálogo de módulos. Hoje a chave que libera a rodada é `catalogo_por_feed`,
 * a mesma do catálogo sincronizado.
 *
 * Auth: mesmo contrato dos demais crons (Bearer `INTERNAL_CRON_SECRET` |
 * `INTERNAL_SECRET`, fail-closed) — `lib/auth/cron-auth.ts`.
 *
 * NOTA DE DEPLOY: o agendamento vive em `docker/scheduler/entrypoint.sh`
 * (serviço `scheduler` do compose).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { BLING_MAXIMO_DE_CONEXOES_POR_BATIDA } from "@/lib/integracoes/bling/config";
import { sincronizarConexoesBling } from "@/lib/integracoes/bling/sincronizar";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function handler(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("unauthorized", "cron secret ausente ou inválido", 401, { requestId });
  }

  try {
    const admin = createAdminClient();

    // O `select` cross-tenant mora AQUI (rota de cron, ESTEIRAS da régua de
    // tenant); o módulo em `lib/` recebe os ids e só consulta por organização.
    const { data, error } = await admin
      .from("bling_credentials")
      .select("organization_id")
      .eq("ativo", true)
      .limit(BLING_MAXIMO_DE_CONEXOES_POR_BATIDA);
    if (error) throw new Error(`credencial_do_bling_lista_falhou: ${error.message}`);

    const ids = [
      ...new Set(
        ((data ?? []) as unknown as Array<{ organization_id?: string | null }>)
          .map((linha) => linha.organization_id)
          .filter((id): id is string => typeof id === "string" && id !== ""),
      ),
    ];
    if (ids.length === 0) return ok({ conexoes: [] }, { requestId });

    const conexoes = await sincronizarConexoesBling(admin, ids);
    if (conexoes === null) return ok({ pulado: "modulo_desligado" }, { requestId });

    const total = conexoes.reduce(
      (soma, conexao) => ({
        criados: soma.criados + conexao.criados,
        atualizados: soma.atualizados + conexao.atualizados,
        desativados: soma.desativados + conexao.desativados,
        inalterados: soma.inalterados + conexao.inalterados,
        erros: soma.erros + conexao.erros,
        vinculados: soma.vinculados + conexao.vinculados,
      }),
      { criados: 0, atualizados: 0, desativados: 0, inalterados: 0, erros: 0, vinculados: 0 },
    );

    logger.info("[catalog-bling-sync] concluído", {
      conexoes: conexoes.length,
      ...total,
      request_id: requestId,
    });

    if (total.criados + total.atualizados + total.desativados + total.vinculados > 0) {
      void audit({
        action: "catalog_products.synced_from_bling",
        resourceType: "catalog_products",
        requestId,
        bypassedRls: true,
        metadata: { conexoes: conexoes.length, ...total },
      });
    }

    return ok({ conexoes }, { requestId });
  } catch (erro) {
    const detalhe = erro instanceof Error ? erro.message : String(erro);
    logger.error("[catalog-bling-sync] falhou", { error: detalhe, request_id: requestId });
    return fail("cron_failed", detalhe, 500, { requestId });
  }
}

export const GET = handler;
export const POST = handler;
