/**
 * GET/POST /api/v1/cron/webhook-replay — a mensagem que não terminou de entrar
 * volta a ser tentada, pelo arquivo do webhook.
 *
 * Duas metades, cada uma com a sua regra em `lib/channels/`:
 *
 *   - o canal por QR devolve 503 quando o banco falha de forma transitória e o
 *     transporte reentrega por alguns segundos; o que não entrar nessa janela
 *     fica no arquivo marcado `transitoria:` (`reprocessar-arquivo-de-webhook.ts`);
 *   - a entrada que responde ao provedor ANTES de processar deixa a linha
 *     `received` e aceita quando a ingestão não termina — o contêiner reiniciou
 *     no meio, ou ela falhou (`reprocessar-entradas-aceitas.ts`);
 *   - a entrega do canal oficial da Meta com mensagem recebida, arquivada antes
 *     de processar, que nenhuma entrega fechou: caiu no meio ou só bateu no
 *     `23505` (`meta/retomar-entregas.ts`, #6301);
 *   - a falha TRANSITÓRIA do canal parceiro homologado, arquivada `error` com
 *     `transitoria:` e respondida 503 com `Retry-After`
 *     (`reprocessar-transitoria-do-parceiro.ts`, #6182).
 *
 * As quatro rodam a cada minuto, uma depois da outra, e a falha de uma não impede
 * as outras: são filas diferentes, e o banco que recusou a primeira leitura pode
 * aceitar a seguinte. Todas ficam DEPOIS do portão do piso ocioso, e por isso o
 * sinal `webhook_replay` de `lib/cron/piso-ocioso.ts` cobre as quatro filas. Aqui
 * ficam só a autenticação e a auditoria.
 *
 * Auth: mesmo contrato dos demais crons (Bearer INTERNAL_CRON_SECRET|
 * INTERNAL_SECRET, fail-closed). Agendado no serviço `scheduler`
 * (`docker/scheduler/entrypoint.sh`).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import {
  reprocessarArquivoDeWebhooks,
  type ResultadoDoReplay,
} from "@/lib/channels/reprocessar-arquivo-de-webhook";
import { retomarEntregasDaMeta } from "@/lib/channels/meta/retomar-entregas";
import { reprocessarEntradasAceitas } from "@/lib/channels/reprocessar-entradas-aceitas";
import { reprocessarTransitoriasDoParceiro } from "@/lib/channels/reprocessar-transitoria-do-parceiro";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * Os passos que rodam DEPOIS do portão do piso ocioso, na ordem do arquivo.
 * `tests/unit/cron-passa-pelo-portao.test.ts` lê o AST e reprova se divergir:
 * passo novo aqui embaixo NÃO roda numa instalação sem trabalho no arquivo.
 */
const PASSOS_DEPOIS_DO_PORTAO = [
  "const admin",
  "const agora",
  "let falhou",
  "let porQr",
  "try",
  "let aceitas",
  "try",
  "let daMeta",
  "try",
  "let doParceiro",
  "try",
  "const result",
  "if (efeito(porQr) + efeito(aceitas) + efeito(daMeta) + efeito(doParceiro) > 0)",
  "if (falhou)",
  "return",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

const VAZIO: ResultadoDoReplay = { lidas: 0, processadas: 0, ainda_falhando: 0, desistidas: 0 };

const efeito = (r: ResultadoDoReplay) => r.processadas + r.desistidas;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  // #3694 (crédito: @webtecnica): sem NENHUMA linha transitória no arquivo, a
  // rodada saía vazia em 143 de 144 tiques (medido na issue). O piso ocioso
  // responde isso de um retrato em memória (lib/cron/piso-ocioso.ts), sem
  // trazer as 50 linhas com `payload_parsed` que o replay carrega. O sinal é um
  // SUPERCONJUNTO dos filtros das duas metades (não aplica o corte de espera),
  // de propósito: linha recém-arquivada nunca fica invisível para o replay.
  if (await recursoOcioso("webhook_replay")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  const admin = createAdminClient();
  const agora = new Date();
  let falhou = false;

  let porQr: ResultadoDoReplay = VAZIO;
  try {
    porQr = await reprocessarArquivoDeWebhooks(admin, agora, requestId);
  } catch (err) {
    falhou = true;
    logger.error("[webhook-replay] falhou", { error: err instanceof Error ? err.message : String(err), requestId });
  }

  let aceitas: ResultadoDoReplay = VAZIO;
  try {
    aceitas = await reprocessarEntradasAceitas(admin, agora);
  } catch (err) {
    falhou = true;
    logger.error("[webhook-replay] entradas aceitas falharam", {
      error: err instanceof Error ? err.message : String(err),
      requestId,
    });
  }

  // A entrega do canal oficial que ficou no meio (#6301).
  let daMeta: ResultadoDoReplay = VAZIO;
  try {
    daMeta = await retomarEntregasDaMeta(admin, agora);
  } catch (err) {
    falhou = true;
    logger.error("[webhook-replay] entregas da Meta falharam", {
      error: err instanceof Error ? err.message : String(err),
      requestId,
    });
  }

  // A falha transitória do canal parceiro homologado que passou da janela de
  // reentrega e ficou arquivada com `transitoria:` (#6182).
  let doParceiro: ResultadoDoReplay = VAZIO;
  try {
    doParceiro = await reprocessarTransitoriasDoParceiro(admin, agora);
  } catch (err) {
    falhou = true;
    logger.error("[webhook-replay] transitorias do parceiro falharam", {
      error: err instanceof Error ? err.message : String(err),
      requestId,
    });
  }

  // O formato de antes continua no topo (é o do canal por QR); as outras filas
  // vão em chaves próprias, para quem lê a auditoria saber de qual fila veio.
  const result = {
    ...porQr,
    entradas_aceitas: aceitas,
    entregas_da_meta: daMeta,
    transitorias_do_parceiro: doParceiro,
  };

  // Rodada que não reprocessou nem desistiu de nada não é mutação e não audita.
  if (efeito(porQr) + efeito(aceitas) + efeito(daMeta) + efeito(doParceiro) > 0) {
    void audit({
      action: "webhook.replay_run",
      organizationId: null,
      bypassedRls: true,
      metadata: result as unknown as Record<string, unknown>,
      requestId,
    });
  }

  if (falhou) return fail("internal_error", "Failed to replay webhooks.", 500, { requestId });
  return ok(result, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
