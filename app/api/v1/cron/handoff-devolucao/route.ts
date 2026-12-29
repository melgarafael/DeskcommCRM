/**
 * GET/POST /api/v1/cron/handoff-devolucao — devolve ao agente de IA a conversa
 * que ficou com uma pessoa e passou do prazo sem nenhum sinal dela.
 *
 * ## O que faz, e o que NÃO faz
 *
 * Para cada organização que ligou o prazo em Configurações › Distribuição de
 * atendimento (`settings.routing.handoff_return_after_minutes`), varre as
 * conversas que estão com humano de forma durável — handoff formal
 * (`bot_silenced_until = 'infinity'`), `assignee_kind = 'user'` ou
 * `assigned_to_user_id` preenchido — e devolve as que passaram do prazo
 * contado do ÚLTIMO sinal humano. A regra pura (quem vence, o que fica de
 * fora, e por quê) mora em `lib/escalacao/devolucao-automatica.ts`.
 *
 * NÃO tem regra própria de devolução: cada conversa vencida passa por
 * `devolverAtendimentoAoAgente`, a MESMA função do botão da tela e da tool do
 * agente — solta as três travas, grava checkpoint, emite `ai.handoff_resolved`
 * (que retoma o follow-up pausado) e a atividade na linha do tempo. Uma
 * segunda regra aqui seria o defeito que `retomada.ts` existe para consertar.
 *
 * Organização sem o prazo ligado: nada acontece — é a IA-06 de sempre.
 *
 * ## Por que 5 em 5 minutos
 *
 * O prazo mínimo é 5 min e o piso do crond é 1; rodar a cada minuto seria 60
 * varreduras/h em toda instalação para um prazo que a maioria vai deixar em
 * 30–60 min. Cinco minutos de atraso sobre o prazo escolhido não muda nada
 * para quem está esperando há uma hora.
 *
 * Auth: mesmo contrato dos demais crons (Bearer INTERNAL_CRON_SECRET|
 * INTERNAL_SECRET, fail-closed). Audita SÓ quando devolveu algo — varredura
 * vazia não é mutação (`tests/unit/cron-audita-so-quando-ha-efeito.test.ts`).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { HANDOFF_REASON_COTA } from "@/lib/escalacao/devolucao-automatica";
import {
  lerPrazoDeDevolucaoMinutos,
  selecionarVencidas,
  type ConversaEmHandoff,
} from "@/lib/escalacao/devolucao-automatica";
import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import { RECUSA_DO_ATENDIMENTO_AUTOMATIZADO } from "@/lib/lgpd/recusa-registrada";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";

export const dynamic = "force-dynamic";

/** Teto de conversas lidas por rodada; o que sobrar entra na próxima. */
const SCAN_LIMIT = 500;

/**
 * A FILA DA VARREDURA (#5905) — como a rodada escolhe o que ler, e como ela
 * avança.
 *
 * ─── O defeito ──────────────────────────────────────────────────────────────
 *
 * A leitura era UMA consulta com `.limit(SCAN_LIMIT)` e **sem ordenação e sem
 * cursor**: o Postgres devolvia o mesmo lote em toda rodada. A elegibilidade é
 * decidida DEPOIS, em TypeScript (`selecionarVencidas`: sessão com agente
 * publicado ou roteador ativo, modo "IA com o dono", relógio do último sinal),
 * e linha inelegível não é devolvida nem conta como falha — ela continua
 * casando o filtro na rodada seguinte. Com 500 conversas inelegíveis de uma
 * organização na cabeça do lote, a conversa vencida da OUTRA não era examinada
 * em rodada nenhuma: a rodada respondia `examinadas: 500, devolvidas: 0,
 * falhas: 0` para sempre. Medido na issue #5905.
 *
 * ─── O desenho ──────────────────────────────────────────────────────────────
 *
 * A vez mora num CURSOR DURÁVEL por organização, na `watchdog_cursors` (a
 * tabela de cursor de plataforma que `lib/campanhas/rodada.ts` já usa — o par
 * `timestamptz`/`uuid` não paga tabela nova). Cada rodada lê, por organização,
 * a página seguinte da fila ordenada por `id` (`id > último lido`, índice
 * `idx_conversations_org_id`), com um teto por organização:
 *
 * - **Avança sempre.** O cursor anda para o último id lido, elegível ou não —
 *   é por isso que linha permanentemente inelegível não vira âncora. Página
 *   CURTA (fim da fila) fecha a volta: o cursor volta ao começo, e quem entrou
 *   depois (id menor) não espera o ciclo inteiro.
 * - **Nenhuma organização leva o lote.** O teto é `SCAN_LIMIT / organizações`
 *   (piso 1), então 500 inelegíveis da A não consomem as vagas da B — a mesma
 *   decisão de `tetoDaOrganizacao` da varredura de saúde (#5722).
 * - **O custo não cresce.** O total de linhas lidas por rodada continua ≤
 *   `SCAN_LIMIT`; o que muda é que a rodada seguinte continua de onde esta
 *   parou, em vez de reler o mesmo lote.
 *
 * A elegibilidade NÃO se muda para o SQL: a régua é a mesma função pura
 * (`avaliarDevolucao`), com prazo por organização, agente/roteador da sessão e
 * a proteção do dono no modo "IA com o dono". O conserto é da SELEÇÃO.
 *
 * Falha de leitura ou de escrita do cursor é ABERTA: a rodada varre desde o
 * começo (o comportamento anterior) em vez de cair — memória da vez não é
 * efeito de produto.
 */
const CONSUMIDOR_DO_CURSOR = "handoff-devolucao:";

/** `epoch` + uuid zero = "começa do começo": default da tabela e o que se grava ao fechar a volta. */
const ID_DO_COMECO = "00000000-0000-0000-0000-000000000000";

function consumidorDoCursor(organizationId: string): string {
  return `${CONSUMIDOR_DO_CURSOR}${organizationId}`;
}

/** Quantas linhas cada organização lê por rodada: nenhuma leva o lote inteiro. */
function tetoDaOrganizacao(organizacoes: number): number {
  return Math.max(1, Math.floor(SCAN_LIMIT / Math.max(1, organizacoes)));
}

/**
 * De onde a fila de cada organização continua. Ausência = começa do começo.
 * Nunca lança: sem cursor a rodada só perde a rotação, não a devolução.
 */
async function lerCursores(admin: SupabaseClient): Promise<Map<string, string>> {
  const { data, error } = await admin
    .from("watchdog_cursors")
    .select("consumer, last_event_id")
    .like("consumer", `${CONSUMIDOR_DO_CURSOR}%`);
  if (error) {
    logger.warn("[handoff-devolucao] cursor da fila não pôde ser lido; varrendo desde o começo", {
      motivo: error.message,
    });
    return new Map();
  }
  const out = new Map<string, string>();
  for (const linha of (data ?? []) as Array<{ consumer: string; last_event_id: string | null }>) {
    const org = linha.consumer.slice(CONSUMIDOR_DO_CURSOR.length);
    if (!org || !linha.last_event_id || linha.last_event_id === ID_DO_COMECO) continue;
    out.set(org, linha.last_event_id);
  }
  return out;
}

/**
 * Grava a posição nova de cada organização numa requisição só. Nunca lança:
 * cursor que não gravou faz a próxima rodada recomeçar do começo, e a
 * varredura continua correta — só menos justa.
 */
async function gravarCursores(
  admin: SupabaseClient,
  cursores: ReadonlyMap<string, string | null>,
): Promise<void> {
  if (cursores.size === 0) return;
  const agora = new Date().toISOString();
  const linhas = [...cursores].map(([org, ultimo]) => ({
    consumer: consumidorDoCursor(org),
    last_created_at: agora,
    last_event_id: ultimo ?? ID_DO_COMECO,
    updated_at: agora,
  }));
  const { error } = await admin.from("watchdog_cursors").upsert(linhas, { onConflict: "consumer" });
  if (error) {
    logger.warn("[handoff-devolucao] cursor da fila não pôde ser gravado; a próxima rodada recomeça do começo", {
      motivo: error.message,
    });
  }
}

/** A página da vez de UMA organização: a fila ordenada por `id`, depois do cursor. */
async function lerPaginaDaFila(
  admin: SupabaseClient,
  organizationId: string,
  depoisDe: string | null,
  teto: number,
): Promise<ConversaEmHandoff[]> {
  let consulta = admin
    .from("conversations")
    .select(
      "id, organization_id, channel_session_id, status, assignee_kind, assigned_to_user_id, assigned_at, bot_silenced_until, last_handoff_at, last_handoff_reason, last_outbound_at, status_changed_at, metadata",
    )
    .eq("organization_id", organizationId)
    .in("status", ["open", "pending", "claimed", "ai_handling"])
    // Grupo de WhatsApp é sempre de humano: o automático nunca o atende, então
    // "devolver ao agente" tiraria o grupo da fila humana sem ninguém responder.
    .eq("is_group", false)
    .or("bot_silenced_until.eq.infinity,assignee_kind.eq.user,assigned_to_user_id.not.is.null");
  if (depoisDe) consulta = consulta.gt("id", depoisDe);
  const { data, error } = await consulta.order("id", { ascending: true }).limit(teto);
  if (error) throw new Error(`conversations: ${error.message}`);
  return (data ?? []) as ConversaEmHandoff[];
}


/** Quem age é o produto, não uma pessoa — `emitLeadActivity` grava como sistema. */
const ATOR_DO_CRON = { type: "webhook_source", id: "cron:handoff-devolucao" } as const;

export interface DevolucaoResultado {
  organizacoes: number;
  examinadas: number;
  devolvidas: number;
  falhas: number;
}

/**
 * As organizações com prazo ligado. O filtro é feito em memória de propósito:
 * a leitura de `settings` é defensiva (jsonb livre) e `lerPrazoDeDevolucaoMinutos`
 * já rejeita valor fora da faixa — um `->>` no PostgREST repetiria a regra.
 */
async function prazosPorOrganizacao(admin: SupabaseClient): Promise<Map<string, number>> {
  const { data, error } = await admin
    .from("organizations")
    .select("id, settings")
    .not("settings->routing->handoff_return_after_minutes", "is", null);
  if (error) throw new Error(`organizations: ${error.message}`);
  const prazos = new Map<string, number>();
  for (const row of (data ?? []) as Array<{ id: string; settings: unknown }>) {
    const minutos = lerPrazoDeDevolucaoMinutos(row.settings);
    if (minutos !== null) prazos.set(row.id, minutos);
  }
  return prazos;
}

/**
 * Sessões em que existe quem atenda: agente com versão publicada apontando
 * para a sessão, ou roteador ativo nela. Espelha o portão do drain
 * (`lib/agent-engine/edge/crm/drain.ts`) — devolver onde ninguém atende tira
 * a conversa da fila humana e a deixa muda.
 */
async function sessoesComAgente(
  admin: SupabaseClient,
  orgIds: string[],
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const add = (org: string, sessao: string | null) => {
    if (!sessao) return;
    const s = out.get(org) ?? new Set<string>();
    s.add(sessao);
    out.set(org, s);
  };

  const { data: agentes, error: erroAgentes } = await admin
    .from("ai_agents")
    .select("organization_id, published_version_id, ai_agent_versions!ai_agents_published_version_id_fkey(channel_session_id, status)")
    .in("organization_id", orgIds)
    .is("archived_at", null)
    .not("published_version_id", "is", null);
  if (erroAgentes) throw new Error(`ai_agents: ${erroAgentes.message}`);
  type Versao = { channel_session_id: string | null; status: string };
  // O embed por FK many-to-one volta como OBJETO em runtime, mas os tipos
  // gerados o declaram como lista — o dispatcher normaliza do mesmo jeito.
  for (const a of (agentes ?? []) as unknown as Array<{
    organization_id: string;
    ai_agent_versions: Versao | Versao[] | null;
  }>) {
    const v = Array.isArray(a.ai_agent_versions) ? (a.ai_agent_versions[0] ?? null) : a.ai_agent_versions;
    if (v && v.status === "published") add(a.organization_id, v.channel_session_id);
  }

  const { data: roteadores, error: erroRoteadores } = await admin
    .from("ai_routers")
    .select("organization_id, channel_session_id")
    .in("organization_id", orgIds)
    .eq("is_active", true);
  if (erroRoteadores) throw new Error(`ai_routers: ${erroRoteadores.message}`);
  for (const r of (roteadores ?? []) as Array<{ organization_id: string; channel_session_id: string | null }>) {
    add(r.organization_id, r.channel_session_id);
  }
  return out;
}

/**
 * Empresas com a cota de clientes do plano cheia. Devolver por prazo
 * uma conversa que a COTA parou faria o turno seguinte passá-la de novo para a
 * equipe — e o cliente receberia o aviso outra vez a cada prazo. Quem a devolve é
 * o cron da cobrança, quando há vaga. Leitura que falha não segura ninguém: a
 * devolução por prazo é o comportamento de sempre.
 */
async function comCotaCheia(admin: SupabaseClient, orgIds: ReadonlySet<string>): Promise<Set<string>> {
  const cheias = new Set<string>();
  for (const org of orgIds) {
    const { data, error } = await admin.rpc("fn_cota_de_clientes", { p_org: org });
    if (error) {
      logger.warn("[handoff-devolucao] cota do plano ilegível", { organization_id: org, codigo: error.code ?? null });
      continue;
    }
    const c = (data as Array<{ limite: number | null; usados: number | null }> | null)?.[0];
    if (c?.limite != null && (c.usados ?? 0) >= c.limite) cheias.add(org);
  }
  return cheias;
}

export async function devolverHandoffsVencidos(
  admin: SupabaseClient,
  requestId: string,
  agora: Date = new Date(),
): Promise<DevolucaoResultado> {
  const prazoPorOrg = await prazosPorOrganizacao(admin);
  if (prazoPorOrg.size === 0) return { organizacoes: 0, examinadas: 0, devolvidas: 0, falhas: 0 };
  const orgIds = [...prazoPorOrg.keys()];

  const sessoes = await sessoesComAgente(admin, orgIds);

  // A vez de cada organização (#5905): a página seguinte da fila ordenada por
  // `id`, com teto por organização. O cursor só é gravado DEPOIS das
  // devoluções — rodada que morre no meio repete a mesma página em vez de
  // pular quem ainda não foi atendido.
  const cursores = await lerCursores(admin);
  const teto = tetoDaOrganizacao(orgIds.length);
  const lidas: ConversaEmHandoff[] = [];
  const cursoresNovos = new Map<string, string | null>();
  for (const organizationId of orgIds) {
    const cursor = cursores.get(organizationId) ?? null;
    const pagina = await lerPaginaDaFila(admin, organizationId, cursor, teto);
    lidas.push(...pagina);
    // Página CHEIA = ainda há fila adiante: a próxima rodada continua do último
    // id lido, elegível ou não. Página CURTA = fim da fila: fecha a volta e a
    // rodada seguinte recomeça do começo.
    const proximo = pagina.length === teto ? (pagina[pagina.length - 1]?.id ?? null) : null;
    if (proximo !== cursor) cursoresNovos.set(organizationId, proximo);
  }

  const vencidas = selecionarVencidas(lidas, {
    prazoPorOrg,
    sessoesComAgente: sessoes,
    agoraMs: agora.getTime(),
  });

  const paradaPelaCota = (c: ConversaEmHandoff) => c.last_handoff_reason === HANDOFF_REASON_COTA;
  const cotaCheia = await comCotaCheia(
    admin,
    new Set(vencidas.filter((v) => paradaPelaCota(v.conversa)).map((v) => v.conversa.organization_id)),
  );

  let devolvidas = 0;
  let falhas = 0;
  for (const { conversa, minutos } of vencidas) {
    if (paradaPelaCota(conversa) && cotaCheia.has(conversa.organization_id)) continue;
    const r = await devolverAtendimentoAoAgente(
      { supabase: admin, organizationId: conversa.organization_id, actor: ATOR_DO_CRON, requestId },
      {
        conversationId: conversa.id,
        origem: { automatica: { minutos } },
        // A decisão foi tomada sobre a leitura da varredura. Quem assumiu ou
        // respondeu desde então ganha: a função recusa sob o lock da linha.
        expectedAssignee: conversa.assigned_to_user_id,
        semSinalHumanoDesde: new Date(agora.getTime() - minutos * 60_000).toISOString(),
      },
    );
    if (r.ok) {
      devolvidas++;
      continue;
    }
    // `assignment_conflict` SEM `detalhe` é corrida: a conversa mudou de dono ou
    // recebeu sinal humano depois da varredura (a precondição recusou, ou o
    // UPDATE casou 0 linhas) — a pessoa ganhou, e é o desfecho certo. Erro de
    // banco (release que falhou, erro no UPDATE, erro ao limpar `force_human`)
    // carrega a mensagem em `detalhe`. O discriminador é esse, e é o próprio
    // `retomada.ts` que o produz.
    //
    // Engolir todos escondia defeito real com cara de disputa benigna: a
    // rodada reportava `falhas: 0` sem auditar nada enquanto o banco recusava
    // a devolução.
    if (r.erro === "assignment_conflict" && r.detalhe === undefined) continue;
    // Recusa ESPERADA, não falha (issue 2379): o contato está marcado "sempre
    // atendimento humano" (`contacts.ai_opt_out`) e é exatamente isto que a
    // devolução automática não pode desfazer. Contar como `falhas` faria o
    // cron reclamar a cada tick para sempre sobre um estado que a operação
    // pediu; não registrar nada esconderia a recusa — então ela vira linha de
    // log próprio e o shape do retorno fica igual.
    if (r.erro === "contato_sempre_humano") {
      logger.info("[handoff-devolucao] devolução recusada: contato é sempre atendimento humano", {
        conversation_id: conversa.id,
        organization_id: conversa.organization_id,
        requestId,
      });
      continue;
    }
    // Mesma régua: o titular recusou o atendimento automatizado. O contato fica
    // com a equipe, e isso não é falha da rodada.
    if (r.erro === RECUSA_DO_ATENDIMENTO_AUTOMATIZADO) {
      logger.info("[handoff-devolucao] devolução recusada: o titular recusou o atendimento automatizado", {
        conversation_id: conversa.id,
        organization_id: conversa.organization_id,
        requestId,
      });
      continue;
    }
    // Comentário do YouTube (#5756): sem mensagem direta, a IA não tem por onde
    // responder. A conversa segue com a equipe; não é falha da rodada.
    if (r.erro === "conversa_sem_mensagem_direta") {
      logger.info("[handoff-devolucao] devolução recusada: conversa sem mensagem direta", {
        conversation_id: conversa.id,
        organization_id: conversa.organization_id,
        requestId,
      });
      continue;
    }
    falhas++;
    logger.error("[handoff-devolucao] devolução falhou", {
      conversation_id: conversa.id,
      organization_id: conversa.organization_id,
      erro: r.erro,
      detalhe: r.detalhe,
      requestId,
    });
  }

  // A vez anda DEPOIS do efeito: quem foi devolvido já saiu do filtro, e quem
  // falhou (ou recusou) fica na página seguinte só depois da volta completa.
  await gravarCursores(admin, cursoresNovos);

  return { organizacoes: prazoPorOrg.size, examinadas: lidas.length, devolvidas, falhas };
}

/**
 * O QUE RODA DEPOIS DO PORTÃO DO PISO OCIOSO (#3773), na ordem do arquivo.
 *
 * O portão abaixo é saída antecipada da ROTA INTEIRA: em instalação ociosa a
 * rota sai antes de tudo isto. `tests/unit/cron-passa-pelo-portao.test.ts` lê o
 * AST deste arquivo e reprova quando o que está de fato abaixo do portão diverge
 * desta lista — passo novo que não roda na instalação parada não pode nascer
 * sem alguém ver.
 */
const PASSOS_DEPOIS_DO_PORTAO = [
  "let resultado",
  "try",
  "if (resultado.devolvidas > 0 || resultado.falhas > 0)",
  "return",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  // O PISO OCIOSO (#3731): Sem conversa em atendimento humano não há handoff para devolver.
  // A saída vem antes de qualquer consulta da rodada, e o portão responde de um
  // retrato em memória (`lib/cron/piso-ocioso.ts`): esta rota ia ao PostgREST a
  // cada batida só para descobrir que a fila está vazia.
  if (await recursoOcioso("devolucao_de_handoff")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  let resultado: DevolucaoResultado;
  try {
    resultado = await devolverHandoffsVencidos(createAdminClient(), requestId);
  } catch (err) {
    logger.error("[handoff-devolucao] varredura falhou", {
      error: err instanceof Error ? err.message : String(err),
      requestId,
    });
    return fail("internal_error", "Failed to scan conversations.", 500, { requestId });
  }

  // Cada devolução já audita por conversa (`ai.reactivated_by_agent`, dentro da
  // função compartilhada). A linha da rodada existe para dizer que foi o prazo,
  // e só quando houve rodada com efeito.
  if (resultado.devolvidas > 0 || resultado.falhas > 0) {
    void audit({
      action: "conversation.handoff_auto_return_run",
      organizationId: null,
      bypassedRls: true,
      metadata: { ...resultado },
      requestId,
    });
  }

  return ok(resultado, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
