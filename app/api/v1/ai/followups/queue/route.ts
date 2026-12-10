/**
 * GET /api/v1/ai/followups/queue — fila unificada (any member): UNION de
 *   `followup_enrollments` (estado vivo do motor) + `cron_jobs` (promessas
 *   `schedule_followup`, kind='at' + job_kind='followup_turn'). Union feita em
 *   app-code (2 queries + merge), não SQL nativo — schema-simples o bastante
 *   pra não justificar uma function nova; ver nota de ordenação/cursor abaixo.
 *
 * Ordenação: (next_fire_at asc, nulls last, id asc) — terminal/disparado
 *   (next_eval_at ou next_run_at null) vai pro fim. Cursor = a chave de
 *   ordenação da última linha emitida (`{next_fire_at, id}`), aplicada a
 *   AMBAS as fontes na próxima página (seek pagination).
 *
 * Correção da paginação sobre união: cada página busca `limit+1` linhas de
 *   CADA fonte (já filtradas pelo cursor), concatena e reordena — o clássico
 *   "k-way merge lookahead": a (limit+1)-ésima menor linha GLOBAL está
 *   garantida dentro do top-(limit+1) de pelo menos uma das janelas
 *   individuais, então essa janela é suficiente pra decidir `has_more` e o
 *   próximo cursor sem pular nem duplicar linha entre páginas.
 *
 * `status`/`pointer_id` só existem pra enrollment — quando setados, a fonte
 *   de promessas é pulada (nenhuma promessa tem esses atributos, então
 *   nenhuma promessa poderia bater no filtro mesmo se buscada). Exceção:
 *   `status=live` ("Em andamento") é um grupo — enrollments que ainda andam
 *   (`STATUS_CANCELAVEIS`) mais promessas agendadas.
 *
 * Modo página (`page=N`, com `order_by` next_fire_at|status|flow e `order_dir`
 *   asc|desc): devolve `meta.total`, `page`, `page_size`, `total_pages` — a
 *   tela pagina numerada em vez de acumular "Carregar mais". As regras de
 *   ordem e corte moram em `lib/followup/fila-paginada.ts`. Sem `page`, o modo
 *   cursor acima segue intacto para quem já integra. Por status/fluxo a ordem
 *   precisa da fila inteira em memória: acima de `TETO_DE_CHAVES_POR_FONTE`
 *   por fonte, a resposta vem com `meta.ordem_parcial` e a tela avisa.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { statusDaPromessaNaFila } from "@/lib/followup/retorno";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  ORDENS_DA_FILA,
  STATUS_DE_ENROLLMENT_EM_ANDAMENTO,
  STATUS_EM_ANDAMENTO,
  cortarPagina,
  janelaPorFonte,
  type ChaveDaFila,
  type DirecaoDaOrdem,
  type OrdemDaFila,
} from "@/lib/followup/fila-paginada";

export const dynamic = "force-dynamic";

const ENROLLMENT_STATUSES = [
  "active",
  "waiting_reply",
  "dormente",
  "paused_handoff",
  "paused_manual",
  "coletando",
  "completed",
  "cancelled",
  "dead",
] as const;

interface CursorPayload {
  next_fire_at: string | null;
  id: string;
}

function encodeCursor(p: CursorPayload): string {
  return Buffer.from(JSON.stringify(p), "utf8").toString("base64url");
}
function decodeCursor(raw: string): CursorPayload | null {
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as Partial<CursorPayload>;
    if (typeof parsed.id !== "string") return null;
    if (parsed.next_fire_at !== null && typeof parsed.next_fire_at !== "string") return null;
    return { next_fire_at: parsed.next_fire_at ?? null, id: parsed.id };
  } catch {
    return null;
  }
}

interface ContactRow {
  id: string;
  name: string | null;
  display_name: string | null;
  phone_number: string | null;
}

function resolveContactName(c: ContactRow | null): string {
  if (!c) return "Contato removido";
  return rotuloDoContato(c);
}

function embedded<T>(v: T | T[] | null): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

/** Linha crua de enrollment: na sessão traz os embeds; no token vem sem eles. */
interface EnrollmentBruto {
  id: string;
  pointer_id: string | null;
  contact_id: string;
  status: string;
  current_node_id: string;
  next_eval_at: string | null;
  outcome: string | null;
  agent_id: string | null;
  contacts?: ContactRow | ContactRow[] | null;
  followup_flow_pointers?: { name: string } | { name: string }[] | null;
  ai_agents?: { name: string } | { name: string }[] | null;
}

/** Linha crua de promessa (`cron_jobs`): na sessão traz o embed de contato; no token vem sem ele. */
interface PromiseBruta {
  id: string;
  contact_id: string;
  next_run_at: string | null;
  enabled: boolean;
  cancelled_at: string | null;
  last_error: string | null;
  payload: unknown;
  contacts?: ContactRow | ContactRow[] | null;
}

export interface QueueRow {
  source: "enrollment" | "promise";
  id: string;
  contact: { id: string; name: string };
  flow_name: string | null;
  /** Agente publicado que armou o fluxo (Task 8.6); null p/ promessas e enrollments sem agente pinado. */
  agent_name: string | null;
  node_or_reason: string;
  next_fire_at: string | null;
  status: string;
  detail: string | null;
}

/** Linha de enrollment (com embeds de contato/fluxo/agente) → QueueRow. Pura p/ teste. */
export function enrollmentToQueueRow(e: {
  id: string;
  contact_id: string;
  current_node_id: string;
  next_eval_at: string | null;
  status: string;
  outcome: string | null;
  contacts: ContactRow | ContactRow[] | null;
  followup_flow_pointers: { name: string } | { name: string }[] | null;
  ai_agents: { name: string } | { name: string }[] | null;
}): QueueRow {
  const contact = embedded(e.contacts);
  const pointer = embedded(e.followup_flow_pointers);
  const agent = embedded(e.ai_agents);
  return {
    source: "enrollment",
    id: e.id,
    contact: { id: e.contact_id, name: resolveContactName(contact) },
    flow_name: pointer?.name ?? null,
    agent_name: agent?.name ?? null,
    node_or_reason: e.current_node_id,
    next_fire_at: e.next_eval_at,
    status: e.status,
    detail: e.outcome,
  };
}

/** Chave de ordenação/seek: null (infinito) sempre vem por último. */
function sortCompare(
  a: { next_fire_at: string | null; id: string },
  b: { next_fire_at: string | null; id: string },
): number {
  if (a.next_fire_at === null && b.next_fire_at === null)
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  if (a.next_fire_at === null) return 1;
  if (b.next_fire_at === null) return -1;
  const ta = Date.parse(a.next_fire_at);
  const tb = Date.parse(b.next_fire_at);
  if (ta !== tb) return ta - tb;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Fonte de enrollments com os filtros da chamada — a mesma regra nos dois modos. */
interface FiltrosDaFila {
  status: string | null;
  pointerId: string | null;
  contactIds: string[] | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- builder do PostgREST, tipado pelo chamador
function filtrarEnrollments<B extends { eq: any; in: any }>(query: B, f: FiltrosDaFila): B {
  let q = query;
  if (f.status === STATUS_EM_ANDAMENTO) q = q.in("status", [...STATUS_DE_ENROLLMENT_EM_ANDAMENTO]);
  else if (f.status !== null) q = q.eq("status", f.status);
  if (f.pointerId !== null) q = q.eq("pointer_id", f.pointerId);
  if (f.contactIds) q = q.in("contact_id", f.contactIds);
  return q;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- builder do PostgREST, tipado pelo chamador
function filtrarPromessas<B extends { eq: any; in: any; is: any }>(query: B, f: FiltrosDaFila): B {
  let q = query;
  // Em andamento, para promessa, é a agendada: `situacaoDoRetorno` = "agendado".
  if (f.status === STATUS_EM_ANDAMENTO) q = q.eq("enabled", true).is("cancelled_at", null);
  if (f.contactIds) q = q.in("contact_id", f.contactIds);
  return q;
}

/** Status de enrollment isolado ou fluxo escolhido: nenhuma promessa bate no filtro. */
function pulaPromessas(f: FiltrosDaFila): boolean {
  return (f.status !== null && f.status !== STATUS_EM_ANDAMENTO) || f.pointerId !== null;
}

const SELECT_ENROLLMENT_SESSAO = `id, pointer_id, contact_id, status, current_node_id, next_eval_at, outcome, updated_at, agent_id,
       contacts:contact_id(id, name, display_name, phone_number),
       followup_flow_pointers:pointer_id(name),
       ai_agents:agent_id(name)`;
const SELECT_ENROLLMENT_TOKEN =
  "id, pointer_id, contact_id, status, current_node_id, next_eval_at, outcome, updated_at, agent_id";
const SELECT_PROMESSA_SESSAO =
  "id, contact_id, next_run_at, enabled, cancelled_at, last_error, payload, contacts:contact_id(id, name, display_name, phone_number)";
const SELECT_PROMESSA_TOKEN =
  "id, contact_id, next_run_at, enabled, cancelled_at, last_error, payload";

/**
 * Linhas cruas → `QueueRow`. Token: a service role ignora RLS e o embed do
 * PostgREST não filtra por organização. Por isso o relacionado vem em consulta
 * própria, com `organization_id` na mão; relacionado de outra organização não
 * entra e vira null. Sessão: já vem embutido (RLS da sessão).
 */
async function hidratar(
  supabase: SupabaseClient,
  via: "session" | "token",
  organizationId: string,
  enrollBrutos: EnrollmentBruto[],
  promiseBrutas: PromiseBruta[],
): Promise<
  { ok: true; enrollRows: QueueRow[]; promiseRows: QueueRow[] } | { ok: false; message: string }
> {
  const contatosPorId = new Map<string, ContactRow>();
  const fluxosPorId = new Map<string, { name: string }>();
  const agentesPorId = new Map<string, { name: string }>();
  if (via === "token") {
    const idsDeContato = [
      ...new Set([
        ...enrollBrutos.map((e) => e.contact_id),
        ...promiseBrutas.map((j) => j.contact_id),
      ]),
    ];
    const idsDeFluxo = [
      ...new Set(enrollBrutos.map((e) => e.pointer_id).filter((v): v is string => v !== null)),
    ];
    const idsDeAgente = [
      ...new Set(enrollBrutos.map((e) => e.agent_id).filter((v): v is string => v !== null)),
    ];

    if (idsDeContato.length > 0) {
      const { data, error } = await supabase
        .from("contacts")
        .select("id, name, display_name, phone_number")
        .in("id", idsDeContato)
        .eq("organization_id", organizationId);
      if (error) return { ok: false, message: error.message };
      for (const c of (data ?? []) as ContactRow[]) contatosPorId.set(c.id, c);
    }
    if (idsDeFluxo.length > 0) {
      const { data, error } = await supabase
        .from("followup_flow_pointers")
        .select("id, name")
        .in("id", idsDeFluxo)
        .eq("organization_id", organizationId);
      if (error) return { ok: false, message: error.message };
      for (const f of (data ?? []) as Array<{ id: string; name: string }>) {
        fluxosPorId.set(f.id, { name: f.name });
      }
    }
    if (idsDeAgente.length > 0) {
      const { data, error } = await supabase
        .from("ai_agents")
        .select("id, name")
        .in("id", idsDeAgente)
        .eq("organization_id", organizationId);
      if (error) return { ok: false, message: error.message };
      for (const a of (data ?? []) as Array<{ id: string; name: string }>) {
        agentesPorId.set(a.id, { name: a.name });
      }
    }
  }

  const enrollRows: QueueRow[] = enrollBrutos.map((e) =>
    enrollmentToQueueRow({
      id: e.id,
      contact_id: e.contact_id,
      current_node_id: e.current_node_id,
      next_eval_at: e.next_eval_at,
      status: e.status,
      outcome: e.outcome,
      contacts:
        via === "session" ? (e.contacts ?? null) : (contatosPorId.get(e.contact_id) ?? null),
      followup_flow_pointers:
        via === "session"
          ? (e.followup_flow_pointers ?? null)
          : e.pointer_id !== null
            ? (fluxosPorId.get(e.pointer_id) ?? null)
            : null,
      ai_agents:
        via === "session"
          ? (e.ai_agents ?? null)
          : e.agent_id !== null
            ? (agentesPorId.get(e.agent_id) ?? null)
            : null,
    }),
  );

  const promiseRows: QueueRow[] = promiseBrutas.map((j) => {
    const contact =
      via === "session" ? embedded(j.contacts ?? null) : (contatosPorId.get(j.contact_id) ?? null);
    const payload = (j.payload ?? {}) as { reason?: string; promise?: string };
    return {
      source: "promise",
      id: j.id,
      contact: { id: j.contact_id, name: resolveContactName(contact) },
      flow_name: null,
      agent_name: null,
      node_or_reason: payload.reason ?? "—",
      next_fire_at: j.next_run_at,
      // `enabled=false` significava DUAS coisas — disparou ou alguém desmarcou —
      // e a fila chamava as duas de "concluída". Com o cancelamento pela tela
      // (0102), isso viraria uma mentira frequente: a pessoa clicaria em cancelar
      // e leria "concluída", como se o cliente tivesse recebido a mensagem.
      status: statusDaPromessaNaFila(j),
      detail: payload.promise ?? null,
    };
  });

  return { ok: true, enrollRows, promiseRows };
}

/**
 * O PostgREST corta toda resposta em `max_rows` (1000 no `config.toml` e no
 * self-host). Ler até o teto pede, portanto, fatias — uma leitura só de 5000
 * devolveria 1000 sem erro, e a ordenação "global" mentiria em silêncio.
 */
const FATIA_DO_POSTGREST = 1000;

async function lerChavesEmFatias<T>(
  montar: (
    de: number,
    ate: number,
    contar: boolean,
  ) => PromiseLike<{
    data: unknown[] | null;
    error: { message: string } | null;
    count?: number | null;
  }>,
  janela: number,
): Promise<{ ok: true; linhas: T[]; total: number } | { ok: false; message: string }> {
  const linhas: T[] = [];
  let total = 0;
  for (let de = 0; de < janela; de += FATIA_DO_POSTGREST) {
    const ate = Math.min(de + FATIA_DO_POSTGREST, janela) - 1;
    const { data, error, count } = await montar(de, ate, de === 0);
    if (error) return { ok: false, message: error.message };
    if (de === 0) total = count ?? 0;
    const lote = (data ?? []) as T[];
    linhas.push(...lote);
    if (lote.length < ate - de + 1 || linhas.length >= total) break;
  }
  return { ok: true, linhas, total };
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "followup_queue",
    role: "viewer",
    scope: "config:read",
    tokenRole: "admin",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "followup_queue", requestId);
  if (teto) return teto;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);
  const { organizationId } = authz;

  const sp = req.nextUrl.searchParams;
  const status = sp.get("status");
  if (
    status !== null &&
    status !== STATUS_EM_ANDAMENTO &&
    !ENROLLMENT_STATUSES.includes(status as (typeof ENROLLMENT_STATUSES)[number])
  ) {
    return fail("invalid_request", t("status inválido."), 400, { requestId });
  }
  const pointerId = sp.get("pointer_id");
  const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (pointerId !== null && !UUID_RX.test(pointerId)) {
    return fail("invalid_request", t("pointer_id inválido."), 400, { requestId });
  }
  const q = sp.get("q")?.trim() || null;
  const cursorRaw = sp.get("cursor");
  const cursor = cursorRaw ? decodeCursor(cursorRaw) : null;
  if (cursorRaw && !cursor) {
    return fail("invalid_request", t("cursor inválido."), 400, { requestId });
  }
  const limitParam = Number(sp.get("limit") ?? "20");
  const limit = Number.isFinite(limitParam)
    ? Math.min(100, Math.max(1, Math.trunc(limitParam)))
    : 20;

  // Modo página (`page`): total, páginas numeradas e ordenação global. Sem
  // `page`, o modo cursor de sempre — quem integra por ele não muda nada.
  const pageRaw = sp.get("page");
  const orderByRaw = sp.get("order_by");
  const orderDirRaw = sp.get("order_dir");
  let pagina: number | null = null;
  if (pageRaw !== null) {
    const n = Number(pageRaw);
    if (!Number.isInteger(n) || n < 1) {
      return fail("invalid_request", t("page inválido."), 400, { requestId });
    }
    if (cursorRaw) {
      return fail("invalid_request", t("Use page ou cursor, não os dois."), 400, { requestId });
    }
    pagina = n;
  }
  if (orderByRaw !== null && !ORDENS_DA_FILA.includes(orderByRaw as OrdemDaFila)) {
    return fail("invalid_request", t("order_by inválido."), 400, { requestId });
  }
  if (orderDirRaw !== null && orderDirRaw !== "asc" && orderDirRaw !== "desc") {
    return fail("invalid_request", t("order_dir inválido."), 400, { requestId });
  }
  const ordem: OrdemDaFila = (orderByRaw as OrdemDaFila | null) ?? "next_fire_at";
  const direcao: DirecaoDaOrdem = (orderDirRaw as DirecaoDaOrdem | null) ?? "asc";
  if (pagina === null && (ordem !== "next_fire_at" || direcao !== "asc")) {
    // O cursor guarda a posição na ordem do próximo disparo; outra ordem com ele
    // pularia ou repetiria linha entre páginas.
    return fail("invalid_request", t("order_by e order_dir exigem page."), 400, { requestId });
  }

  const supabase = authz.supabase;

  // `q` resolve pra um conjunto de contact_ids ANTES das 2 queries (mesma
  // filtragem aplicada às duas fontes). Sem match → resultado vazio direto.
  let contactIds: string[] | null = null;
  if (q) {
    // Mesmo escape de %/_ de conversations/_handler.ts (LIKE wildcards literais).
    // Diferente de lá (um `.ilike()` fluente só), aqui os 3 termos vão dentro de
    // um `.or()` cru — vírgula/parêntese são delimitadores do PRÓPRIO DSL do
    // `.or()`, então também são removidos (não só escapados) pra um termo de
    // busca nunca injetar uma condição extra na string do filtro.
    const safeQ = q.replace(/[%_]/g, (m) => `\\${m}`).replace(/[,()]/g, " ");
    const { data: matches, error: cErr } = await supabase
      .from("contacts")
      .select("id")
      .eq("organization_id", organizationId)
      .or(`name.ilike.%${safeQ}%,display_name.ilike.%${safeQ}%,phone_number.ilike.%${safeQ}%`)
      .limit(500); // ponytail: fila é escala MVP; sobe se virar hot path
    if (cErr) return fail("internal_error", cErr.message, 500, { requestId });
    // Ficha cujo telefone EXTRA casa o termo também entra: a busca acima olha só o
    // principal. Mesmo critério de texto, filtrado por organização e pela lápide.
    const { data: extras, error: eErr } = await supabase
      .from("contact_phones")
      .select("contact_id, contacts!inner(id)")
      .eq("organization_id", organizationId)
      .eq("contacts.organization_id", organizationId)
      .is("contacts.is_merged_into", null)
      .ilike("phone_number", `%${safeQ}%`)
      .limit(500);
    if (eErr) return fail("internal_error", eErr.message, 500, { requestId });
    contactIds = [
      ...new Set([
        ...(matches ?? []).map((m) => m.id),
        ...((extras ?? []) as { contact_id: string }[]).map((r) => r.contact_id),
      ]),
    ];
    if (contactIds.length === 0) {
      const tamanho = pagina !== null ? limit : undefined;
      return ok<QueueRow[]>([], {
        requestId,
        meta:
          pagina !== null
            ? {
                cursor: null,
                has_more: false,
                total: 0,
                page: 1,
                page_size: tamanho,
                total_pages: 1,
              }
            : { cursor: null, has_more: false },
      });
    }
  }

  const filtros: FiltrosDaFila = { status, pointerId, contactIds };
  const skipPromises = pulaPromessas(filtros);

  if (pagina !== null) {
    return paginaDaFila({
      supabase,
      via: authz.via,
      organizationId,
      filtros,
      skipPromises,
      ordem,
      direcao,
      pagina,
      tamanho: limit,
      requestId,
    });
  }

  // --- fonte 1: enrollments ---
  let enrollQuery = filtrarEnrollments(
    supabase
      .from("followup_enrollments")
      .select(authz.via === "session" ? SELECT_ENROLLMENT_SESSAO : SELECT_ENROLLMENT_TOKEN)
      .eq("organization_id", organizationId)
      .order("next_eval_at", { ascending: true, nullsFirst: false })
      .order("id", { ascending: true })
      .limit(limit + 1),
    filtros,
  );
  if (cursor) {
    enrollQuery =
      cursor.next_fire_at !== null
        ? enrollQuery.or(
            `next_eval_at.gt.${cursor.next_fire_at},and(next_eval_at.eq.${cursor.next_fire_at},id.gt.${cursor.id}),next_eval_at.is.null`,
          )
        : enrollQuery.is("next_eval_at", null).gt("id", cursor.id);
  }

  // --- fonte 2: promessas (cron_jobs kind='at' + job_kind='followup_turn') ---
  let promiseQuery = filtrarPromessas(
    supabase
      .from("cron_jobs")
      .select(authz.via === "session" ? SELECT_PROMESSA_SESSAO : SELECT_PROMESSA_TOKEN)
      .eq("organization_id", organizationId)
      .eq("kind", "at")
      .eq("job_kind", "followup_turn")
      .order("next_run_at", { ascending: true, nullsFirst: false })
      .order("id", { ascending: true })
      .limit(limit + 1),
    filtros,
  );
  if (cursor) {
    promiseQuery =
      cursor.next_fire_at !== null
        ? promiseQuery.or(
            `next_run_at.gt.${cursor.next_fire_at},and(next_run_at.eq.${cursor.next_fire_at},id.gt.${cursor.id}),next_run_at.is.null`,
          )
        : promiseQuery.is("next_run_at", null).gt("id", cursor.id);
  }

  const [enrollRes, promiseRes] = await Promise.all([
    enrollQuery,
    skipPromises ? Promise.resolve({ data: [], error: null }) : promiseQuery,
  ]);
  if (enrollRes.error) return fail("internal_error", enrollRes.error.message, 500, { requestId });
  if (promiseRes.error) return fail("internal_error", promiseRes.error.message, 500, { requestId });

  const hidratado = await hidratar(
    supabase,
    authz.via,
    organizationId,
    (enrollRes.data ?? []) as unknown as EnrollmentBruto[],
    (promiseRes.data ?? []) as unknown as PromiseBruta[],
  );
  if (!hidratado.ok) return fail("internal_error", hidratado.message, 500, { requestId });

  const merged = [...hidratado.enrollRows, ...hidratado.promiseRows].sort(sortCompare);
  const hasMore = merged.length > limit;
  const page = merged.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor({ next_fire_at: last.next_fire_at, id: last.id }) : null;

  return ok<QueueRow[]>(page, { requestId, meta: { cursor: nextCursor, has_more: hasMore } });
}

/**
 * Modo página: lê as CHAVES de ordenação das duas fontes (com a contagem exata
 * de cada uma), corta a página em `cortarPagina` e hidrata só as linhas dela.
 */
async function paginaDaFila(p: {
  supabase: SupabaseClient;
  via: "session" | "token";
  organizationId: string;
  filtros: FiltrosDaFila;
  skipPromises: boolean;
  ordem: OrdemDaFila;
  direcao: DirecaoDaOrdem;
  pagina: number;
  tamanho: number;
  requestId: string;
}): Promise<Response> {
  const { supabase, organizationId, filtros, ordem, direcao, tamanho, requestId } = p;
  const janela = janelaPorFonte(ordem, p.pagina, tamanho);
  // Pela data, o banco entrega já na direção pedida; nas outras ordens, a leitura
  // vai pela data ascendente antes de ordenar todas as chaves em memória.
  const ascendente = ordem === "next_fire_at" ? direcao === "asc" : true;

  const [enrollRes, promiseRes] = await Promise.all([
    lerChavesEmFatias<{
      id: string;
      status: string;
      next_eval_at: string | null;
      pointer_id: string | null;
    }>(
      (de, ate, contar) =>
        filtrarEnrollments(
          supabase
            .from("followup_enrollments")
            .select("id, status, next_eval_at, pointer_id", contar ? { count: "exact" } : undefined)
            .eq("organization_id", organizationId)
            .order("next_eval_at", { ascending: ascendente, nullsFirst: false })
            .order("id", { ascending: true })
            .range(de, ate),
          filtros,
        ),
      janela,
    ),
    p.skipPromises
      ? Promise.resolve({ ok: true as const, linhas: [], total: 0 })
      : lerChavesEmFatias<{
          id: string;
          next_run_at: string | null;
          enabled: boolean;
          cancelled_at: string | null;
          last_error: string | null;
        }>(
          (de, ate, contar) =>
            filtrarPromessas(
              supabase
                .from("cron_jobs")
                .select(
                  "id, next_run_at, enabled, cancelled_at, last_error",
                  contar ? { count: "exact" } : undefined,
                )
                .eq("organization_id", organizationId)
                .eq("kind", "at")
                .eq("job_kind", "followup_turn")
                .order("next_run_at", { ascending: ascendente, nullsFirst: false })
                .order("id", { ascending: true })
                .range(de, ate),
              filtros,
            ),
          janela,
        ),
  ]);
  if (!enrollRes.ok) return fail("internal_error", enrollRes.message, 500, { requestId });
  if (!promiseRes.ok) return fail("internal_error", promiseRes.message, 500, { requestId });
  const nomeDoFluxo = new Map<string, string>();
  if (ordem === "flow") {
    const ids = [
      ...new Set(
        enrollRes.linhas.map((e) => e.pointer_id).filter((id): id is string => id !== null),
      ),
    ];
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await supabase
        .from("followup_flow_pointers")
        .select("id, name")
        .eq("organization_id", organizationId)
        .in("id", ids.slice(i, i + 100));
      if (error) return fail("internal_error", error.message, 500, { requestId });
      for (const f of (data ?? []) as Array<{ id: string; name: string }>)
        nomeDoFluxo.set(f.id, f.name);
    }
  }
  const chavesDeEnrollment: ChaveDaFila[] = enrollRes.linhas.map((e) => ({
    source: "enrollment",
    id: e.id,
    next_fire_at: e.next_eval_at,
    status: e.status,
    flow_name: e.pointer_id !== null ? (nomeDoFluxo.get(e.pointer_id) ?? null) : null,
  }));
  const chavesDePromessa: ChaveDaFila[] = promiseRes.linhas.map((j) => ({
    source: "promise",
    id: j.id,
    next_fire_at: j.next_run_at,
    status: statusDaPromessaNaFila(j),
    flow_name: null,
  }));

  const total = enrollRes.total + promiseRes.total;
  const corte = cortarPagina(
    [{ chaves: chavesDeEnrollment }, { chaves: chavesDePromessa }],
    total,
    ordem,
    direcao,
    p.pagina,
    tamanho,
  );
  const idsDeEnrollment = corte.chaves.filter((c) => c.source === "enrollment").map((c) => c.id);
  const idsDePromessa = corte.chaves.filter((c) => c.source === "promise").map((c) => c.id);
  const [enrollFull, promiseFull] = await Promise.all([
    idsDeEnrollment.length > 0
      ? supabase
          .from("followup_enrollments")
          .select(p.via === "session" ? SELECT_ENROLLMENT_SESSAO : SELECT_ENROLLMENT_TOKEN)
          .eq("organization_id", organizationId)
          .in("id", idsDeEnrollment)
      : Promise.resolve({ data: [], error: null }),
    idsDePromessa.length > 0
      ? supabase
          .from("cron_jobs")
          .select(p.via === "session" ? SELECT_PROMESSA_SESSAO : SELECT_PROMESSA_TOKEN)
          .eq("organization_id", organizationId)
          .in("id", idsDePromessa)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (enrollFull.error) return fail("internal_error", enrollFull.error.message, 500, { requestId });
  if (promiseFull.error)
    return fail("internal_error", promiseFull.error.message, 500, { requestId });

  const hidratado = await hidratar(
    supabase,
    p.via,
    organizationId,
    (enrollFull.data ?? []) as unknown as EnrollmentBruto[],
    (promiseFull.data ?? []) as unknown as PromiseBruta[],
  );
  if (!hidratado.ok) return fail("internal_error", hidratado.message, 500, { requestId });

  // A ordem é a do corte; a hidratação volta na ordem do banco.
  const porChave = new Map(
    [...hidratado.enrollRows, ...hidratado.promiseRows].map(
      (r) => [`${r.source}:${r.id}`, r] as const,
    ),
  );
  const linhas = corte.chaves
    .map((c) => porChave.get(`${c.source}:${c.id}`))
    .filter((r): r is QueueRow => r !== undefined);

  return ok<QueueRow[]>(linhas, {
    requestId,
    meta: {
      cursor: null,
      has_more: corte.pagina < corte.total_de_paginas,
      total: corte.total,
      page: corte.pagina,
      page_size: tamanho,
      total_pages: corte.total_de_paginas,
      // Por status ou fluxo, alguma fonte passou do teto de leitura: a ordem
      // cobre o recorte lido, não a fila inteira. Pelo próximo disparo a ordem
      // é exata — cada fonte já vem ordenada e o merge só precisa das
      // página × tamanho primeiras de cada uma —, então ler menos que o total
      // ali é o normal e não liga o aviso. O total segue a contagem exata.
      ...(ordem !== "next_fire_at" &&
      (enrollRes.total > enrollRes.linhas.length || promiseRes.total > promiseRes.linhas.length)
        ? { ordem_parcial: true }
        : {}),
    },
  });
}
