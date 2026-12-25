/**
 * Reprocessa o arquivo de webhook do canal por QR que o banco recusou por um
 * instante — a primeira metade do cron `app/api/v1/cron/webhook-replay` (a
 * segunda, a entrada que responde antes de processar, mora em
 * `./reprocessar-entradas-aceitas.ts`).
 *
 * Mora em `lib/channels/` porque precisa nomear o transporte (a ingestão, o
 * contrato do envelope, o valor de `provider` no arquivo), e esta é a fronteira
 * onde isso é permitido (`docs/doctrine/restricao-de-canal.md`, invariante 1).
 * A rota fica só com autenticação e auditoria.
 *
 * A rota do webhook já devolve 503 quando o banco falha de forma transitória, e
 * o transporte reentrega — mas por pouco tempo (segundos, não minutos). Um banco
 * fora por mais que isso (reinício, backup, troca de servidor) perdia a mensagem
 * mesmo com o 503. O arquivo cru dela, porém, continua em `webhook_events_log`,
 * marcado `error` com o prefixo `transitoria:` por `lib/waha/desfecho-do-webhook.ts`.
 *
 *   - relê essas linhas (recebidas há mais de `ESPERA_MS`, para não disputar com
 *     a reentrega do próprio transporte) e as passa pela MESMA ingestão da rota;
 *   - a reentrega é segura: `unique (organization_id, external_id)` transforma a
 *     mensagem que já entrou por outro caminho num `23505`, tratado como dedup;
 *   - a cada falha transitória soma uma tentativa; em `MAX_TENTATIVAS` a linha
 *     vira `dead` e a organização recebe UM aviso na Central (família
 *     `MENSAGEM_QUE_NAO_ENTROU`) — desistir calado recriaria o defeito;
 *   - para na terceira falha transitória seguida (na primeira em contenção): se o banco ainda não
 *     voltou, martelar as outras linhas só gasta o banco que está se recuperando.
 *
 * A ordem e o corte usam `received_at`: `webhook_events_log` não tem
 * `created_at` (`supabase/baseline.sql`, `create table public.webhook_events_log`).
 */
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { avisoDeEventoMorto, MENSAGEM_QUE_NAO_ENTROU } from "@/lib/event-log/aviso-de-evento-morto";
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";
import { processarEventoWaha } from "@/lib/waha/desfecho-do-webhook";
import { conferirContratoWaha, type WahaRoteamento } from "@/lib/waha/envelope";
import { PREFIXO_TRANSITORIA } from "@/lib/waha/falha-transitoria";
import { contencaoDeReplicaUnica, podeIngerirMensagem, tentarIniciarReplay } from "@/lib/waha/controle-de-ingestao";

import { marcarArquivoDoWebhookComoMorto } from "./arquivo-de-webhook";

/** Deixa a reentrega do próprio transporte acontecer antes (ela vem em segundos). */
export const ESPERA_MS = 2 * 60 * 1000;
/** Com o cron a cada minuto, ~20 min de banco fora antes de desistir. */
export const MAX_TENTATIVAS = 20;


type Admin = ReturnType<typeof createAdminClient>;

interface LinhaArquivada {
  id: string;
  organization_id: string;
  channel_session_id: string | null;
  payload_parsed: unknown;
  attempts: number;
  error_message: string | null;
}

export interface ResultadoDoReplay {
  lidas: number;
  processadas: number;
  ainda_falhando: number;
  desistidas: number;
}

async function desistir(
  admin: Admin,
  linha: LinhaArquivada,
  r: ResultadoDoReplay,
  desfecho: { motivo: string; tentativas: number; avisar: boolean },
): Promise<void> {
  const resultado = await marcarArquivoDoWebhookComoMorto(
    admin,
    linha,
    { status: "error", attempts: linha.attempts },
    desfecho,
  );
  if (resultado === "falhou") r.ainda_falhando += 1;
  if (resultado !== "gravado") return;
  r.desistidas += 1;
  if (desfecho.avisar) await avisarMensagemPerdida(admin, linha, desfecho.tentativas);
}

/** Um aviso aberto por organização enquanto durar — Central inundada ninguém lê. */
async function avisarMensagemPerdida(admin: Admin, linha: LinhaArquivada, tentativas: number): Promise<void> {
  try {
    const { data: jaAberto } = await admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", linha.organization_id)
      .eq("kind", "event_dead")
      .eq("status", "open")
      .eq("title", MENSAGEM_QUE_NAO_ENTROU.titulo)
      .limit(1)
      .maybeSingle();
    if (jaAberto) return;
    const { title, body } = avisoDeEventoMorto({
      eventType: "waha.webhook",
      tentativas,
      motivo: linha.error_message ?? "falha transitória do banco",
      efeito: MENSAGEM_QUE_NAO_ENTROU,
    });
    const { error } = await admin.from("agent_inbox_items").insert({
      organization_id: linha.organization_id,
      kind: "event_dead",
      severity: "critical",
      title,
      body,
    });
    // `23505` é outra rodada chegando primeiro ao índice único parcial da 0491
    // (issue #880): o aviso já está aberto, que é o desfecho que se queria.
    if (error && error.code !== "23505") {
      logger.error("[webhook-replay] aviso na Central falhou", {
        organization_id: linha.organization_id,
        detail: error.message,
      });
    }
  } catch (err) {
    logger.error("[webhook-replay] aviso na Central falhou", {
      organization_id: linha.organization_id,
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function reprocessarArquivoDeWebhooks(
  admin: Admin,
  now: Date,
  requestId: string,
): Promise<ResultadoDoReplay> {
  if (!contencaoDeReplicaUnica()) return executarReplay(admin, now, requestId);
  const liberar = tentarIniciarReplay();
  if (!liberar) return { lidas: 0, processadas: 0, ainda_falhando: 0, desistidas: 0 };
  try {
    return await executarReplay(admin, now, requestId);
  } finally {
    liberar();
  }
}

async function executarReplay(admin: Admin, now: Date, requestId: string): Promise<ResultadoDoReplay> {
  const corte = new Date(now.getTime() - ESPERA_MS).toISOString();
  // Ao retomar depois de uma indisponibilidade, a equipe pode preservar para
  // revisão manual o acervo que já tratou por outro caminho. O corte é da
  // instalação, nunca do webhook; lib/env.ts recusa valor inválido na partida.
  const contencao = contencaoDeReplicaUnica();
  const desde = contencao ? process.env.WAHA_REPLAY_NOT_BEFORE : undefined;
  if (desde && !Number.isFinite(Date.parse(desde))) {
    throw new Error("invalid WAHA_REPLAY_NOT_BEFORE");
  }
  const consulta = admin
    .from("webhook_events_log")
    .select("id, organization_id, channel_session_id, payload_parsed, attempts, error_message")
    .eq("provider", "waha")
    .eq("status", "error")
    .like("error_message", `${PREFIXO_TRANSITORIA}%`)
    .lt("received_at", corte);
  const { data, error } = await (desde
    ? consulta.gte("received_at", new Date(desde).toISOString())
    : consulta)
    .order("received_at", { ascending: true })
    .limit(contencao ? 5 : 50);
  if (error) throw new Error(`query_failed: ${error.message}`);

  const linhas = (data ?? []) as LinhaArquivada[];
  const r: ResultadoDoReplay = { lidas: linhas.length, processadas: 0, ainda_falhando: 0, desistidas: 0 };
  let falhasSeguidas = 0;

  for (const linha of linhas) {
    if (falhasSeguidas >= (contencao ? 1 : 3) || (contencao && !podeIngerirMensagem())) break;

    const contrato = linha.payload_parsed
      ? conferirContratoWaha(linha.payload_parsed as WahaRoteamento)
      : null;
    if (!contrato || !contrato.ok) {
      // Sem corpo (a retenção já o limpou) ou fora do contrato: tentar de novo
      // não muda nada. Morre, com aviso — a mensagem, se era uma, se perdeu.
      await desistir(admin, linha, r, {
        motivo: "replay: arquivo sem corpo legível",
        tentativas: linha.attempts,
        avisar: true,
      });
      continue;
    }

    const base = () =>
      admin
        .from("channel_sessions")
        .select(
          "id, organization_id, waha_session_name, webhook_secret_encrypted, status, is_warmup_complete, warmup_started_at",
        )
        .eq("id", linha.channel_session_id ?? "")
        .eq("organization_id", linha.organization_id);
    const { data: session, error: sessErr } = await queryTolerantToMissingArchived(
      () => base().is(ARCHIVED_AT, null).maybeSingle(),
      () => base().maybeSingle(),
    );
    if (sessErr) {
      // A própria leitura falhou: o banco ainda não voltou. Conta e segue a regra de parada.
      falhasSeguidas += 1;
      r.ainda_falhando += 1;
      continue;
    }
    if (!session) {
      // Canal apagado ou arquivado: a rota também não ingeriria. Sem aviso — foi decisão de alguém.
      await desistir(admin, linha, r, {
        motivo: "replay: canal inexistente ou arquivado",
        tentativas: linha.attempts,
        avisar: false,
      });
      continue;
    }

    const desfecho = await processarEventoWaha(admin, session, contrato.envelope, requestId, linha.id);
    // A disputa pelo portao nao e falha: preserve a linha e as tentativas.
    if (desfecho === "adiado") break;
    if (desfecho === "tentar_de_novo") {
      falhasSeguidas += 1;
      const tentativas = linha.attempts + 1;
      if (tentativas >= MAX_TENTATIVAS) {
        await desistir(admin, linha, r, {
          motivo: linha.error_message ?? "transitoria",
          tentativas,
          avisar: true,
        });
      } else {
        await admin
          .from("webhook_events_log")
          .update({ attempts: tentativas })
          .eq("id", linha.id)
          .eq("organization_id", linha.organization_id);
        r.ainda_falhando += 1;
      }
      continue;
    }
    falhasSeguidas = 0;
    if (desfecho === "processado") r.processadas += 1;
    else r.desistidas += 1;
  }
  return r;
}
