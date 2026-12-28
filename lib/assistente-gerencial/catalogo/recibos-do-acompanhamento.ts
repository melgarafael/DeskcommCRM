import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/lib/database.types";
import { TITULOS_DO_HISTORICO_DE_ENVIO } from "@/lib/followup/historico-de-envio";
import { motivoDaFalhaDaMensagem } from "@/lib/inbox/motivo-da-falha";

type Passo = { id: string; conversa: string; no: string; chave: string };
type Mensagem = Pick<
  Database["public"]["Tables"]["messages"]["Row"],
  "id" | "conversation_id" | "status" | "read_at" | "delivered_at" | "error_code"
>;
const limite = 16;
const uuid = z.uuid();
const etapasComMensagem = new Set([
  "followup_message_queued",
  "followup_message_sent",
  "followup_message_failed",
]);

function recibo(m: Mensagem) {
  if (m.status === "failed")
    return {
      estado: m.delivered_at || m.read_at ? "falha_com_recibos_divergentes" : "falha_registrada",
      motivo: motivoDaFalhaDaMensagem(
        { error_code: m.error_code, error_message: null },
        (texto) => texto,
      ),
    };
  if (m.status === "read" || m.read_at) return { estado: "leitura_confirmada", em: m.read_at };
  if (m.status === "delivered" || m.delivered_at)
    return { estado: "entrega_confirmada", em: m.delivered_at };
  if (m.status === "sent") return { estado: "enviada_sem_confirmacao_de_entrega" };
  return { estado: "sem_confirmacao_de_envio" };
}

async function conferirLote(
  db: SupabaseClient<Database>,
  org: string,
  contato: string,
  passos: Passo[],
) {
  const trilha = await db
    .from("followup_enrollments")
    .select(
      "id,eventos:followup_delivery_events(node_id,event_type,created_at,chave:payload->>source_step_key,mensagem:payload->>message_id,seq:payload->>seq)",
    )
    .eq("organization_id", org)
    .eq("contact_id", contato)
    .in(
      "id",
      passos.map((p) => p.id),
    )
    .eq("eventos.organization_id", org)
    .in(
      "eventos.payload->>source_step_key",
      passos.map((p) => p.chave),
    )
    .order("created_at", { referencedTable: "eventos", ascending: false })
    .order("id", { referencedTable: "eventos", ascending: false })
    .limit(limite + 1, { referencedTable: "eventos" });
  const tentativas = passos.map((p) => {
    const linha = trilha.data?.find((l) => l.id === p.id);
    const todos = linha?.eventos ?? [];
    const eventos = todos.slice(0, limite).filter((e) => e.chave === p.chave && e.node_id === p.no);
    const sequencias = new Map<string, number | null>();
    for (const evento of eventos) {
      if (!etapasComMensagem.has(evento.event_type)) continue;
      const id = uuid.safeParse(evento.mensagem);
      if (!id.success) continue;
      const seq =
        typeof evento.seq === "string" && /^\d{1,9}$/.test(evento.seq) ? Number(evento.seq) : null;
      if (!sequencias.has(id.data) || sequencias.get(id.data) === null)
        sequencias.set(id.data, seq);
    }
    const ids = [...sequencias.keys()].sort(
      (a, b) => (sequencias.get(a) ?? Infinity) - (sequencias.get(b) ?? Infinity),
    );
    return { p, linha, eventos, ids, sequencias, parcial: todos.length > limite };
  });
  const ids = [...new Set(tentativas.flatMap((t) => t.ids))];
  const mensagens = ids.length
    ? await db
        .from("messages")
        .select("id,conversation_id,status,delivered_at,read_at,error_code")
        .eq("organization_id", org)
        .eq("contact_id", contato)
        .eq("direction", "outbound")
        .in("conversation_id", [...new Set(passos.map((p) => p.conversa))])
        .in("id", ids)
    : null;
  return tentativas.map(({ p, linha, eventos, ids, sequencias, parcial }) => {
    const ultimo = eventos[0];
    if (trilha.error || !linha)
      return [p.id, { estado: "historico_de_envio_indisponivel" }] as const;
    return [
      p.id,
      {
        estado: ultimo ? "historico_do_passo_de_envio" : "sem_evento_de_envio_visivel_neste_passo",
        leitura_parcial: parcial,
        ultima_etapa:
          ultimo && Object.hasOwn(TITULOS_DO_HISTORICO_DE_ENVIO, ultimo.event_type)
            ? TITULOS_DO_HISTORICO_DE_ENVIO[ultimo.event_type]
            : null,
        etapa_em: ultimo?.created_at ?? null,
        envio_parcial_registrado: eventos.some((e) => e.event_type === "followup_send_partial"),
        mensagens: ids.map((id) => {
          const m = mensagens?.data?.find((m) => m.id === id && m.conversation_id === p.conversa);
          const resultado = m
            ? recibo(m)
            : {
                estado: mensagens?.error
                  ? "consulta_do_recibo_indisponivel"
                  : "mensagem_nao_confirmada_na_conversa",
              };
          return { sequencia_no_envio: sequencias.get(id) ?? null, ...resultado };
        }),
      },
    ] as const;
  });
}

export async function conferirRecibosDosPassos(
  db: SupabaseClient<Database>,
  org: string,
  contato: string,
  passos: Passo[],
) {
  const resultados = new Map<string, unknown>();
  for (let i = 0; i < passos.length; i += 4) {
    for (const [id, resultado] of await conferirLote(db, org, contato, passos.slice(i, i + 4)))
      resultados.set(id, resultado);
  }
  return resultados;
}
