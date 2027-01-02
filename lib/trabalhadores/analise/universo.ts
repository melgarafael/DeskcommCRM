import { createHash } from "node:crypto";

import { diaNoFuso } from "@/lib/operacao/regras";
import { buscaEmLotes, IDS_POR_LOTE } from "@/lib/supabase/em-lotes";
import { lerPaginado, TAMANHO_DA_PAGINA } from "@/lib/supabase/pagina";

import { conversasAoAlcance, recorteDe } from "../ferramentas/alcance";
import { LIMITES, type ModoDeLeitura } from "../contratos";
import { periodoDaTarefa } from "../metricas/medir";
import {
  conversasDosVinculos, fusoDaEmpresa, ler, lerTarefa, quemLe, RecusaDaAnalise, registrarEvento, type CtxDaExecucao, type TarefaDaAnalise,
  vinculosDaLeitura,
} from "./banco";
import { aindaSemLer, foiLida, guardarSobra, type Sobra, trechosLidos, type Enviada } from "./lidas";
import {
  antesDoMarco, ID_ZERO, impressaoDe, mensagensLegiveis, SOBREPOSICAO_MS, vemDepois, type Ponto, type Vista,
} from "./mensagens";

/** `created_at` é o início da transação: espera as que ainda estão sendo gravadas. */
export const FOLGA_MS = 3 * 60_000;
const DIA_MS = 86_400_000;
/** Quanto a hora de envio pode ser anterior à entrada no banco. */
const DIAS_DE_ATRASO = 7;
/** O teto da própria função oficial. */
const TETO_DO_UNIVERSO = 20_000;
const PAGINAS_DO_UNIVERSO = TETO_DO_UNIVERSO / TAMANHO_DA_PAGINA + 1;
/** Até quantos dias a leitura contínua volta para retomar de onde parou. O que ficar antes aparece na cobertura. */
export const DIAS_DE_RETOMADA = 30;

interface Candidata {
  conversation_id: string;
  /** Primeira mensagem do período: dá a ordem e o dia da amostra. */
  em: string;
  /** Leitura contínua: de onde continuar. */
  desde?: Ponto;
}
type NoPeriodo = Vista & Enviada & { conversation_id: string };
interface Janela {
  /** Desde quando se procura. Na leitura contínua pode ser antes do período da tarefa. */
  inicio: string;
  fim: string;
  corte: string;
}

const periodoGrande = () =>
  new RecusaDaAnalise("periodo_grande_demais", "O período tem conversas demais para uma análise só. Peça um período menor.");

/**
 * Congela, uma vez por tarefa, quais conversas ela vai ler e até que instante. O banco grava a seleção e o
 * corte juntos: de chamadas ao mesmo tempo vale a primeira, e as outras recebem o que ela gravou.
 */
export async function prepararSelecao(ctx: CtxDaExecucao): Promise<TarefaDaAnalise> {
  const { admin, orgId, tarefaId } = ctx;
  const tarefa = await lerTarefa(admin, orgId, tarefaId);
  const recorte = recorteDe(tarefa);
  if (tarefa.corte_em) return tarefa;

  const agora = (ctx.agora?.() ?? new Date()).getTime();
  const vinculos = await vinculosDaLeitura(admin, orgId, tarefaId);
  const ligadas = await conversasDosVinculos(admin, orgId, vinculos);
  const pedido: ModoDeLeitura = tarefa.modo_de_leitura ?? "rapida";
  const modo: ModoDeLeitura = vinculos.length > 0 ? "completa" : pedido;
  const fuso = await fusoDaEmpresa(admin, orgId);
  // O mesmo período nos números, antes e depois de começar a ler. Na contínua a procura pode começar antes dele, sem mudá-lo.
  const { de, ate } = await periodoDaTarefa(ctx, tarefa, fuso, new Date(agora));
  const janela: Janela = { inicio: de, fim: ate, corte: new Date(agora - FOLGA_MS).toISOString() };

  let candidatas: Candidata[];
  let anterior: string | null = null;
  if (vinculos.length > 0) candidatas = ligadas.map((conversation_id) => ({ conversation_id, em: janela.inicio }));
  else if (modo === "continua") ({ candidatas, anterior } = await retomar(ctx, tarefa, janela));
  else candidatas = await comEntrada(ctx, janela);
  const podem = await conversasAoAlcance(ctx, candidatas.map((c) => c.conversation_id), recorte);
  const linhas = montarSelecao(candidatas.filter((c) => podem.has(c.conversation_id)), modo, tarefaId, fuso);

  // A gravação põe o período na tarefa. A marca vem antes dela, para ele nunca passar por pedido de alguém.
  if (!tarefa.periodo_inicio) await registrarEvento(admin, orgId, tarefaId, ctx.execucaoId, "ferramenta_chamada", { sem_data: true });
  await ler(
    "seleção",
    admin.rpc("fn_trabalhadores_gravar_selecao", {
      p_org: orgId, p_tarefa: tarefaId, p_linhas: linhas,
      p_corte: janela.corte, p_inicio: de, p_fim: ate, p_modo: modo,
      p_procurou_desde: modo === "continua" ? janela.inicio : null, p_leitura_anterior: anterior,
    }),
  );
  return lerTarefa(admin, orgId, tarefaId);
}

/** Conversas com fala de cliente no período, pela função oficial que a Operação do dia usa. */
async function comEntrada({ admin, orgId }: CtxDaExecucao, janela: Janela): Promise<Candidata[]> {
  const { linhas, truncado, erro } = await lerPaginado<{ conversation_id: string; primeira_entrada: string; entradas: number }>(
    (inicio, fim, contar) =>
      admin
        .rpc(
          "fn_operacao_conversas_com_entrada",
          { p_org: orgId, p_inicio: janela.inicio, p_fim: janela.fim, p_limite: TETO_DO_UNIVERSO },
          { count: contar ? "exact" : undefined },
        )
        .order("primeira_entrada")
        .order("conversation_id")
        .range(inicio, fim),
    PAGINAS_DO_UNIVERSO,
  );
  if (erro) throw new Error(`conversas do período: ${erro}`);
  if (truncado || linhas.length >= TETO_DO_UNIVERSO) throw periodoGrande();
  const semFala = await contarSemFala(admin, orgId, linhas.map((l) => l.conversation_id), janela);
  return linhas
    .filter((l) => l.entradas > (semFala.get(l.conversation_id) ?? 0))
    .map((l) => ({ conversation_id: l.conversation_id, em: l.primeira_entrada }));
}

/** Quantas das entradas de cada conversa não são fala lida nesta análise. */
async function contarSemFala(admin: CtxDaExecucao["admin"], orgId: string, ids: string[], janela: Janela): Promise<Map<string, number>> {
  const total = new Map<string, number>();
  for (let i = 0; i < ids.length; i += IDS_POR_LOTE) {
    const lote = ids.slice(i, i + IDS_POR_LOTE);
    const { linhas, truncado, erro } = await lerPaginado<{ conversation_id: string }>(
      (inicio, fim, contar) =>
        admin
          .from("messages")
          .select("conversation_id", contar ? { count: "exact" } : undefined)
          .eq("organization_id", orgId)
          .eq("direction", "inbound")
          .in("conversation_id", lote)
          .gte("sent_at", janela.inicio)
          .lt("sent_at", janela.fim)
          .or(`metadata->>historico_importado.eq.true,type.in.(reaction,system),created_at.gte.${janela.corte}`)
          .order("sent_at")
          .order("id")
          .range(inicio, fim),
      PAGINAS_DO_UNIVERSO,
    );
    if (erro) throw new Error(`entradas sem fala: ${erro}`);
    if (truncado) throw periodoGrande();
    for (const l of linhas) total.set(l.conversation_id, (total.get(l.conversation_id) ?? 0) + 1);
  }
  return total;
}

interface LeituraAnterior {
  id: string;
  corte_em: string;
  canal_id: string | null;
  pipeline_id: string | null;
  limitada_a_canal: boolean;
  limitada_a_funil: boolean;
}

/**
 * As leituras contínuas entregues da mesma série (a rotina, ou o trabalhador fora de rotina), da mais nova para a mais
 * antiga, e a de que esta recomeça. A que olhou tudo o que esta olha encerra a procura. Antes de chegar a ela, ou se não há
 * nenhuma, contam a última da série e a última de cada recorte que divide conversas com o desta, e vale a mais antiga delas.
 */
async function deOndeRecomecar(admin: CtxDaExecucao["admin"], orgId: string, tarefa: TarefaDaAnalise, antesDe: string) {
  const leitor = quemLe(tarefa);
  let consulta = admin
    .from("trabalhadores_tarefas").select("id, corte_em, canal_id, pipeline_id, limitada_a_canal, limitada_a_funil")
    .eq("organization_id", orgId).eq(leitor.coluna, leitor.id).eq("modo_de_leitura", "continua").neq("id", tarefa.id).lt("corte_em", antesDe);
  if (leitor.coluna === "trabalhador_id") consulta = consulta.is("rotina_id", null);
  // ponytail: procura entre as 200 últimas; se nenhuma delas entregou, vale o período da tarefa.
  const feitas = await ler<LeituraAnterior[]>("leituras da série", consulta.order("corte_em", { ascending: false }).limit(200));
  const entregas = await buscaEmLotes<{ tarefa_id: string }>(feitas.map((f) => f.id), (lote) =>
    admin.from("trabalhadores_entregas").select("tarefa_id").eq("organization_id", orgId).eq("tipo", "analise").in("tarefa_id", lote),
  );
  if (entregas.error) throw new Error(`entregas da série: ${entregas.error.message}`);
  const comEntrega = new Set(entregas.data.map((e) => e.tarefa_id));
  const entregues = feitas.filter((f) => comEntrega.has(f.id));

  // Limitada e sem o alvo: o canal ou o funil foi apagado, e não se sabe mais o que ela olhou.
  const mesmoCanal = (f: LeituraAnterior) => !f.limitada_a_canal || (f.canal_id !== null && f.canal_id === tarefa.canal_id);
  const mesmoFunil = (f: LeituraAnterior) => !f.limitada_a_funil || (f.pipeline_id !== null && f.pipeline_id === tarefa.pipeline_id);
  let ponto: LeituraAnterior | undefined;
  const recortes = new Set<string>();
  for (const f of entregues) {
    const divide = (mesmoCanal(f) || tarefa.canal_id === null) && (mesmoFunil(f) || tarefa.pipeline_id === null);
    const recorte = JSON.stringify([f.limitada_a_canal, f.canal_id, f.limitada_a_funil, f.pipeline_id]);
    if (!ponto || (divide && !recortes.has(recorte))) ponto = f;
    recortes.add(recorte);
    if (mesmoCanal(f) && mesmoFunil(f)) break;
  }
  return { entregues, ponto };
}

/**
 * A contínua recomeça de onde a anterior parou, mesmo que rodadas tenham faltado ou o recorte tenha mudado, e leva junto o
 * que qualquer leitura da série escolheu e nenhuma depois dela leu. `janela.inicio` passa a dizer desde quando se procurou.
 */
async function retomar(ctx: CtxDaExecucao, tarefa: TarefaDaAnalise, janela: Janela): Promise<{ candidatas: Candidata[]; anterior: string | null }> {
  const { admin, orgId } = ctx;
  const { entregues, ponto } = await deOndeRecomecar(admin, orgId, tarefa, janela.corte);
  if (!ponto) return { candidatas: await comNovidade(ctx, tarefa, janela), anterior: null };
  const doPeriodo = janela.inicio;
  const teto = Date.parse(janela.corte) - DIAS_DE_RETOMADA * DIA_MS;
  janela.inicio = new Date(Math.min(Date.parse(doPeriodo), Math.max(Date.parse(ponto.corte_em), teto))).toISOString();
  let novas: Candidata[];
  try {
    novas = await comNovidade(ctx, tarefa, janela);
  } catch (erro) {
    // Mensagem demais desde a última: lê o período pedido, e a cobertura diz o que ficou para trás. Senão nenhuma rodada passaria mais.
    if (!(erro instanceof RecusaDaAnalise) || janela.inicio === doPeriodo) throw erro;
    janela.inicio = doPeriodo;
    novas = await comNovidade(ctx, tarefa, janela);
  }
  const falta = await aindaSemLer(admin, orgId, quemLe(tarefa), await semTerminar(ctx, entregues));
  const sobras = [...falta].map(([conversation_id, em]): Candidata => ({ conversation_id, em, desde: { created_at: em, id: ID_ZERO } }));
  const porConversa = new Map<string, Candidata>();
  for (const c of [...sobras, ...novas]) {
    const outra = porConversa.get(c.conversation_id);
    if (!outra || Date.parse(c.desde!.created_at) < Date.parse(outra.desde!.created_at)) porConversa.set(c.conversation_id, c);
  }
  return { candidatas: [...porConversa.values()], anterior: ponto.corte_em };
}

/** Quantas leituras da série se consulta ao mesmo tempo. */
const LEITURAS_POR_VEZ = 10;

/**
 * O que as leituras da série escolheram e entregaram sem ler até o fim, com o ponto em que cada conversa ficou. `feitas` vem da
 * mais nova para a mais antiga. A conversa que nenhuma leu está em todas elas: por isso o volume não é erro, e só fica na
 * memória a sobra que acrescenta algo.
 */
async function semTerminar({ admin, orgId }: CtxDaExecucao, feitas: readonly LeituraAnterior[]): Promise<Sobra[]> {
  const porConversa = new Map<string, Sobra[]>();
  for (let i = 0; i < feitas.length; i += LEITURAS_POR_VEZ) {
    const lote = feitas.slice(i, i + LEITURAS_POR_VEZ);
    const lidas = await Promise.all(lote.map((f) =>
      lerPaginado<{ conversation_id: string; situacao: string; lida_ate_criada_em: string }>(
        (de, ate, contar) =>
          admin
            .from("trabalhadores_selecao").select("conversation_id, situacao, lida_ate_criada_em", contar ? { count: "exact" } : undefined)
            .eq("organization_id", orgId).eq("tarefa_id", f.id).in("situacao", ["pendente", "entregue", "parcial"])
            .order("ordem").order("id").range(de, ate),
        Infinity,
      )));
    for (const [n, { linhas, erro }] of lidas.entries()) {
      if (erro) throw new Error(`conversas sem terminar: ${erro}`);
      for (const l of linhas) {
        guardarSobra(porConversa, {
          conversation_id: l.conversation_id,
          desde: l.situacao === "parcial" ? antesDoMarco(l.lida_ate_criada_em) : l.lida_ate_criada_em,
          corte: lote[n]!.corte_em,
        });
      }
    }
  }
  return [...porConversa.values()].flat();
}

/**
 * Leitura contínua: conversa com mensagem depois do marco de quem lê, ou com a sobreposição diferente da que foi
 * lida. Vale a hora em que a mensagem ENTROU no banco: a atrasada, com hora de envio antiga, aparece. Aparece também a que
 * ficou antes do marco sem ser lida: a leitura de um período mais novo, ou de outro recorte, anda com o marco e passa por cima dela.
 * ponytail: varre as mensagens desde `janela.inicio`, pelo índice de `sent_at`. Não há índice (organization_id, created_at) em
 * `messages`, e a medição não justificou criar um; se um dia houver, dá para partir do marco.
 */
async function comNovidade({ admin, orgId }: CtxDaExecucao, tarefa: TarefaDaAnalise, janela: Janela): Promise<Candidata[]> {
  const inicio = new Date(Date.parse(janela.inicio) - SOBREPOSICAO_MS).toISOString();
  const { linhas, truncado, erro } = await lerPaginado<NoPeriodo>(
    (de, ate, contar) =>
      mensagensLegiveis(admin, orgId, "id, conversation_id, created_at, sent_at, edited_at, revoked_at", contar)
        .in("direction", ["inbound", "outbound"])
        .gte("sent_at", new Date(Date.parse(inicio) - DIAS_DE_ATRASO * DIA_MS).toISOString())
        .gte("created_at", inicio)
        .lt("created_at", janela.corte)
        .order("created_at")
        .order("id")
        .range(de, ate)
        .returns<NoPeriodo[]>(),
    200,
  );
  if (erro) throw new Error(`mensagens novas: ${erro}`);
  if (truncado) throw periodoGrande();
  const porConversa = new Map<string, NoPeriodo[]>();
  for (const m of linhas) {
    const lista = porConversa.get(m.conversation_id);
    if (lista) lista.push(m);
    else porConversa.set(m.conversation_id, [m]);
  }
  const leitor = quemLe(tarefa);
  const marcos = await buscaEmLotes<{ conversation_id: string; criada_em: string; mensagem_id: string; impressao: string | null }>(
    [...porConversa.keys()],
    (lote) =>
      admin
        .from("trabalhadores_marcos").select("conversation_id, criada_em, mensagem_id, impressao")
        .eq("organization_id", orgId).eq(leitor.coluna, leitor.id).in("conversation_id", lote),
  );
  if (marcos.error) throw new Error(`marcos: ${marcos.error.message}`);
  const marcoDe = new Map(marcos.data.map((m) => [m.conversation_id, m]));

  const antesDoPonto = (m: NoPeriodo) => {
    const marco = marcoDe.get(m.conversation_id);
    return marco !== undefined && Date.parse(m.created_at) >= Date.parse(janela.inicio) && !vemDepois(m, { created_at: marco.criada_em, id: marco.mensagem_id });
  };
  const aConferir = [...new Set(linhas.filter(antesDoPonto).map((m) => m.conversation_id))];
  const trechos = await trechosLidos(admin, orgId, leitor, aConferir, janela.inicio);

  const novidades: Candidata[] = [];
  for (const [conversation_id, vistas] of porConversa) {
    const linha = marcoDe.get(conversation_id);
    if (!linha) {
      const primeira = vistas.find((m) => Date.parse(m.created_at) >= Date.parse(janela.inicio));
      if (primeira) novidades.push({ conversation_id, em: primeira.created_at, desde: { created_at: janela.inicio, id: ID_ZERO } });
      continue;
    }
    const marco: Ponto = { created_at: linha.criada_em, id: linha.mensagem_id };
    const desde: Ponto = { created_at: antesDoMarco(marco.created_at), id: ID_ZERO };
    const esquecida = vistas.find((m) => antesDoPonto(m) && !foiLida(trechos.get(conversation_id), m));
    if (esquecida) {
      const volta = Date.parse(esquecida.created_at) < Date.parse(desde.created_at) ? { created_at: esquecida.created_at, id: ID_ZERO } : desde;
      novidades.push({ conversation_id, em: esquecida.created_at, desde: volta });
      continue;
    }
    const nova = vistas.find((m) => vemDepois(m, marco));
    const relidas = vistas.filter((m) => !vemDepois(m, marco) && Date.parse(m.created_at) >= Date.parse(desde.created_at));
    const mudou = Date.parse(desde.created_at) >= Date.parse(inicio) && impressaoDe(relidas, null) !== linha.impressao;
    if (nova || mudou) novidades.push({ conversation_id, em: (nova ?? vistas[0]!).created_at, desde });
  }
  return novidades;
}

interface LinhaDaSelecao {
  conversation_id: string;
  ordem: number;
  situacao: "pendente" | "fora";
  motivo_fora: string | null;
  lida_ate_criada_em: string | null;
  lida_ate_id: string | null;
}

/**
 * Na leitura rápida, `amostraRapida` conversas espalhadas pelos dias do período. O sorteio dentro do dia
 * sai do id da tarefa e do id da conversa: refeito, dá a mesma amostra.
 */
export function montarSelecao(candidatas: readonly Candidata[], modo: ModoDeLeitura, tarefaId: string, fuso: string): LinhaDaSelecao[] {
  const linha = (c: Candidata, i: number): LinhaDaSelecao => ({
    conversation_id: c.conversation_id,
    ordem: i + 1,
    situacao: "pendente",
    motivo_fora: null,
    lida_ate_criada_em: c.desde?.created_at ?? null,
    lida_ate_id: c.desde?.id ?? null,
  });
  if (modo !== "rapida" || candidatas.length <= LIMITES.amostraRapida) return candidatas.map(linha);
  const sorteio = candidatas
    .map((c) => ({
      c,
      dia: diaNoFuso(new Date(c.em), fuso),
      sorte: createHash("sha256").update(`${tarefaId}:${c.conversation_id}`).digest("hex"),
    }))
    .sort((a, b) => (`${a.dia}${a.sorte}` < `${b.dia}${b.sorte}` ? -1 : 1));
  const escolhidas = new Set(
    Array.from({ length: LIMITES.amostraRapida }, (_, i) =>
      sorteio[Math.floor((i * sorteio.length) / LIMITES.amostraRapida)]!.c.conversation_id),
  );
  const dentro = candidatas.filter((c) => escolhidas.has(c.conversation_id));
  const fora = candidatas.filter((c) => !escolhidas.has(c.conversation_id));
  return [...dentro, ...fora].map((c, i) => ({
    ...linha(c, i),
    ...(i >= dentro.length ? { situacao: "fora" as const, motivo_fora: "fora_da_amostra" } : {}),
  }));
}
