import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { tool } from "@/lib/agent-engine/edge/llm/run-model-call";
import { requireRole } from "@/lib/auth/require-role";
import { carregaRadarDeRisco, RADAR_MIN_HOURS_PADRAO } from "@/lib/leads/radar-de-risco";
import { textoDoAssistente } from "./textos";

export interface VinculoDoRadar {
  rotulo: string;
  href: string;
  lead_id?: string;
  demanda_id?: string;
  contact_id?: string;
}

export function radarDaConversa(
  db: SupabaseClient,
  orgId: string,
  userId: string,
  requestId: string,
  idioma: string,
) {
  const alvos = new Map<string, VinculoDoRadar>();
  let relato: string | undefined;
  const consultar = tool({
    description:
      "Consulte o Radar para identificar oportunidades em risco e demandas abertas sem próximo passo. Se o operador indicar um nome, filtre por ele. Para preparar uma tarefa vinculada, use o id retornado nesta consulta. Com mais de um candidato, peça que escolha.",
    inputSchema: z.strictObject({
      grupo: z.enum(["sem_proximo_passo", "oportunidades"]),
      nome: z.string().trim().min(1).max(160).optional(),
    }),
    execute: async ({ grupo, nome }) => {
      alvos.clear();
      const acesso = await requireRole("agent", { requestId, resource: "leads_at_risk" });
      if (!acesso.ok || acesso.org.orgId !== orgId || acesso.user.id !== userId) {
        relato = textoDoAssistente("Sem permissão para consultar o Radar.", idioma);
        return { estado: "acesso_restrito" };
      }
      try {
        const radar = await carregaRadarDeRisco(db, {
          organizationId: orgId,
          humanRole: acesso.org.role,
          somenteOperacionais: true,
          limit: 50,
          minHours: RADAR_MIN_HOURS_PADRAO,
        });
        const demandas = grupo === "sem_proximo_passo";
        const total = demandas ? radar.total_sem_proximo_passo : radar.total;
        const registros = demandas
          ? radar.sem_proximo_passo.map((d) => ({
              id: d.id,
              titulo: d.contact_name ?? textoDoAssistente("Contato sem nome", idioma),
              evidencia: { demanda_aberta_sem_proximo_passo: true, aberta_em: d.aberta_em },
              vinculo: {
                demanda_id: d.id,
                contact_id: d.contact_id,
                href: d.conversation_id
                  ? `/app/inbox?id=${d.conversation_id}`
                  : `/app/contacts/${d.contact_id}`,
              },
            }))
          : radar.items.map((l) => ({
              id: l.id,
              titulo: l.title,
              evidencia: {
                risco: l.risk,
                ultima_atividade: l.last_activity_at,
                retorno_agendado: l.next_followup_at,
                dono_do_negocio: l.owner_kind,
              },
              vinculo: {
                lead_id: l.id,
                contact_id: l.contact_id ?? undefined,
                href: `/app/pipelines/${l.pipeline_id}?lead=${l.id}`,
              },
            }));
        const linhas = registros.filter(
          (r) => !nome || r.titulo.toLocaleLowerCase().includes(nome.toLocaleLowerCase()),
        );
        const amostra = linhas.slice(0, 8);
        for (const r of amostra) alvos.set(r.id, { rotulo: r.titulo, ...r.vinculo });
        relato = textoDoAssistente(
          demandas
            ? "Demandas sem próximo passo no Radar: {total}."
            : "Oportunidades no Radar: {total}.",
          idioma,
          { total },
        );
        if (amostra.length) relato += "\n" + amostra.map((r) => r.titulo).join("\n");
        return {
          estado: "verificado",
          grupo,
          total_do_grupo: total,
          registros_consultados: registros.length,
          correspondencias_na_amostra: linhas.length,
          itens: amostra.map(({ id, titulo, evidencia }) => ({ id, titulo, ...evidencia })),
        };
      } catch (erro) {
        // O modelo recebe apenas identificadores SQL reconhecidos, sem o texto livre do banco.
        const coluna =
          erro instanceof Error &&
          /^radar_[a-z_]+: column ([a-z_]{1,60}\.[a-z_]{1,60}) does not exist$/.exec(erro.message);
        if (coluna) {
          relato = textoDoAssistente(
            "O banco desta instalação ainda não tem a coluna {coluna} usada pelo Radar.",
            idioma,
            { coluna: coluna[1]! },
          );
          return { estado: "indisponivel", motivo: "coluna_ausente", coluna: coluna[1] };
        }
        relato = textoDoAssistente("Não consegui consultar os registros do Radar.", idioma);
        return { estado: "indisponivel" };
      }
    },
  });
  return { consultar, alvos, relato: () => relato };
}
