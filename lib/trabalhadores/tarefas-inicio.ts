import type { SupabaseClient } from "@supabase/supabase-js";

import { contasDaEmpresa, estadoDosExecutores } from "./contas";
import type { ChaveDeOperacao, MotivoDeEncerramento, SituacaoDaTarefa } from "./contratos";
import { ler } from "./modulo";
import type { InicioDosTrabalhadores, Pendencia } from "./respostas";
import {
  COLUNAS_DO_RESUMO,
  entregasDasTarefas,
  montarResumos,
  nomesDosTrabalhadores,
  papelParaAprovar,
  perguntasAbertas,
  propostasSemConfirmacao,
  referencia,
  tarefasPorPendencia,
  unicos,
  type LinhaDeTarefa,
} from "./tarefas";

const DIA_MS = 86_400_000;
const FALHAS_DOS_ULTIMOS_DIAS = 7;
/** Avisa antes de vencer: entrar de novo exige alguém no servidor. */
const VENCE_EM_DIAS = 3;
const POR_LISTA = 20;

type Mudanca = InicioDosTrabalhadores["mudancas"]["itens"][number];

export async function inicio(admin: SupabaseClient, orgId: string, desde: string | null): Promise<InicioDosTrabalhadores> {
  const agora = Date.now();
  const tarefas = () => admin.from("trabalhadores_tarefas").select(COLUNAS_DO_RESUMO).eq("organization_id", orgId);
  const existe = async (tabela: string) =>
    (await ler<unknown[]>(admin.from(tabela).select("id").eq("organization_id", orgId).limit(1), tabela)).length > 0;

  const [executores, contas, temTrabalhador, temTarefa, esperando, falhas, rotinas, vivas, naFila, entregas, contribuicoes] = await Promise.all([
    estadoDosExecutores(admin, orgId),
    contasDaEmpresa(admin, orgId),
    existe("trabalhadores_equipe"),
    existe("trabalhadores_tarefas"),
    tarefasPorPendencia(orgId, "minhas_decisoes", { limit: 50 }),
    ler<LinhaDeTarefa[]>(
      tarefas()
        .eq("situacao", "falhou")
        .is("tarefa_mae_id", null)
        .gte("encerrada_em", new Date(agora - FALHAS_DOS_ULTIMOS_DIAS * DIA_MS).toISOString())
        .order("encerrada_em", { ascending: false })
        .limit(POR_LISTA),
      "trabalhadores_tarefas",
    ),
    ler<Array<{ id: string; titulo: string | null; situacao: string; motivo_pausa: string | null; proxima_em: string | null; created_at: string }>>(
      admin
        .from("trabalhadores_rotinas")
        .select("id, titulo, situacao, motivo_pausa, proxima_em, created_at")
        .eq("organization_id", orgId)
        .limit(200),
      "trabalhadores_rotinas",
    ),
    ler<LinhaDeTarefa[]>(tarefas().eq("situacao", "em_execucao").limit(POR_LISTA), "trabalhadores_tarefas"),
    // Contribuir é feito pela pessoa, fora daqui: não espera a vez de ninguém.
    ler<unknown[]>(tarefas().eq("situacao", "na_fila").neq("tipo", "contribuir").limit(1000), "trabalhadores_tarefas"),
    entregasDasTarefas(admin, orgId, { limite: 10 }),
    ler<LinhaDeTarefa[]>(
      tarefas().eq("situacao", "na_fila").eq("tipo", "contribuir").order("created_at", { ascending: true }).limit(POR_LISTA),
      "trabalhadores_tarefas",
    ),
  ]);

  const [trabalhandoAgora, precisa, comTitulo, mudancas] = await Promise.all([
    emAndamento(admin, orgId, vivas),
    decisoesPendentes(admin, orgId, esperando.linhas),
    tarefasDasEntregas(admin, orgId, entregas),
    desde ? mudancasDesde(admin, orgId, desde) : [],
  ]);
  const proxima = rotinas
    .filter((r) => r.situacao === "ativa" && r.proxima_em)
    .sort((a, b) => Date.parse(a.proxima_em!) - Date.parse(b.proxima_em!))[0];

  return {
    primeiro_uso: {
      executor: executores.some((e) => e.respondendo),
      conta: contas.length > 0,
      trabalhador: temTrabalhador,
      tarefa: temTarefa,
    },
    executores,
    precisa_de_voce: [
      ...precisa,
      ...contribuicoes.map((t): Pendencia => ({ tipo: "contribuicao", id: t.id, tarefa_id: t.id, titulo: t.titulo, em: t.atualizada_em })),
      ...falhas.map((t): Pendencia => ({
        tipo: "tarefa_falhou",
        id: t.id,
        tarefa_id: t.id,
        titulo: t.titulo,
        motivo: t.motivo,
        em: t.encerrada_em ?? t.atualizada_em,
      })),
      ...rotinas
        .filter((r) => r.situacao === "pausada" && r.motivo_pausa)
        .map((r): Pendencia => ({
          tipo: "rotina_pausada",
          id: r.id,
          tarefa_id: null,
          titulo: r.titulo,
          motivo: r.motivo_pausa,
          em: r.created_at,
        })),
      ...contas
        .filter((c) => c.situacao !== "conectada" || (c.valida_ate && Date.parse(c.valida_ate) < agora + VENCE_EM_DIAS * DIA_MS))
        .map((c): Pendencia => ({
          tipo: "conta",
          id: c.id,
          tarefa_id: null,
          titulo: null,
          programa: c.programa,
          situacao: c.situacao,
          valida_ate: c.valida_ate,
          em: c.situacao_em,
        })),
    ],
    trabalhando_agora: trabalhandoAgora,
    na_fila: naFila.length,
    proxima_rotina: proxima ? { id: proxima.id, titulo: proxima.titulo, em: proxima.proxima_em! } : null,
    entregas: comTitulo,
    mudancas: { desde, itens: mudancas },
  };
}

async function decisoesPendentes(admin: SupabaseClient, orgId: string, esperando: LinhaDeTarefa[]): Promise<Pendencia[]> {
  const ids = esperando.map((t) => t.id);
  if (ids.length === 0) return [];
  const [perguntas, propostas, semConfirmacao] = await Promise.all([
    perguntasAbertas(admin, orgId, ids),
    ler<Array<{ id: string; tarefa_id: string; titulo: string; operacao: ChaveDeOperacao; redigido_em: string | null; created_at: string }>>(
      admin
        .from("trabalhadores_propostas")
        .select("id, tarefa_id, titulo, operacao, redigido_em, created_at")
        .eq("organization_id", orgId)
        .eq("situacao", "em_revisao")
        .in("tarefa_id", ids),
      "trabalhadores_propostas",
    ),
    propostasSemConfirmacao(orgId, ids),
  ]);
  const titulos = new Map(esperando.map((t) => [t.id, t.titulo]));
  return [
    ...perguntas.map((p): Pendencia => ({
      tipo: "pergunta",
      id: p.id,
      tarefa_id: p.tarefa_id,
      titulo: titulos.get(p.tarefa_id) ?? null,
      texto: p.redigido_em ? null : p.texto,
      em: p.created_at,
    })),
    ...propostas.map((p): Pendencia => ({
      tipo: "proposta",
      id: p.id,
      tarefa_id: p.tarefa_id,
      titulo: p.redigido_em ? null : p.titulo,
      papel_para_aprovar: papelParaAprovar(p.operacao),
      em: p.created_at,
    })),
    ...semConfirmacao.map((p): Pendencia => ({
      tipo: "sem_confirmacao",
      id: p.id,
      tarefa_id: p.tarefa_id,
      titulo: p.redigido_em ? null : p.titulo,
      em: p.created_at,
    })),
  ].sort((a, b) => Date.parse(a.em) - Date.parse(b.em));
}

async function emAndamento(
  admin: SupabaseClient,
  orgId: string,
  vivas: LinhaDeTarefa[],
): Promise<InicioDosTrabalhadores["trabalhando_agora"]> {
  const resumos = await montarResumos(admin, orgId, vivas);
  return Promise.all(
    resumos.map(async (t) => {
      const contar = async (situacoes?: string[]) => {
        let consulta = admin
          .from("trabalhadores_selecao")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", orgId)
          .eq("tarefa_id", t.id);
        consulta = situacoes ? consulta.in("situacao", situacoes) : consulta.neq("situacao", "fora");
        const { count, error } = await consulta;
        if (error) throw new Error(`trabalhadores_selecao: ${error.message}`);
        return count ?? 0;
      };
      const [a_ler, lidas, [execucao]] = await Promise.all([
        contar(),
        contar(["inteira", "parcial"]),
        ler<Array<{ iniciada_em: string | null }>>(
          admin
            .from("trabalhadores_execucoes")
            .select("iniciada_em")
            .eq("organization_id", orgId)
            .eq("tarefa_id", t.id)
            .in("situacao", ["rodando", "parando"])
            .limit(1),
          "trabalhadores_execucoes",
        ),
      ]);
      return { ...t, iniciada_em: execucao?.iniciada_em ?? null, lidas: a_ler ? lidas : null, a_ler: a_ler || null };
    }),
  );
}

async function tarefasDasEntregas(
  admin: SupabaseClient,
  orgId: string,
  entregas: Awaited<ReturnType<typeof entregasDasTarefas>>,
): Promise<InicioDosTrabalhadores["entregas"]> {
  const ids = unicos(entregas.map((e) => e.tarefa_id));
  if (ids.length === 0) return [];
  const tarefas = await ler<Array<{ id: string; titulo: string | null; trabalhador_id: string | null }>>(
    admin.from("trabalhadores_tarefas").select("id, titulo, trabalhador_id").eq("organization_id", orgId).in("id", ids),
    "trabalhadores_tarefas",
  );
  const nomes = await nomesDosTrabalhadores(admin, orgId, tarefas.map((t) => t.trabalhador_id));
  return entregas.map((e) => {
    const t = tarefas.find((x) => x.id === e.tarefa_id);
    return { ...e, tarefa_titulo: t?.titulo ?? null, trabalhador: referencia(t?.trabalhador_id ?? null, nomes) };
  });
}

async function mudancasDesde(admin: SupabaseClient, orgId: string, desde: string): Promise<Mudanca[]> {
  const [tarefas, eventos, medidas] = await Promise.all([
    ler<Array<{ id: string; titulo: string | null; situacao: SituacaoDaTarefa; motivo: MotivoDeEncerramento | null; encerrada_em: string }>>(
      admin
        .from("trabalhadores_tarefas")
        .select("id, titulo, situacao, motivo, encerrada_em")
        .eq("organization_id", orgId)
        .in("situacao", ["concluida", "falhou"])
        .gt("encerrada_em", desde)
        .order("encerrada_em", { ascending: false })
        .limit(50),
      "trabalhadores_tarefas",
    ),
    ler<Array<{ tipo: string; dados: { proposta_id?: string }; created_at: string }>>(
      admin
        .from("trabalhadores_eventos")
        .select("tipo, dados, created_at")
        .eq("organization_id", orgId)
        .in("tipo", ["item_aplicado", "item_revertido"])
        .gt("created_at", desde)
        .order("created_at", { ascending: false })
        .limit(500),
      "trabalhadores_eventos",
    ),
    ler<Array<{ tarefa_id: string; dados: { recomendacao?: string | null }; created_at: string }>>(
      admin
        .from("trabalhadores_eventos")
        .select("tarefa_id, dados, created_at")
        .eq("organization_id", orgId)
        .eq("tipo", "avaliacao_medida")
        .gt("created_at", desde)
        .order("created_at", { ascending: false })
        .limit(50),
      "trabalhadores_eventos",
    ),
  ]);
  const propostas = unicos(eventos.map((e) => e.dados.proposta_id ?? null));
  const medidasPorTarefa = unicos(medidas.map((m) => m.tarefa_id));
  const [titulosDasPropostas, titulosDasTarefas] = await Promise.all([
    propostas.length
      ? ler<Array<{ id: string; titulo: string; redigido_em: string | null }>>(
          admin.from("trabalhadores_propostas").select("id, titulo, redigido_em").eq("organization_id", orgId).in("id", propostas),
          "trabalhadores_propostas",
        )
      : [],
    medidasPorTarefa.length
      ? ler<Array<{ id: string; titulo: string | null }>>(
          admin.from("trabalhadores_tarefas").select("id, titulo").eq("organization_id", orgId).in("id", medidasPorTarefa),
          "trabalhadores_tarefas",
        )
      : [],
  ]);
  // Uma linha por proposta e desfecho, com o instante do último item.
  const porProposta = new Map<string, Mudanca>();
  for (const e of eventos) {
    const id = e.dados.proposta_id;
    const tipo = e.tipo === "item_aplicado" ? "proposta_aplicada" : "proposta_revertida";
    if (!id || porProposta.has(`${tipo}:${id}`)) continue;
    const p = titulosDasPropostas.find((x) => x.id === id);
    porProposta.set(`${tipo}:${id}`, { tipo, ref_id: id, titulo: p && !p.redigido_em ? p.titulo : null, em: e.created_at });
  }
  return [
    ...tarefas.map((t): Mudanca => ({
      tipo: t.situacao === "concluida" ? "tarefa_concluida" : "tarefa_falhou",
      ref_id: t.id,
      titulo: t.titulo,
      em: t.encerrada_em,
    })),
    ...porProposta.values(),
    ...medidas.map((m): Mudanca => ({
      tipo: m.dados.recomendacao === "reverter" || m.dados.recomendacao === "ajustar" ? "resultado_piorou" : "resultado_medido",
      ref_id: m.tarefa_id,
      titulo: titulosDasTarefas.find((t) => t.id === m.tarefa_id)?.titulo ?? null,
      em: m.created_at,
    })),
  ].sort((a, b) => Date.parse(b.em) - Date.parse(a.em));
}
