/**
 * GET/POST /api/v1/cron/encerrar-inatividade — encerra o atendimento em que o
 * cliente parou de responder.
 *
 * Para cada organização operante que ligou `settings.encerramento_por_inatividade`,
 * varre as conversas abertas SEM pessoa responsável cuja última fala é nossa e
 * passou do prazo. A regra pura mora em
 * `lib/atendimento/encerramento-por-inatividade.ts`.
 *
 * ## O que segura o encerramento
 *
 * Encerrar avança a revisão do atendimento e torna obsoleto o que estava
 * programado para ele. Por isso fica aberta a conversa com follow-up em
 * andamento, retorno combinado, mensagem agendada, turno da IA na fila ou
 * lembrete ("soneca"). Também fica a que espera uma pessoa (IA silenciada).
 *
 * ## Quem encerra é a porta de sempre
 *
 * `fecharConversaHandler` no modo seguro: a `fn_safe_close_conversation` repete
 * sob lock a revisão e a última mensagem do cliente, e recusa atendimento humano
 * e pendência aberta (caso, proposta, tarefa). O cliente que escreve no meio da
 * varredura ganha a corrida. A pesquisa de satisfação sai por lá, como no botão.
 *
 * ## Quem não pode ser encerrado custa pouco
 *
 * A varredura recomeça do primeiro id a cada rodada, e a conversa que espera
 * resposta nossa ou tem pendência aberta continua lá por dias. Por isso a última
 * mensagem vem na própria leitura da página e as pendências são lidas em lote:
 * só chama `fecharConversaHandler` quem passou por tudo. Essas leituras são
 * economia, não a trava: quem decide, sob lock, é a função do banco. A conversa
 * que FALHA descansa `DESCANSO_MS`, para não falhar e auditar a cada rodada.
 *
 * ## Ritmo
 *
 * No máximo `TETO_POR_RODADA` encerramentos por rodada, na instalação inteira:
 * cada um pode mandar mensagem ao cliente. O resto fica para a rodada seguinte.
 *
 * Auth: Bearer INTERNAL_CRON_SECRET|INTERNAL_SECRET, fail-closed.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { fecharConversaHandler } from "@/app/api/v1/conversations/[id]/_handler";
import { ApiError } from "@/lib/api/types";
import { fail, ok } from "@/lib/api/wrappers";
import {
  CHAVE_DA_INATIVIDADE,
  clienteInativo,
  encerramentoPorInatividade,
  type EncerramentoPorInatividade,
  type UltimaMensagem,
} from "@/lib/atendimento/encerramento-por-inatividade";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";
import { STATUS_VIVOS } from "@/lib/followup/inscricao-viva";
import { contatosComRetornoVivo } from "@/lib/followup/retorno-segura-o-fluxo";
import { logger } from "@/lib/logger";
import { ehOperante, STATUS_OPERANTE } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Conversas por página: os ids viajam na URL do PostgREST. */
const PAGINA = 100;
const TETO_POR_RODADA = 30;
/** Folga para o teto de 60 s do agendador. */
const ORCAMENTO_MS = 45_000;
const DESCANSO_MS = 30 * 60_000;

/**
 * Até quando (epoch) não tentar de novo a conversa ou a organização que falhou.
 * Memória do processo de propósito: reiniciar só antecipa uma tentativa.
 */
type Descanso = Map<string, number>;
const descansoDoProcesso: Descanso = new Map();

/**
 * Inscrições que ainda vão falar. `dormente` e `coletando` não ocupam a vaga do
 * índice único (por isso não estão em `STATUS_VIVOS`), mas morrem do mesmo jeito
 * se o atendimento for encerrado.
 */
const FOLLOWUP_EM_ANDAMENTO = [...STATUS_VIVOS, "dormente", "coletando"];

export interface ResultadoDaInatividade {
  organizacoes: number;
  examinadas: number;
  encerradas: number;
  recusadas: number;
  falhas: number;
}

interface Conversa {
  id: string;
  contact_id: string;
  service_revision: number;
  last_inbound_at: string;
  contato_pessoal: boolean | null;
  assignee_kind: string | null;
  current_demanda_id: string | null;
  /** A última fala, ou vazio. */
  messages: UltimaMensagem[];
}

async function organizacoesLigadas(
  admin: SupabaseClient,
): Promise<Array<{ id: string; config: EncerramentoPorInatividade & { ligado_em: string } }>> {
  const { data, error } = await admin
    .from("organizations")
    .select("id, status, settings")
    .eq("status", STATUS_OPERANTE)
    .not(`settings->${CHAVE_DA_INATIVIDADE}`, "is", null);
  if (error) throw new Error(`organizations: ${error.message}`);
  return ((data ?? []) as Array<{ id: string; status: string; settings: unknown }>).flatMap((org) => {
    const config = encerramentoPorInatividade(org.settings);
    if (!ehOperante(org.status) || !config?.ativo || !config.ligado_em) return [];
    return [{ id: org.id, config: { ...config, ligado_em: config.ligado_em } }];
  });
}

async function paginaDeConversas(
  admin: SupabaseClient,
  orgId: string,
  config: { minutos: number; ligado_em: string },
  depoisDe: string | null,
  agora: Date,
): Promise<Conversa[]> {
  let consulta = admin
    .from("conversations")
    .select(
      "id, contact_id, service_revision, last_inbound_at, contato_pessoal, assignee_kind, current_demanda_id, messages!messages_conversation_id_fkey(direction, status, sent_at)",
    )
    .eq("organization_id", orgId)
    // A última fala de cada conversa. Reação e aviso de sistema não são fala.
    .eq("messages.organization_id", orgId)
    .not("messages.type", "in", "(reaction,system)")
    .order("sent_at", { referencedTable: "messages", ascending: false })
    .limit(1, { referencedTable: "messages" })
    .in("status", ["open", "pending", "ai_handling"])
    .eq("is_group", false)
    .is("assigned_to_user_id", null)
    .is("snooze_until", null)
    .or(`bot_silenced_until.is.null,bot_silenced_until.lte.${agora.toISOString()}`)
    // Quem nunca escreveu não tem atendimento a encerrar (campanha, prospecção).
    .not("last_inbound_at", "is", null)
    .gte("last_message_at", config.ligado_em)
    .lte("last_message_at", new Date(agora.getTime() - config.minutos * 60_000).toISOString());
  if (depoisDe) consulta = consulta.gt("id", depoisDe);
  const { data, error } = await consulta.order("id", { ascending: true }).limit(PAGINA);
  if (error) throw new Error(`conversations: ${error.message}`);
  return (data ?? []) as unknown as Conversa[];
}

/**
 * Os contatos, conversas e demandas que seguram o encerramento: o que ainda está
 * programado e as pendências que a `fn_safe_close_conversation` recusaria. Erro
 * de leitura sobe.
 */
async function oQueSegura(admin: SupabaseClient, orgId: string, conversas: Conversa[]): Promise<Set<string>> {
  const contatos = conversas.map((c) => c.contact_id);
  const ids = conversas.map((c) => c.id);
  const demandas = conversas.flatMap((c) => (c.current_demanda_id ? [c.current_demanda_id] : []));
  const ler = (tabela: string, coluna: string) =>
    admin.from(tabela).select(coluna).eq("organization_id", orgId);

  const leituras = await Promise.all([
    ler("followup_enrollments", "contact_id").in("status", FOLLOWUP_EM_ANDAMENTO).in("contact_id", contatos),
    ler("job_queue", "contact_id").in("status", ["pending", "running"]).in("contact_id", contatos),
    ler("mensagens_agendadas", "conversation_id").eq("status", "agendada").in("conversation_id", ids),
    ler("agent_cases", "conversation_id")
      .in("status", ["awaiting_human", "awaiting_lead", "escalated"])
      .in("conversation_id", ids),
    ler("crm_proposals", "conversation_id").in("status", ["rascunho", "enviada"]).in("conversation_id", ids),
    ler("crm_tasks", "contact_id").in("status", ["pending", "in_progress"]).in("contact_id", contatos),
    ler("demandas", "id")
      .is("fechada_em", null)
      .eq("dono_kind", "humano")
      .not("estado", "in", "(resolvida,encerrada)")
      .in("id", demandas),
  ]);
  const seguram = new Set<string>();
  for (const { data, error } of leituras) {
    if (error) throw new Error(`o_que_segura: ${error.message}`);
    for (const linha of (data ?? []) as unknown as Array<Record<string, string>>) {
      for (const id of Object.values(linha)) seguram.add(id);
    }
  }
  return seguram;
}

export async function encerrarInativas(
  admin: SupabaseClient,
  requestId: string,
  agora: Date = new Date(),
  descanso: Descanso = descansoDoProcesso,
): Promise<ResultadoDaInatividade> {
  const inicio = Date.now();
  const r: ResultadoDaInatividade = { organizacoes: 0, examinadas: 0, encerradas: 0, recusadas: 0, falhas: 0 };
  const acabou = () => r.encerradas >= TETO_POR_RODADA || Date.now() - inicio > ORCAMENTO_MS;

  for (const [id, ate] of descanso) if (ate <= agora.getTime()) descanso.delete(id);
  const descansar = (id: string) => descanso.set(id, agora.getTime() + DESCANSO_MS);

  for (const org of await organizacoesLigadas(admin)) {
    if (acabou()) break;
    if (descanso.has(org.id)) continue;
    r.organizacoes++;
    try {
      const comRetorno = await contatosComRetornoVivo(admin, org.id);
      let depoisDe: string | null = null;
      while (!acabou()) {
        const pagina: Conversa[] = await paginaDeConversas(admin, org.id, org.config, depoisDe, agora);
        if (pagina.length === 0) break;
        depoisDe = pagina[pagina.length - 1]!.id;
        r.examinadas += pagina.length;
        const inativas = pagina.filter(
          (c) =>
            c.contato_pessoal !== true &&
            c.assignee_kind !== "user" &&
            !comRetorno.has(c.contact_id) &&
            !descanso.has(c.id) &&
            clienteInativo(c.messages[0] ?? null, org.config, agora),
        );
        const seguram = inativas.length > 0 ? await oQueSegura(admin, org.id, inativas) : new Set<string>();

        for (const c of inativas) {
          if (acabou()) break;
          if ([c.id, c.contact_id, c.current_demanda_id].some((id) => id !== null && seguram.has(id))) continue;
          try {
            const { already_closed } = await fecharConversaHandler(
              admin,
              {
                organization_id: org.id,
                actor: { type: "webhook_source", id: "cron:encerrar-inatividade" },
                requestId,
              },
              c.id,
              {
                safeClose: true,
                expectedRevision: c.service_revision,
                expectedLastInboundAt: c.last_inbound_at,
                porInatividade: { minutos: org.config.minutos },
              },
            );
            if (!already_closed) r.encerradas++;
          } catch (err) {
            // 409 = o cliente escreveu, alguém assumiu ou há pendência aberta:
            // a conversa fica aberta, que é o resultado certo.
            if (err instanceof ApiError && err.status === 409) {
              r.recusadas++;
              continue;
            }
            r.falhas++;
            descansar(c.id);
            logger.error("[encerrar-inatividade] conversa não encerrada", {
              organization_id: org.id,
              conversation_id: c.id,
              error: err instanceof Error ? err.message : String(err),
              requestId,
            });
          }
        }
        if (pagina.length < PAGINA) break;
      }
    } catch (err) {
      // Uma organização com erro não segura as outras.
      r.falhas++;
      descansar(org.id);
      logger.error("[encerrar-inatividade] organização não varrida", {
        organization_id: org.id,
        error: err instanceof Error ? err.message : String(err),
        requestId,
      });
    }
  }
  return r;
}

/** O que roda depois do portão do piso ocioso (`tests/unit/cron-passa-pelo-portao.test.ts`). */
const PASSOS_DEPOIS_DO_PORTAO = [
  "let resultado",
  "try",
  "if (resultado.encerradas > 0 || resultado.falhas > 0)",
  "return",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  // Ninguém ligou a opção: sai antes de qualquer consulta da rodada.
  if (await recursoOcioso("encerramento_por_inatividade")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  let resultado: ResultadoDaInatividade;
  try {
    resultado = await encerrarInativas(createAdminClient(), requestId);
  } catch (err) {
    logger.error("[encerrar-inatividade] varredura falhou", {
      error: err instanceof Error ? err.message : String(err),
      requestId,
    });
    return fail("internal_error", "Failed to scan conversations.", 500, { requestId });
  }

  // Cada encerramento já audita por conversa; esta linha é a da rodada com efeito.
  if (resultado.encerradas > 0 || resultado.falhas > 0) {
    await audit({
      action: "conversation.inactivity_close_run",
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
