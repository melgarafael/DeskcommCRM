import type { SupabaseClient } from "@supabase/supabase-js";

import { mascararTextoRetido } from "@/lib/messaging/texto-retido";
import { buscaEmLotes, IDS_POR_LOTE } from "@/lib/supabase/em-lotes";
import { lerPaginado, TAMANHO_DA_PAGINA } from "@/lib/supabase/pagina";

import { LIMITES, type Cobertura, type SituacaoDaLeitura } from "../contratos";
import { conversasAoAlcance, recorteDe, SEM_LIMITE } from "../ferramentas/alcance";
import { periodoSemData } from "../metricas/medir";
import {
  contar, conversasDosVinculos, ler, lerTarefa, RecusaDaAnalise, registrarEvento, type CtxDaExecucao, type TarefaDaAnalise, vinculosDaLeitura,
} from "./banco";
import { depoisDe, ID_ZERO, mensagensDaTarefa, mensagensLegiveis, pontosDe, vemDepois, type Ponto } from "./mensagens";
import { retornoDaEquipe, type AchadoMonitorado, type AchadoRecusado } from "./retorno-da-equipe";
import { FOLGA_MS, prepararSelecao } from "./universo";

export const MENSAGENS_POR_PAGINA = 50;
/** Passou disso, a conversa fica `parcial`: uma conversa enorme não pode comer a execução inteira. */
export const MENSAGENS_POR_CONVERSA = 600;
const LETRAS_POR_MENSAGEM = 4000;
const ANEXOS = new Set(["image", "video", "audio", "document"]);
const A_LER: SituacaoDaLeitura[] = ["pendente", "entregue", "parcial"];

export interface MensagemLida {
  id: string;
  de: "cliente" | "ia" | "pessoa";
  em: string;
  /** `null`: só anexo, ou apagada por quem mandou. */
  texto: string | null;
  /** Tipo do anexo que não foi lido. */
  anexo?: string;
}
export interface PaginaDaConversa {
  conversation_id: string;
  mensagens: MensagemLida[];
  terminou: boolean;
}
export interface ProximasConversas {
  conversas: { conversation_id: string; ordem: number; mensagens: number | null; ja_lidas: number }[];
  cobertura: Cobertura;
  tem_mais: boolean;
  /** O que a equipe respondeu às análises anteriores. Depois que a execução começa a ler, só com `listas`. */
  recusados: AchadoRecusado[];
  monitorados: AchadoMonitorado[];
}

/** O que falta ler, sempre do começo da fila: quem caiu no meio recebe de novo as mesmas. */
export async function conversasProximas(ctx: CtxDaExecucao, { limite, listas }: { limite: number; listas?: boolean }): Promise<ProximasConversas> {
  await prepararSelecao(ctx);
  const { admin, orgId, tarefaId } = ctx;
  const quantas = Math.min(limite, LIMITES.conversasPorLote);
  const linhas = await ler<{ conversation_id: string; ordem: number; mensagens_lidas: number; situacao: SituacaoDaLeitura }[]>(
    "próximas conversas",
    admin
      .from("trabalhadores_selecao").select("conversation_id, ordem, mensagens_lidas, situacao")
      .eq("organization_id", orgId).eq("tarefa_id", tarefaId).in("situacao", A_LER).lt("mensagens_lidas", MENSAGENS_POR_CONVERSA)
      .order("ordem").order("conversation_id").limit(quantas + 1),
  );
  const lote = linhas.slice(0, quantas);
  const novas = lote.filter((l) => l.situacao === "pendente").map((l) => l.conversation_id);
  if (novas.length > 0) {
    await ler(
      "marcar entregues",
      admin
        .from("trabalhadores_selecao").update({ situacao: "entregue" })
        .eq("organization_id", orgId).eq("tarefa_id", tarefaId).eq("situacao", "pendente").in("conversation_id", novas),
    );
    await registrarEvento(admin, orgId, tarefaId, ctx.execucaoId, "lote_entregue", { conversas: novas.length });
  }
  return {
    conversas: lote.map((l) => ({ conversation_id: l.conversation_id, ordem: l.ordem, mensagens: null, ja_lidas: l.mensagens_lidas })),
    cobertura: await calcularCobertura(admin, orgId, tarefaId),
    tem_mais: linhas.length > quantas,
    ...(await retornoDaEquipe(ctx, listas)),
  };
}

interface NaSelecao {
  situacao: SituacaoDaLeitura;
  lida_ate_criada_em: string | null;
  lida_ate_id: string | null;
  mensagens_lidas: number;
  anexos_nao_lidos: number;
}
interface Linha extends Ponto {
  direction: string;
  sent_via: string | null;
  type: string;
  body: string | null;
  sent_at: string;
  revoked_at: string | null;
  media_derived_text: string | null;
}

/**
 * Uma página, da mais antiga para a mais nova, de onde a tarefa parou. O registro do que saiu é gravado
 * ANTES de o texto ser devolvido: se a gravação falha, a leitura falha.
 */
export async function lerConversa(
  ctx: CtxDaExecucao,
  { conversation_id, do_inicio = false }: { conversation_id: string; do_inicio?: boolean },
): Promise<PaginaDaConversa> {
  const tarefa = await prepararSelecao(ctx);
  const { admin, orgId, tarefaId } = ctx;
  const naSelecao = await ler<NaSelecao | null>(
    "seleção",
    admin
      .from("trabalhadores_selecao").select("situacao, lida_ate_criada_em, lida_ate_id, mensagens_lidas, anexos_nao_lidos")
      .eq("organization_id", orgId).eq("tarefa_id", tarefaId).eq("conversation_id", conversation_id).maybeSingle(),
  );
  if (!naSelecao || naSelecao.situacao === "fora" || !(await podeLer(admin, orgId, conversation_id))) {
    throw new RecusaDaAnalise("conversa_fora_do_alcance", "Esta conversa não faz parte desta tarefa.");
  }
  // Na leitura contínua o começo é o marco, não o começo da conversa.
  const inicial = do_inicio && tarefa.modo_de_leitura === "continua" ? await primeiraLida(ctx, conversation_id, naSelecao) : null;
  const antes: NaSelecao = do_inicio
    ? { ...naSelecao, lida_ate_criada_em: inicial?.created_at ?? null, lida_ate_id: inicial?.id ?? null, mensagens_lidas: 0, anexos_nao_lidos: 0 }
    : naSelecao;

  let consulta = mensagensDaTarefa(
    admin, orgId, tarefa, "id, created_at, sent_at, direction, sent_via, type, body, revoked_at, media_derived_text",
  ).eq("conversation_id", conversation_id);
  if (antes.lida_ate_criada_em !== null && antes.lida_ate_id !== null) {
    consulta = consulta.or(depoisDe({ created_at: antes.lida_ate_criada_em, id: antes.lida_ate_id }));
  }
  const cabem = Math.min(MENSAGENS_POR_PAGINA, MENSAGENS_POR_CONVERSA - antes.mensagens_lidas);
  const linhas = await ler<Linha[]>("mensagens", consulta.order("created_at").order("id").limit(Math.max(cabem, 0) + 1));
  const pagina = linhas.slice(0, Math.max(cabem, 0));
  const inteira = linhas.length === pagina.length;
  const lidas = antes.mensagens_lidas + pagina.length;
  const terminou = inteira || lidas >= MENSAGENS_POR_CONVERSA;
  const mensagens = pagina.map(apresentar);
  const ultima = pagina.at(-1);

  await registrarLeitura(ctx, conversation_id, pagina, inteira);
  let mudanca = admin
    .from("trabalhadores_selecao")
    .update({
      situacao: inteira ? "inteira" : "parcial",
      lida_ate_criada_em: ultima?.created_at ?? antes.lida_ate_criada_em,
      lida_ate_id: ultima?.id ?? antes.lida_ate_id,
      mensagens_lidas: lidas,
      anexos_nao_lidos: antes.anexos_nao_lidos + mensagens.filter((m) => m.anexo).length,
    })
    .eq("organization_id", orgId).eq("tarefa_id", tarefaId).eq("conversation_id", conversation_id);
  // Duas leituras da mesma página ao mesmo tempo: só uma anda com o ponto e soma.
  if (!do_inicio) {
    mudanca = naSelecao.lida_ate_id === null ? mudanca.is("lida_ate_id", null) : mudanca.eq("lida_ate_id", naSelecao.lida_ate_id);
  }
  await ler("avançar leitura", mudanca);
  if (inteira && naSelecao.situacao !== "inteira") await avisarLoteLido(ctx);
  return { conversation_id, mensagens, terminou };
}

function apresentar(linha: Linha): MensagemLida {
  const m = mascararTextoRetido(linha, false);
  const falado = m.media_derived_text?.trim() || null;
  const texto = [m.body?.trim(), falado].filter(Boolean).join("\n").slice(0, LETRAS_POR_MENSAGEM) || null;
  const semLer = ANEXOS.has(m.type) && falado === null && m.revoked_at === null;
  return { id: m.id, de: quemFalou(m), em: m.sent_at, texto, ...(semLer ? { anexo: m.type } : {}) };
}

/** Mensagem automática não é de pessoa: vai com a IA. */
export function quemFalou(m: { direction: string; sent_via: string | null }): MensagemLida["de"] {
  if (m.direction === "inbound") return "cliente";
  return m.sent_via === "ai" || m.sent_via === "automation" || m.sent_via === "system" ? "ia" : "pessoa";
}

/** Relido na hora: o contato pode ter virado pessoal depois da seleção. */
async function podeLer(admin: SupabaseClient, orgId: string, conversationId: string): Promise<boolean> {
  const conversa = await ler<{ contact_id: string } | null>(
    "conversa",
    admin
      .from("conversations").select("contact_id")
      .eq("organization_id", orgId).eq("id", conversationId).eq("is_group", false).maybeSingle(),
  );
  if (!conversa) return false;
  const contato = await ler<{ id: string } | null>(
    "contato",
    admin
      .from("contacts").select("id")
      .eq("organization_id", orgId).eq("id", conversa.contact_id).eq("is_personal", false).eq("is_anonymized", false).maybeSingle(),
  );
  return contato !== null;
}

/** O ponto logo antes da primeira mensagem que esta tarefa leu; sem leitura ainda, o que a seleção guardou. */
async function primeiraLida(ctx: CtxDaExecucao, conversationId: string, naSelecao: NaSelecao): Promise<Ponto | null> {
  const { admin, orgId, tarefaId } = ctx;
  const primeiras = (await leiturasDaTarefa(admin, orgId, tarefaId, [conversationId])).flatMap((l) => l.primeira_id ?? []);
  const pontos = await pontosDe(admin, orgId, primeiras);
  const primeira = [...pontos.values()].sort((a, b) => (vemDepois(a, b) ? 1 : -1))[0];
  if (primeira) return { created_at: primeira.created_at, id: ID_ZERO };
  return naSelecao.lida_ate_criada_em && naSelecao.lida_ate_id
    ? { created_at: naSelecao.lida_ate_criada_em, id: naSelecao.lida_ate_id }
    : null;
}

export interface Leitura {
  id: string;
  execucao_id: string;
  conversation_id: string;
  inteira: boolean;
  lida_em: string;
  mensagens: number | null;
  primeira_id: string | null;
  ultima_id: string | null;
}

export async function leiturasDaTarefa(admin: SupabaseClient, orgId: string, tarefaId: string, conversas: string[]): Promise<Leitura[]> {
  const execucoes = await ler<{ id: string }[]>(
    "execuções da tarefa",
    admin.from("trabalhadores_execucoes").select("id").eq("organization_id", orgId).eq("tarefa_id", tarefaId),
  );
  const achadas: Leitura[] = [];
  for (let i = 0; i < conversas.length; i += 100) {
    const { linhas, erro } = await lerPaginado<Leitura>((inicio, fim, contarTudo) =>
      admin
        .from("trabalhadores_leituras")
        .select(
          "id, execucao_id, conversation_id, inteira, lida_em, mensagens, primeira_id, ultima_id",
          contarTudo ? { count: "exact" } : undefined,
        )
        .eq("organization_id", orgId).in("execucao_id", execucoes.map((e) => e.id)).in("conversation_id", conversas.slice(i, i + 100))
        .order("id").range(inicio, fim),
    );
    if (erro) throw new Error(`leituras: ${erro}`);
    achadas.push(...linhas);
  }
  return achadas;
}

const TENTATIVAS = 4;

/** O trecho que esta execução leu da conversa. Só cresce: reler do começo não encolhe a prova possível. */
async function registrarLeitura(ctx: CtxDaExecucao, conversationId: string, pagina: readonly Linha[], inteira: boolean): Promise<void> {
  const { admin, orgId, execucaoId } = ctx;
  for (let vez = 0; vez < TENTATIVAS; vez += 1) {
    const antes = await ler<Leitura | null>(
      "leitura",
      admin
        .from("trabalhadores_leituras").select("id, inteira, mensagens, primeira_id, ultima_id")
        .eq("organization_id", orgId).eq("execucao_id", execucaoId).eq("conversation_id", conversationId).maybeSingle(),
    );
    const lida_em = (ctx.agora?.() ?? new Date()).toISOString();
    if (!antes) {
      const { error } = await admin.from("trabalhadores_leituras").insert({
        organization_id: orgId, execucao_id: execucaoId, conversation_id: conversationId, inteira, lida_em,
        mensagens: pagina.length, primeira_id: pagina[0]?.id ?? null, ultima_id: pagina.at(-1)?.id ?? null,
      });
      if (!error) return;
      if (error.code !== "23505") throw new Error(`leitura: ${error.message}`);
      continue;
    }
    const guardados = await pontosDe(admin, orgId, [antes.primeira_id, antes.ultima_id].filter((id) => id !== null));
    const pontos = [...guardados.values(), ...pagina].sort((a, b) => (vemDepois(a, b) ? 1 : -1));
    const primeira_id = pontos[0]?.id ?? null;
    const ultima_id = pontos.at(-1)?.id ?? null;
    const cresceu = primeira_id !== antes.primeira_id || ultima_id !== antes.ultima_id;
    const mudanca = admin
      .from("trabalhadores_leituras")
      .update({
        inteira: inteira || antes.inteira, lida_em, primeira_id, ultima_id,
        mensagens: (antes.mensagens ?? 0) + (cresceu ? pagina.length : 0),
      })
      .eq("organization_id", orgId).eq("id", antes.id);
    const gravadas = await ler<{ id: string }[]>(
      "leitura",
      (antes.ultima_id === null ? mudanca.is("ultima_id", null) : mudanca.eq("ultima_id", antes.ultima_id)).select("id"),
    );
    if (gravadas.length === 1) return;
  }
  throw new Error("leitura disputada");
}

async function avisarLoteLido({ admin, orgId, tarefaId, execucaoId }: CtxDaExecucao): Promise<void> {
  const daTarefa = () =>
    admin.from("trabalhadores_selecao").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("tarefa_id", tarefaId);
  if ((await contar("lote aberto", daTarefa().eq("situacao", "entregue"))) > 0) return;
  await registrarEvento(admin, orgId, tarefaId, execucaoId, "lote_lido", {
    lidas: await contar("lidas", daTarefa().eq("situacao", "inteira")),
  });
}

/** Contada pelo servidor, nunca informada pelo trabalhador. */
export async function calcularCobertura(admin: SupabaseClient, orgId: string, tarefaId: string): Promise<Cobertura> {
  const quantas = (...situacoes: SituacaoDaLeitura[]) =>
    contar(
      "cobertura",
      admin
        .from("trabalhadores_selecao").select("id", { count: "exact", head: true })
        .eq("organization_id", orgId).eq("tarefa_id", tarefaId).in("situacao", situacoes),
    );
  const [inteiras, parciais, nao_lidas, foraDaAmostra] = await Promise.all([
    quantas("inteira"), quantas("parcial"), quantas("pendente", "entregue"), quantas("fora"),
  ]);
  const comAnexo = await lerPaginado<{ anexos_nao_lidos: number }>(
    (inicio, fim, contarTudo) =>
      admin
        .from("trabalhadores_selecao").select("anexos_nao_lidos", contarTudo ? { count: "exact" } : undefined)
        .eq("organization_id", orgId).eq("tarefa_id", tarefaId).gt("anexos_nao_lidos", 0)
        .order("ordem").order("conversation_id").range(inicio, fim),
    21,
  );
  if (comAnexo.erro) throw new Error(`anexos: ${comAnexo.erro}`);
  const selecionadas = inteiras + parciais + nao_lidas;
  const tarefa = await lerTarefa(admin, orgId, tarefaId);
  const recente = await chegouDepois(admin, orgId, tarefa);
  return {
    no_periodo: selecionadas + foraDaAmostra,
    selecionadas,
    inteiras,
    parciais,
    nao_lidas,
    so_texto: true,
    anexos_nao_lidos: comAnexo.linhas.reduce((soma, l) => soma + l.anexos_nao_lidos, 0),
    ...(recente ? { [tarefa.modo_de_leitura === "continua" ? "fica_para_a_proxima" : "trecho_pulado"]: recente } : {}),
    ...(await desdeQuando(admin, orgId, tarefa)),
  };
}

type Trecho = NonNullable<Cobertura["trecho_pulado"]>;

/** Na leitura contínua: desde quando se procurou e, se a retomada não alcançou a leitura anterior, o trecho que ficou no meio. */
async function desdeQuando(admin: SupabaseClient, orgId: string, tarefa: TarefaDaAnalise): Promise<Pick<Cobertura, "procurou_desde" | "trecho_pulado">> {
  const { procurou_desde: desde, leitura_anterior_em: anterior } = tarefa;
  if (!desde) return {};
  const pulou = anterior !== null && Date.parse(anterior) < Date.parse(desde)
    && (await clienteEscreveu(admin, orgId, tarefa, (m) => m.gte("created_at", anterior).lt("created_at", desde)));
  return { procurou_desde: desde, ...(pulou ? { trecho_pulado: { de: anterior, ate: desde } } : {}) };
}

/**
 * O trecho recente que ficou sem ler porque a tarefa parou e voltou, seja depois de medir (o período já estava fixado; a contínua
 * lê além dele) ou depois de escolher as conversas. Nunca passa do fim do período que alguém pediu.
 */
async function chegouDepois(admin: SupabaseClient, orgId: string, tarefa: TarefaDaAnalise): Promise<Trecho | null> {
  const { corte_em: corte, periodo_inicio: inicio, periodo_fim: fim } = tarefa;
  if (!corte || !inicio || !fim) return null;
  const jaPassou = Date.parse(fim) < Date.parse(corte);
  const continua = tarefa.modo_de_leitura === "continua";
  // A contínua lê até a escolha das conversas, `FOLGA_MS` depois do corte: o período que acabou antes dela não a limita.
  const pedido = !(continua && Date.parse(fim) <= Date.parse(corte) + FOLGA_MS) && !(await periodoSemData(admin, orgId, tarefa.id));
  const acabou = !continua && jaPassou;
  const ultima = await ler<{ iniciada_em: string } | null>(
    "última execução",
    admin
      .from("trabalhadores_execucoes").select("iniciada_em").eq("organization_id", orgId).eq("tarefa_id", tarefa.id)
      .not("iniciada_em", "is", null).order("tentativa", { ascending: false }).limit(1).maybeSingle(),
  );
  // O corte fica `FOLGA_MS` antes da escolha: só a execução que começou depois dela é uma volta.
  const voltou = ultima !== null && Date.parse(ultima.iniciada_em) > Date.parse(corte) + FOLGA_MS;
  const volta = voltou ? ultima.iniciada_em : corte;
  const trecho = { de: acabou ? fim : corte, ate: pedido && Date.parse(fim) < Date.parse(volta) ? fim : volta };
  if (Date.parse(trecho.ate) <= Date.parse(trecho.de)) return null;
  const escreveu = await clienteEscreveu(admin, orgId, tarefa, (m) => {
    const ateAVolta = m.gte("sent_at", inicio).lt("created_at", volta);
    const semLer = acabou ? ateAVolta.or(`sent_at.gte.${fim},created_at.gte.${corte}`) : ateAVolta.gte("created_at", corte);
    return pedido ? semLer.lt("sent_at", fim) : semLer;
  });
  return escreveu ? trecho : null;
}

/** Há, entre estas mensagens, alguma de cliente que a tarefa poderia ler: no canal, no funil e nos vínculos dela. */
async function clienteEscreveu(
  admin: SupabaseClient, orgId: string, tarefa: TarefaDaAnalise,
  quais: (mensagens: ReturnType<typeof mensagensLegiveis>) => ReturnType<typeof mensagensLegiveis>,
): Promise<boolean> {
  const vinculos = await vinculosDaLeitura(admin, orgId, tarefa.id);
  const ligadas = await conversasDosVinculos(admin, orgId, vinculos);
  const vistas = new Set<string>();
  for (let i = 0; i === 0 || i < ligadas.length; i += IDS_POR_LOTE) {
    for (let lidas = 0; ; ) {
      const consulta = quais(mensagensLegiveis(admin, orgId, "conversation_id").eq("direction", "inbound"));
      const linhas = await ler<{ conversation_id: string }[]>(
        "mensagens do trecho",
        (vinculos.length > 0 ? consulta.in("conversation_id", ligadas.slice(i, i + IDS_POR_LOTE)) : consulta)
          .order("created_at").order("id").range(lidas, lidas + TAMANHO_DA_PAGINA - 1),
      );
      if (linhas.length === 0) break;
      lidas += linhas.length;
      const novas = [...new Set(linhas.map((l) => l.conversation_id))].filter((id) => !vistas.has(id));
      if ((await conversasAoAlcance({ admin, orgId }, novas, recorteDe(tarefa))).size > 0) return true;
      // A conversa já escolhida continua na análise, mesmo que o negócio mude de funil no meio.
      const escolhidas = await buscaEmLotes<{ conversation_id: string }>(novas, (lote) =>
        admin
          .from("trabalhadores_selecao").select("conversation_id")
          .eq("organization_id", orgId).eq("tarefa_id", tarefa.id).neq("situacao", "fora").in("conversation_id", lote),
      );
      if (escolhidas.error) throw new Error(`conversas escolhidas: ${escolhidas.error.message}`);
      if ((await conversasAoAlcance({ admin, orgId }, escolhidas.data.map((l) => l.conversation_id), SEM_LIMITE)).size > 0) return true;
      for (const id of novas) vistas.add(id);
    }
  }
  return false;
}
