import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import type { Referencia } from "../investigar";
import { resumidorDosRecibos, type AcessoAoRecibo } from "./recibos-da-automacao";

type Db = SupabaseClient<Database>;
type Permissoes = { agente: boolean; contatos: boolean; negocios: boolean };
const limite = 8;
const tipos = [
  "contact.tag_added",
  "contact.phone_added",
  "lead.tag_added",
  "lead.created",
  "lead.stage_changed",
  "lead.won",
  "lead.lost",
];
const colunas =
  "id,entity_kind,entity_id,event_type,created_at,origem:payload->service_origin->>event_id,adicionadas:payload->added_tags" as const;
type Evento = {
  id: string;
  entity_kind: string;
  entity_id: string | null;
  event_type: string;
  created_at: string;
  origem: unknown;
  adicionadas: unknown;
};
type Elo = { evento: Evento; origem: string };
type Escopo = {
  db: Db;
  org: string;
  contato: string;
  permissoes: Permissoes;
  acessoAoRecibo: AcessoAoRecibo;
};

async function visiveis(c: Escopo, eventos: Evento[]) {
  const ids = eventos.flatMap((e) =>
    e.entity_kind === "crm_lead" && e.entity_id ? [e.entity_id] : [],
  );
  const negocios =
    c.permissoes.negocios && ids.length
      ? await c.db
          .from("crm_leads")
          .select("id")
          .eq("organization_id", c.org)
          .eq("contact_id", c.contato)
          .in("id", ids)
          .throwOnError()
      : null;
  const permitidos = new Set(negocios?.data.map((l) => l.id));
  return eventos.filter((e) =>
    (e.event_type === "contact.tag_added" || e.event_type === "contact.phone_added")
      ? c.permissoes.contatos && e.entity_kind === "contact" && e.entity_id === c.contato
      : e.entity_kind === "crm_lead" && e.entity_id && permitidos.has(e.entity_id),
  );
}

export async function investigarEncadeamento(
  c: Escopo,
  conversa: string,
  mensagem: string,
  entradas: string[],
  referencia: (r: Referencia) => void,
) {
  if (!c.permissoes.contatos && !c.permissoes.negocios) return { estado: "acesso_restrito" };
  let parcial = false;
  const lacunas: string[] = [];
  if (!c.permissoes.negocios) lacunas.push("negocios_com_acesso_restrito");
  if (!c.permissoes.contatos) lacunas.push("etiquetas_de_contato_com_acesso_restrito");
  function pagina<T>(linhas: T[]) {
    if (linhas.length > limite) parcial = true;
    return linhas.slice(0, limite);
  }
  const eventos = () => c.db.from("event_log").select(colunas).eq("organization_id", c.org);
  async function doAgente(): Promise<Elo[]> {
    if (!c.permissoes.agente) {
      lacunas.push("turno_com_acesso_restrito");
      return [];
    }
    const jobs = await c.db
      .from("job_queue")
      .select("id")
      .eq("organization_id", c.org)
      .eq("kind", "inbound_turn")
      .eq("contact_id", c.contato)
      .eq("payload->>conversation_id", conversa)
      .eq("payload->>inbound_message_id", mensagem)
      .order("id")
      .limit(limite + 1)
      .throwOnError();
    const ids = pagina(jobs.data).map((j) => j.id);
    if (!ids.length) return [];
    // O runtime MCP usa o id do job como requestId. actor_id identifica o agente e pode se repetir em muitos turnos.
    const tags = await eventos()
      .in("event_type", ["contact.tag_added", "lead.tag_added"])
      .eq("metadata->>via", "mcp")
      .eq("metadata->>actor_type", "ai_agent")
      .in("metadata->>request_id", ids)
      .order("created_at")
      .order("id")
      .limit(limite + 1)
      .throwOnError();
    return (await visiveis(c, pagina(tags.data))).map((evento) => ({
      evento,
      origem: "ferramenta_do_agente_nesta_entrada",
    }));
  }
  async function derivados(pais: Map<string, string>): Promise<Elo[]> {
    if (!pais.size) return [];
    const r = await eventos()
      .in("event_type", tipos)
      .eq("payload->service_origin->>kind", "event")
      .eq("payload->service_origin->>organization_id", c.org)
      .eq("payload->service_origin->>contact_id", c.contato)
      .in("payload->service_origin->>event_id", [...pais.keys()])
      .order("created_at")
      .order("id")
      .limit(limite + 1)
      .throwOnError();
    return (await visiveis(c, pagina(r.data))).flatMap((evento) => {
      const origem = typeof evento.origem === "string" && pais.get(evento.origem);
      return origem ? [{ evento, origem }] : [];
    });
  }
  async function ler(consulta: Promise<Elo[]>, falha: string) {
    try {
      return await consulta;
    } catch {
      lacunas.push(falha);
      return [];
    }
  }
  const [agente, diretos] = await Promise.all([
    ler(doAgente(), "leitura_do_turno_indisponivel"),
    ler(
      derivados(new Map(entradas.map((id) => [id, "evento_da_mensagem"]))),
      "leitura_dos_derivados_indisponivel",
    ),
  ]);
  const primeiros = [...new Map([...agente, ...diretos].map((l) => [l.evento.id, l])).values()];
  const seguintes = await ler(
    derivados(new Map(primeiros.map((l, i) => [l.evento.id, "evento_" + (i + 1)]))),
    "leitura_dos_derivados_indisponivel",
  );
  // A ordem publicada deve coincidir com a numeração dos pais acima.
  const conhecidos = new Set(primeiros.map((l) => l.evento.id));
  const ordenados = [...primeiros, ...seguintes.filter((l) => !conhecidos.has(l.evento.id))];
  if (!ordenados.length) return { estado: "sem_evento_encadeado_comprovado", parcial, lacunas };
  const runs = await c.db
    .from("automation_rule_runs")
    .select(
      "event_id,status,created_at,actions_result,regra:automation_rules!inner(id,name,organization_id)",
    )
    .eq("organization_id", c.org)
    .eq("regra.organization_id", c.org)
    .eq("contact_id", c.contato)
    .in(
      "event_id",
      ordenados.map((l) => l.evento.id),
    )
    .order("created_at")
    .order("id")
    .limit(limite + 1);
  if (runs.error) lacunas.push("leitura_das_regras_derivadas_indisponivel");
  const vistos = pagina(runs.data ?? []);
  const resumir = await resumidorDosRecibos(c.db, c.org, c.contato, vistos, c.acessoAoRecibo);
  return {
    estado: "eventos_encadeados_comprovados",
    parcial,
    lacunas,
    eventos: ordenados.map(({ evento, origem }, i) => {
      const regras = vistos
        .filter((r) => r.event_id === evento.id)
        .map((r) => {
          const nome = r.regra.name.slice(0, 200);
          referencia({
            nome,
            href: "/app/webhooks/automacoes/" + r.regra.id,
            ...(r.status === "failed" ? { estado: "Execução sem sucesso" } : {}),
            em: r.created_at,
          });
          const acoes = Array.isArray(r.actions_result) ? r.actions_result : [];
          return {
            nome,
            estado: ["success", "partial", "failed", "adiado"].includes(r.status)
              ? r.status
              : "desconhecido",
            em: r.created_at,
            acoes: acoes.slice(0, 12).map(resumir),
            acoes_parciais: acoes.length > 12,
          };
        });
      const etiquetas =
        evento.event_type.endsWith(".tag_added") && Array.isArray(evento.adicionadas)
          ? evento.adicionadas
              .filter((t): t is string => typeof t === "string")
              .slice(0, 10)
              .map((t) => t.slice(0, 80))
          : [];
      return {
        passo: "evento_" + (i + 1),
        origem,
        tipo: evento.event_type,
        etiquetas_adicionadas: etiquetas,
        em: evento.created_at,
        regras,
      };
    }),
  };
}
