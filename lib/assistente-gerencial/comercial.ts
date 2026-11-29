import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { tool } from "@/lib/agent-engine/edge/llm/run-model-call";
import { requireRole } from "@/lib/auth/require-role";
import { SITUACOES_ABERTAS_DA_TAREFA } from "@/lib/tarefas/tipos";
import { novoContato, type PropostaComercial } from "./propostas-comerciais";

export function comercialDaConversa(
  db: SupabaseClient,
  orgId: string,
  userId: string,
  requestId: string,
) {
  let proposta: PropostaComercial | undefined;
  const negocios = new Map<
    string,
    { rotulo: string; href: string; lead_id: string; contact_id?: string }
  >();
  const fontes = new Set<string>();
  const links = new Map<string, { rotulo: string; href: string }>();
  async function permitido(resource: string) {
    const a = await requireRole("agent", { requestId, resource });
    return a.ok && a.org.orgId === orgId && a.user.id === userId;
  }
  async function contatosPorNome(nome: string) {
    const respostas = await Promise.all(
      (["name", "display_name"] as const).map((campo) =>
        db
          .from("contacts")
          .select("id,name,display_name")
          .eq("organization_id", orgId)
          .eq("is_personal", false)
          .eq("is_anonymized", false)
          .is("is_merged_into", null)
          .eq(campo, nome)
          .limit(2),
      ),
    );
    if (respostas.some((r) => r.error)) throw new Error("consulta_indisponivel");
    return [
      ...new Map(
        respostas
          .flatMap((r) => r.data ?? [])
          .map((c) => [c.id, { id: String(c.id), nome: String(c.display_name ?? c.name) }]),
      ).values(),
    ];
  }
  function propostaParaRevisar(p: PropostaComercial) {
    proposta = p;
    return { estado: "aguarda_revisao_no_formulario" };
  }
  return {
    fontes,
    links,
    negocios,
    proposta: () => proposta,
    ferramentas: {
      consultar_oportunidade: tool({
        description:
          "Consulte uma oportunidade pelo título exato para conhecer o estado ou vincular uma tarefa. Se o título for ambíguo, peça que o operador identifique o funil.",
        inputSchema: z.strictObject({
          titulo: z.string().trim().min(1).max(255),
          funil: z.string().trim().min(1).max(160).optional(),
        }),
        execute: async ({ titulo, funil }) => {
          negocios.clear();
          if (!(await permitido("crm_leads"))) return { estado: "acesso_restrito" };
          let q = db
            .from("crm_leads")
            .select(
              "id,title,status,contact_id,pipeline_id,crm_pipelines!inner(name),contacts:contact_id(is_personal)",
            )
            .eq("organization_id", orgId)
            .eq("title", titulo);
          if (funil) q = q.eq("crm_pipelines.name", funil);
          const { data, error } = await q.limit(30);
          if (error) return { estado: "indisponivel" };
          const visiveis = (data ?? []).filter(
            (l) =>
              !l.contact_id ||
              (Array.isArray(l.contacts) ? l.contacts[0] : l.contacts)?.is_personal === false,
          );
          fontes.add("oportunidades");
          if (data?.length === 30)
            return { estado: "refine_a_busca", motivo: "limite_de_resultados" };
          if (!visiveis.length) return { estado: "nao_encontrado" };
          if (visiveis.length > 1)
            return {
              estado: "titulo_ambiguo",
              funis: visiveis.map(
                (l) =>
                  (Array.isArray(l.crm_pipelines) ? l.crm_pipelines[0] : l.crm_pipelines)?.name,
              ),
            };
          const l = visiveis[0]!;
          const alvo = {
            rotulo: String(l.title),
            lead_id: String(l.id),
            contact_id: l.contact_id ?? undefined,
            href: `/app/pipelines/${l.pipeline_id}?lead=${l.id}`,
          };
          negocios.set(alvo.lead_id, alvo);
          links.set(alvo.lead_id, alvo);
          return {
            estado: "verificado",
            id: alvo.lead_id,
            titulo: alvo.rotulo,
            situacao: l.status,
          };
        },
      }),
      consultar_contato: tool({
        description:
          "Localiza um contato operacional pelo nome de cadastro ou de exibição exato. Havendo homônimos, peça esclarecimento.",
        inputSchema: z.strictObject({ nome: z.string().trim().min(1).max(200) }),
        execute: async ({ nome }) => {
          if (!(await permitido("contacts"))) return { estado: "acesso_restrito" };
          try {
            const contatos = await contatosPorNome(nome);
            fontes.add("contatos");
            if (contatos.length === 1) {
              const c = contatos[0]!;
              links.set(c.id, { rotulo: c.nome, href: `/app/contacts/${c.id}` });
            }
            return {
              estado:
                contatos.length === 0
                  ? "nao_encontrado"
                  : contatos.length === 1
                    ? "verificado"
                    : "nome_ambiguo",
              contatos,
            };
          } catch {
            return { estado: "indisponivel" };
          }
        },
      }),
      preparar_contato: tool({
        description:
          "Somente se a pessoa pedir o cadastro. Prepare nome e os dados fornecidos para revisão. Se já houver um contato com o mesmo nome, ofereça abrir a ficha. A pessoa pode cadastrar um homônimo diretamente pelo formulário nativo.",
        inputSchema: novoContato,
        execute: async (dados) => {
          if (!(await permitido("contacts"))) return { estado: "acesso_restrito" };
          try {
            const existentes = await contatosPorNome(dados.nome);
            fontes.add("contatos");
            if (existentes.length) {
              for (const c of existentes)
                links.set(c.id, { rotulo: c.nome, href: `/app/contacts/${c.id}` });
              return { estado: "nome_ja_cadastrado", quantidade: existentes.length };
            }
            if (!dados.email && !dados.telefone) return { estado: "informe_email_ou_telefone" };
            return propostaParaRevisar({ tipo: "contato", dados });
          } catch {
            return { estado: "indisponivel" };
          }
        },
      }),
      preparar_negocio: tool({
        description:
          "Prepara a abertura de uma oportunidade no formulário nativo. Informe o título pedido e o nome exato do contato. Se houver vários funis e a pessoa ainda não tiver escolhido, apresente as opções.",
        inputSchema: z.strictObject({
          titulo: z.string().trim().min(1).max(200),
          contato: z.string().trim().min(1).max(200),
          funil: z.string().trim().min(1).max(160).optional(),
        }),
        execute: async ({ titulo, contato, funil }) => {
          if (!(await permitido("crm_leads")) || !(await permitido("contacts")))
            return { estado: "acesso_restrito" };
          try {
            const encontrados = await contatosPorNome(contato);
            if (encontrados.length !== 1)
              return { estado: encontrados.length ? "contato_ambiguo" : "contato_nao_encontrado" };
            let q = db
              .from("crm_pipelines")
              .select("id,name")
              .eq("organization_id", orgId)
              .eq("is_archived", false);
            if (funil) q = q.eq("name", funil);
            const { data, error } = await q.order("position").limit(15);
            if (error) return { estado: "indisponivel" };
            fontes.add("funis");
            if (data?.length !== 1)
              return { estado: "escolha_o_funil", funis: (data ?? []).map((p) => p.name) };
            return propostaParaRevisar({
              tipo: "negocio",
              titulo,
              contato: encontrados[0]!,
              funil: { id: data[0]!.id, nome: data[0]!.name },
            });
          } catch {
            return { estado: "indisponivel" };
          }
        },
      }),
      consultar_minhas_tarefas: tool({
        description:
          "Lê as tarefas abertas atribuídas à própria pessoa, até doze, em ordem de prazo. O título é opcional e filtra por nome exato.",
        inputSchema: z.strictObject({ titulo: z.string().trim().min(1).max(255).optional() }),
        execute: async ({ titulo }) => {
          if (!(await permitido("crm_tasks"))) return { estado: "acesso_restrito" };
          try {
            let q = db
              .from("crm_tasks")
              .select("title,status,due_date", { count: "exact" })
              .eq("organization_id", orgId)
              .eq("assigned_to", userId)
              .in("status", [...SITUACOES_ABERTAS_DA_TAREFA]);
            if (titulo) q = q.eq("title", titulo);
            const { data, error, count } = await q
              .order("due_date", { ascending: true, nullsFirst: false })
              .order("created_at", { ascending: false })
              .limit(12);
            if (error || count === null) return { estado: "indisponivel" };
            fontes.add("tarefas");
            links.set("tarefas", { rotulo: "Tarefas", href: "/app/tasks?assigned_to=me" });
            return { estado: "verificado", total: count, tarefas: data };
          } catch {
            return { estado: "indisponivel" };
          }
        },
      }),
    },
  };
}
