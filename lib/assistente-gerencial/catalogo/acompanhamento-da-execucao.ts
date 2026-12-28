import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/lib/database.types";
import { DESFECHOS, SITUACOES_DO_ACOMPANHAMENTO } from "@/lib/followup/vocabulario";
import type { Referencia } from "../investigar";
import { conferirRecibosDosPassos } from "./recibos-do-acompanhamento";
import { resumirAcao } from "./resumo-da-acao";

const inicioDeFluxo = z.object({
  type: z.literal("start_message_flow"),
  status: z.enum(["success", "skipped", "failed", "postponed"]),
  detail: z.object({ enrollment_id: z.uuid().optional().catch(undefined) }).nullish(),
});

const eventoDoMotor = z.enum([
  "node_advanced",
  "wait_started",
  "flow_completed",
  "flow_dead",
  "node_failed",
  "waiting_for_taken_slot",
  "action_deferred",
  "turn_enqueued",
  "paused_manual",
  "resumed_manual",
  "cancelled_manual",
  "handoff_paused",
  "handoff_resumed",
  "reactivity_replied",
  "inbound_de_robo_ignorado",
  "reactivity_opted_out",
  "inbound_woke",
]);

export function iniciosDeFluxo(resultados: unknown[]) {
  return resultados.flatMap((item, i) => {
    const acao = inicioDeFluxo.safeParse(item);
    if (!acao.success) return [];
    const { status, detail } = acao.data;
    return [
      {
        ...resumirAcao(item, i),
        inscricao: status === "success" ? detail?.enrollment_id : undefined,
      },
    ];
  });
}

// O ID precisa vir do recibo de sucesso. Uma inscrição mais recente do mesmo
// contato pode pertencer a outra regra ou a outra conversa.
export async function acompanharInicios(
  db: SupabaseClient<Database>,
  org: string,
  contato: string | null,
  conversa: string | null,
  grupos: ReturnType<typeof iniciosDeFluxo>[],
  podeLer: boolean,
  referencia: (fonte: Referencia) => void,
  podeConsultarConversa: () => Promise<boolean>,
) {
  const ids = [
    ...new Set(grupos.flatMap((g) => g.flatMap((i) => (i.inscricao ? [i.inscricao] : [])))),
  ];
  async function lerInscricoes() {
    if (!contato || !podeLer || !ids.length) return null;
    const q = db
      .from("followup_enrollments")
      .select(
        "id,conversation_id,status,outcome,steps_taken,completed_at,next_eval_at,updated_at,historico:followup_enrollment_events(event_type,created_at),envio:followup_enrollment_events(node_id,idempotency_key)",
      )
      .eq("organization_id", org)
      .eq("contact_id", contato)
      .eq("historico.organization_id", org)
      .eq("envio.organization_id", org)
      .eq("envio.event_type", "turn_enqueued")
      .eq("envio.payload->>purpose", "send_message")
      .order("created_at", { referencedTable: "envio", ascending: false })
      .order("id", { referencedTable: "envio", ascending: false })
      .limit(1, { referencedTable: "envio" })
      .in("id", ids)
      .order("created_at", { referencedTable: "historico", ascending: false })
      .order("id", { referencedTable: "historico", ascending: false })
      .limit(1, { referencedTable: "historico" });
    return conversa ? await q.eq("conversation_id", conversa) : await q;
  }
  const inscricoes = await lerInscricoes();
  const porId = new Map(inscricoes?.data?.map((i) => [i.id, i]));
  const passos = (inscricoes?.data ?? []).flatMap((linha) => {
    const passo = linha.envio?.[0];
    return passo?.node_id && passo.idempotency_key && linha.conversation_id
      ? [
          {
            id: linha.id,
            conversa: linha.conversation_id,
            no: passo.node_id,
            chave: passo.idempotency_key,
          },
        ]
      : [];
  });
  const autorizado = passos.length > 0 && (await podeConsultarConversa());
  const recibos =
    autorizado && contato ? await conferirRecibosDosPassos(db, org, contato, passos) : null;
  return grupos.map((g) =>
    g.map(({ inscricao, ...acao }) => {
      if (acao.estado !== "success") return acao;
      if (!inscricao) return { ...acao, acompanhamento: "recibo_sem_inscricao" };
      if (!podeLer) return { ...acao, acompanhamento: "acesso_restrito" };
      if (inscricoes?.error) return { ...acao, acompanhamento: "leitura_indisponivel" };
      const linha = porId.get(inscricao);
      if (!linha)
        return {
          ...acao,
          acompanhamento: conversa
            ? "inscricao_nao_confirmada_nesta_conversa"
            : "inscricao_nao_confirmada_neste_contato",
        };
      const situacao = Object.hasOwn(SITUACOES_DO_ACOMPANHAMENTO, linha.status)
        ? SITUACOES_DO_ACOMPANHAMENTO[linha.status as keyof typeof SITUACOES_DO_ACOMPANHAMENTO]
        : "Situação desconhecida";
      const ultimo = linha.historico?.[0];
      const evento = eventoDoMotor.safeParse(ultimo?.event_type);
      referencia({
        nome: "Follow-up",
        href: "/app/ai/followups/enrollments/" + linha.id,
        estado: situacao,
        em: linha.updated_at,
      });
      return {
        ...acao,
        acompanhamento: situacao,
        atualizado_em: linha.updated_at,
        ultimo_passo_de_envio: linha.envio?.length
          ? (recibos?.get(linha.id) ?? {
              estado: autorizado ? "sem_vinculo_com_conversa" : "recibo_sem_acesso_ou_vinculo",
            })
          : { estado: "sem_passo_de_envio_visivel" },
        proxima_avaliacao: linha.next_eval_at,
        passos_do_motor: linha.steps_taken,
        concluido_em: linha.completed_at,
        desfecho:
          linha.outcome && Object.hasOwn(DESFECHOS, linha.outcome)
            ? DESFECHOS[linha.outcome as keyof typeof DESFECHOS]
            : null,
        ultimo_evento: ultimo
          ? { tipo: evento.success ? evento.data : "outro_evento", em: ultimo.created_at }
          : null,
      };
    }),
  );
}
