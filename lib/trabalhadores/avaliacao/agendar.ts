import type { SupabaseClient } from "@supabase/supabase-js";

import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { lerPaginado } from "@/lib/supabase/pagina";

import { fusoDaEmpresa, ler, lerTarefa, RecusaDaAnalise, registrarEvento, semPessoal, type CtxDaExecucao } from "../analise/banco";
import type { ChaveDeMetrica, ChaveDeOperacao, SituacaoDaProposta } from "../contratos";
import { exigirNoRecorte, LIMITE_APAGADO, recorteDaTarefa, SEM_LIMITE } from "../ferramentas/alcance";
import { calcularMetrica } from "../metricas/calcular";
import { guardarRetrato } from "../metricas/medir";
import { ehDeGrupo, type AlvoDaAvaliacao } from "./grupo";

const DIA_MS = 86_400_000;

/** O que medir depois de cada mudança, e em quantos dias. O que nasce desligado não tem efeito a medir. */
const A_MEDIR: Partial<Record<ChaveDeOperacao, readonly (readonly [ChaveDeMetrica, number])[]>> = {
  "negocios.inscrever": [["responderam_no_grupo", 2], ["agendaram_no_grupo", 7], ["descadastros_no_grupo", 7]],
  "negocios.mover": [["responderam_no_grupo", 2], ["agendaram_no_grupo", 7]],
  "negocios.tarefa": [["responderam_no_grupo", 2], ["agendaram_no_grupo", 7]],
  "agente.alterar": [["passados_para_pessoa", 7]],
  "agente.reverter": [["passados_para_pessoa", 7]],
  "memoria.anotar": [["passados_para_pessoa", 7]],
  "agenda.tipo": [["faltas_na_agenda", 7]],
  "agenda.jornada": [["faltas_na_agenda", 7]],
};

interface Proposta {
  id: string;
  tarefa_id: string;
  operacao: ChaveDeOperacao;
  situacao: SituacaoDaProposta;
  conteudo: unknown;
  base: { versao_publicada?: string | null } | null;
}
interface Alvo extends AlvoDaAvaliacao {
  lead_id: string;
}

const lerProposta = (admin: SupabaseClient, orgId: string, id: string) =>
  ler<Proposta | null>(
    "proposta",
    admin.from("trabalhadores_propostas").select("id, tarefa_id, operacao, situacao, conteudo, base").eq("organization_id", orgId).eq("id", id).maybeSingle(),
  );

/** Em parte também é o estado de quem não aplicou nada: só os itens dizem se algo entrou. */
export const foiAplicada = (s: SituacaoDaProposta): boolean => s === "aplicada" || s === "aplicada_em_parte";

/** Só mudou o rascunho de um agente nunca publicado: no atendimento não há o que medir. */
const soNoRascunho = (p: Proposta): boolean => p.base?.versao_publicada === null;

/** Chamar quando a proposta termina de ser aplicada. Repetir não agenda de novo. Devolve quantas agendou. */
export async function agendarAvaliacoes(admin: SupabaseClient, orgId: string, propostaId: string): Promise<number> {
  const proposta = await lerProposta(admin, orgId, propostaId);
  if (!proposta || !foiAplicada(proposta.situacao)) return 0;
  const aMedir = soNoRascunho(proposta) ? [] : (A_MEDIR[proposta.operacao] ?? []);
  if (aMedir.length === 0 || (await lerTarefa(admin, orgId, proposta.tarefa_id)).situacao === "cancelada") return 0;
  // Nada entrou ainda. O item em dúvida que se confirma passa por aqui de novo.
  const aplicados = await itensAplicados(admin, orgId, propostaId);
  if (aplicados.length === 0) return 0;
  const semGrupo = (await grupoDe(admin, orgId, aplicados)).length === 0;
  let agendadas = 0;
  for (const [indicador, dias] of aMedir) {
    if (semGrupo && ehDeGrupo(indicador)) continue;
    try {
      const { nova } = await agendar(admin, orgId, { tarefaId: proposta.tarefa_id, execucaoId: null, propostaId, indicador, dias, agora: new Date() });
      if (nova) agendadas += 1;
    } catch (erro) {
      // Sem o funil ou o canal da tarefa não há o que comparar. O resto ainda se mede.
      if (!(erro instanceof RecusaDaAnalise && erro.codigo === LIMITE_APAGADO)) throw erro;
    }
  }
  return agendadas;
}

const naoAplicada = () => new RecusaDaAnalise("proposta_nao_aplicada", "Esta mudança não está aplicada, e não há o que medir.");

/** A ferramenta do trabalhador: marca uma medição a mais para a tarefa. */
export async function avaliar(
  ctx: CtxDaExecucao,
  { proposta_id, indicador, dias }: { proposta_id?: string; indicador: ChaveDeMetrica; dias: number },
): Promise<{ avaliacao_id: string; medir_em: string; grupo_total: number }> {
  const { admin, orgId, tarefaId, execucaoId } = ctx;
  let prazo = dias;
  if (proposta_id) {
    const proposta = await lerProposta(admin, orgId, proposta_id);
    if (!proposta || !(await mesmaArvore(admin, orgId, tarefaId, proposta.tarefa_id))) {
      throw new RecusaDaAnalise("proposta_inexistente", "Esta proposta não faz parte desta tarefa.");
    }
    await exigirNoRecorte(ctx, proposta.conteudo, { quemSaiu: "ignora" });
    if (!foiAplicada(proposta.situacao)) throw naoAplicada();
    if (soNoRascunho(proposta)) {
      throw new RecusaDaAnalise("so_no_rascunho", "Esta mudança ficou no rascunho de um agente que não estava no ar. Ela não mudou o atendimento, e não há o que medir.");
    }
    // Só cabe uma medição por mudança e indicador: a que o sistema marca sozinho tem prazo certo, e o pedido não o troca.
    prazo = A_MEDIR[proposta.operacao]?.find(([chave]) => chave === indicador)?.[1] ?? dias;
  }
  const { avaliacao } = await agendar(admin, orgId, {
    tarefaId, execucaoId, propostaId: proposta_id ?? null, indicador, dias: prazo, agora: ctx.agora?.() ?? new Date(),
  });
  return { avaliacao_id: avaliacao.id, medir_em: avaliacao.medir_em, grupo_total: avaliacao.grupo_total };
}

/** As duas tarefas nasceram do mesmo pedido. */
export async function mesmaArvore(admin: SupabaseClient, orgId: string, a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  const tarefas = await ler<{ raiz_id: string | null }[]>(
    "tarefas",
    admin.from("trabalhadores_tarefas").select("raiz_id").eq("organization_id", orgId).in("id", [a, b]),
  );
  return tarefas.length === 2 && tarefas[0]!.raiz_id !== null && tarefas[0]!.raiz_id === tarefas[1]!.raiz_id;
}

interface Pedido {
  tarefaId: string;
  execucaoId: string | null;
  propostaId: string | null;
  indicador: ChaveDeMetrica;
  dias: number;
  agora: Date;
}
interface Agendada {
  id: string;
  medir_em: string;
  grupo_total: number;
}

async function agendar(admin: SupabaseClient, orgId: string, p: Pedido): Promise<{ nova: boolean; avaliacao: Agendada }> {
  // Uma por mudança e indicador, de qualquer tarefa que a pediu; sem mudança, uma por tarefa.
  const iguais = () => {
    const consulta = admin
      .from("trabalhadores_avaliacoes").select("id, medir_em, grupo_total")
      .eq("organization_id", orgId).eq("indicador", p.indicador).neq("situacao", "cancelada");
    return ler<Agendada[]>(
      "avaliações", (p.propostaId ? consulta.eq("proposta_id", p.propostaId) : consulta.eq("tarefa_id", p.tarefaId).is("proposta_id", null)).order("created_at").order("id"),
    );
  };
  const existente = (await iguais())[0];
  if (existente) return { nova: false, avaliacao: existente };

  const aplicados = p.propostaId ? await itensAplicados(admin, orgId, p.propostaId) : [];
  if (p.propostaId && aplicados.length === 0) throw naoAplicada();
  const alvos = ehDeGrupo(p.indicador) ? await grupoDe(admin, orgId, aplicados) : [];
  if (ehDeGrupo(p.indicador) && alvos.length === 0) {
    throw new RecusaDaAnalise("sem_grupo", "Este número é de um grupo de clientes, e a mudança ainda não chegou a nenhum.");
  }
  const instantes = (ehDeGrupo(p.indicador) ? alvos.map((a) => a.incluido_em) : aplicados.map((i) => i.aplicado_em)).map((em) => Date.parse(em));
  const inicio = instantes.length > 0 ? Math.max(...instantes) : p.agora.getTime();

  // O "antes" é medido e guardado agora: depois, os registros de lá podem ter mudado.
  const recorte = ehDeGrupo(p.indicador) ? SEM_LIMITE : await recorteDaTarefa({ admin, orgId, tarefaId: p.tarefaId });
  const referencia = ehDeGrupo(p.indicador)
    ? null
    : await guardarRetrato(admin, orgId, p.tarefaId, p.execucaoId, await calcularMetrica(admin, orgId, {
        metrica: p.indicador, de: new Date(inicio - p.dias * DIA_MS).toISOString(), ate: new Date(inicio).toISOString(),
        fuso: await fusoDaEmpresa(admin, orgId), pipelineId: recorte.pipeline_id, canalId: recorte.canal_id, agora: p.agora,
      }));

  // Nasce cancelada e só passa a valer com o grupo inteiro gravado: queda no meio não mede meio grupo.
  const avaliacao = await ler<Agendada>(
    "avaliação",
    admin
      .from("trabalhadores_avaliacoes")
      .insert({
        organization_id: orgId, tarefa_id: p.tarefaId, proposta_id: p.propostaId, indicador: p.indicador, grupo_total: alvos.length, referencia,
        janela_inicio: new Date(inicio).toISOString(), medir_em: new Date(inicio + p.dias * DIA_MS).toISOString(), situacao: "cancelada",
      })
      .select("id, medir_em, grupo_total").single(),
  );
  for (let i = 0; i < alvos.length; i += 500) {
    await ler(
      "grupo",
      admin.from("trabalhadores_avaliacao_alvos").insert(
        alvos.slice(i, i + 500).map((a) => ({ organization_id: orgId, avaliacao_id: avaliacao.id, ...a })),
      ),
    );
  }
  const valer = await admin
    .from("trabalhadores_avaliacoes").update({ situacao: "agendada" }).eq("organization_id", orgId).eq("id", avaliacao.id);
  // 23505: outro pedido, talvez de outra tarefa, valeu primeiro para a mesma mudança.
  if (valer.error?.code !== "23505") await ler("valer avaliação", Promise.resolve(valer));
  const primeira = (await iguais())[0];
  if (!primeira) throw new Error("avaliação disputada");
  if (primeira.id !== avaliacao.id) {
    await ler("avaliação repetida", admin.from("trabalhadores_avaliacoes").delete().eq("organization_id", orgId).eq("id", avaliacao.id));
    return { nova: false, avaliacao: primeira };
  }
  await registrarEvento(admin, orgId, p.tarefaId, p.execucaoId, "avaliacao_agendada", {
    avaliacao_id: avaliacao.id, indicador: p.indicador, proposta_id: p.propostaId, grupo: alvos.length,
  });
  return { nova: true, avaliacao };
}

interface ItemAplicado {
  alvo_tipo: string;
  alvo_id: string | null;
  aplicado_em: string;
}

export async function itensAplicados(admin: SupabaseClient, orgId: string, propostaId: string): Promise<ItemAplicado[]> {
  const { linhas, truncado, erro } = await lerPaginado<ItemAplicado>((inicio, fim, contar) =>
    admin
      .from("trabalhadores_itens").select("alvo_tipo, alvo_id, aplicado_em", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId).eq("proposta_id", propostaId).eq("situacao", "aplicado").not("aplicado_em", "is", null)
      .order("ordem").range(inicio, fim).returns<ItemAplicado[]>(),
  );
  if (erro || truncado) throw new Error(`itens aplicados: ${erro ?? "leitura cortada"}`);
  return linhas;
}

/** Uma vez por pessoa, com a hora em que a mudança chegou a ela pela primeira vez. */
async function grupoDe(admin: SupabaseClient, orgId: string, itens: ItemAplicado[]): Promise<Alvo[]> {
  const daVez = new Map<string, string>();
  for (const i of itens) {
    if (i.alvo_tipo !== "negocio" || !i.alvo_id) continue;
    const antes = daVez.get(i.alvo_id);
    if (!antes || Date.parse(i.aplicado_em) < Date.parse(antes)) daVez.set(i.alvo_id, i.aplicado_em);
  }
  const leads = await buscaEmLotes<{ id: string; contact_id: string }>([...daVez.keys()], (lote) =>
    semPessoal(admin)
      .from("crm_leads").select("id, contact_id")
      .eq("organization_id", orgId).in("id", lote).not("contact_id", "is", null).returns<{ id: string; contact_id: string }[]>(),
  );
  if (leads.error) throw new Error(`negócios do grupo: ${leads.error.message}`);
  const porContato = new Map<string, Alvo>();
  for (const l of leads.data) {
    const incluido_em = daVez.get(l.id)!;
    const antes = porContato.get(l.contact_id);
    if (!antes || Date.parse(incluido_em) < Date.parse(antes.incluido_em)) {
      porContato.set(l.contact_id, { contact_id: l.contact_id, lead_id: l.id, incluido_em });
    }
  }
  return [...porContato.values()];
}
