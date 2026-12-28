import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MOTIVO_DO_PULO } from "@/lib/agenda/escolha-no-envio";
import type { Database } from "@/lib/database.types";
import { resumirAcao } from "./resumo-da-acao";

type Db = SupabaseClient<Database>;
export type AcessoAoRecibo = (recurso: "agenda" | "conversations") => Promise<boolean>;
const tipoDeEnvio = z.enum(["send_whatsapp_message", "send_ai_message"]);
const puloPelaAgenda = z.object({
  type: tipoDeEnvio,
  status: z.literal("skipped"),
  detail: z.object({
    reason: z.literal(MOTIVO_DO_PULO),
    appointment_id: z.uuid().nullable().catch(null),
  }),
});
const saida = z.object({
  type: tipoDeEnvio,
  status: z.enum(["success", "failed", "postponed"]),
  detail: z.object({ message_id: z.uuid(), conversation_id: z.uuid() }).nullable().catch(null),
});
type Falta = {
  estado: "sem_vinculo" | "acesso_restrito" | "consulta_indisponivel" | "sem_registro_visivel";
};
const semVinculo = { estado: "sem_vinculo" } as const;

// Uma leitura por recurso, somente quando há um identificador registrado pela ação.
// Erro numa das fontes preserva tanto o recibo histórico como a outra fonte.
async function lerVinculados<T>(
  ids: string[],
  permitido: () => Promise<boolean>,
  consultar: (ids: string[]) => Promise<Map<string, T>>,
): Promise<(id: string) => T | Falta> {
  if (!ids.length) return () => semVinculo;
  try {
    if (!(await permitido())) return () => ({ estado: "acesso_restrito" });
    const linhas = await consultar([...new Set(ids)]);
    return (id) => linhas.get(id) ?? { estado: "sem_registro_visivel" };
  } catch {
    return () => ({ estado: "consulta_indisponivel" });
  }
}

export async function resumidorDosRecibos(
  db: Db,
  org: string,
  contato: string | null,
  execucoes: ReadonlyArray<{ actions_result: unknown }>,
  acesso: AcessoAoRecibo,
) {
  const compromissos = new Map<unknown, string | null>();
  const mensagens = new Map<unknown, z.infer<typeof saida>["detail"]>();
  for (const execucao of execucoes) {
    if (!Array.isArray(execucao.actions_result)) continue;
    for (const acao of execucao.actions_result.slice(0, 12)) {
      const pulo = puloPelaAgenda.safeParse(acao);
      if (pulo.success) compromissos.set(acao, pulo.data.detail.appointment_id);
      const envio = saida.safeParse(acao);
      if (envio.success) mensagens.set(acao, envio.data.detail);
    }
  }
  const [agenda, entrega] = await Promise.all([
    lerVinculados(
      contato ? [...compromissos.values()].filter((id): id is string => id !== null) : [],
      () => acesso("agenda"),
      async (ids) => {
        const { data } = await db
          .from("calendar_appointments")
          .select("id,status,starts_at")
          .eq("organization_id", org)
          .eq("contact_id", contato!)
          .in("id", ids)
          .throwOnError();
        return new Map(
          data.map((a) => [
            a.id,
            {
              estado: "localizado",
              situacao_atual: a.status,
              inicio_atual: a.starts_at,
            },
          ]),
        );
      },
    ),
    lerVinculados(
      contato ? [...mensagens.values()].flatMap((v) => (v ? [v.message_id] : [])) : [],
      () => acesso("conversations"),
      async (ids) => {
        const { data } = await db
          .from("messages")
          .select(
            "id,conversation_id,status,delivered_at,read_at,conversa:conversation_id!inner(channel,contact_id,organization_id,contato:contact_id!inner(is_personal,organization_id))",
          )
          .eq("organization_id", org)
          .eq("direction", "outbound")
          .in("sent_via", ["automation", "ai"])
          .eq("contact_id", contato!)
          .eq("conversa.organization_id", org)
          .eq("conversa.contact_id", contato!)
          .eq("conversa.contato.organization_id", org)
          .eq("conversa.contato.is_personal", false)
          .in("id", ids)
          .throwOnError();
        return new Map(
          data.map((m) => [
            m.id,
            {
              conversa: m.conversation_id,
              estado: "localizada",
              canal: m.conversa.channel,
              situacao_atual: m.status,
              entrega_registrada_em: m.delivered_at,
              leitura_registrada_em: m.read_at,
            },
          ]),
        );
      },
    ),
  ]);
  return (acao: unknown, indice: number) => {
    const resumo = resumirAcao(acao, indice);
    const compromisso = compromissos.get(acao);
    if (compromisso !== undefined)
      return { ...resumo, compromisso_do_recibo: compromisso ? agenda(compromisso) : semVinculo };
    const alvo = mensagens.get(acao);
    if (alvo === undefined) return resumo;
    if (alvo === null) return { ...resumo, mensagem_do_recibo: semVinculo };
    const registro = entrega(alvo.message_id);
    if (!("conversa" in registro)) return { ...resumo, mensagem_do_recibo: registro };
    const { conversa, ...leitura } = registro;
    return {
      ...resumo,
      mensagem_do_recibo:
        conversa === alvo.conversation_id ? leitura : { estado: "sem_registro_visivel" },
    };
  };
}
