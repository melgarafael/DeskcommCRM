/**
 * POST /api/v1/system/agent — endpoint ÚNICO do agente do host.
 *
 * O app não alcança o host: quem puxa é o `agent.sh`, por cron. Ele anuncia a
 * versão instalada e lê, na resposta, se alguém clicou em "Atualizar agora".
 * O que atravessa a fronteira é um booleano, nunca um comando — mesmo com o app
 * comprometido, o atacante não escolhe O QUE roda no host.
 *
 * Auth: `Authorization: Bearer <INTERNAL_CRON_SECRET|INTERNAL_SECRET>`, mesmo
 * esquema das demais rotas de cron. Nunca em query string.
 */
import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { env } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { marcaDaSaida } from "@/lib/branding/saida";
import { CHANGELOG_MAX_BYTES } from "@/lib/system/changelog";
import { canTransition, type RunStatus } from "@/lib/system/update-run";
import { logger } from "@/lib/logger";
import { despacharAgendamentoVencido, runVeioDeAgendamento } from "@/lib/system/agendamento";
import { runtimeConfirmationSchema, supportsForcedUpdate } from "@/lib/system/runtime-identity";
import {
  enviarAvisoDeJanelaPerdidaNoWhatsapp,
  montarMensagemDeJanelaPerdida,
} from "@/lib/system/aviso-de-janela-perdida";
import {
  motivoDeEsperaPorUso,
  minutosSemUso,
  type IndicadoresDeUso,
} from "@/lib/system/espera-de-atualizacao";

/**
 * Os códigos de "tabela não existe" (a migration 9755 ainda não rodou): `42P01` do
 * Postgres e `PGRST205` do PostgREST, que o cliente do Supabase devolve quando o
 * cache de esquema ainda não conhece a tabela.
 */
const CODIGOS_TABELA_AUSENTE = new Set(["42P01", "PGRST205"]);

export const dynamic = "force-dynamic";

const heartbeat = z.object({
  kind: z.literal("heartbeat"),
  // Só o código do agente que consome o booleano anuncia esta capacidade.
  supports_forced_update: z.boolean().optional().default(false),
  current_version: z.string().max(64),
  current_sha: z.string().max(64),
  off_release: z.boolean(),
  latest_version: z.string().max(64),
  // "não consegui comparar" ≠ "não há nada novo". Opcional com default: o
  // container do app atualiza antes do script do host (é literalmente o
  // bootstrap desta feature), e um agente antigo não pode passar a receber 422
  // — ele voltaria a ficar mudo, que é o defeito que este campo existe para
  // impedir.
  compare_failed: z.boolean().optional().default(false),
  // "não anunciei tag" ≠ "nunca houve tag publicada" — a mesma dúvida do
  // campo acima, mas para distinguir "à frente da última publicada" de
  // "este fork nunca teve release nenhuma". Default `true` (não `false`) por
  // compatibilidade: um agente antigo sem este campo preserva o comportamento
  // anterior ("à frente da publicada"), em vez de virar silenciosamente
  // "nunca houve release" para todo mundo.
  has_known_release: z.boolean().optional().default(true),
  changelog: z.string().max(CHANGELOG_MAX_BYTES),
  runtime_confirmation: runtimeConfirmationSchema.nullable().optional(),
});

const runProgress = z.object({
  kind: z.literal("run_progress"),
  run_id: z.string().uuid(),
  step: z.enum(["backup", "codigo", "banco"]),
});

/**
 * O pedido espera a janela de manutenção (#4334). O agente manda isto a cada
 * ciclo fora da janela, com a hora da próxima rodada dentro dela (epoch em
 * segundos — o `date +%s` do host, sem fuso a interpretar). A cerca das
 * extensões e a tela leem `scheduled_for` para saber que o pedido segue de pé.
 */
const runScheduled = z.object({
  kind: z.literal("run_scheduled"),
  run_id: z.string().uuid(),
  scheduled_for_epoch: z.number().int().positive(),
  // #5562: por que o pedido ainda não rodou. O agente recebe só o código
  // agregado (nunca o conteúdo de conversas) e devolve para que a tela e o
  // segundo clique mostrem o motivo em vez de uma espera sem explicação.
  motivo: z.string().min(1).max(200).optional(),
});

/**
 * A janela é de horário e nunca passa de um dia; a folga de uma hora para trás
 * cobre relógio do host atrasado. Fora disso o agendamento não é crível, e
 * gravá-lo seguraria a cerca das extensões por um prazo que ninguém escolheu.
 */
const AGENDAMENTO_MAX_FUTURO_MS = 25 * 60 * 60 * 1000;
const AGENDAMENTO_MAX_PASSADO_MS = 60 * 60 * 1000;

const runResult = z.object({
  kind: z.literal("run_result"),
  run_id: z.string().uuid(),
  status: z.enum(["success", "failed", "failed_rolled_back"]),
  log_tail: z.string().max(16_000),
  // O que a rodada do banco contou de si mesma: se a base estava ocupada, quantas
  // retentativas custou e em qual passada fechou. Ausente quando o kit não mediu
  // (rodada que não passou pelo banco) — e aí a tela fica calada, não afirma zero.
  disputa_de_banco: z.boolean().optional(),
  retentativas_do_banco: z.number().int().min(0).optional(),
  passada_do_banco: z.number().int().min(1).optional(),
});

/**
 * A volta que ninguém pediu (#2757).
 *
 * Quando o app não responde duas vezes seguidas nas 2 h depois de uma
 * atualização, o `agent.sh` volta a versão sozinho e manda este recado. Sem
 * ele, a volta ficava registrada só no `.update-agent.log` do servidor: quem
 * abre o painel vê a versão mudar e não tem como saber o que houve — o defeito
 * que o mantenedor apontou como o terceiro ajuste.
 *
 * `returned_to` é a versão em que o sistema ESTÁ agora; `failed_version` é a
 * que não respondeu. Os dois nomes são explícitos de propósito: "de/para" é
 * ambíguo numa volta (de qual lado?), e foi assim que esta rota já errou antes.
 *
 * `ok` é o DESFECHO da volta (#3271) — `true` quando o `update.sh --to` da
 * volta terminou com código 0. Ele não existia, e por isso o painel tratava
 * igual a volta que terminou bem e a que falhou: a tela dizia "é a que está no
 * ar agora" nos dois casos e oferecia o botão de voltar apontando para a versão
 * que já estava rodando. O campo é OPCIONAL por compatibilidade (o container do
 * app atualiza antes do script do host — ver `compare_failed`), e ausente quer
 * dizer "ninguém mediu o desfecho"; a rota trata isso como não terminado, para
 * não afirmar o que ninguém provou (ver o ramo `rollback` no `POST`).
 */
const rollback = z.object({
  kind: z.literal("rollback"),
  returned_to: z.string().min(1).max(64),
  failed_version: z.string().min(1).max(64),
  ok: z.boolean().optional(),
  reason: z.string().max(2_000),
});

/**
 * A janela de manutenção passou sem o pedido iniciar (#5562). O agente manda
 * uma vez por pedido; o app registra na auditoria e tenta o aviso pelo canal
 * de WhatsApp configurado no `.env` (mesmo transporte dos outros avisos).
 */
const windowMissed = z.object({
  kind: z.literal("update_window_missed"),
  run_id: z.string().uuid(),
  motivo: z.string().min(1).max(200),
  to_version: z.string().max(64).optional().default(""),
  janela: z.string().max(120).optional().default(""),
});

const body = z.discriminatedUnion("kind", [
  heartbeat,
  runProgress,
  runScheduled,
  runResult,
  rollback,
  windowMissed,
]);

/**
 * As três colunas da rodada do banco, numa escrita própria e best-effort.
 *
 * Não devolve nada e nunca lança: quem decide o desfecho da atualização é a
 * escrita de `status` logo depois, e uma coluna de frase não pode impedir o run
 * de fechar (o `post` do agente recebe vazio a cada 500 e o run ficaria preso em
 * `dispatched` para sempre). Ausente no payload = nada é escrito: `null` é "não
 * medido", e a tela distingue isso de zero.
 */
async function gravarRodadaDoBanco(
  db: ReturnType<typeof createAdminClient>,
  payload: {
    run_id: string;
    disputa_de_banco?: boolean;
    retentativas_do_banco?: number;
    passada_do_banco?: number;
  },
): Promise<void> {
  const mediu =
    payload.disputa_de_banco !== undefined ||
    payload.retentativas_do_banco !== undefined ||
    payload.passada_do_banco !== undefined;
  if (!mediu) return;

  const { error } = await db
    .from("system_update_runs")
    .update({
      disputa_de_banco: payload.disputa_de_banco ?? null,
      retentativas_do_banco: payload.retentativas_do_banco ?? null,
      passada_do_banco: payload.passada_do_banco ?? null,
    })
    .eq("id", payload.run_id);

  if (error) {
    logger.warn("[system/agent] a rodada do banco não foi gravada — o run fecha assim mesmo", {
      error: error.message,
      runId: payload.run_id,
    });
  }
}

/**
 * Os indicadores de uso da instalação inteira (#5562), sem conteúdo de
 * conversa. Devolve `null` quando alguma leitura falha — o chamador transforma
 * isso em `atividade_indisponivel` e a atualização espera, em vez de liberar no
 * escuro. Notificação operacional (`type = 'system'`) não conta como uso.
 */
async function indicadoresDeUso(
  db: ReturnType<typeof createAdminClient>,
  minutos: number,
  agora: Date,
): Promise<IndicadoresDeUso | null> {
  // Registro antigo de fila (ou run de IA que ficou aberto) não pode
  // bloquear para sempre: só conta como trabalho em andamento dentro da própria
  // janela de inatividade configurada.
  const corte = new Date(agora.getTime() - Math.max(minutos, 1) * 60_000).toISOString();
  try {
    const [ultimaMensagem, ultimaAcao, envio, ia] = await Promise.all([
      db
        .from("messages")
        .select("sent_at")
        .neq("type", "system")
        .order("sent_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      db
        .from("crm_lead_activities")
        .select("performed_at")
        .not("performed_by_user_id", "is", null)
        .order("performed_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      db
        .from("messages")
        .select("id")
        .in("status", ["queued", "sending"])
        .gte("created_at", corte)
        .limit(1)
        .maybeSingle(),
      // Turno de IA em andamento = run do agente aberto (`ai_agent_runs`,
      // índice `ai_agent_runs_status_idx`). `conversations.status` não serve:
      // `ai_handling` quase nunca é gravado (ver fila-tem-uma-definicao-so).
      db
        .from("ai_agent_runs")
        .select("id")
        .in("status", ["pending", "running"])
        .eq("is_dry_run", false)
        .gte("started_at", corte)
        .limit(1)
        .maybeSingle(),
    ]);
    if (ultimaMensagem.error || ultimaAcao.error || envio.error || ia.error) return null;

    const candidatas = [
      (ultimaMensagem.data as { sent_at?: string | null } | null)?.sent_at ?? null,
      (ultimaAcao.data as { performed_at?: string | null } | null)?.performed_at ?? null,
    ].filter((valor): valor is string => Boolean(valor));
    const ultima = candidatas
      .map((iso) => ({ iso, ms: Date.parse(iso) }))
      .filter((item) => Number.isFinite(item.ms))
      .sort((a, b) => b.ms - a.ms)[0];

    return {
      ultimaAtividadeEm: ultima?.iso ?? null,
      envioEmAndamento: Boolean(envio.data),
      iaEmAndamento: Boolean(ia.data),
    };
  } catch (err) {
    logger.warn("[system/agent] não consegui medir a atividade para a atualização", {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

function secretMatches(provided: string): boolean {
  const accepted = [env.INTERNAL_CRON_SECRET, env.INTERNAL_SECRET].filter(Boolean);
  return accepted.some((expected) => {
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    // timingSafeEqual LANÇA se os tamanhos diferirem — o curto-circuito aqui
    // evita que um segredo de tamanho errado vire 500 em vez de 401.
    return a.length === b.length && timingSafeEqual(a, b);
  });
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : "";
  const provided = bearer || (req.headers.get("x-cron-secret")?.trim() ?? "");
  if (!provided || !secretMatches(provided)) {
    return fail("unauthorized", "Credencial inválida.", 401);
  }

  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", "Corpo inválido.", 422, { details: parsed.error.flatten() });
  }

  const db = createAdminClient();
  const payload = parsed.data;

  if (payload.kind === "heartbeat") {
    const recebidoEm = new Date().toISOString();
    const observacao = payload.runtime_confirmation
      ? { ...payload.runtime_confirmation, supports_forced_update: payload.supports_forced_update }
      : null;
    const { error } = await db
      .from("system_version")
      .update({
        // An old heartbeat must invalidate earlier evidence, never refresh it.
        runtime_confirmation: observacao,
        current_version: payload.current_version,
        current_sha: payload.current_sha,
        off_release: payload.off_release,
        latest_version: payload.latest_version,
        compare_failed: payload.compare_failed,
        has_known_release: payload.has_known_release,
        changelog_raw: payload.changelog,
        agent_last_seen_at: recebidoEm,
        updated_at: recebidoEm,
      })
      .eq("id", 1);
    if (error) {
      logger.error("[system/agent] heartbeat falhou", { error: error.message });
      return fail("internal_error", "Não consegui gravar o estado.", 500);
    }

    // O agendamento vencido vira run AGORA, antes de o lookup abaixo perguntar "há
    // pedido?" — assim a MESMA resposta já traz `update_requested=true` e o agente
    // não espera mais um ciclo. Roda com o que acabou de ser gravado acima (sem
    // segunda leitura). O agendamento é um recurso opcional: qualquer falha dele
    // (tabela ausente num clone sem a migration, banco indisponível) é registrada e
    // o heartbeat segue — NUNCA vira 500 por causa dele.
    try {
      const despacho = await despacharAgendamentoVencido(
        db,
        {
          current_version: payload.current_version,
          latest_version: payload.latest_version,
          runtime_confirmation: observacao,
          agent_last_seen_at: recebidoEm,
          compare_failed: payload.compare_failed,
        },
        new Date(recebidoEm),
      );
      if (despacho.resultado === "despachado") {
        logger.info("[system/agent] agendamento vencido despachado", {
          runId: despacho.run_id,
          scheduleId: despacho.schedule_id,
        });
      }
    } catch (err) {
      // Tabela ausente (42P01 ou PGRST205) = migration 9755 ainda não rodou: esperado, `warn`.
      // Qualquer outra falha deixa um agendamento vencido sem despacho: `error`.
      const detalhes = { error: err instanceof Error ? err.message : String(err) };
      const codigo = (err as { code?: unknown } | null)?.code;
      if (typeof codigo === "string" && CODIGOS_TABELA_AUSENTE.has(codigo)) {
        logger.warn("[system/agent] não consegui despachar o agendamento vencido", detalhes);
      } else {
        logger.error("[system/agent] não consegui despachar o agendamento vencido", detalhes);
      }
    }

    // "Há pedido?" tem UMA fonte de verdade: o run em `dispatched`. O flag
    // `update_requested_at` respondia a mesma pergunta por outro caminho — e
    // como os dois writes do POST /update não são uma transação, bastava o
    // segundo falhar para o app responder 200, a tela mostrar a barra de
    // passos por 15 minutos e o agente nunca ver o pedido. Um estado só, o que
    // o agente executa, não pode divergir do que a tela mostra.
    //
    // O `to_version` sai junto (#2757): a ordem não é sempre "instale a
    // última release" — o botão de voltar cria um run cujo alvo é a versão
    // ANTERIOR, e o agente que instalasse a última publicada estaria
    // reinstalando justamente a release que quebrou. O agente aplica o `--force`
    // sozinho, quando o git mostrar que o alvo pedido é mais antigo que o que
    // já roda aqui; daqui só viaja o alvo.
    //
    // O índice único parcial `uniq_system_update_runs_dispatched` (migration
    // 0090) garante no máximo 1 linha "dispatched" — mas o `postgrest-js` NÃO
    // lança se, apesar disso, o SELECT achar mais de uma linha: devolve
    // `{ data: null, error: PGRST116 }`. Ler isso como "ninguém pediu" faria o
    // pedido sumir em silêncio — por isso o erro é checado e vira 500, nunca um
    // `update_requested: false` otimista.
    const { data: run, error: runLookupError } = await db
      .from("system_update_runs")
      .select("id, status, to_version, force_requested")
      .eq("status", "dispatched")
      .order("dispatched_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (runLookupError) {
      logger.error("[system/agent] heartbeat não conseguiu achar o run pendente", {
        error: runLookupError.message,
      });
      return fail("internal_error", "Não consegui checar o pedido de atualização.", 500);
    }

    // Um agente antigo pode assumir um pedido aceito por uma execução nova.
    // Não entregar uma força que ele ignoraria e reportaria como sucesso normal.
    if (run?.force_requested === true && !supportsForcedUpdate(observacao, recebidoEm)) {
      const { data: encerrado, error: encerramentoError } = await db
        .from("system_update_runs")
        .update({
          status: "failed",
          finished_at: recebidoEm,
          log_tail:
            "O agente do servidor ainda não confirmou suporte para refazer a atualização pela tela.",
        })
        .eq("id", run.id)
        .eq("status", "dispatched")
        .select("id")
        .maybeSingle();
      if (encerramentoError) {
        logger.error("[system/agent] não consegui recusar o pedido de força sem suporte", {
          error: encerramentoError.message,
        });
        return fail("internal_error", "Não consegui encerrar o pedido de atualização.", 500);
      }
      if (encerrado)
        await audit({
          action: "system.update_finished",
          resourceType: "system_update_run",
          resourceId: run.id,
          metadata: { status: "failed", reason: "forced_update_not_supported" },
          actingAsPlatformAdmin: true,
        });
      return ok({ update_requested: false, run_id: null, to_version: "", force_requested: false });
    }

    const minutosDeInatividade = minutosSemUso(process.env.SYSTEM_UPDATE_IDLE_MINUTES);
    let motivoDeEspera: string | null = null;
    // D4 — o run que nasceu de um agendamento ignora a espera por uso: o dono
    // escolheu a hora, e esperar "o CRM ficar ocioso" desfaria a escolha. A janela de
    // manutenção do `.env` segue valendo (ela é do agente, não deste motivo).
    if (run && minutosDeInatividade && !(await runVeioDeAgendamento(db, run.id))) {
      motivoDeEspera = motivoDeEsperaPorUso(
        new Date(recebidoEm),
        minutosDeInatividade,
        await indicadoresDeUso(db, minutosDeInatividade, new Date(recebidoEm)),
      );
    }

    return ok({
      update_requested: Boolean(run),
      run_id: run?.id ?? null,
      // Vazio = sem alvo nomeado no run (rota anterior a #2757, ou run sem
      // `to_version`): o agente cai no de sempre, a última release publicada.
      to_version: run?.to_version ?? "",
      force_requested: run?.force_requested === true,
      // Código agregado (#5562); `null` quando a inatividade não está ligada ou
      // não há pedido pendente. Nunca carrega conteúdo de conversa.
      update_wait_reason: motivoDeEspera,
    });
  }

  // ── A volta automática (#2757) ────────────────────────────────────────────
  // Ela não tem `run_id`: ninguém pediu pela tela, então não existe run em
  // `dispatched` para fechar. O recado VIRA uma linha de run já fechada, com o
  // mesmo vocabulário das outras (`failed_rolled_back` quando a volta
  // terminou, `failed` quando não — ver abaixo), porque é isso que a tela de
  // Atualização já sabe ler — e `requested_by` fica NULO, que é a marca de
  // "ninguém pediu isto" usada pela tela para dizer "sozinho".
  //
  // Antes do lookup de run pendente de propósito: esta mensagem não pergunta
  // nada, só conta um fato.
  if (payload.kind === "rollback") {
    const agora = new Date().toISOString();
    // O DESFECHO decide o status, e é o único lugar onde isso é decidido
    // (#3271). `failed_rolled_back` é a volta que TERMINOU: o `update.sh --to`
    // deu código 0, a versão anterior subiu, e a tela pode afirmar que é ela
    // que está no ar e dispensar o botão de voltar (que ali apontaria para a
    // versão que já roda). Quando a volta NÃO terminou, as duas frases deixam
    // de se sustentar — a linha vai como `failed`, o desfecho em que a tela
    // diz que não sabe o que está rodando e mantém a saída de um clique.
    //
    // `ok` ausente = agente anterior a este contrato (o app atualiza antes do
    // script do host — o mesmo bootstrap do `compare_failed` no heartbeat).
    // Sem o campo não há prova de que a volta terminou, e gravar
    // `failed_rolled_back` seria afirmar o que ninguém mediu: vale o lado
    // conservador, que erra para o de fazer conferir e não para o de
    // tranquilizar sem base.
    const voltouBem = payload.ok === true;
    const desfechoDaVolta = voltouBem ? "failed_rolled_back" : "failed";
    const { error } = await db.from("system_update_runs").insert({
      from_version: payload.returned_to,
      to_version: payload.failed_version,
      status: desfechoDaVolta,
      requested_by: null,
      dispatched_at: agora,
      finished_at: agora,
      log_tail: payload.reason,
    });
    if (error) {
      // Fatal para ESTA mensagem, e só para ela: sem a linha, a volta some do
      // painel e o agente não tem como saber (recebe 500 e anota no log dele).
      logger.error("[system/agent] a volta automática não foi registrada", {
        error: error.message,
      });
      return fail("internal_error", "Não consegui registrar a volta automática.", 500);
    }
    await audit({
      action: "system.update_finished",
      resourceType: "system_update_run",
      // Sem id: a linha não foi pedida por ninguém e o insert não a devolve.
      metadata: {
        status: desfechoDaVolta,
        volta_automatica: true,
        de: payload.failed_version,
        para: payload.returned_to,
      },
      actingAsPlatformAdmin: true,
    });
    return ok({ update_requested: false });
  }

  // A janela passou sem o pedido iniciar (#5562): registra na auditoria e tenta
  // o aviso ao responsável pelo canal de WhatsApp configurado no `.env`.
  // Também antes do lookup genérico: a mensagem só conta um fato e não altera o
  // run (o pedido continua `dispatched` esperando a próxima janela).
  if (payload.kind === "update_window_missed") {
    const { data: runMissed, error: erroMissed } = await db
      .from("system_update_runs")
      .select("id, status, to_version")
      .eq("id", payload.run_id)
      .maybeSingle();
    if (erroMissed) {
      logger.error("[system/agent] leitura do run da janela perdida falhou", {
        error: erroMissed.message,
        runId: payload.run_id,
      });
      return fail("internal_error", "Não consegui ler a atualização.", 500);
    }
    if (!runMissed) return fail("not_found", "Atualização não encontrada.", 404);
    if (runMissed.status !== "dispatched") {
      return fail("state_conflict", "Esta atualização já terminou.", 409);
    }

    const versao = payload.to_version || runMissed.to_version || "";
    const mensagem = montarMensagemDeJanelaPerdida({
      marca: (await marcaDaSaida(null)).nome,
      versao,
      janela: payload.janela,
      motivo: payload.motivo,
    });
    await audit({
      action: "system.update_window_missed",
      resourceType: "system_update_run",
      resourceId: payload.run_id,
      metadata: {
        motivo: payload.motivo,
        versao,
        janela: payload.janela,
      },
      actingAsPlatformAdmin: true,
    });

    const resultado = await enviarAvisoDeJanelaPerdidaNoWhatsapp(db, {
      canalId: process.env.SYSTEM_UPDATE_WHATSAPP_CHANNEL_ID,
      destino: process.env.SYSTEM_UPDATE_WHATSAPP_TO,
      mensagem,
    });
    // O fato já está na auditoria: responder 200 mesmo quando o envio falha.
    // Um 500 faria o agente reenviar a cada heartbeat até a próxima janela,
    // repetindo a auditoria — e o WhatsApp, se o envio chegou e a resposta caiu.
    if (resultado.status === "falhou") {
      logger.error("[system/agent] aviso de janela perdida não foi enviado", {
        motivo: resultado.motivo,
        runId: payload.run_id,
      });
    } else if (resultado.status !== "enviado") {
      logger.warn("[system/agent] aviso de janela perdida não foi enviado", {
        status: resultado.status,
        motivo: resultado.motivo,
        runId: payload.run_id,
      });
    } else {
      logger.info("[system/agent] aviso de janela perdida enviado", {
        runId: payload.run_id,
        versao,
        motivo: payload.motivo,
      });
    }
    return ok({ update_requested: false, run_id: payload.run_id, aviso: resultado.status });
  }

  // Erro de leitura ≠ "não existe": sem checar, uma falha de banco viraria 404
  // e o agente trataria o run como inexistente — o mesmo defeito que reprovou
  // o lookup do heartbeat acima.
  const { data: run, error: runReadError } = await db
    .from("system_update_runs")
    .select("id, status")
    .eq("id", payload.run_id)
    .maybeSingle();

  if (runReadError) {
    logger.error("[system/agent] leitura do run falhou", {
      error: runReadError.message,
      runId: payload.run_id,
    });
    return fail("internal_error", "Não consegui ler a atualização.", 500);
  }

  if (!run) return fail("not_found", "Atualização não encontrada.", 404);

  if (payload.kind === "run_progress") {
    if (run.status !== "dispatched") {
      return fail("state_conflict", "Esta atualização já terminou.", 409);
    }
    const { error } = await db
      .from("system_update_runs")
      .update({ last_step: payload.step })
      .eq("id", payload.run_id);
    if (error) {
      logger.error("[system/agent] run_progress falhou", {
        error: error.message,
        runId: payload.run_id,
      });
      return fail("internal_error", "Não consegui gravar o passo.", 500);
    }
    return ok({ update_requested: false, run_id: payload.run_id });
  }

  if (payload.kind === "run_scheduled") {
    if (run.status !== "dispatched") {
      return fail("state_conflict", "Esta atualização já terminou.", 409);
    }
    const agendadoMs = payload.scheduled_for_epoch * 1000;
    const agora = Date.now();
    if (
      agendadoMs > agora + AGENDAMENTO_MAX_FUTURO_MS ||
      agendadoMs < agora - AGENDAMENTO_MAX_PASSADO_MS
    ) {
      return fail("validation_failed", "Horário de agendamento fora do alcance da janela.", 422);
    }
    const { error } = await db
      .from("system_update_runs")
      .update({
        scheduled_for: new Date(agendadoMs).toISOString(),
        ...(payload.motivo ? { log_tail: `Aguardando: ${payload.motivo}` } : {}),
      })
      .eq("id", payload.run_id)
      .eq("status", "dispatched");
    if (error) {
      logger.error("[system/agent] run_scheduled falhou", {
        error: error.message,
        runId: payload.run_id,
      });
      return fail("internal_error", "Não consegui gravar o agendamento.", 500);
    }
    return ok({ update_requested: false, run_id: payload.run_id });
  }

  if (!canTransition(run.status as RunStatus, payload.status)) {
    return fail("invalid_state_transition", "Esta atualização já terminou.", 409);
  }

  // As três colunas da RODADA DO BANCO saem numa escrita PRÓPRIA e best-effort,
  // antes da que fecha o run: elas são cosméticas (viram uma frase na tela) e não
  // podem derrubar o desfecho. Na escrita única de antes, qualquer erro ali —
  // `42703` num banco anterior à migration da rodada, ou a CHECK recusando um
  // número — virava 500, o `post` do agente voltava vazio e o run ficava preso em
  // `dispatched` para sempre: o desfecho que ninguém detecta. Aqui, falha a
  // rodada e o run fecha; falha o run, o agente tenta de novo.
  await gravarRodadaDoBanco(db, payload);

  // A escrita que FECHA o run é a última, e é a única fatal. Se ela falhar, nada
  // mais acontece: sobra um run "dispatched" (estado real, o índice único da
  // migration 0090 impede ambiguidade) em vez de um pedido limpo com um run que
  // nunca fechou — essa ordem falha para o lado detectável e auto-curável (o
  // próximo heartbeat ainda vê o pedido e o run em aberto), nunca para o órfão
  // invisível.
  const { error: runUpdateError } = await db
    .from("system_update_runs")
    .update({
      status: payload.status,
      log_tail: payload.log_tail,
      finished_at: new Date().toISOString(),
    })
    .eq("id", payload.run_id);

  if (runUpdateError) {
    logger.error("[system/agent] run_result falhou ao finalizar o run", {
      error: runUpdateError.message,
      runId: payload.run_id,
    });
    return fail("internal_error", "Não consegui finalizar a atualização.", 500);
  }

  // Nada a "limpar" além disto: fechar o run É o fim do pedido, porque o run
  // é a única fonte da verdade sobre haver pedido (ver o heartbeat acima).

  await audit({
    action: "system.update_finished",
    resourceType: "system_update_run",
    resourceId: payload.run_id,
    metadata: { status: payload.status },
    actingAsPlatformAdmin: true,
  });

  return ok({ update_requested: false, run_id: payload.run_id });
}
