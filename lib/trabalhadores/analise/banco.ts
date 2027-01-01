import type { SupabaseClient } from "@supabase/supabase-js";

import { COLUNA_DA_MARCA_POR_TABELA } from "@/lib/supabase/sem-pessoal";
import { fusoUtilizavel } from "@/lib/tempo/fusos";

import type { ModoDeLeitura, TipoDeEvento, TipoDeVinculo } from "../contratos";

/** `admin` ignora RLS: toda consulta filtra `orgId`, que vem da execução ou da sessão, nunca do pedido. */
export interface CtxDaExecucao {
  admin: SupabaseClient;
  orgId: string;
  tarefaId: string;
  execucaoId: string;
  agora?: () => Date;
}

/** Recusa de regra: código fechado e frase de quem usa. Nunca carrega texto de cliente. */
export class RecusaDaAnalise extends Error {
  constructor(
    public readonly codigo: string,
    public readonly mensagem: string,
  ) {
    super(codigo);
    this.name = "RecusaDaAnalise";
  }
}

export interface ErroDoBanco {
  message: string;
  code?: string;
}

const APAGADO = "O texto foi apagado a pedido do cliente. Não dá mais para gravar nada aqui.";
/** O que o banco recusa (`trabalhadores_<codigo>`), na frase de quem usa. Código fora daqui é falha. */
const RECUSAS_DO_BANCO: Readonly<Record<string, string>> = {
  sem_trabalhador: "Nenhum trabalhador ativo da equipe faz este tipo de tarefa.",
  trabalhador_indisponivel: "Este trabalhador está pausado ou foi arquivado.",
  autor_sem_acesso: "Só gerentes e administradores usam os trabalhadores.",
  empresa_desligada: "Os trabalhadores estão desligados nesta empresa.",
  conta_de_outra_pessoa: "Este trabalhador usa a conta de outra pessoa, e só quem conectou a conta pode fazer isso. Escolha outro trabalhador.",
  alvo_fora: "Um dos clientes citados não pode mais ser usado aqui.",
  prova_nao_lida: "Só dá para citar mensagem que esta tarefa leu.",
  execucao_encerrada: "Esta execução já terminou. Encerre.",
  tarefa_redigida: APAGADO,
  achado_redigido: APAGADO,
};

/** Falha de leitura sobe: lista vazia seria lida como "não há nada". */
export async function ler<T>(onde: string, consulta: PromiseLike<{ data: unknown; error: ErroDoBanco | null }>): Promise<T> {
  const { data, error } = await consulta;
  if (!error) return data as T;
  const codigo = /^trabalhadores_([a-z0-9_]+)$/.exec(error.message)?.[1];
  const frase = codigo && RECUSAS_DO_BANCO[codigo];
  throw codigo && frase ? new RecusaDaAnalise(codigo, frase) : new Error(`${onde}: ${error.message}`);
}

export async function contar(
  onde: string,
  consulta: PromiseLike<{ count: number | null; error: ErroDoBanco | null }>,
): Promise<number> {
  const { count, error } = await consulta;
  if (error || count === null) throw new Error(`${onde}: ${error?.message ?? "sem contagem"}`);
  return count;
}

/**
 * O recorte de `createAdminClient({ semPessoal: true })` sobre um cliente já recebido: toda leitura das
 * tabelas com marca sai sem contato pessoal. É o que a tela de um gerente mostra.
 */
export function semPessoal(admin: SupabaseClient): SupabaseClient {
  return new Proxy(admin, {
    get(alvo, nome) {
      if (nome !== "from") {
        const valor = Reflect.get(alvo, nome) as unknown;
        return typeof valor === "function" ? valor.bind(alvo) : valor;
      }
      return (tabela: string) => {
        const consulta = alvo.from(tabela);
        const coluna = COLUNA_DA_MARCA_POR_TABELA.get(tabela);
        if (!coluna) return consulta;
        const select = consulta.select.bind(consulta) as unknown as (...a: unknown[]) => { eq(c: string, v: boolean): unknown };
        return { select: (...args: unknown[]) => select(...args).eq(coluna, false) };
      };
    },
  });
}

export interface TarefaDaAnalise {
  id: string;
  titulo: string | null;
  situacao: string;
  periodo_inicio: string | null;
  periodo_fim: string | null;
  modo_de_leitura: ModoDeLeitura | null;
  canal_id: string | null;
  pipeline_id: string | null;
  corte_em: string | null;
  /** Só na leitura contínua: desde quando se procurou conversa. O período da tarefa é o dos números, e não muda. */
  procurou_desde: string | null;
  /** Só na leitura contínua: até onde foi a leitura de que ela recomeçou. */
  leitura_anterior_em: string | null;
  rotina_id: string | null;
  trabalhador_id: string | null;
  /** A tarefa nasceu limitada. Sem o alvo do limite, ele foi apagado. */
  limitada_a_canal: boolean;
  limitada_a_funil: boolean;
}

export async function lerTarefa(admin: SupabaseClient, orgId: string, tarefaId: string): Promise<TarefaDaAnalise> {
  const tarefa = await ler<TarefaDaAnalise | null>(
    "tarefa",
    admin
      .from("trabalhadores_tarefas")
      .select("id, titulo, situacao, periodo_inicio, periodo_fim, modo_de_leitura, canal_id, pipeline_id, corte_em, procurou_desde, leitura_anterior_em, rotina_id, trabalhador_id, limitada_a_canal, limitada_a_funil")
      .eq("organization_id", orgId)
      .eq("id", tarefaId)
      .maybeSingle(),
  );
  if (!tarefa) throw new RecusaDaAnalise("tarefa_inexistente", "Esta tarefa não existe mais.");
  return tarefa;
}

/** De quem é o ponto da última leitura: da rotina, quando a tarefa vem de uma; senão, do trabalhador. */
export const quemLe = ({ rotina_id, trabalhador_id }: TarefaDaAnalise) =>
  rotina_id ? ({ coluna: "rotina_id", id: rotina_id } as const) : ({ coluna: "trabalhador_id", id: trabalhador_id } as const);

export async function fusoDaEmpresa(admin: SupabaseClient, orgId: string): Promise<string> {
  const empresa = await ler<{ timezone: string | null } | null>(
    "empresa",
    admin.from("organizations").select("timezone").eq("id", orgId).maybeSingle(),
  );
  return fusoUtilizavel(empresa?.timezone);
}

export async function registrarEvento(
  admin: SupabaseClient,
  orgId: string,
  tarefaId: string,
  execucaoId: string | null,
  tipo: TipoDeEvento,
  dados: Record<string, string | number | boolean | null>,
): Promise<void> {
  await ler(
    `evento ${tipo}`,
    admin.rpc("fn_trabalhadores_evento", {
      p_org: orgId, p_tarefa: tarefaId, p_execucao: execucaoId, p_tipo: tipo, p_ator: "servidor", p_ator_id: null, p_dados: dados,
    }),
  );
}

/** Os vínculos que levam a conversas: com algum, a leitura é só delas. */
export const vinculosDaLeitura = (admin: SupabaseClient, orgId: string, tarefaId: string) =>
  ler<{ tipo: TipoDeVinculo; alvo_id: string }[]>(
    "vínculos",
    admin
      .from("trabalhadores_vinculos").select("tipo, alvo_id").eq("organization_id", orgId).eq("tarefa_id", tarefaId)
      .in("tipo", ["conversa", "contato", "negocio"]),
  );

/** As conversas a que os vínculos da tarefa levam, sem conferir ainda quem pode entrar. */
export async function conversasDosVinculos(
  admin: SupabaseClient,
  orgId: string,
  vinculos: readonly { tipo: TipoDeVinculo; alvo_id: string }[],
): Promise<string[]> {
  const dos = (tipo: TipoDeVinculo) => vinculos.filter((v) => v.tipo === tipo).map((v) => v.alvo_id);
  const conversas = dos("conversa");
  const contatos = dos("contato");
  // Uma tarefa tem até 200 vínculos (`LIMITES.itensPorLote`): cabem em dois lotes de 100.
  const negocios = dos("negocio");
  for (let i = 0; i < negocios.length; i += 100) {
    const leads = await ler<{ contact_id: string | null }[]>(
      "negócios da tarefa",
      admin.from("crm_leads").select("contact_id").eq("organization_id", orgId).in("id", negocios.slice(i, i + 100)),
    );
    contatos.push(...leads.flatMap((l) => l.contact_id ?? []));
  }
  const unicos = [...new Set(contatos)];
  for (let i = 0; i < unicos.length; i += 100) {
    const linhas = await ler<{ id: string }[]>(
      "conversas dos contatos",
      admin
        .from("conversations").select("id").eq("organization_id", orgId).eq("is_group", false)
        .in("contact_id", unicos.slice(i, i + 100)).order("id"),
    );
    conversas.push(...linhas.map((l) => l.id));
  }
  return [...new Set(conversas)];
}
