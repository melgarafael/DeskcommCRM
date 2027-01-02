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
    .select("id, contact_id, service_revision, last_inbound_at, contato_pessoal")
    .eq("organization_id", orgId)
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

/** Contatos e conversas da página que ainda têm algo programado. Erro de leitura sobe. */
async function comAlgoProgramado(admin: SupabaseClient, orgId: string, pagina: Conversa[]) {
  const contatos = pagina.map((c) => c.contact_id);
  const [followups, turnos, agendadas] = await Promise.all([
    admin
      .from("followup_enrollments")
      .select("contact_id")
      .eq("organization_id", orgId)
      .in("status", FOLLOWUP_EM_ANDAMENTO)
      .in("contact_id", contatos),
    admin
      .from("job_queue")
      .select("contact_id")
      .eq("organization_id", orgId)
      .in("status", ["pending", "running"])
      .in("contact_id", contatos),
    admin
      .from("mensagens_agendadas")
      .select("conversation_id")
      .eq("organization_id", orgId)
      .eq("status", "agendada")
      .in(
        "conversation_id",
        pagina.map((c) => c.id),
      ),
  ]);
  const erro = followups.error ?? turnos.error ?? agendadas.error;
  if (erro) throw new Error(`programados: ${erro.message}`);
  return new Set<string>([
    ...((followups.data ?? []) as Array<{ contact_id: string }>).map((l) => l.contact_id),
    ...((turnos.data ?? []) as Array<{ contact_id: string }>).map((l) => l.contact_id),
    ...((agendadas.data ?? []) as Array<{ conversation_id: string }>).map((l) => l.conversation_id),
  ]);
}

/** A última fala da conversa. Reação e aviso de sistema não são fala. */
async function ultimaMensagem(
  admin: SupabaseClient,
  orgId: string,
  conversationId: string,
): Promise<UltimaMensagem | null> {
  const { data, error } = await admin
    .from("messages")
    .select("direction, status, sent_at")
    .eq("organization_id", orgId)
    .eq("conversation_id", conversationId)
    .not("type", "in", "(reaction,system)")
    .order("sent_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`messages: ${error.message}`);
  return data as UltimaMensagem | null;
}

export async function encerrarInativas(
  admin: SupabaseClient,
  requestId: string,
  agora: Date = new Date(),
): Promise<ResultadoDaInatividade> {
  const inicio = Date.now();
  const r: ResultadoDaInatividade = { organizacoes: 0, examinadas: 0, encerradas: 0, recusadas: 0, falhas: 0 };
  const acabou = () => r.encerradas >= TETO_POR_RODADA || Date.now() - inicio > ORCAMENTO_MS;

  for (const org of await organizacoesLigadas(admin)) {
    if (acabou()) break;
    r.organizacoes++;
    try {
      const comRetorno = await contatosComRetornoVivo(admin, org.id);
      let depoisDe: string | null = null;
      while (!acabou()) {
        const pagina: Conversa[] = await paginaDeConversas(admin, org.id, org.config, depoisDe, agora);
        if (pagina.length === 0) break;
        depoisDe = pagina[pagina.length - 1]!.id;
        const programados = await comAlgoProgramado(admin, org.id, pagina);

        for (const c of pagina) {
          if (acabou()) break;
          r.examinadas++;
          if (c.contato_pessoal === true || comRetorno.has(c.contact_id)) continue;
          if (programados.has(c.contact_id) || programados.has(c.id)) continue;
          try {
            if (!clienteInativo(await ultimaMensagem(admin, org.id, c.id), org.config, agora)) continue;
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
