import "server-only";
import { membrosDaEquipe } from "./fila-do-operador";
import { relogio } from "../horario";
import type { z } from "zod";
import { acesso, Impedimento, termo, unico, type ContextoPlano } from "./preparar-plano";
import { historico, type Referencia } from "../investigar";
import { lerTarefaDaEtapa } from "../ativacao-com-tarefa";
import { atribuicaoDasTarefas } from "./tarefas-da-etapa";
import type { alvoDoNegocio } from "./responsavel-do-negocio-schema";

type Alvo = z.infer<typeof alvoDoNegocio>;
export async function localizarNegocio(
  c: ContextoPlano,
  alvo: Alvo | { id: string },
  somenteAberto = false,
) {
  await acesso(c, "crm_leads");
  await acesso(c, "contacts");
  let busca = c.db
    .from("crm_leads")
    .select(
      "id,title,contact_id,pipeline_id,stage_id,owner_user_id,owner_agent_id,assigned_at,status,updated_at,value_cents,currency,expected_close_date,contacts!crm_leads_contact_id_fkey!inner(name)",
    )
    .eq("organization_id", c.org)
    .eq("contacts.organization_id", c.org)
    .eq("contacts.is_personal", false)
    .eq("contacts.is_anonymized", false)
    .is("contacts.is_merged_into", null);
  if (somenteAberto) busca = busca.eq("status", "open");
  if ("id" in alvo) busca = busca.eq("id", alvo.id);
  else {
    busca = busca.ilike("title", termo(alvo.negocio));
    if (alvo.pessoa) busca = busca.ilike("contacts.name", termo(alvo.pessoa));
  }
  const { data } = await busca.limit(2).throwOnError();
  const ajuda = "Informe o título exato de um único negócio e, se necessário, o nome do contato.";
  const x = unico(data, ajuda);
  if (!x.contact_id || !x.contacts?.name) throw new Impedimento(ajuda);
  return { ...x, contact_id: x.contact_id, pessoa: x.contacts.name };
}

export async function examinarNegocio(
  c: ContextoPlano,
  alvo: Alvo,
  opcoes?: { referencia: (fonte: Referencia) => void; fuso?: string },
) {
  const x = await localizarNegocio(c, alvo);
  const atual = {
    negocio: x.title,
    pessoa: x.pessoa,
    situacao: x.status,
    valor_centavos: x.value_cents,
    moeda: x.currency,
    fechamento: x.expected_close_date,
    responsavel_atual: x.owner_user_id ? "pessoa" : x.owner_agent_id ? "agente" : "sem_responsavel",
  };
  const href = "/app/leads/" + x.id;
  opcoes?.referencia({ nome: x.title, href });
  if (!alvo.regra) {
    const dono =
      opcoes && x.owner_user_id
        ? (await membrosDaEquipe(c)).find((m) => m.user_id === x.owner_user_id)?.full_name
        : null;
    return { x, diagnostico: null, leitura: dono ? { ...atual, vendedor_atual: dono } : atual };
  }
  const leitor = await acesso(c, "automation_rules");
  const { data } = await c.db
    .from("automation_rules")
    .select("id,name,trigger_event,trigger_config,actions,conditions,is_active,updated_at")
    .eq("organization_id", c.org)
    .ilike("name", termo(alvo.regra))
    .limit(2)
    .throwOnError();
  const regra = unico(data, "Informe o nome exato de uma única automação.");
  if (!["lead.stage_changed", "lead.created"].includes(regra.trigger_event))
    throw new Impedimento("Para esse gatilho, consulte o histórico da automação.");
  const fonte = { nome: regra.name, href: "/app/webhooks/automacoes/" + regra.id };
  const referencia = opcoes?.referencia ?? (() => {});
  referencia({ ...fonte, estado: regra.is_active ? "Regra ativa" : "Regra pausada" });
  const atribuicoes = atribuicaoDasTarefas(regra.actions);
  const perfil = atribuicoes.length ? await lerTarefaDaEtapa(c, regra) : null;
  const base = {
    ...atual,
    regra: regra.name,
    ativa_agora: regra.is_active,
    gatilho_atual: regra.trigger_event,
    atribuicao_atual: atribuicoes,
    etapa_exigida_agora: perfil?.tarefa.etapa.name ?? null,
  };
  // O gatilho da aplicação usa crm_lead. O registro paralelo 'lead' não é processado pelo motor.
  let eventos = c.db
    .from("event_log")
    .select("id,created_at,consumed_by")
    .eq("organization_id", c.org)
    .eq("entity_kind", "crm_lead")
    .eq("entity_id", x.id)
    .eq("event_type", regra.trigger_event);
  if (perfil)
    eventos = eventos
      .eq("payload->>to_stage_id", perfil.tarefa.etapa.id)
      .eq("payload->>pipeline_id", perfil.tarefa.funil.id);
  const { data: entradas } = await eventos
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(2)
    .throwOnError();
  const [ultima, anterior] = entradas;
  if (!ultima || ultima.created_at === anterior?.created_at)
    return {
      x,
      diagnostico: null,
      leitura: {
        ...base,
        lacuna: ultima ? "ordem_dos_eventos_indeterminada" : "sem_evento_visivel_no_recorte",
      },
    };
  async function ler(e: (typeof entradas)[number]) {
    const resultado = await historico(
      c.db,
      {
        ...c,
        caminho: href,
        conversa: null,
        referencia: e.id === ultima?.id ? referencia : () => {},
        fuso: opcoes?.fuso,
      },
      regra.id,
      x.contact_id,
      fonte,
      relogio(opcoes?.fuso, leitor.user.idioma),
      e.id,
      regra.trigger_event === "lead.created" ? "lead.created" : "lead.stage_changed",
    );
    const depois =
      x.assigned_at && x.owner_user_id
        ? Date.parse(e.created_at) > Date.parse(x.assigned_at)
        : null;
    return {
      entrada_em: e.created_at,
      posterior_a_atribuicao_atual: depois,
      consumo_registrado: e.consumed_by.includes("automation-rules"),
      execucao: resultado,
    };
  }
  const recente = await ler(ultima);
  const exec = recente.execucao;
  const motivo =
    "primeiros_resultados" in exec && exec.total_de_resultados === 1
      ? exec.primeiros_resultados[0]
      : null;
  const semDono =
    motivo?.tipo === "create_task" && motivo.estado === "skipped" && motivo.motivo === "sem_dono";
  const leituraDeTarefas = "tarefas_da_etapa" in exec ? exec.tarefas_da_etapa : null;
  const tarefa =
    leituraDeTarefas && "tarefas" in leituraDeTarefas ? leituraDeTarefas.tarefas?.[0] : null;
  // Atribuir o negócio muda o estado atual. Apenas outro evento pode provar o efeito da regra.
  const verificacao =
    !perfil || !x.owner_user_id
      ? null
      : recente.posterior_a_atribuicao_atual === false
        ? "aguardando_nova_entrada"
        : recente.posterior_a_atribuicao_atual &&
            motivo?.tipo === "create_task" &&
            motivo.estado === "success" &&
            tarefa?.estado === "tarefa_conferida" &&
            tarefa.mesmo_responsavel_do_recibo &&
            tarefa.atribuida_ao_dono_atual_do_negocio
          ? tarefa.anexada_a_pendente
            ? "anexo_conferido"
            : "criacao_conferida"
          : "efeito_nao_comprovado";
  const diagnostico =
    semDono &&
    perfil &&
    regra.is_active &&
    x.status === "open" &&
    x.pipeline_id === perfil.tarefa.funil.id &&
    !x.owner_user_id &&
    !x.owner_agent_id
      ? {
          regra: regra.id,
          nome: regra.name,
          versao: regra.updated_at,
          evento: ultima.id,
          em: ultima.created_at,
        }
      : null;
  return {
    x,
    diagnostico,
    leitura: {
      ...base,
      ultima_entrada: recente,
      verificacao_apos_atribuicao: verificacao,
      etiqueta_exigida_agora: perfil?.entrada ?? null,
      entrada_anterior: anterior ? await ler(anterior) : null,
      causa_registrada: semDono ? "acao_pulada_sem_dono" : null,
      correcao_disponivel: diagnostico ? "atribuir_responsavel_ao_negocio" : null,
      lacuna: !("primeiros_resultados" in exec)
        ? "sem_recibo_unico_visivel_para_esta_entrada"
        : null,
    },
  };
}
