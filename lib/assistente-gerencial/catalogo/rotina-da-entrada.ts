import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/lib/database.types";
import { acompanharInicios, iniciosDeFluxo } from "./acompanhamento-da-execucao";
import { resumidorDosRecibos, type AcessoAoRecibo } from "./recibos-da-automacao";
import type { Referencia } from "../investigar";

const estadoDaRegra = z.enum(["success", "partial", "failed", "adiado"]);
const limite = 8;

export async function seguirRotinaDaEntrada(
  db: SupabaseClient<Database>,
  org: string,
  conversa: string,
  contato: string,
  mensagem: string,
  podeLerInscricoes: boolean,
  referencia: (fonte: Referencia) => void,
  acessoAoRecibo: AcessoAoRecibo,
  encadear?: (eventos: string[]) => Promise<unknown>,
) {
  const eventos = await db
    .from("event_log")
    .select("id")
    .eq("organization_id", org)
    .eq("entity_kind", "message")
    .eq("entity_id", mensagem)
    .in("event_type", ["message.received", "message.group_received"])
    .eq("payload->>conversation_id", conversa)
    .eq("payload->>contact_id", contato)
    .order("created_at", { ascending: false })
    .order("id")
    .limit(limite + 1);
  const encadeamento = encadear
    ? {
        encadeamento: await encadear((eventos.data ?? []).slice(0, limite).map((e) => e.id)).catch(
          () => ({ estado: "consulta_indisponivel" }),
        ),
      }
    : {};
  if (eventos.error) return { ...encadeamento, estado: "leitura_do_evento_indisponivel" };
  if (!eventos.data.length)
    return { ...encadeamento, estado: "sem_evento_visivel_para_esta_entrada" };

  const runs = await db
    .from("automation_rule_runs")
    .select(
      "status,created_at,actions_result,regra:automation_rules!inner(id,name,organization_id)",
    )
    .eq("organization_id", org)
    .eq("regra.organization_id", org)
    .eq("contact_id", contato)
    .in(
      "event_id",
      eventos.data.slice(0, limite).map((e) => e.id),
    )
    .order("created_at", { ascending: false })
    .order("id")
    .limit(limite + 1);
  if (runs.error) return { ...encadeamento, estado: "leitura_das_execucoes_indisponivel" };
  const parcial = eventos.data.length > limite || runs.data.length > limite;
  if (!runs.data.length) return { ...encadeamento, estado: "evento_sem_execucao_visivel", parcial };

  const execucoes = runs.data.slice(0, limite);
  const resumir = await resumidorDosRecibos(db, org, contato, execucoes, acessoAoRecibo);
  const regras = execucoes.map((r) => {
    const resultados = Array.isArray(r.actions_result) ? r.actions_result : [];
    const primeiros = resultados.slice(0, 12);
    const inicios = iniciosDeFluxo(primeiros);
    const nome = r.regra.name.slice(0, 200);
    referencia({
      nome,
      href: "/app/webhooks/automacoes/" + r.regra.id,
      ...(r.status === "failed" ? { estado: "Execução sem sucesso" } : {}),
      em: r.created_at,
    });
    return {
      nome,
      executada_em: r.created_at,
      estado: estadoDaRegra.safeParse(r.status).data ?? "desconhecido",
      resultados_parciais: resultados.length > primeiros.length,
      outras_acoes: primeiros.map(resumir).filter((a) => a.tipo !== "start_message_flow"),
      inicios,
    };
  });
  const acompanhamentos = await acompanharInicios(
    db,
    org,
    contato,
    conversa,
    regras.map((r) => r.inicios),
    podeLerInscricoes,
    referencia,
    async () => true, // O chamador já verificou o acesso à conversa selecionada na Inbox.
  );
  return {
    ...encadeamento,
    estado: "execucoes_vinculadas_a_entrada",
    parcial,
    regras: regras.map(({ inicios: _inicios, ...r }, i) => ({
      ...r,
      inicios_de_fluxo: acompanhamentos[i],
    })),
  };
}
