import "server-only";
import { z } from "zod";
import {
  acesso,
  conferirRegra,
  Impedimento,
  selecionar,
  type ContextoPlano,
} from "./preparar-plano";
import type { Referencia } from "./investigar";
import { relogio } from "./horario";

const nome = z.string().trim().min(2).max(200);
export const alvoDaTarefa = z.strictObject({ regra: nome, contato: nome });
export type AlvoDaTarefa = z.infer<typeof alvoDaTarefa>;
const resultado = z.discriminatedUnion("status", [
  z.object({
    type: z.literal("create_task"),
    status: z.literal("skipped"),
    detail: z.object({
      reason: z.enum(["sem_dono", "no_target", "missing_input", "titulo_vazio"]),
    }),
  }),
  z.object({
    type: z.literal("create_task"),
    status: z.literal("success"),
    detail: z.object({ task_id: z.uuid(), assigned_to: z.uuid(), anexada: z.boolean().optional() }),
  }),
  z.object({ type: z.literal("create_task"), status: z.literal("failed") }),
]);
const evento = z.object({
  lead_id: z.uuid().optional(),
  pipeline_id: z.uuid().optional(),
  contact_id: z.uuid().nullish(),
  to_stage_id: z.uuid().optional(),
});

// O recibo pode conter texto de cliente ou erros do provedor. O modelo só recebe a conclusão filtrada.
export async function rastrearTarefa(
  c: ContextoPlano,
  alvo: AlvoDaTarefa,
  fuso: string,
  fonte?: (r: Referencia) => void,
) {
  const [contato] = await selecionar(c, { por: "nomes", nomes: [alvo.contato] }, fuso);
  if (!contato) throw new Impedimento("Confira o nome no cadastro.");
  const { passo, atual } = await conferirRegra(c, false, { nome: alvo.regra });
  const etapa = passo.tarefa_da_etapa?.etapa;
  const tarefa = passo.tarefa_da_etapa ?? passo.tarefa_da_entrada;
  if (!tarefa)
    throw new Impedimento("Confira as ações e condições desta regra no editor de automações.");
  const auth = await acesso(c, "crm_leads");
  const href = "/app/webhooks/automacoes/" + passo.id;
  const base = {
    regra: passo.nome,
    ativa_agora: atual,
    funil: tarefa.funil.name,
    ...(etapa ? { etapa_esperada: etapa.name } : { gatilho: "criacao_do_negocio" }),
    contato: contato.nome,
  };
  fonte?.({ nome: passo.nome, href, estado: atual ? "Regra ativa" : "Regra pausada" });
  const { data: runs } = await c.db
    .from("automation_rule_runs")
    .select("id,event_id,created_at,actions_result")
    .eq("organization_id", c.org)
    .eq("rule_id", passo.id)
    .eq("contact_id", contato.id)
    .order("created_at", { ascending: false })
    .limit(2)
    .throwOnError();
  const r = runs[0];
  if (!r) return { leitura: { ...base, estado: "sem_execucao_visivel_para_este_contato" } };
  if (!r.event_id || r.created_at === runs[1]?.created_at)
    return { leitura: { ...base, estado: "execucao_ambigua_ou_sem_evento" } };
  const { data: e } = await c.db
    .from("event_log")
    .select("entity_id,payload,created_at,consumed_by")
    .eq("organization_id", c.org)
    .eq("id", r.event_id)
    .eq("event_type", etapa ? "lead.stage_changed" : "lead.created")
    .eq("entity_kind", "crm_lead")
    .maybeSingle()
    .throwOnError();
  const payload = evento.safeParse(e?.payload);
  if (
    !e?.entity_id ||
    !payload.success ||
    (etapa && payload.data.to_stage_id !== etapa.id) ||
    (payload.data.pipeline_id && payload.data.pipeline_id !== tarefa.funil.id) ||
    (payload.data.lead_id && payload.data.lead_id !== e.entity_id) ||
    (payload.data.contact_id && payload.data.contact_id !== contato.id)
  )
    return { leitura: { ...base, estado: "evento_indisponivel_ou_divergente" } };
  const { data: lead } = await c.db
    .from("crm_leads")
    .select("id,title,updated_at,status,stage_id,owner_user_id,owner_agent_id")
    .eq("organization_id", c.org)
    .eq("id", e.entity_id)
    .eq("contact_id", contato.id)
    .eq("pipeline_id", tarefa.funil.id)
    .maybeSingle()
    .throwOnError();
  if (!lead) return { leitura: { ...base, estado: "negocio_indisponivel_ou_divergente" } };
  const hora = relogio(fuso, auth.user.idioma);
  const fatos = {
    ...base,
    negocio: lead.title,
    evento_em: hora.format(new Date(e.created_at)),
    execucao_em: hora.format(new Date(r.created_at)),
    fuso: hora.resolvedOptions().timeZone,
    vendedor_hoje: lead.owner_user_id ? "pessoa" : lead.owner_agent_id ? "agente" : "sem_vendedor",
    na_etapa_agora: etapa ? lead.stage_id === etapa.id : undefined,
    negocio_aberto: lead.status === "open",
    regra_alterada_desde_evento: Date.parse(passo.versao) > Date.parse(e.created_at),
  };
  // Um relato de suporte descreve a reprodução. Não inclui nomes, payload nem o erro bruto.
  const relato = (observado: string) => ({
    evento_em: fatos.evento_em,
    execucao_em: fatos.execucao_em,
    fuso: fatos.fuso,
    esperado: etapa
      ? "Uma tarefa vinculada ao negócio para o vendedor da etapa."
      : "Uma tarefa vinculada ao negócio criado pela entrada.",
    observado,
    reproducao: !etapa
      ? "Em ambiente de teste, criar um negócio pela entrada configurada e conferir a execução e a tarefa pelo mesmo negócio."
      : "Em ambiente de teste, mover um negócio fictício com vendedor para a etapa da regra e conferir a execução e a tarefa pelo mesmo negócio. Não repetir o evento original.",
    conclusao: "Causa técnica não confirmada. Não houve correção automática.",
  });
  const resultadoLido = z.tuple([resultado]).safeParse(r.actions_result);
  if (!resultadoLido.success)
    return { leitura: { ...fatos, estado: "resultado_nao_identificado" } };
  const [acao] = resultadoLido.data;
  const motivo = acao.status === "skipped" ? acao.detail.reason : null;
  fonte?.({
    nome: passo.nome,
    href,
    em: r.created_at,
    estado: acao.status === "success" ? "Execução concluída" : "Execução sem sucesso",
    motivos: motivo ? [{ ordem: 1, codigo: motivo }] : [],
  });
  fonte?.({ nome: tarefa.funil.name, href: "/app/pipelines/" + tarefa.funil.id });
  if (acao.status === "success") {
    const { data: salva } = await c.db
      .from("crm_tasks")
      .select("id,status,due_date")
      .eq("organization_id", c.org)
      .eq("id", acao.detail.task_id)
      .eq("contact_id", contato.id)
      .eq("lead_id", lead.id)
      .eq("assigned_to", acao.detail.assigned_to)
      .maybeSingle()
      .throwOnError();
    if (!salva)
      return {
        leitura: {
          ...fatos,
          estado: "recibo_de_sucesso_sem_tarefa_correspondente_visivel",
          relato: relato(
            "A ação registrou sucesso, mas a tarefa esperada não pôde ser confirmada com este acesso.",
          ),
        },
      };
    fonte?.({ nome: "Tarefas", href: "/app/tasks" });
    return {
      leitura: {
        ...fatos,
        estado: acao.detail.anexada ? "anexada_a_tarefa_existente" : "tarefa_conferida_no_negocio",
        ...(etapa || !passo.tarefa_da_entrada?.responsavel
          ? { atribuida_ao_vendedor_atual: lead.owner_user_id === acao.detail.assigned_to }
          : {
              atribuida_a_pessoa_configurada_agora:
                passo.tarefa_da_entrada.responsavel.id === acao.detail.assigned_to,
            }),
        prazo: salva.due_date ? hora.format(new Date(salva.due_date)) : null,
        situacao: salva.status,
      },
    };
  }
  if (acao.status === "failed")
    return {
      leitura: {
        ...fatos,
        estado: "falha_ao_criar_tarefa",
        relato: relato("A ação de criar tarefa registrou falha."),
      },
    };
  if (
    !etapa ||
    motivo !== "sem_dono" ||
    fatos.regra_alterada_desde_evento ||
    !e.consumed_by.includes("automation-rules") ||
    !fatos.negocio_aberto ||
    !fatos.na_etapa_agora ||
    lead.owner_agent_id
  )
    return { leitura: { ...fatos, estado: "acao_ignorada_sem_correcao_segura", motivo } };
  const { data: posteriores } = await c.db
    .from("crm_tasks")
    .select("id")
    .eq("organization_id", c.org)
    .eq("lead_id", lead.id)
    .eq("title", tarefa.titulo)
    .gte("created_at", r.created_at)
    .limit(1)
    .throwOnError();
  const prova = {
    regra: passo.id,
    nomeRegra: passo.nome,
    versaoRegra: passo.versao,
    execucao: r.id,
    evento: r.event_id,
    em: r.created_at,
    negocio: lead.id,
    titulo: lead.title,
    versao: lead.updated_at,
    funil: tarefa.funil.id,
    etapa: etapa.id,
    busca: alvo,
  };
  const repor = !!lead.owner_user_id && !posteriores.length && !/[{}]/.test(tarefa.titulo);
  return {
    leitura: {
      ...fatos,
      estado: "tarefa_ignorada_por_falta_de_vendedor",
      motivo,
      tarefa: tarefa.titulo,
      tarefa_posterior_com_mesmo_titulo: !!posteriores.length,
      pode_revisar_vendedor: !lead.owner_user_id,
      pode_revisar_reposicao: repor,
      aviso:
        "Definir vendedor não recria a tarefa anterior. Para provar a automação, consulte de novo após outra entrada elegível deste negócio.",
    },
    caso: { prova, contato, dono: lead.owner_user_id, repor, tarefa: tarefa.titulo },
  };
}
