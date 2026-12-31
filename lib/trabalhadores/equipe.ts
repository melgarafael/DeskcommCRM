import type { SupabaseClient } from "@supabase/supabase-js";

import { temPrecoNoMotor } from "@/lib/agent-engine/edge/llm/pricing";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

import { type Autonomia, type Funcao, type Modalidade, type Programa } from "./contratos";
import { ErroDeTrabalhador, ler } from "./modulo";
import { ferramentasDasFuncoes, rotuloDaFerramenta } from "./perfis";
import type { CriarTrabalhador, MudarTrabalhador, RevisaoDoTrabalhador, Trabalhador, TrabalhadorExportado } from "./respostas";
import { referencia, unicos } from "./tarefas";

const CAMPOS_EXPORTADOS = [
  "nome",
  "funcoes",
  "missao",
  "instrucoes",
  "ferramentas",
  "autonomia",
  "programa",
  "modalidade",
  "modelo",
  "limite_por_dia",
  "minutos_por_execucao",
  "chamadas_por_execucao",
  "custo_por_execucao_centavos",
  "custo_por_mes_centavos",
] as const;
const COLUNAS = `id, ${CAMPOS_EXPORTADOS.join(", ")}, situacao, conta_id, revisao, modelo_de_origem, arquivado_em, updated_at, created_at`;

interface LinhaDaEquipe {
  id: string;
  nome: string;
  situacao: "ativo" | "pausado";
  funcoes: Funcao[];
  missao: string | null;
  instrucoes: string | null;
  ferramentas: string[] | null;
  autonomia: Autonomia;
  programa: Programa;
  modalidade: Modalidade;
  modelo: string | null;
  conta_id: string | null;
  limite_por_dia: number;
  minutos_por_execucao: number;
  chamadas_por_execucao: number;
  custo_por_execucao_centavos: number;
  custo_por_mes_centavos: number;
  revisao: number;
  modelo_de_origem: string | null;
  arquivado_em: string | null;
  updated_at: string;
  created_at: string;
}

async function lerTrabalhador(admin: SupabaseClient, orgId: string, id: string): Promise<LinhaDaEquipe> {
  const linha = await ler<LinhaDaEquipe | null>(
    admin.from("trabalhadores_equipe").select(COLUNAS).eq("organization_id", orgId).eq("id", id).maybeSingle(),
    "trabalhadores_equipe",
  );
  if (!linha) throw new ErroDeTrabalhador("nao_encontrado");
  return linha;
}

async function contar(consulta: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const { count, error } = await consulta;
  if (error) throw new Error(`trabalhadores_tarefas: ${error.message}`);
  return count ?? 0;
}

/** A equipe, com os arquivados no fim. */
export async function listarEquipe(admin: SupabaseClient, orgId: string, t: (texto: string) => string): Promise<Trabalhador[]> {
  const linhas = await ler<LinhaDaEquipe[]>(
    admin
      .from("trabalhadores_equipe")
      .select(COLUNAS)
      .eq("organization_id", orgId)
      .order("created_at", { ascending: true })
      .limit(200),
    "trabalhadores_equipe",
  );
  const [revisoes, julgados, contagens] = await Promise.all([
    revisoesDaEquipe(admin, orgId, linhas),
    achadosJulgados(admin, orgId),
    Promise.all(
      linhas.map(async (l) => {
        const dele = () =>
          admin
            .from("trabalhadores_tarefas")
            .select("id", { count: "exact", head: true })
            .eq("organization_id", orgId)
            .eq("trabalhador_id", l.id);
        const [tarefas_concluidas, em_andamento] = await Promise.all([
          contar(dele().eq("situacao", "concluida")),
          contar(dele().not("situacao", "in", "(concluida,falhou,cancelada)")),
        ]);
        return { tarefas_concluidas, em_andamento };
      }),
    ),
  ]);
  return linhas
    .map((l, i): Trabalhador => {
      const { situacao, updated_at, created_at: _criada, ...resto } = l;
      return {
        ...resto,
        ativo: situacao === "ativo",
        atualizado_em: updated_at,
        ferramentas_do_perfil: ferramentasDasFuncoes(l.funcoes).map((nome) => ({ nome, rotulo: t(rotuloDaFerramenta(nome)) })),
        revisoes: revisoes.get(l.id) ?? [],
        numeros: { ...contagens[i]!, ...(julgados.get(l.id) ?? { achados_confirmados: null, achados_corrigidos: null }) },
      };
    })
    .sort((a, b) => Number(a.arquivado_em !== null) - Number(b.arquivado_em !== null));
}

const REVISOES_NA_TELA = 10;

async function revisoesDaEquipe(admin: SupabaseClient, orgId: string, equipe: LinhaDaEquipe[]): Promise<Map<string, RevisaoDoTrabalhador[]>> {
  const linhas = (
    await Promise.all(
      equipe.map((l) =>
        ler<Array<{ trabalhador_id: string; numero: number; conteudo: Record<string, unknown>; autor: string | null; created_at: string }>>(
          admin
            .from("trabalhadores_equipe_revisoes")
            .select("trabalhador_id, numero, conteudo, autor, created_at")
            .eq("organization_id", orgId)
            .eq("trabalhador_id", l.id)
            .order("numero", { ascending: false })
            .limit(REVISOES_NA_TELA + 1),
          "trabalhadores_equipe_revisoes",
        ),
      ),
    )
  ).flat();
  const pessoas = await nomesDosAtendentesCom(admin, orgId, linhas.map((l) => l.autor));
  const porTrabalhador = new Map<string, RevisaoDoTrabalhador[]>();
  for (const { id } of equipe) {
    const dele = linhas.filter((l) => l.trabalhador_id === id);
    porTrabalhador.set(
      id,
      dele.slice(0, REVISOES_NA_TELA).map((r, i) => {
        const anterior = dele[i + 1]?.conteudo;
        const mudou = (campo: string) => JSON.stringify(anterior?.[campo]) !== JSON.stringify(r.conteudo[campo]);
        return {
          numero: r.numero,
          autor: referencia(r.autor, pessoas),
          criada_em: r.created_at,
          campos: anterior ? Object.keys(r.conteudo).filter(mudou) : [],
        };
      }),
    );
  }
  return porTrabalhador;
}

type Julgados = { achados_confirmados: number; achados_corrigidos: number };

/** Quantos achados as pessoas confirmaram ou corrigiram, por trabalhador. Sem resposta nenhuma, sem número. */
async function achadosJulgados(admin: SupabaseClient, orgId: string): Promise<Map<string, Julgados>> {
  // ponytail: as 1.000 respostas mais recentes; passar disso pede uma contagem no banco.
  const correcoes = await ler<Array<{ achado_id: string; confere: boolean }>>(
    admin
      .from("trabalhadores_correcoes")
      .select("achado_id, confere")
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .limit(1000),
    "trabalhadores_correcoes",
  );
  const subir = async (tabela: string, coluna: string, ids: string[]): Promise<Map<string, string>> => {
    const mapa = new Map<string, string>();
    for (let i = 0; i < ids.length; i += 100) {
      const linhas = await ler<Array<Record<string, string | null>>>(
        admin.from(tabela).select(`id, ${coluna}`).eq("organization_id", orgId).in("id", ids.slice(i, i + 100)),
        tabela,
      );
      for (const l of linhas) if (l.id && l[coluna]) mapa.set(l.id, l[coluna]);
    }
    return mapa;
  };
  const relatorio = await subir("trabalhadores_achados", "relatorio_id", unicos(correcoes.map((c) => c.achado_id)));
  const execucao = await subir("trabalhadores_relatorios", "execucao_id", unicos([...relatorio.values()]));
  const tarefa = await subir("trabalhadores_execucoes", "tarefa_id", unicos([...execucao.values()]));
  const trabalhador = await subir("trabalhadores_tarefas", "trabalhador_id", unicos([...tarefa.values()]));

  const total = new Map<string, Julgados>();
  const vistos = new Set<string>();
  for (const c of correcoes) {
    // Vale a resposta mais nova de cada achado.
    if (vistos.has(c.achado_id)) continue;
    vistos.add(c.achado_id);
    const quem = trabalhador.get(tarefa.get(execucao.get(relatorio.get(c.achado_id) ?? "") ?? "") ?? "");
    if (!quem) continue;
    const soma = total.get(quem) ?? { achados_confirmados: 0, achados_corrigidos: 0 };
    soma[c.confere ? "achados_confirmados" : "achados_corrigidos"] += 1;
    total.set(quem, soma);
  }
  return total;
}

/** Programa e forma de conexão andam juntos, e a conta escolhida precisa ser desse par. */
async function conferirConexao(
  admin: SupabaseClient,
  orgId: string,
  autor: string,
  c: { programa: Programa; modalidade: Modalidade; modelo: string | null; conta_id: string | null },
): Promise<void> {
  if ((c.programa === "simulado") !== (c.modalidade === "simulada")) throw new ErroDeTrabalhador("combinacao_invalida");
  if (c.modalidade === "chave" && c.modelo && !temPrecoNoMotor(c.modelo)) throw new ErroDeTrabalhador("modelo_sem_preco");
  if (!c.conta_id) return;
  const conta = await ler<{ programa: Programa; modalidade: Modalidade; titular: string } | null>(
    admin
      .from("trabalhadores_contas")
      .select("programa, modalidade, titular")
      .eq("organization_id", orgId)
      .eq("id", c.conta_id)
      .maybeSingle(),
    "trabalhadores_contas",
  );
  if (conta?.programa !== c.programa || conta.modalidade !== c.modalidade) throw new ErroDeTrabalhador("combinacao_invalida");
  if (conta.modalidade === "conta" && conta.titular !== autor) throw new ErroDeTrabalhador("conta_de_outra_pessoa", conta.titular);
}

export async function criarTrabalhador(
  admin: SupabaseClient,
  orgId: string,
  autor: string,
  dados: CriarTrabalhador,
  modeloDeOrigem: string | null = null,
): Promise<string> {
  const programa = dados.programa ?? "claude_code";
  const modalidade = dados.modalidade ?? (programa === "simulado" ? "simulada" : "conta");
  await conferirConexao(admin, orgId, autor, { programa, modalidade, modelo: dados.modelo ?? null, conta_id: dados.conta_id ?? null });
  const linha = await ler<{ id: string }>(
    admin
      .from("trabalhadores_equipe")
      .insert({
        ...dados,
        funcoes: unicos(dados.funcoes),
        programa,
        modalidade,
        organization_id: orgId,
        modelo_de_origem: modeloDeOrigem,
        criada_por: autor,
        alterada_por: autor,
      })
      .select("id")
      .single(),
    "trabalhadores_equipe",
  );
  return linha.id;
}

/** `revisao` é a que a tela mostrava. Se outra pessoa salvou no meio, nada é gravado. */
export async function mudarTrabalhador(
  admin: SupabaseClient,
  orgId: string,
  autor: string,
  id: string,
  { revisao, ativo, arquivado, ...campos }: MudarTrabalhador,
): Promise<void> {
  const atual = await lerTrabalhador(admin, orgId, id);
  if (campos.programa || campos.modalidade || campos.modelo || campos.conta_id !== undefined) {
    const programa = campos.programa ?? atual.programa;
    const modalidade = campos.modalidade ?? atual.modalidade;
    const mudouDePar = programa !== atual.programa || modalidade !== atual.modalidade;
    // A conta do par antigo não serve ao novo.
    if (mudouDePar && campos.conta_id === undefined) campos.conta_id = null;
    const conta_id = campos.conta_id === undefined ? atual.conta_id : campos.conta_id;
    await conferirConexao(admin, orgId, conta_id === atual.conta_id ? await titularDe(admin, orgId, conta_id, autor) : autor, {
      programa,
      modalidade,
      modelo: campos.modelo === undefined ? atual.modelo : campos.modelo,
      conta_id,
    });
  }
  const gravadas = await ler<unknown[]>(
    admin
      .from("trabalhadores_equipe")
      .update({
        ...campos,
        ...(ativo === undefined ? {} : { situacao: ativo ? "ativo" : "pausado" }),
        ...(arquivado === undefined ? {} : { arquivado_em: arquivado ? new Date().toISOString() : null }),
        alterada_por: autor,
      })
      .eq("organization_id", orgId)
      .eq("id", id)
      .eq("revisao", revisao)
      .select("id"),
    "trabalhadores_equipe",
  );
  if (gravadas.length === 0) throw new ErroDeTrabalhador("revisao_mudou");
}

/** Quem edita o nome de um trabalhador não precisa ser o dono da conta que ele já usava. */
async function titularDe(admin: SupabaseClient, orgId: string, contaId: string | null, autor: string): Promise<string> {
  if (!contaId) return autor;
  const conta = await ler<{ titular: string } | null>(
    admin.from("trabalhadores_contas").select("titular").eq("organization_id", orgId).eq("id", contaId).maybeSingle(),
    "trabalhadores_contas",
  );
  return conta?.titular ?? autor;
}

export async function clonarTrabalhador(admin: SupabaseClient, orgId: string, autor: string, id: string): Promise<string> {
  const l = await lerTrabalhador(admin, orgId, id);
  const { trabalhador } = exportado(l);
  return criarTrabalhador(admin, orgId, autor, { ...trabalhador, nome: nomeDaCopia(l.nome) }, l.modelo_de_origem);
}

const nomeDaCopia = (nome: string) => `${nome.slice(0, 56)} (2)`;

/** Só a configuração: sem id, conta, autor, tarefa nem texto de cliente. */
function exportado(l: LinhaDaEquipe): TrabalhadorExportado {
  return {
    formato: "trabalhador-de-ia",
    versao: 1,
    trabalhador: Object.fromEntries(CAMPOS_EXPORTADOS.map((campo) => [campo, l[campo]])) as TrabalhadorExportado["trabalhador"],
  };
}

export async function exportarTrabalhador(admin: SupabaseClient, orgId: string, id: string): Promise<TrabalhadorExportado> {
  return exportado(await lerTrabalhador(admin, orgId, id));
}

/**
 * Arquivo de fora não chega ligado nem com poder: entra pausado, no máximo preparando mudanças, e quem
 * importa confere antes de ligar.
 */
export async function importarTrabalhador(
  admin: SupabaseClient,
  orgId: string,
  autor: string,
  { trabalhador }: TrabalhadorExportado,
): Promise<string> {
  const { conta_id: _conta, ...dados } = trabalhador;
  const id = await criarTrabalhador(admin, orgId, autor, {
    ...dados,
    autonomia: Math.min(dados.autonomia ?? 2, 2) as Autonomia,
  });
  await mudarTrabalhador(admin, orgId, autor, id, { revisao: 1, ativo: false });
  return id;
}

