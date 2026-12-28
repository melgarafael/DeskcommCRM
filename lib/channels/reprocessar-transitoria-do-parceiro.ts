/**
 * Recolhe a falha TRANSITÓRIA do canal parceiro (Datafy) que ficou só no arquivo.
 *
 * A entrada genérica de canal (`app/api/v1/webhooks/_entrada-do-canal.ts`) grava
 * a linha em `webhook_events_log` como `error` com `transitoria: ingestao: …`
 * quando a ingestão falha de um jeito que repetir resolve, e responde 503 com
 * `Retry-After` para o parceiro reentregar. A reentrega do parceiro, porém, dura
 * pouco: se o banco ficar fora por mais que essa janela, a mensagem ficava só no
 * arquivo — o `webhook-replay` só relia `provider = 'waha'`.
 *
 *   - lê as linhas `error` do Datafy com o prefixo `transitoria:` recebidas há
 *     mais de `ESPERA_MS` (a mesma folga do canal por QR, para não disputar com
 *     a reentrega do parceiro). Erro PERMANENTE fica de fora: a entrada o
 *     arquiva como `ingestao: …` sem o prefixo, e repetir não muda nada;
 *   - passa o corpo cru pela MESMA ingestão da rota (`processarEnvelopeDatafy`),
 *     sem reconferir o HMAC — a linha só nasceu depois de a assinatura valer e
 *     de o evento ser do número e da conta daquela sessão;
 *   - TOMA a linha antes de processar (`attempts = n` → `n + 1` com
 *     `status = 'error'`): duas rodadas que se sobreponham não ingerem juntas;
 *   - gravar de novo é seguro: `unique (organization_id, external_id)` transforma
 *     a repetição em `23505`/`duplicate`, que esta rodada fecha como tratada;
 *   - a linha que continua falhando de forma transitória soma tentativa e segue
 *     `error`; em `MAX_TENTATIVAS` vira `dead` e a organização recebe UM aviso na
 *     Central (família da mensagem do número oficial que não entrou);
 *   - erro permanente no reprocessamento também vira `dead` com aviso: o
 *     arquivo não pode ficar dizendo `transitoria:` para sempre;
 *   - para na terceira falha seguida da rodada (o banco ainda não voltou) e
 *     depois de `PRAZO_DA_FASE_MS`, como as outras filas do cron.
 *
 * A janela REAL de reentrega do Datafy não foi medida (a issue pede medir): o
 * corte de espera aqui é o mesmo do canal por QR, deliberadamente conservador.
 */
import type { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";
import { PREFIXO_TRANSITORIA } from "@/lib/waha/falha-transitoria";

import { ARCHIVED_AT, queryTolerantToMissingArchived } from "./archived";
import { fecharArquivoDoWebhook, marcarArquivoDoWebhookComoMorto } from "./arquivo-de-webhook";
import { CHANNEL_PROVIDER_DATAFY } from "./capabilities";
import { processarEnvelopeDatafy, type InboundWebhookOutcome } from "./inbound";
import {
  ESPERA_MS,
  MAX_TENTATIVAS,
  type ResultadoDoReplay,
} from "./reprocessar-arquivo-de-webhook";
import { avisarMensagemPerdida } from "./reprocessar-entradas-aceitas";

/** A rodada não começa linha nova depois disto (o agendador corta em 45 s). */
export const PRAZO_DA_FASE_MS = 10_000;
const LOTE = 10;
const FALHAS_SEGUIDAS_PARA_PARAR = 3;
const COLUNAS =
  "id, organization_id, channel_session_id, raw_body, payload_parsed, attempts, error_message";

type Admin = ReturnType<typeof createAdminClient>;

interface LinhaDoParceiro {
  id: string;
  organization_id: string;
  channel_session_id: string | null;
  raw_body: string | null;
  payload_parsed: unknown;
  attempts: number;
  error_message: string | null;
}

/**
 * A sessão da linha, ou `null` quando o canal foi apagado/arquivado/trocou de
 * provider. Lança se a leitura falhar (o banco ainda não voltou).
 */
async function sessaoDaLinha(
  admin: Admin,
  linha: LinhaDoParceiro,
): Promise<{ id: string; organization_id: string; provider: string } | null> {
  const base = () =>
    admin
      .from("channel_sessions")
      .select("id, organization_id, provider")
      .eq("id", linha.channel_session_id ?? "")
      .eq("organization_id", linha.organization_id)
      .eq("provider", CHANNEL_PROVIDER_DATAFY);
  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );
  if (error) throw new Error(`sessão não lida: ${error.message}`);
  return (data as { id: string; organization_id: string; provider: string } | null) ?? null;
}

export async function reprocessarTransitoriasDoParceiro(
  admin: Admin,
  now: Date,
  opcoes: { relogio?: () => number } = {},
): Promise<ResultadoDoReplay> {
  const relogio = opcoes.relogio ?? Date.now;
  const inicio = relogio();
  const corte = new Date(now.getTime() - ESPERA_MS).toISOString();

  const { data, error } = await admin
    .from("webhook_events_log")
    .select(COLUNAS)
    .eq("provider", CHANNEL_PROVIDER_DATAFY)
    .eq("status", "error")
    .like("error_message", `${PREFIXO_TRANSITORIA}%`)
    .lt("received_at", corte)
    .order("received_at", { ascending: true })
    .limit(LOTE);
  if (error) throw new Error(`query_failed: ${error.message}`);

  const linhas = (data ?? []) as LinhaDoParceiro[];
  const r: ResultadoDoReplay = {
    lidas: linhas.length,
    processadas: 0,
    ainda_falhando: 0,
    desistidas: 0,
  };
  let falhasSeguidas = 0;

  for (const linha of linhas) {
    if (falhasSeguidas >= FALHAS_SEGUIDAS_PARA_PARAR) break;
    if (relogio() - inicio >= PRAZO_DA_FASE_MS) break;

    // ─── Tomar a linha ─────────────────────────────────────────────────────
    // O UPDATE condicional é a trava: só uma rodada passa de `n` para `n + 1`.
    const tentativas = linha.attempts + 1;
    const { data: tomada, error: erroAoTomar } = await admin
      .from("webhook_events_log")
      .update({ attempts: tentativas })
      .eq("id", linha.id)
      .eq("organization_id", linha.organization_id)
      .eq("status", "error")
      .eq("attempts", linha.attempts)
      .select("id");
    if (erroAoTomar) {
      falhasSeguidas += 1;
      r.ainda_falhando += 1;
      continue;
    }
    if (((tomada as { id: string }[] | null) ?? []).length === 0) continue;

    const morrer = async (motivo: string, avisar: boolean): Promise<void> => {
      const resultado = await marcarArquivoDoWebhookComoMorto(
        admin,
        linha,
        { status: "error", attempts: tentativas },
        { motivo, tentativas },
      );
      if (resultado === "falhou") r.ainda_falhando += 1;
      if (resultado !== "gravado") return;
      r.desistidas += 1;
      if (avisar) await avisarMensagemPerdida(admin, linha, tentativas, motivo);
    };

    const seguirTentando = async (motivo: string): Promise<void> => {
      falhasSeguidas += 1;
      if (tentativas >= MAX_TENTATIVAS) {
        await morrer(motivo, true);
        return;
      }
      const { error: erroAoRegistrar } = await admin
        .from("webhook_events_log")
        .update({ error_message: motivo.slice(0, 500) })
        .eq("id", linha.id)
        .eq("organization_id", linha.organization_id);
      if (erroAoRegistrar) {
        logger.warn("[webhook-replay] transitoria do parceiro não registrada", {
          log_id: linha.id,
          detail: erroAoRegistrar.message,
        });
      }
      r.ainda_falhando += 1;
    };

    if (!linha.raw_body) {
      // Sem corpo (a retenção já o limpou): tentar de novo não muda nada.
      await morrer("replay: arquivo sem corpo", true);
      continue;
    }

    let sessao: { id: string; organization_id: string; provider: string } | null;
    try {
      sessao = await sessaoDaLinha(admin, linha);
    } catch (err) {
      await seguirTentando(
        `${PREFIXO_TRANSITORIA} ingestao: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }
    if (!sessao) {
      // Canal apagado, arquivado ou trocado de provider: a rota também não
      // ingeriria. Sem aviso — foi decisão de alguém.
      await morrer("replay: canal inexistente ou arquivado", false);
      continue;
    }

    let desfecho: InboundWebhookOutcome;
    try {
      desfecho = await processarEnvelopeDatafy(admin, { session: sessao, rawBody: linha.raw_body });
    } catch (err) {
      await seguirTentando(
        `${PREFIXO_TRANSITORIA} ingestao: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }

    if (!desfecho.ok) {
      // Corpo fora do contrato (ou canal trocado): repetir não muda nada.
      await morrer(`replay: ${desfecho.code}: ${desfecho.message}`.slice(0, 500), true);
      continue;
    }

    if (desfecho.falhas) {
      const motivo = `${PREFIXO_TRANSITORIA} ingestao: ${desfecho.falhas.motivos.join("; ")}`.slice(
        0,
        500,
      );
      if (desfecho.falhas.transitoria) {
        await seguirTentando(motivo);
      } else {
        // A ingestão respondeu que o que resta é permanente: o arquivo não pode
        // seguir dizendo `transitoria:` e ser relido a cada minuto.
        await morrer(`replay: ${motivo}`.slice(0, 500), true);
      }
      continue;
    }

    falhasSeguidas = 0;
    await fecharArquivoDoWebhook(admin, linha.id, {
      status: "processed",
      validSignature: true,
      erro: null,
    });
    r.processadas += 1;
  }
  return r;
}
