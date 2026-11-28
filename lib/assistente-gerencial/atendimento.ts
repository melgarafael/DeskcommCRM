import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { comandoDaConversa } from "@/lib/inbox/comando-da-conversa";
import { motivoDaFalhaDaMensagem } from "@/lib/inbox/motivo-da-falha";

/** Segue os vínculos da última entrada. Duas linhas próximas no tempo podem pertencer a turnos diferentes. */
export async function rastrearAtendimento(
  db: SupabaseClient<Database>,
  orgId: string,
  conversaId: string,
  podeLerExecucoes: boolean,
) {
  try {
    const cabecalho = await db
      .from("conversations")
      .select(
        "channel,status,sector_id,assigned_to_user_id,last_handoff_at,last_handoff_reason,last_outbound_at,bot_silenced_until,is_group,contacts:contact_id!inner(is_personal,force_human,is_blocked,ai_opt_out)",
      )
      .eq("id", conversaId)
      .eq("organization_id", orgId)
      .eq("contacts.is_personal", false)
      .maybeSingle();
    if (cabecalho.error) return { estado: "consulta_indisponivel" };
    const conversa = cabecalho.data;
    // A Inbox permite ao dono abrir sua conversa pessoal. As ferramentas de IA
    // só recebem dados da operação, mesmo quando quem pergunta é esse dono.
    if (conversa?.contacts?.is_personal !== false) return { estado: "conversa_indisponivel" };
    const modo = await db
      .from("conversations")
      .select("comando_da_conversa,automatico_da_conversa")
      .eq("id", conversaId)
      .eq("organization_id", orgId)
      .maybeSingle();
    const comando = comandoDaConversa({
      ...conversa,
      force_human: conversa.contacts.force_human,
      is_blocked: conversa.contacts.is_blocked,
      automaticoDaConversa: modo.data?.automatico_da_conversa ?? undefined,
    });
    const podeRevisarDevolucao = comando.travaVigente && conversa.contacts.ai_opt_out === false;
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
    const base = {
      canal: conversa.channel,
      situacao: conversa.status,
      tem_fila: Boolean(conversa.sector_id),
      tem_responsavel: Boolean(conversa.assigned_to_user_id),
      motivo_da_pausa: comando.motivo,
      pausa_ate: comando.silencioAte,
      atendimento_exclusivamente_humano: conversa.contacts.ai_opt_out,
      devolucao_disponivel: podeRevisarDevolucao,
      alcance_da_devolucao: podeRevisarDevolucao
        ? conversa.contacts.force_human
          ? "todas_as_conversas_do_contato"
          : "somente_esta_conversa"
        : null,
      comando: modo.data?.comando_da_conversa ?? null,
      automatico_disponivel: modo.data?.automatico_da_conversa ?? null,
      ultima_passagem: conversa.last_handoff_at,
      ultima_saida_da_conversa: conversa.last_outbound_at,
    };
    if (entrada.error) return { ...base, estado: "leitura_da_entrada_indisponivel" };
    if (!entrada.data) return { ...base, estado: "sem_entrada_registrada" };
    const recebido = { ...base, entrada_em: entrada.data.sent_at };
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
