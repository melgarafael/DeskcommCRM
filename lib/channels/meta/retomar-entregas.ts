/**
 * Retoma a entrega do canal oficial que ficou no meio (#6301): a terceira parte
 * do cron `app/api/v1/cron/webhook-replay`.
 *
 * A rota da Meta arquiva a entrega com mensagem recebida ANTES de processar
 * (`arquivarEntregaAceita`), e quem fecha a linha é a entrega que terminou os
 * efeitos de toda mensagem dela. A linha que ficou `received` é de uma entrega
 * que caiu, falhou ou só bateu no `23505`. Este passo:
 *
 *   - relê essas linhas recebidas há mais de `ESPERA_DA_ENTRADA_MS` (a entrega
 *     da própria requisição leva segundos; cinco minutos a deixam longe);
 *   - TOMA a linha antes (`attempts = n` → `n + 1`), como a metade do outro canal;
 *   - passa cada mensagem recebida do corpo pela MESMA ingestão da rota, com
 *     `retomada`: a mensagem que não entrou entra; a que entrou decide pela marca
 *     dos efeitos (`./efeitos-da-entrada.ts`);
 *   - mais velha que `JANELA_DA_ENTRADA_MS`, não acorda o agente: só o que é
 *     seguro repetir, e a mensagem que nem entrou vira aviso;
 *   - avisa a Central quando uma mensagem ficou só com o seguro (começou e não
 *     terminou) ou não entrou: nada some calado;
 *   - só as mensagens recebidas do corpo: status e eco atrasados reescreveriam
 *     estado mais novo (ver `EVENTOS_QUE_RESPONDEM_ANTES` em `../inbound.ts`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  MENSAGEM_DO_NUMERO_OFICIAL_INTERROMPIDA,
  MENSAGEM_DO_NUMERO_OFICIAL_QUE_NAO_ENTROU,
  MENSAGEM_DO_NUMERO_OFICIAL_SEM_ATENDIMENTO,
} from "@/lib/event-log/aviso-de-evento-morto";
import { logger } from "@/lib/logger";

import { ARCHIVED_AT, queryTolerantToMissingArchived } from "../archived";
import { fecharArquivoDoWebhook, marcarArquivoDoWebhookComoMorto } from "../arquivo-de-webhook";
import { CHANNEL_PROVIDER_META } from "../capabilities";
import { MAX_TENTATIVAS, type ResultadoDoReplay } from "../reprocessar-arquivo-de-webhook";
import {
  avisarMensagemPerdida,
  ESPERA_DA_ENTRADA_MS,
  JANELA_DA_ENTRADA_MS,
  type LinhaAceita,
} from "../reprocessar-entradas-aceitas";
import { lerEnvelopeMeta } from "./envelope";
import { ingestMetaInbound } from "./ingest";
import { parseMetaWebhook, type InboundMessageEvent } from "./webhook";

const LOTE = 10;
/**
 * Esta fase roda DEPOIS da do outro canal, que pode usar até 20 s
 * (`PRAZO_DA_RODADA_MS`), e o agendador corta a rodada inteira em 45 s. Com 15 s
 * aqui, as duas cabem; a linha que ficar é da rodada seguinte.
 */
export const PRAZO_DA_FASE_DA_META_MS = 15_000;
const FALHAS_SEGUIDAS_PARA_PARAR = 3;
const COLUNAS = "id, organization_id, channel_session_id, raw_body, payload_parsed, attempts, error_message, received_at";

type LinhaDaMeta = LinhaAceita & { received_at: string };

/** O que a linha pede depois de passar pelas mensagens dela. */
type Desfecho =
  | { tipo: "fechar"; semAtendimento: boolean; naoEntrou: boolean }
  | { tipo: "esperar" }
  | { tipo: "falhou"; detalhe: string }
  | { tipo: "morta"; motivo: string; aviso: boolean };

async function sessaoDaLinha(
  admin: SupabaseClient,
  linha: LinhaDaMeta,
): Promise<{ id: string; wabaId: string | null } | null> {
  const base = () =>
    admin
      .from("channel_sessions")
      .select("id, meta_waba_id")
      .eq("id", linha.channel_session_id ?? "")
      .eq("organization_id", linha.organization_id)
      .eq("provider", CHANNEL_PROVIDER_META);
  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );
  if (error) throw new Error(`sessão não lida: ${error.message}`);
  const s = data as { id: string; meta_waba_id: string | null } | null;
  return s ? { id: s.id, wabaId: s.meta_waba_id } : null;
}

async function jaGravada(admin: SupabaseClient, organizationId: string, externalId: string): Promise<boolean> {
  const { data, error } = await admin
    .from("messages")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("external_id", externalId)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`mensagem não lida: ${error.message}`);
  return data !== null;
}

async function passarPelasMensagens(
  admin: SupabaseClient,
  linha: LinhaDaMeta,
  vencida: boolean,
): Promise<Desfecho> {
  if (!linha.raw_body) return { tipo: "morta", motivo: "replay: arquivo sem corpo", aviso: true };
  const sessao = await sessaoDaLinha(admin, linha);
  // Canal apagado ou arquivado: a rota também não ingeriria. Sem aviso: foi decisão de alguém.
  if (!sessao) return { tipo: "morta", motivo: "replay: canal inexistente ou arquivado", aviso: false };
  const leitura = lerEnvelopeMeta(linha.raw_body);
  if (!leitura.ok) return { tipo: "morta", motivo: "replay: corpo fora do contrato", aviso: true };

  const mensagens = parseMetaWebhook(leitura.envelope).filter(
    (e): e is InboundMessageEvent =>
      e.kind === "inbound_message" && !(sessao.wabaId && e.wabaId && e.wabaId !== sessao.wabaId),
  );

  let semAtendimento = false;
  let naoEntrou = false;
  let esperar = false;
  for (const e of mensagens) {
    if (vencida && !(await jaGravada(admin, linha.organization_id, e.externalId))) {
      naoEntrou = true;
      continue;
    }
    const r = await ingestMetaInbound(
      admin,
      e,
      { organizationId: linha.organization_id },
      { retomada: vencida ? "vencida" : "na_janela" },
    );
    if (r.status === "failed") {
      if (r.transitoria) return { tipo: "falhou", detalhe: r.reason };
      naoEntrou = true;
      continue;
    }
    if (r.status === "duplicate" && r.retomada === "so_o_seguro") semAtendimento = true;
    // Outro processo reivindicou os efeitos agora: a rodada seguinte confere.
    if (r.status === "ingested" && r.efeitos !== "concluidos") esperar = true;
  }
  if (esperar) return { tipo: "esperar" };
  return { tipo: "fechar", semAtendimento, naoEntrou };
}

async function morrer(
  admin: SupabaseClient,
  linha: LinhaDaMeta,
  tentativas: number,
  r: ResultadoDoReplay,
  motivo: string,
  aviso: boolean,
): Promise<void> {
  const resultado = await marcarArquivoDoWebhookComoMorto(
    admin,
    linha,
    { status: "received", attempts: tentativas },
    { motivo, tentativas },
  );
  if (resultado === "falhou") r.ainda_falhando += 1;
  if (resultado !== "gravado") return;
  r.desistidas += 1;
  if (aviso) await avisarMensagemPerdida(admin as never, linha, tentativas, motivo);
}

export async function retomarEntregasDaMeta(
  admin: SupabaseClient,
  now: Date,
  opcoes: { relogio?: () => number } = {},
): Promise<ResultadoDoReplay> {
  const relogio = opcoes.relogio ?? Date.now;
  const inicio = relogio();
  const ate = new Date(now.getTime() - ESPERA_DA_ENTRADA_MS).toISOString();
  const desde = new Date(now.getTime() - JANELA_DA_ENTRADA_MS).toISOString();

  const { data, error } = await admin
    .from("webhook_events_log")
    .select(COLUNAS)
    .eq("provider", CHANNEL_PROVIDER_META)
    .eq("status", "received")
    .eq("valid_signature", true)
    .lt("received_at", ate)
    .order("received_at", { ascending: true })
    .limit(LOTE);
  if (error) throw new Error(`query_failed: ${error.message}`);

  const linhas = (data ?? []) as LinhaDaMeta[];
  const r: ResultadoDoReplay = { lidas: linhas.length, processadas: 0, ainda_falhando: 0, desistidas: 0 };
  let falhasSeguidas = 0;

  for (const linha of linhas) {
    if (falhasSeguidas >= FALHAS_SEGUIDAS_PARA_PARAR) break;
    if (relogio() - inicio >= PRAZO_DA_FASE_DA_META_MS) break;

    // O UPDATE condicional é a trava: só uma rodada passa de `n` para `n + 1`.
    const tentativas = linha.attempts + 1;
    const { data: tomada, error: erroAoTomar } = await admin
      .from("webhook_events_log")
      .update({ attempts: tentativas })
      .eq("id", linha.id)
      .eq("organization_id", linha.organization_id)
      .eq("status", "received")
      .eq("attempts", linha.attempts)
      .select("id");
    if (erroAoTomar) {
      falhasSeguidas += 1;
      r.ainda_falhando += 1;
      continue;
    }
    if (((tomada as { id: string }[] | null) ?? []).length === 0) continue;

    let desfecho: Desfecho;
    try {
      desfecho = await passarPelasMensagens(admin, linha, linha.received_at < desde);
    } catch (err) {
      desfecho = { tipo: "falhou", detalhe: err instanceof Error ? err.message : String(err) };
    }

    if (desfecho.tipo === "falhou") {
      falhasSeguidas += 1;
      if (tentativas >= MAX_TENTATIVAS) {
        await morrer(admin, linha, tentativas, r, desfecho.detalhe, true);
      } else {
        await admin
          .from("webhook_events_log")
          .update({ error_message: desfecho.detalhe.slice(0, 500) })
          .eq("id", linha.id)
          .eq("status", "received");
        r.ainda_falhando += 1;
      }
      continue;
    }
    falhasSeguidas = 0;
    if (desfecho.tipo === "morta") {
      await morrer(admin, linha, tentativas, r, desfecho.motivo, desfecho.aviso);
      continue;
    }
    if (desfecho.tipo === "esperar") continue;

    await fecharArquivoDoWebhook(admin, linha.id, {
      status: "processed",
      validSignature: true,
      erro: desfecho.semAtendimento ? "retomada_so_o_seguro" : null,
    });
    r.processadas += 1;
    if (desfecho.semAtendimento) {
      // Dentro da janela: interrompida (o prazo não passou). Vencida: a família
      // da entrada que passou da janela, como no outro canal.
      const vencida = linha.received_at < desde;
      await avisarMensagemPerdida(
        admin as never,
        linha,
        tentativas,
        vencida
          ? "passou da janela de reprocessamento com a mensagem gravada e os efeitos sem fim"
          : "a entrega caiu no meio dos efeitos da mensagem; só o que é seguro repetir foi refeito",
        vencida ? MENSAGEM_DO_NUMERO_OFICIAL_SEM_ATENDIMENTO : MENSAGEM_DO_NUMERO_OFICIAL_INTERROMPIDA,
      );
    }
    if (desfecho.naoEntrou) {
      await avisarMensagemPerdida(
        admin as never,
        linha,
        tentativas,
        "a mensagem não entrou dentro da janela de reprocessamento",
        MENSAGEM_DO_NUMERO_OFICIAL_QUE_NAO_ENTROU,
      );
    }
  }

  if (r.lidas > 0) logger.info("[meta.replay] rodada", { ...r });
  return r;
}
