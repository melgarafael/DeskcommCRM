import type { SupabaseClient } from "@supabase/supabase-js";

import { buscaEmLotes, IDS_POR_LOTE } from "@/lib/supabase/em-lotes";
import { lerPaginado } from "@/lib/supabase/pagina";

import type { quemLe } from "./banco";
import { mensagensLegiveis, pontosDe, vemDepois, type Ponto } from "./mensagens";

type Leitor = ReturnType<typeof quemLe>;
/** `inicio` e `fim`: fora da leitura contínua, o que foi enviado fora do período não foi entregue. */
interface Trecho {
  /** Até quando vai a leitura que a tarefa fez: ela só escolheu e leu depois deste instante. */
  corte: string;
  de: Ponto;
  ate: Ponto;
  inicio: string | null;
  fim: string | null;
}
export type Enviada = Ponto & { sent_at: string };

/** Teto de páginas: passar dele é falha, nunca lista cortada. */
const PAGINAS = 200;

/** O que quem lê já leu de cada conversa, só em análise entregue e escolhida depois de `desde`. */
export async function trechosLidos(
  admin: SupabaseClient, orgId: string, leitor: Leitor, conversas: readonly string[], desde: string,
): Promise<Map<string, Trecho[]>> {
  let leituras: { execucao_id: string; conversation_id: string; primeira_id: string | null; ultima_id: string | null }[] = [];
  for (let i = 0; i < conversas.length; i += IDS_POR_LOTE) {
    const { linhas, truncado, erro } = await lerPaginado<(typeof leituras)[number]>(
      (de, ate, contar) =>
        admin
          .from("trabalhadores_leituras")
          .select("execucao_id, conversation_id, primeira_id, ultima_id", contar ? { count: "exact" } : undefined)
          .eq("organization_id", orgId).in("conversation_id", conversas.slice(i, i + IDS_POR_LOTE)).gte("lida_em", desde)
          .order("id").range(de, ate),
      PAGINAS,
    );
    if (erro || truncado) throw new Error(`o que já foi lido: ${erro ?? "leituras demais"}`);
    leituras = leituras.concat(linhas);
  }
  const buscar = async <T>(ids: string[], consulta: Parameters<typeof buscaEmLotes<T>>[1]): Promise<T[]> => {
    const { data, error } = await buscaEmLotes<T>([...new Set(ids)], consulta);
    if (error) throw new Error(`o que já foi lido: ${error.message}`);
    return data;
  };
  const execucoes = await buscar<{ id: string; tarefa_id: string }>(leituras.map((l) => l.execucao_id), (lote) =>
    admin.from("trabalhadores_execucoes").select("id, tarefa_id").eq("organization_id", orgId).in("id", lote),
  );
  const tarefas = await buscar<{ id: string; corte_em: string; modo_de_leitura: string | null; periodo_inicio: string | null; periodo_fim: string | null }>(
    execucoes.map((e) => e.tarefa_id),
    (lote) => {
      const consulta = admin
        .from("trabalhadores_tarefas").select("id, corte_em, modo_de_leitura, periodo_inicio, periodo_fim")
        .eq("organization_id", orgId).eq(leitor.coluna, leitor.id).gt("corte_em", desde).in("id", lote);
      return leitor.coluna === "trabalhador_id" ? consulta.is("rotina_id", null) : consulta;
    },
  );
  const entregas = await buscar<{ tarefa_id: string }>(tarefas.map((t) => t.id), (lote) =>
    admin.from("trabalhadores_entregas").select("tarefa_id").eq("organization_id", orgId).eq("tipo", "analise").in("tarefa_id", lote),
  );
  const entregues = new Set(entregas.map((e) => e.tarefa_id));
  const tarefaDe = new Map(tarefas.filter((t) => entregues.has(t.id)).map((t) => [t.id, t]));
  const daExecucao = new Map(execucoes.map((e) => [e.id, tarefaDe.get(e.tarefa_id)]));
  const valem = leituras.filter((l) => daExecucao.get(l.execucao_id));
  const pontos = await pontosDe(admin, orgId, valem.flatMap((l) => [l.primeira_id, l.ultima_id]).filter((id) => id !== null));

  const trechos = new Map<string, Trecho[]>();
  for (const l of valem) {
    const tarefa = daExecucao.get(l.execucao_id)!;
    const [de, ate] = [l.primeira_id && pontos.get(l.primeira_id), l.ultima_id && pontos.get(l.ultima_id)];
    if (!de || !ate) continue;
    const continua = tarefa.modo_de_leitura === "continua";
    const trecho = {
      corte: tarefa.corte_em, de, ate, inicio: continua ? null : tarefa.periodo_inicio, fim: continua ? null : tarefa.periodo_fim,
    };
    trechos.set(l.conversation_id, [...(trechos.get(l.conversation_id) ?? []), trecho]);
  }
  return trechos;
}

export const foiLida = (trechos: readonly Trecho[] | undefined, m: Enviada): boolean =>
  (trechos ?? []).some(
    (t) =>
      !vemDepois(t.de, m) && !vemDepois(m, t.ate) &&
      (t.inicio === null || Date.parse(m.sent_at) >= Date.parse(t.inicio)) && (t.fim === null || Date.parse(m.sent_at) < Date.parse(t.fim)),
  );

/** Conversa que uma leitura entregue escolheu e não terminou: de onde ela começaria e até onde iria. */
export interface Sobra {
  conversation_id: string;
  desde: string;
  corte: string;
}
const emTexto = (instante: number) => new Date(instante).toISOString();
/** Sem `Math.min(...lista)`: lista grande não cabe nos argumentos de uma chamada. */
const menor = (instantes: readonly number[]) => instantes.reduce((a, b) => Math.min(a, b));
const maior = (instantes: readonly number[]) => instantes.reduce((a, b) => Math.max(a, b));

/**
 * Guarda em `porConversa` só a sobra que acrescenta algo. Recebe da leitura mais nova para a mais antiga: a mais nova que
 * começa no mesmo ponto ou antes já cobre a antiga, porque o que ninguém leu depois da antiga também não foi lido depois dela.
 */
export function guardarSobra(porConversa: Map<string, Sobra[]>, sobra: Sobra): void {
  const guardadas = porConversa.get(sobra.conversation_id);
  if (!guardadas) porConversa.set(sobra.conversation_id, [sobra]);
  // Cada uma guardada começa antes da anterior: a última é a que começa primeiro.
  else if (Date.parse(sobra.desde) < Date.parse(guardadas.at(-1)!.desde)) guardadas.push(sobra);
}

/**
 * Das sobras, o que ainda falta: a conversa e a hora da primeira mensagem dela que nenhuma leitura escolhida DEPOIS da sobra
 * leu. A de antes não conta, mesmo que tenha lido a mesma mensagem: pode não ter visto a edição, o apagamento ou a atrasada.
 * Começar da primeira que falta faz a conversa enorme andar um pedaço por rodada.
 */
export async function aindaSemLer(
  admin: SupabaseClient, orgId: string, leitor: Leitor, sobras: readonly Sobra[], paginas = PAGINAS,
): Promise<Map<string, string>> {
  const falta = new Map<string, string>();
  if (sobras.length === 0) return falta;
  const conversas = [...new Set(sobras.map((s) => s.conversation_id))];
  const trechos = await trechosLidos(admin, orgId, leitor, conversas, emTexto(menor(sobras.map((s) => Date.parse(s.corte)))));
  const porConversa = new Map<string, { desde: number; corte: number; depois: Trecho[] }[]>();
  for (const s of sobras) {
    const [desde, corte] = [Date.parse(s.desde), Date.parse(s.corte)];
    const depois = (trechos.get(s.conversation_id) ?? []).filter((t) => Date.parse(t.corte) > corte);
    porConversa.set(s.conversation_id, [...(porConversa.get(s.conversation_id) ?? []), { desde, corte, depois }]);
  }
  for (let i = 0; i < conversas.length; i += IDS_POR_LOTE) {
    const lote = conversas.slice(i, i + IDS_POR_LOTE);
    const doLote = lote.flatMap((c) => porConversa.get(c)!);
    const { linhas, truncado, erro } = await lerPaginado<Enviada & { conversation_id: string }>(
      (de, ate, contar) =>
        mensagensLegiveis(admin, orgId, "id, conversation_id, created_at, sent_at", contar)
          .in("conversation_id", lote).in("direction", ["inbound", "outbound"])
          .gte("created_at", emTexto(menor(doLote.map((s) => s.desde)))).lt("created_at", emTexto(maior(doLote.map((s) => s.corte))))
          .order("created_at").order("id").range(de, ate)
          .returns<(Enviada & { conversation_id: string })[]>(),
      paginas,
    );
    if (erro) throw new Error(`conversas sem terminar: ${erro}`);
    for (const m of linhas) {
      const em = Date.parse(m.created_at);
      if (falta.has(m.conversation_id)) continue;
      if (porConversa.get(m.conversation_id)!.some((s) => em >= s.desde && em < s.corte && !foiLida(s.depois, m))) falta.set(m.conversation_id, emTexto(em));
    }
    if (!truncado) continue;
    // Mensagem demais para conferir: na dúvida, volta tudo o que vem depois da última conferida.
    const ultima = Date.parse(linhas.at(-1)!.created_at);
    for (const c of lote) {
      const abertas = porConversa.get(c)!.filter((s) => s.corte > ultima);
      if (!falta.has(c) && abertas.length > 0) falta.set(c, emTexto(Math.max(ultima, menor(abertas.map((s) => s.desde)))));
    }
  }
  return falta;
}
