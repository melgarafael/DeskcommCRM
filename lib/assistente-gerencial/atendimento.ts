import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { motivoDaFalhaDaMensagem } from "@/lib/inbox/motivo-da-falha";

/** Segue os vínculos da última entrada. Duas linhas próximas no tempo podem pertencer a turnos diferentes. */
export async function rastrearAtendimento(
  db: SupabaseClient<Database>,
  orgId: string,
  conversaId: string,
  podeLerExecucoes: boolean,
  consultarRotina?: (mensagem: string, contato: string) => Promise<unknown>,
) {
  try {
    const cabecalho = await db
      .from("conversations")
      .select("channel,contact_id,contacts:contact_id!inner(is_personal,organization_id)")
      .eq("id", conversaId)
      .eq("organization_id", orgId)
      .eq("contacts.is_personal", false)
      .eq("contacts.organization_id", orgId)
      .maybeSingle();
    if (cabecalho.error) return { estado: "consulta_indisponivel" };
    const conversa = cabecalho.data;
    // A Inbox permite ao dono abrir sua conversa pessoal. As ferramentas de IA
    // só recebem dados da operação, mesmo quando quem pergunta é esse dono.
    if (conversa?.contacts?.is_personal !== false) return { estado: "conversa_indisponivel" };
    const escopo = () =>
      db
        .from("messages")
        .select("id, sent_at, status, delivered_at, read_at, error_code")
        .eq("organization_id", orgId)
        .eq("conversation_id", conversaId);
    const entrada = await escopo()
      .eq("direction", "inbound")
      .order("sent_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    const base = { canal: conversa.channel };
    if (entrada.error) return { ...base, estado: "leitura_da_entrada_indisponivel" };
    if (!entrada.data) return { ...base, estado: "sem_entrada_registrada" };
    const rotina =
      consultarRotina && conversa.contact_id
        ? await consultarRotina(entrada.data.id, conversa.contact_id).catch(() => ({
            estado: "consulta_indisponivel",
          }))
        : undefined;
    const recebido = { ...base, entrada_em: entrada.data.sent_at, ...(rotina ? { rotina } : {}) };
    if (!podeLerExecucoes) return { ...recebido, estado: "execucao_com_acesso_restrito" };
    const run = await db
      .from("ai_agent_runs")
      .select("status, created_at, completed_at, outbound_message_id, agent_version_id")
      .eq("organization_id", orgId)
      .eq("conversation_id", conversaId)
      .eq("inbound_message_id", entrada.data.id)
      .eq("is_dry_run", false)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (run.error) return { ...recebido, estado: "leitura_da_execucao_indisponivel" };
    if (!run.data) return { ...recebido, estado: "sem_execucao_vinculada_a_entrada" };
    const processado = {
      ...recebido,
      execucao: run.data.status,
      versao_usada_na_execucao: run.data.agent_version_id,
      inicio: run.data.created_at,
      fim: run.data.completed_at,
    };
    if (!run.data.outbound_message_id)
      return { ...processado, estado: "sem_saida_vinculada_a_execucao" };
    const saida = await escopo()
      .eq("id", run.data.outbound_message_id)
      .eq("direction", "outbound")
      .maybeSingle();
    if (saida.error || !saida.data) return { ...processado, estado: "saida_nao_confirmada" };
    return {
      ...processado,
      estado: "saida_localizada",
      saida: saida.data.status,
      orientacao_da_falha:
        saida.data.status === "failed"
          ? motivoDaFalhaDaMensagem(
              { error_code: saida.data.error_code, error_message: null },
              (frase) => frase,
            )
          : null,
      saida_em: saida.data.sent_at,
      entrega_registrada_em: saida.data.delivered_at,
      leitura_registrada_em: saida.data.read_at,
    };
  } catch {
    return { estado: "consulta_indisponivel" };
  }
}
