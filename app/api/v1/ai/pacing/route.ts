import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * Épico Operação Visível (F2ii) — knobs do anti-ban por conexão.
 *
 * GET  → todas as conexões da org com knobs efetivos (override sobre default),
 *        overrides crus, defaults e bounds (a tela explica sem cravar números).
 * PUT  → upsert de channel_knobs para UMA conexão + teto diário em
 *        channel_sessions.daily_message_limit (fonte única — regra dura nº 3).
 *        Campo null = volta ao default conservador do engine.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { requireRole } from "@/lib/auth/require-role";
import { extractBearer } from "@/lib/mcp/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";
import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { soltarAdiadosDaSessao } from "@/lib/agent-engine/pacing/adiados-da-janela";
import { logger } from "@/lib/logger";
import {
  pacingKnobsUpdateSchema,
  knobsView,
  effectiveKnobs,
  effectiveSpinningKnobs,
  spinningParaGravar,
  spinningIsValid,
  windowIsValid,
  WARMUP_PULADO,
  type ChannelKnobsRow,
} from "@/lib/ai/pacing-knobs";

export const dynamic = "force-dynamic";

const KNOB_COLUMNS =
  // As duas janelas entram no SELECT: sem `resposta_*` aqui, a ficha Anti-ban
  // mostraria 7h-22h como se fosse a janela da resposta — e é a de DISPARO.
  "throttle_ms, jitter_max_ms, window_start_hour, window_end_hour, resposta_start_hour, resposta_end_hour, allow_sunday, teto_so_abordagem, prospeccao_dias, horario_por_dia, timezone, warmup_daily_caps, number_activated_at, atraso_notar_ms, ms_por_caractere, atraso_minimo_ms, atraso_maximo_ms, spinning_knobs";

/**
 * `organizations.timezone`, para a tela mostrar o fuso em que o motor avalia a
 * janela de quem não escolheu um no número (`fusoDaJanela`). Falha vira `null`
 * e a tela cai no padrão — é exibição, não pode derrubar a ficha.
 */
async function lerFusoDaOrganizacao(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
): Promise<string | null> {
  const { data } = await admin.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
  return (data as { timezone?: string | null } | null)?.timezone ?? null;
}

export async function GET(req?: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  // Quem chama, pelo portão que o trouxe. Sem Bearer, a sessão segue como era.
  let quem: { idioma: Idioma; org: { orgId: string } };
  if (req && extractBearer(req.headers.get("authorization"))) {
    const authz = await resolveAuthDual(req, {
      requestId,
      resource: "channel_knobs",
      role: "agent",
      scope: "config:read",
      tokenRole: "admin",
    });
    if (!authz.ok) return authz.response;
    const teto = await tetoDeEscritaDoToken(authz, "ai_pacing", requestId);
    if (teto) return teto;
    quem = { idioma: authz.idioma ?? IDIOMA_PADRAO, org: { orgId: authz.organizationId } };
  } else {
    const authz = await requireRole("agent", { requestId, resource: "channel_knobs" });
    if (!authz.ok) return authz.response;
    quem = { idioma: authz.user.idioma, org: { orgId: authz.org.orgId } };
  }
  const t = (texto: string) => traduzir(texto, quem.idioma);
  const org = quem.org;

  const admin = createAdminClient();
  const [{ data: sessions, error: sErr }, { data: knobs, error: kErr }, fusoDaOrg] = await Promise.all([
    admin
      .from("channel_sessions")
      .select("id, waha_session_name, display_name, phone_number, status, daily_message_limit")
      .eq("organization_id", org.orgId)
      // Canal arquivado foi excluído pelo usuário: não volta como opção aqui.
      .is("archived_at", null)
      // Ritmo de envio é regra de canal de MENSAGEM. A linha de chamada de voz
      // (spec 18) não dispara nada e não tem intervalo a calibrar.
      .in("provider", [...PROVIDERS_DE_MENSAGEM])
      .order("created_at", { ascending: true }),
    admin
      .from("channel_knobs")
      .select(`channel_session_id, ${KNOB_COLUMNS}`)
      .eq("organization_id", org.orgId),
    lerFusoDaOrganizacao(admin, org.orgId),
  ]);
  if (sErr || kErr) {
    return fail("internal_error", t("Falha ao carregar conexões/knobs."), 500, { requestId });
  }

  const byuSession = new Map<string, ChannelKnobsRow>(
    (knobs ?? []).map((k) => [k.channel_session_id as string, k as unknown as ChannelKnobsRow]),
  );
  const items = (sessions ?? []).map((s) => ({
    channel_session: s,
    ...knobsView(byuSession.get(s.id) ?? null, new Date(), fusoDaOrg),
  }));
  return ok({ items }, { requestId });
}

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "channel_knobs" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user: authUser, org } = authz;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = pacingKnobsUpdateSchema.safeParse(raw);
  if (!parsed.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }
  const {
    channel_session_id,
    daily_message_limit,
    skip_warmup,
    number_activated_at,
    spinning_knobs,
    ...camposDiretos
  } = parsed.data;
  // `skip_warmup` é pergunta da TELA; a coluna guarda a forma que o motor lê.
  // A tradução mora aqui, num lugar só: a tela não deveria precisar conhecer o
  // formato dos degraus para dizer "este número já está aquecido".
  const knobFields = {
    ...camposDiretos,
    // `null` na data é "não estou declarando", NUNCA "grave nulo": esta é a
    // única coluna `not null` da tabela, e um null explícito ANULA o
    // `default now()` em vez de cair nele — 23502, e a ficha inteira deixava de
    // salvar para quem nunca informou a data (toda instalação nova). Omitindo,
    // a linha nova nasce com `now()` (idade 0 — o "recém-criado" que a tela
    // promete) e a linha existente preserva a data que já tem, em vez de
    // rejuvenescer o número em silêncio de volta ao teto de 20 envios/dia.
    ...(number_activated_at != null ? { number_activated_at } : {}),
    ...(skip_warmup !== undefined
      ? { warmup_daily_caps: skip_warmup ? [...WARMUP_PULADO] : null }
      : {}),
  };

  const admin = createAdminClient();
  const { data: session } = await admin
    .from("channel_sessions")
    .select("id")
    .eq("id", channel_session_id)
    .eq("organization_id", org.orgId)
    // O MESMO filtro do GET, e não por simetria: sem ele a tela sumia com a
    // conexão excluída e a rota continuava aceitando gravar knobs e teto diário
    // nela — configuração viva pendurada num canal que não envia mais, à espera
    // de confundir quem investigar o próximo envio que não saiu.
    .is("archived_at", null)
    .maybeSingle();
  if (!session) {
    return fail("session_not_found", t("Conexão não encontrada nesta organização."), 404, {
      requestId,
    });
  }

  // Valida a JANELA RESULTANTE (enviado sobre o estado atual): update parcial
  // não pode deixar start >= end no efetivo.
  const { data: currentRow } = await admin
    .from("channel_knobs")
    .select(KNOB_COLUMNS)
    .eq("organization_id", org.orgId)
    .eq("channel_session_id", channel_session_id)
    .maybeSingle();
  // O jsonb do gate de repetição (#4943): a tela manda os três campos que edita
  // (ou nenhum deles, quando o operador limpou o campo = default). O porquê de
  // NÃO fundir os três sobre o gravado, e de as isenções do banco sobreviverem,
  // está em `spinningParaGravar`.
  const spinningGravado = spinningParaGravar(
    spinning_knobs,
    (currentRow as unknown as ChannelKnobsRow | null)?.spinning_knobs ?? null,
  );
  const knobsParaGravar = {
    ...knobFields,
    ...(spinningGravado !== undefined ? { spinning_knobs: spinningGravado } : {}),
  };
  const merged: ChannelKnobsRow = {
    ...((currentRow as unknown as ChannelKnobsRow) ?? {
      throttle_ms: null,
      jitter_max_ms: null,
      window_start_hour: null,
      window_end_hour: null,
      resposta_start_hour: null,
      resposta_end_hour: null,
      atraso_notar_ms: null,
      ms_por_caractere: null,
      atraso_minimo_ms: null,
      atraso_maximo_ms: null,
      allow_sunday: null,
      teto_so_abordagem: null,
      prospeccao_dias: null,
      timezone: null,
      warmup_daily_caps: null,
      spinning_knobs: null,
    }),
    ...knobsParaGravar,
  };
  const eff = effectiveKnobs(merged);
  if (!windowIsValid(eff.windowStartHour, eff.windowEndHour)) {
    return fail(
      "validation_failed",
      `Janela inválida: início (${eff.windowStartHour}h) precisa ser antes do fim (${eff.windowEndHour}h).`,
      422,
      { requestId },
    );
  }
  // A janela da RESPOSTA é validada pelo mesmo par-resultante (0495). Sem isto,
  // a tela aceitaria `resposta_start_hour=22, end=7`, que o motor traduz em
  // "nunca responde" — e o operador só descobriria quando o cliente parasse de
  // receber resposta, que é o sintoma que ele não consegue ligar para a tela.
  // `0..24` passa por `windowIsValid` (0 < 24): é assim que se declara "responde 24h".
  if (!windowIsValid(eff.respostaStartHour, eff.respostaEndHour)) {
    return fail(
      "validation_failed",
      `Janela de resposta inválida: início (${eff.respostaStartHour}h) precisa ser antes do fim (${eff.respostaEndHour}h). Use 0 e 24 para responder a qualquer hora.`,
      422,
      { requestId },
    );
  }
  // Atraso humano (0499), pelo mesmo par-resultante: com os dois gravados o
  // CHECK do banco recusaria e a tela leria um 500 genérico; com só o mínimo
  // acima do teto padrão, o clamp ignoraria o mínimo sem aviso.
  if (eff.atrasoMinimoMs > eff.atrasoMaximoMs) {
    return fail(
      "validation_failed",
      `Atraso humano inválido: o mínimo (${eff.atrasoMinimoMs} ms) precisa ser menor ou igual ao máximo (${eff.atrasoMaximoMs} ms).`,
      422,
      { requestId },
    );
  }
  // A trava de repetição (#4943) precisa poder DISPARAR: com `repetitionThreshold`
  // maior que a janela, o máximo de cópias comparáveis é a própria janela, e a
  // proteção vira enfeite — o operador salvaria "10 repetições numa janela de 5"
  // achando que apertou o limite. O número que decide é o RESULTANTE (o que o
  // motor vai aplicar), não só o que veio no payload.
  //
  // Só vale quando o payload MEXEU em repetição: uma linha legada fora dessa
  // régua não pode travar o salvar do throttle, que é outra pergunta.
  const spinningEfetivo = effectiveSpinningKnobs(merged);
  if (spinning_knobs !== undefined && !spinningIsValid(spinningEfetivo)) {
    return fail(
      "validation_failed",
      `Repetição inválida: o limite de cópias (${spinningEfetivo.repetitionThreshold}) é maior que a janela de mensagens comparadas (${spinningEfetivo.windowSize}) — a proteção nunca dispararia. Use menos cópias ou uma janela maior.`,
      422,
      { requestId },
    );
  }

  if (Object.keys(knobsParaGravar).length > 0) {
    const { error: upErr } = await admin.from("channel_knobs").upsert(
      {
        organization_id: org.orgId,
        channel_session_id,
        ...knobsParaGravar,
      },
      { onConflict: "organization_id,channel_session_id" },
    );
    if (upErr) {
      // O motivo cru vai em `details`, não na `message` que o operador lê: foi a
      // ausência dele que transformou um `not null` num diagnóstico de horas —
      // nem a tela nem o log diziam QUAL campo o banco recusou.
      return fail("internal_error", t("Falha ao salvar os knobs."), 500, {
        requestId,
        details: { motivo: upErr.message },
      });
    }

    // #3383 — A JANELA MUDA AGORA, NÃO NO PRÓXIMO CONTATO.
    //
    // Quem estava na fila esperando a abertura ANTIGA (job adiado pelas 7h
    // enquanto o administrador abre para 0h–24h) só seria relido quando outro
    // contato escrevesse — e a mensagem desse contato, pior, viajava de carona
    // justamente no job adiado (drain: "rajada coalescida em job pendente").
    // A reavaliação acontece AQUI, no salvar: `soltarAdiadosDaSessao` lê o par
    // `resposta_start_hour`/`resposta_end_hour` que acabou de ser gravado (a
    // mesma régua do motor, fuso do tenant) e, se ele está ABERTO, põe
    // `run_after = now()` nos jobs pendentes dessa conexão.
    //
    // Janela fechada = ninguém mexe: o adiamento de hoje segue valendo, com o
    // MESMO horário que o motor calculou. Falha aqui nunca derruba o PUT — os
    // knobs já foram salvos, e o próximo contato (ou a abertura no relógio)
    // completa o serviço com um warn no log.
    try {
      const soltos = await soltarAdiadosDaSessao(getRequestPool(), {
        organizationId: org.orgId,
        channelSessionId: channel_session_id,
      });
      if (soltos > 0) {
        logger.info("[pacing] turnos adiados soltos pela janela de resposta que acabou de abrir", {
          organization_id: org.orgId,
          channel_session_id,
          soltos,
          resposta: `${eff.respostaStartHour}h-${eff.respostaEndHour}h`,
        });
      }
    } catch (err) {
      logger.warn("[pacing] não consegui reavaliar os turnos adiados pela janela de resposta", {
        organization_id: org.orgId,
        channel_session_id,
        error: (err instanceof Error ? err.message : String(err)).slice(0, 160),
      });
    }
  }

  if (daily_message_limit !== undefined) {
    const { error: dlErr } = await admin
      .from("channel_sessions")
      .update({ daily_message_limit })
      .eq("id", channel_session_id)
      .eq("organization_id", org.orgId);
    if (dlErr) {
      return fail("internal_error", t("Falha ao salvar o teto diário."), 500, { requestId });
    }
  }

  await audit({
    action: "ai.pacing_knobs_updated",
    actorUserId: authUser.id,
    organizationId: org.orgId,
    resourceType: "channel_knobs",
    resourceId: channel_session_id,
    metadata: { ...knobsParaGravar, daily_message_limit: daily_message_limit ?? null },
  });

  const { data: savedRow } = await admin
    .from("channel_knobs")
    .select(KNOB_COLUMNS)
    .eq("organization_id", org.orgId)
    .eq("channel_session_id", channel_session_id)
    .maybeSingle();
  return ok(
    {
      channel_session_id,
      ...knobsView(
        (savedRow as unknown as ChannelKnobsRow) ?? null,
        new Date(),
        await lerFusoDaOrganizacao(admin, org.orgId),
      ),
    },
    { requestId },
  );
}
