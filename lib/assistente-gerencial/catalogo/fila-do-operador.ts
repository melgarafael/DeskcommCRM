import "server-only";
import { NextRequest } from "next/server";
import { z } from "zod";
import { GET as equipe } from "@/app/api/v1/team/assignable/route";
import { seSetoresDesligado } from "@/lib/atendimento/setores-modulo";
import { requireRole } from "@/lib/auth/require-role";
import { STATUS_ENCERRADOS } from "@/lib/inbox/comando-da-conversa";
import { montarColunas, clienteFalouPorUltimo } from "@/lib/inbox/painel-de-atendimento";
import { carregaRadarDeRisco } from "@/lib/leads/radar-de-risco";
import { acesso, Impedimento, type ContextoPlano } from "./preparar-plano";

export const consultaDaFila = z.strictObject({
  fonte: z.enum(["inbox", "casos", "radar", "equipe"]),
  conversa: z.uuid().nullable(),
});
const colunas =
  "id,contact_id,status,assignee_kind,service_revision,channel,channel_session_id,sector_id,assigned_to_user_id,assigned_to_user_name,updated_at,created_at,last_message_at,last_inbound_at,last_outbound_at,last_handoff_reason,awaiting_since,bot_silenced_until,is_group,comando_da_conversa,contacts:contacts!contact_id!inner(name,display_name,is_personal,is_anonymized,force_human,is_blocked)";
function conversas(c: ContextoPlano) {
  return c.db
    .from("conversations")
    .select(colunas)
    .eq("organization_id", c.org)
    .eq("contacts.organization_id", c.org)
    .eq("contacts.is_personal", false)
    .eq("contacts.is_anonymized", false);
}
export async function conversaVisivel(c: ContextoPlano, id: string) {
  await acesso(c, "conversations");
  const { data } = await conversas(c).eq("id", id).maybeSingle().throwOnError();
  if (!data || data.contacts?.is_personal !== false)
    throw new Impedimento("Conversa indisponível para esta operação.");
  return data;
}
export async function membrosDaEquipe(c: ContextoPlano) {
  await acesso(c, "team");
  const res = await equipe(new NextRequest("http://localhost/api/v1/team/assignable"));
  if (!res.ok) throw new Impedimento("Não foi possível consultar os atendentes.");
  return z
    .array(z.object({ user_id: z.uuid(), full_name: z.string().nullable() }))
    .parse((await res.json()).data);
}
async function setorDaFila(c: ContextoPlano, id: string | null) {
  if (!id || (await seSetoresDesligado(c.requestId, c.org))) return null;
  await acesso(c, "conversations");
  const setor = await c.db
    .from("attendant_sectors")
    .select("name")
    .eq("organization_id", c.org)
    .eq("id", id)
    .maybeSingle()
    .throwOnError();
  if (!setor.data) return null;
  const membros = await c.db
    .from("attendant_sector_members")
    .select("user_id")
    .eq("organization_id", c.org)
    .eq("sector_id", id)
    .throwOnError();
  return { nome: setor.data.name, membros: new Set(membros.data.map((m) => m.user_id)) };
}
export async function setoresAtivos(c: ContextoPlano) {
  await acesso(c, "conversations");
  if (await seSetoresDesligado(c.requestId, c.org)) return [];
  const { data } = await c.db
    .from("attendant_sectors")
    .select("id,name")
    .eq("organization_id", c.org)
    .order("name")
    .throwOnError();
  return data;
}
export async function consultarFila(c: ContextoPlano, q: z.infer<typeof consultaDaFila>) {
  await acesso(c, "conversations");
  const alvo = q.conversa ? await conversaVisivel(c, q.conversa) : null;
  if (q.fonte === "equipe") {
    const [equipe, setor, destinos] = await Promise.all([
      membrosDaEquipe(c),
      setorDaFila(c, alvo?.sector_id ?? null),
      setoresAtivos(c),
    ]);
    return {
      setor: setor?.nome ?? null,
      setores_disponiveis: destinos.map((s) => s.name),
      sem_nome_visivel: equipe.filter((m) => !m.full_name).length,
      atendentes: equipe
        .filter((m) => m.full_name)
        .map((m) => ({
          nome: m.full_name,
          no_setor: setor ? setor.membros.has(m.user_id) : null,
        })),
      criterio: "Destinos de transferência manual. A lista não mede disponibilidade ao vivo.",
    };
  }
  if (q.fonte === "casos") {
    await acesso(c, "agent_cases");
    let query = c.db
      .from("agent_cases")
      .select(
        "id,conversation_id,title,blocker,status,opened_at,conversa:conversations!conversation_id!inner(organization_id,contacts:contacts!contact_id!inner(name,display_name,is_personal,is_anonymized,organization_id))",
      )
      .eq("organization_id", c.org)
      .eq("conversa.organization_id", c.org)
      .eq("conversa.contacts.organization_id", c.org)
      .eq("conversa.contacts.is_personal", false)
      .eq("conversa.contacts.is_anonymized", false)
      .in("status", ["awaiting_human", "awaiting_lead"]);
    if (alvo) query = query.eq("conversation_id", alvo.id);
    const { data } = await query.order("opened_at").order("id").limit(21).throwOnError();
    return {
      parcial: data.length > 20,
      casos: data.slice(0, 20).map((row) => ({
        caso: row.id,
        conversa: row.conversation_id,
        pessoa: row.conversa.contacts.name || row.conversa.contacts.display_name,
        assunto: row.title,
        motivo_registrado: row.blocker,
        aguarda: row.status === "awaiting_human" ? "equipe" : "cliente",
        aberto_em: row.opened_at,
      })),
    };
  }
  if (q.fonte === "radar") {
    const auth = await requireRole("manager", {
      resource: "leads_at_risk",
      requestId: c.requestId,
    });
    if (!auth.ok || auth.org.orgId !== c.org || auth.user.id !== c.usuario)
      throw new Impedimento("Sem permissão para esta operação.");
    const radar = await carregaRadarDeRisco(c.db, {
      organizationId: c.org,
      humanRole: auth.org.role,
      contactId: alvo?.contact_id,
      limit: 40,
    });
    const candidatos = [...radar.items, ...radar.sem_proximo_passo].flatMap((r) =>
      r.conversation_id ? [r.conversation_id] : [],
    );
    const ids = alvo ? [alvo.id] : [...new Set(candidatos)];
    const permitidas = new Map<string, string>();
    for (let i = 0; i < ids.length; i += 80) {
      const { data } = await conversas(c)
        .in("id", ids.slice(i, i + 80))
        .throwOnError();
      for (const d of data) permitidas.set(d.id, d.contact_id);
    }
    const visivel = (r: { conversation_id: string | null; contact_id: string | null }) =>
      !!r.conversation_id && permitidas.get(r.conversation_id) === r.contact_id;
    return {
      escopo: "Amostra do Radar com conversa visível vinculada",
      negocios: radar.items
        .filter(visivel)
        .slice(0, 20)
        .map((r) => ({
          conversa: r.conversation_id,
          pessoa: r.contact_name,
          negocio: r.title,
          risco: r.risk,
          horas: r.hours_since_activity,
        })),
      sem_proximo_passo: radar.sem_proximo_passo
        .filter(visivel)
        .slice(0, 20)
        .map((r) => ({
          conversa: r.conversation_id,
          pessoa: r.contact_name,
          aberta_em: r.aberta_em,
        })),
    };
  }
  const ativas = () =>
    conversas(c).not("status", "in", "(" + [...STATUS_ENCERRADOS].join(",") + ")");
  const grupos = alvo
    ? [[alvo]]
    : await Promise.all([
        ativas()
          .order("last_inbound_at", { ascending: false, nullsFirst: false })
          .order("id")
          .limit(101)
          .throwOnError()
          .then((r) => r.data),
        ativas()
          .eq("comando_da_conversa", "aguardando")
          .order("awaiting_since", { nullsFirst: false })
          .order("id")
          .limit(101)
          .throwOnError()
          .then((r) => r.data),
      ]);
  const { aguardando } = montarColunas(grupos.flat(), "UTC");
  return {
    selecionada: alvo
      ? {
          conversa: alvo.id,
          pessoa: alvo.contacts.name || alvo.contacts.display_name,
          situacao: alvo.status,
          canal: alvo.channel,
        }
      : null,
    parcial: grupos.some((g) => g.length === 101) || aguardando.length > 20,
    aguardando: aguardando.slice(0, 20).map((row) => ({
      conversa: row.id,
      pessoa: row.contacts.name || row.contacts.display_name,
      canal: row.channel,
      responsavel: row.assigned_to_user_name,
      tem_responsavel: !!row.assigned_to_user_id,
      desde: row.esperandoDesde,
      motivo: clienteFalouPorUltimo(row)
        ? "Cliente falou por último"
        : "Aguardando atendimento humano",
      ultimo_repasse: row.last_handoff_reason,
    })),
  };
}
