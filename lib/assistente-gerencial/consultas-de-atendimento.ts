import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { tool } from "@/lib/agent-engine/edge/llm/run-model-call";
import { requireRole } from "@/lib/auth/require-role";
import { conversasVisiveisDosCasos, listarChamados, lerChamado } from "@/lib/escalacao/chamados";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { telefoniaEmUso } from "@/lib/telefonia/em-uso";
import { mapStatusParaApi } from "@/lib/telefonia/status-da-chamada";

export function consultasDeAtendimento(
  db: SupabaseClient,
  orgId: string,
  userId: string,
  requestId: string,
  casoSelecionado?: string,
) {
  const links = new Map<string, { href: string; rotulo: string }>();
  const fontes = new Set<string>();
  async function autorizado(resource: string, role: "agent" | "manager") {
    const acesso = await requireRole(role, { requestId, resource });
    return acesso.ok && acesso.org.orgId === orgId && acesso.user.id === userId;
  }
  const ferramentas = {
    consultar_casos: tool({
      description:
        "Consulta a fila de casos abertos ou fechados. Para explicar a última providência do caso aberto na tela, use selecionado=true. Para outro caso, escolha pelo título e consulte de novo com o id. Peça esclarecimento para homônimos.",
      inputSchema: z.strictObject({
        estado: z.enum(["abertos", "fechados"]),
        caso_id: z.uuid().optional(),
        selecionado: z.boolean().optional(),
      }),
      execute: async ({ estado, caso_id: indicado, selecionado }) => {
        const caso_id = selecionado ? casoSelecionado : indicado;
        if (selecionado && !caso_id) return { estado: "selecione_o_caso" };
        if (!(await autorizado("agent_cases", "agent"))) return { estado: "acesso_restrito" };
        try {
          const ids = await conversasVisiveisDosCasos(
            db,
            orgId,
            caso_id ? { caseId: caso_id } : { estado },
          );
          const visiveis = await buscaEmLotes<{ id: string }>(ids, (lote) =>
            db
              .from("conversations")
              .select("id,contacts:contact_id!inner(is_personal)")
              .eq("organization_id", orgId)
              .eq("contacts.is_personal", false)
              .in("id", lote),
          );
          if (visiveis.error) return { estado: "indisponivel" };
          const visiveisPara = visiveis.data.map((c) => c.id);
          if (caso_id) {
            const caso = await lerChamado(db, orgId, caso_id, { visiveisPara });
            if (!caso) return { estado: "nao_encontrado" };
            const ultimo = caso.events.at(-1);
            links.set(caso.id, { rotulo: caso.title, href: `/app/ai/cases?caso=${caso.id}` });
            fontes.add("casos");
            return {
              estado: "verificado",
              titulo: caso.title,
              situacao: caso.status,
              aberto_em: caso.opened_at,
              encerrado_em: caso.closed_at,
              ultima_providencia: ultimo
                ? {
                    evento: ultimo.kind,
                    acao: ultimo.human_action,
                    em: ultimo.created_at,
                    ator: ultimo.actor_kind,
                  }
                : null,
            };
          }
          const { chamados } = await listarChamados(db, orgId, {
            estado,
            limite: 12,
            visiveisPara,
          });
          for (const caso of chamados)
            links.set(caso.id, { rotulo: caso.title, href: `/app/ai/cases?caso=${caso.id}` });
          fontes.add("casos");
          return {
            estado: "verificado",
            limite: 12,
            fila: estado,
            casos: chamados.map((c) => ({
              id: c.id,
              titulo: c.title,
              situacao: c.status,
              aberto_em: c.opened_at,
            })),
          };
        } catch {
          return { estado: "indisponivel" };
        }
      },
    }),
    consultar_ultima_ligacao: tool({
      description:
        "Confere o último registro de telefonia SIP vinculado ao contato operacional indicado pelo nome exato. A duração e o status vêm do registro da chamada.",
      inputSchema: z.strictObject({ nome: z.string().trim().min(1).max(160) }),
      execute: async ({ nome }) => {
        if (!(await autorizado("voice_calls", "manager"))) return { estado: "acesso_restrito" };
        try {
          if (!(await telefoniaEmUso(db, orgId))) return { estado: "telefonia_indisponivel" };
          const candidatos = await Promise.all(
            (["name", "display_name"] as const).map((coluna) =>
              db
                .from("contacts")
                .select("id")
                .eq("organization_id", orgId)
                .eq("is_personal", false)
                .eq(coluna, nome)
                .limit(2),
            ),
          );
          if (candidatos.some((r) => r.error)) return { estado: "indisponivel" };
          const ids = [
            ...new Set(candidatos.flatMap((r) => (r.data ?? []).map((c) => c.id as string))),
          ];
          if (!ids.length) return { estado: "contato_nao_encontrado" };
          if (ids.length > 1) return { estado: "nome_ambiguo" };
          const { data, error } = await db
            .from("voice_calls")
            .select(
              "direction,status,end_reason,started_at,ended_at,duration_ms,contacts:contact_id!inner(is_personal)",
            )
            .eq("organization_id", orgId)
            .eq("provider", "sip")
            .eq("contact_id", ids[0]!)
            .eq("contacts.is_personal", false)
            .order("started_at", { ascending: false })
            .order("id", { ascending: false })
            .limit(1)
            .maybeSingle();
          if (error) return { estado: "indisponivel" };
          fontes.add("telefonia");
          links.set("chamadas", { rotulo: "Chamadas", href: "/app/calls" });
          if (!data) return { estado: "sem_chamada_vinculada" };
          return {
            estado: "verificado",
            situacao: mapStatusParaApi(data.status, data.end_reason),
            direcao: data.direction,
            inicio: data.started_at,
            fim: data.ended_at,
            duracao_segundos: data.duration_ms == null ? null : Math.round(data.duration_ms / 1000),
          };
        } catch {
          return { estado: "indisponivel" };
        }
      },
    }),
  };
  return { ferramentas, links, fontes };
}
