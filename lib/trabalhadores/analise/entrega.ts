import type { SupabaseClient } from "@supabase/supabase-js";

import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { lerPaginado, lerPaginadoEmLotes } from "@/lib/supabase/pagina";
import { SITUACOES_ABERTAS_DA_TAREFA } from "@/lib/tarefas/tipos";

import type { CategoriaDeAchado, Cobertura, RetratoDeMetrica } from "../contratos";
import { conversasAoAlcance, SEM_LIMITE } from "../ferramentas/alcance";
import { quemTemProximoPasso } from "../metricas/calcular";
import { ler, quemLe, RecusaDaAnalise, registrarEvento, type CtxDaExecucao, type TarefaDaAnalise } from "./banco";
import { calcularCobertura, leiturasDaTarefa } from "./leitura";
import {
  antesDoMarco, depoisDe, impressaoDe, mensagensDaTarefa, mensagensLegiveis, pontosDe, vemDepois, type Ponto, type Vista,
} from "./mensagens";
import { ehNova, lerMonitorados, marcosDe, MONITORADOS_POR_ANALISE, pedirAtencao, type Marco, type RespostaSobreMonitorado } from "./retorno-da-equipe";
import { comValores, metricasCitadas, problemaDoTexto } from "./texto";
import { prepararSelecao } from "./universo";

export interface AnaliseEnviada {
  titulo: string;
  resumo: string;
  metricas: string[];
  achados: AchadoEnviado[];
  /** Os achados em monitoramento que esta análise procurou e não viu. */
  monitorados_que_nao_apareceram?: string[];
}
export interface AchadoEnviado {
  categoria: CategoriaDeAchado;
  titulo: string;
  explicacao: string;
  provas: { conversation_id: string; message_id: string }[];
  /** Os achados em monitoramento que apareceram de novo neste. */
  monitorados_que_apareceram?: string[];
}
export interface AnaliseGravada {
  analise_id: string;
  achados: number;
  cobertura: Cobertura;
}

const O_QUE_FAZER = {
  dado_de_contato: "tire telefone, e-mail e endereço de site",
  numero_sem_medida: "número só pode vir de trabalho_metrica, escrito como {{metrica:ID}}, ou da mensagem citada como prova",
  metrica_inexistente: "este número não foi medido nesta tarefa",
  sem_prova: "cite ao menos uma mensagem",
  prova_nao_lida: "a mensagem citada não foi lida nesta tarefa; leia a conversa antes",
  sem_fala_do_cliente: "cite a mensagem do cliente",
  sem_fala_da_ia: "cite a resposta da IA de que você está falando",
  houve_resposta: "houve resposta depois da mensagem citada; se ela não resolve, cite também esta mensagem, senão retire o achado",
  houve_resposta_depois: "houve resposta depois do período desta análise; retire o achado",
  ja_tem_proximo_passo: "já existe tarefa, horário marcado ou sequência de retorno para este cliente; retire o achado",
  sem_transferencia: "esta conversa não foi passada para uma pessoa; retire o achado",
  monitorado_inexistente: "este id não é de um achado em monitoramento que esta tarefa alcança; use os de em_monitoramento, que trabalho_conversas_proximas devolve com listas: true",
  monitorado_repetido: "responda uma vez só sobre cada achado em monitoramento",
  sem_prova_nova: "para dizer que apareceu de novo, cite mensagem que chegou depois do que as análises dele já leram; se não há, ponha o id em monitorados_que_nao_apareceram",
  monitorado_de_outra_categoria: "o achado que traz de volta um monitorado precisa ter a mesma categoria dele",
  // Sem os ids: quem não tem a lista precisa pedi-la, e não responder sobre o que não viu.
  monitorado_sem_resposta: "falta dizer, de algum achado em em_monitoramento, se apareceu de novo; peça a lista de agora em trabalho_conversas_proximas com listas: true, confira no que você leu e responda sobre cada um",
} as const;
interface Problema {
  onde: string;
  codigo: keyof typeof O_QUE_FAZER;
  /** Id da mensagem que contradiz o achado, ou do achado em monitoramento de que se fala. */
  veja?: string;
}

interface Citada extends Ponto {
  sent_at: string;
  conversation_id: string;
  contact_id: string;
  direction: string;
  sent_via: string | null;
  body: string | null;
  media_derived_text: string | null;
}

/**
 * Recebe a análise. Prova, contradição, número e cobertura são conferidos aqui, no banco; o que o
 * trabalhador escreveu sobre isso não vale. Repetir devolve a mesma análise.
 */
export async function entregarAnalise(ctx: CtxDaExecucao, enviada: AnaliseEnviada): Promise<AnaliseGravada> {
  const { admin, orgId, tarefaId, execucaoId } = ctx;
  const pronta = await jaEntregue(ctx);
  if (pronta) return pronta;
  const tarefa = await prepararSelecao(ctx);
  const cobertura = await calcularCobertura(admin, orgId, tarefaId);

  // Antes de tudo, porque a conferência abaixo olha além do que foi lido. O resumo pode falar de conversa que nenhum achado
  // cita: vale para toda conversa lida, e o banco confere de novo ao gravar.
  const lidas = (await lidasNaSelecao(admin, orgId, tarefaId)).map((l) => l.conversation_id);
  const visiveis = await conversasAoAlcance(ctx, lidas, SEM_LIMITE);
  if (lidas.some((id) => !visiveis.has(id))) {
    throw new RecusaDaAnalise("cliente_saiu", "Um dos clientes lidos saiu do cadastro, e esta análise não pode mais ser entregue. Encerre.");
  }

  const citadas = await mensagensLidas(ctx, tarefa, enviada.achados.flatMap((a) => a.provas));
  const problemas: Problema[] = [];
  const textos = [enviada.titulo, enviada.resumo, ...enviada.achados.flatMap((a) => [a.titulo, a.explicacao])];
  const idsDeMetrica = [...new Set([...enviada.metricas.map((m) => m.toLowerCase()), ...textos.flatMap(metricasCitadas)])];
  const retratos = await retratosDaTarefa(ctx, idsDeMetrica);
  for (const id of idsDeMetrica) if (!retratos.has(id)) problemas.push({ onde: `métrica ${id}`, codigo: "metrica_inexistente" });
  const conferirTexto = (onde: string, texto: string, fala = "") => {
    const codigo = problemaDoTexto(texto, fala);
    if (codigo) problemas.push({ onde, codigo });
  };
  conferirTexto("título", enviada.titulo);
  conferirTexto("resumo", enviada.resumo);
  for (const [i, achado] of enviada.achados.entries()) {
    const onde = `achado ${i + 1}`;
    if (achado.provas.length === 0) problemas.push({ onde, codigo: "sem_prova" });
    const provas = achado.provas.flatMap((p) => {
      const citada = citadas.get(p.message_id);
      return citada?.conversation_id === p.conversation_id ? [citada] : [];
    });
    if (provas.length < achado.provas.length) problemas.push({ onde, codigo: "prova_nao_lida" });
    const fala = provas.map((p) => `${p.body ?? ""}\n${p.media_derived_text ?? ""}`).join("\n");
    conferirTexto(`título do ${onde}`, achado.titulo, fala);
    conferirTexto(`texto do ${onde}`, achado.explicacao, fala);
    if (provas.length > 0) problemas.push(...(await contradicoes(ctx, tarefa, achado.categoria, provas)).map((p) => ({ onde, ...p })));
  }
  const monitorados = await lerMonitorados(ctx);
  const marcos = await marcosDe(admin, orgId, monitorados);
  const procuradas = await conversasComNovidade(ctx, tarefa, lidas, marcos);
  problemas.push(...problemasDoMonitoramento(enviada, citadas, monitorados, marcos, procuradas));
  if (problemas.length > 0) {
    throw new RecusaDaAnalise(
      "analise_recusada",
      problemas.map((p) => `${p.onde}: ${O_QUE_FAZER[p.codigo]}${p.veja ? ` (${p.veja})` : ""}`).join("\n"),
    );
  }

  const versoes = await versoesDoAgente(admin, orgId, [...citadas.values()].filter((m) => m.sent_via === "ai").map((m) => m.id));
  const resposta = (id: string, apareceu_em: string | null): RespostaSobreMonitorado[] => {
    const conversas = procuradas.get(id.toLowerCase()) ?? 0;
    return conversas > 0 ? [{ achado_id: id.toLowerCase(), apareceu_em, conversas }] : [];
  };
  const respostas = [
    // Sem mensagem nova, ninguém procurou, diga a IA o que disser: fica anotado só que a vez dele passou.
    ...monitorados.slice(0, MONITORADOS_POR_ANALISE).filter((m) => !procuradas.get(m.achado.id))
      .map((m): RespostaSobreMonitorado => ({ achado_id: m.achado.id, apareceu_em: null, conversas: 0 })),
    ...(enviada.monitorados_que_nao_apareceram ?? []).flatMap((m) => resposta(m, null)),
  ];
  const analiseId = await gravarRelatorio(ctx, tarefa, cobertura, comValores(enviada.resumo, retratos));
  try {
    for (const [i, achado] of enviada.achados.entries()) {
      const { id } = await ler<{ id: string }>(
        "achado",
        admin
          .from("trabalhadores_achados")
          .insert({
            organization_id: orgId, relatorio_id: analiseId, ordem: i + 1, categoria: achado.categoria,
            titulo: comValores(achado.titulo, retratos), explicacao: comValores(achado.explicacao, retratos),
            versao_do_agente: versaoDoAchado(achado.provas.map((p) => citadas.get(p.message_id)!), versoes),
          })
          .select("id").single(),
      );
      respostas.push(...(achado.monitorados_que_apareceram ?? []).flatMap((m) => resposta(m, id)));
      const provas = new Map(achado.provas.map((p) => [p.message_id, p]));
      await ler(
        "provas",
        admin.from("trabalhadores_provas").insert(
          [...provas.values()].map((p) => ({
            organization_id: orgId, achado_id: id, conversation_id: p.conversation_id, message_id: p.message_id,
          })),
        ),
      );
    }
    // A entrega é a marca de que a análise está completa: vem por último.
    await ler(
      "entrega",
      admin.from("trabalhadores_entregas").insert({
        organization_id: orgId, tarefa_id: tarefaId, execucao_id: execucaoId, tipo: "analise", titulo: comValores(enviada.titulo, retratos),
        resumo: comValores(enviada.resumo, retratos), ref_id: analiseId,
        conteudo: { metricas: idsDeMetrica, ...(respostas.length > 0 ? { monitorados: respostas } : {}) },
      }),
    );
  } catch (erro) {
    await ler("desfazer análise", admin.from("trabalhadores_relatorios").delete().eq("organization_id", orgId).eq("id", analiseId));
    throw erro;
  }
  // Depois da entrega: se isto falhar, a próxima rodada relê; nunca o contrário.
  await pedirAtencao(admin, orgId, respostas);
  await registrarEvento(admin, orgId, tarefaId, execucaoId, "entrega_criada", {
    tipo: "analise", ref_id: analiseId, achados: enviada.achados.length,
  });
  await avancarMarcos(ctx, tarefa);
  return { analise_id: analiseId, achados: enviada.achados.length, cobertura };
}

const relatorioDaExecucao = ({ admin, orgId, execucaoId }: CtxDaExecucao) =>
  ler<{ id: string; created_at: string; cobertura: Cobertura } | null>(
    "relatório",
    admin
      .from("trabalhadores_relatorios").select("id, created_at, cobertura")
      .eq("organization_id", orgId).eq("execucao_id", execucaoId).maybeSingle(),
  );

async function jaEntregue(ctx: CtxDaExecucao): Promise<AnaliseGravada | null> {
  const relatorio = await relatorioDaExecucao(ctx);
  if (!relatorio) return null;
  const { admin, orgId } = ctx;
  const entrega = await ler<{ conteudo: { monitorados?: RespostaSobreMonitorado[] } | null } | null>(
    "entrega",
    admin
      .from("trabalhadores_entregas").select("conteudo")
      .eq("organization_id", orgId).eq("tipo", "analise").eq("ref_id", relatorio.id).maybeSingle(),
  );
  if (!entrega) return null;
  // A primeira pode ter caído logo depois de gravar. O evento vem em seguida: com ele, quem voltou a monitorar foi a pessoa.
  const avisada = await ler<unknown[]>(
    "evento da entrega",
    admin
      .from("trabalhadores_eventos").select("id")
      .eq("organization_id", orgId).eq("tarefa_id", ctx.tarefaId).eq("execucao_id", ctx.execucaoId).eq("tipo", "entrega_criada")
      .eq("dados->>ref_id", relatorio.id).limit(1),
  );
  if (avisada.length === 0) await pedirAtencao(admin, orgId, entrega.conteudo?.monitorados ?? []);
  const achados = await ler<{ id: string }[]>(
    "achados",
    admin.from("trabalhadores_achados").select("id").eq("organization_id", orgId).eq("relatorio_id", relatorio.id),
  );
  return { analise_id: relatorio.id, achados: achados.length, cobertura: relatorio.cobertura };
}

/** O que foi dito dos achados em monitoramento: só os que esta tarefa recebeu, um por um, e reaparição só com mensagem nova. */
function problemasDoMonitoramento(
  enviada: AnaliseEnviada, citadas: ReadonlyMap<string, Citada>, monitorados: Awaited<ReturnType<typeof lerMonitorados>>,
  marcos: ReadonlyMap<string, Marco>, procuradas: ReadonlyMap<string, number>,
): Problema[] {
  const problemas: Problema[] = [];
  const respondidos = new Set<string>();
  const responder = (onde: string, bruto: string) => {
    const id = bruto.toLowerCase();
    const achado = monitorados.find((m) => m.achado.id === id)?.achado;
    if (!achado) problemas.push({ onde, codigo: "monitorado_inexistente", veja: id });
    else if (respondidos.has(id)) problemas.push({ onde, codigo: "monitorado_repetido", veja: id });
    respondidos.add(id);
    return achado;
  };
  for (const [i, { categoria, monitorados_que_apareceram: ids = [], provas }] of enviada.achados.entries()) {
    const onde = `achado ${i + 1}`;
    for (const id of ids) {
      const monitorado = responder(onde, id);
      if (!monitorado) continue;
      if (monitorado.categoria !== categoria) problemas.push({ onde, codigo: "monitorado_de_outra_categoria", veja: monitorado.id });
      const marco = marcos.get(monitorado.id);
      const nova = marco && provas.some((p) => {
        const citada = citadas.get(p.message_id);
        return citada && ehNova(citada, marco);
      });
      if (!nova) problemas.push({ onde, codigo: "sem_prova_nova", veja: monitorado.id });
    }
  }
  for (const id of enviada.monitorados_que_nao_apareceram ?? []) responder("monitorados_que_nao_apareceram", id);
  const falta = monitorados.slice(0, MONITORADOS_POR_ANALISE)
    .some(({ achado: { id } }) => !respondidos.has(id) && (procuradas.get(id) ?? 0) > 0);
  if (falta) problemas.push({ onde: "monitoramento", codigo: "monitorado_sem_resposta" });
  return problemas;
}

/** Em quantas conversas esta tarefa leu mensagem que pode ser "de novo", por achado em monitoramento. */
async function conversasComNovidade(
  ctx: CtxDaExecucao, tarefa: TarefaDaAnalise, conversas: string[], marcos: ReadonlyMap<string, Marco>,
): Promise<Map<string, number>> {
  const { admin, orgId } = ctx;
  const origens = [...marcos.values()].flatMap((m) => m.origens);
  if (conversas.length === 0 || origens.length === 0) return new Map();
  const menor = (datas: string[]) => datas.reduce((a, b) => (a < b ? a : b));
  // Folga para todos de uma vez: quem decide é `ehNova`, achado por achado.
  const talvez = `created_at.gte.${menor(origens.map((o) => o.corte_em))},sent_at.gte.${menor(origens.map((o) => o.periodo_fim))}`;
  // ponytail: passando de 5 mil mensagens novas por cem conversas, a conta fica para menos. Mais que isso pede a conta no banco.
  const { linhas, erro } = await lerPaginadoEmLotes<Ponto & { conversation_id: string; sent_at: string }>(conversas, (lote, de, ate, contarTudo) =>
    mensagensDaTarefa(admin, orgId, tarefa, "id, created_at, sent_at, conversation_id", contarTudo)
      .in("conversation_id", lote).or(talvez).order("created_at").order("id").range(de, ate)
      .returns<(Ponto & { conversation_id: string; sent_at: string })[]>(),
  );
  if (erro) throw new Error(`mensagens novas: ${erro}`);
  const lida = await trechosLidos(ctx, [...new Set(linhas.map((m) => m.conversation_id))]);
  const lidas = linhas.filter(lida);
  return new Map([...marcos].map(([id, marco]) => [id, new Set(lidas.filter((m) => ehNova(m, marco)).map((m) => m.conversation_id)).size]));
}

/** Relatório sem entrega há mais que isso é sobra de queda, não gravação em andamento. */
const SOBRA_MS = 2 * 60_000;

async function gravarRelatorio(ctx: CtxDaExecucao, tarefa: TarefaDaAnalise, cobertura: Cobertura, resumo: string): Promise<string> {
  const { admin, orgId, execucaoId } = ctx;
  const inserir = () =>
    admin
      .from("trabalhadores_relatorios")
      .insert({
        organization_id: orgId, execucao_id: execucaoId, periodo_inicio: tarefa.periodo_inicio, periodo_fim: tarefa.periodo_fim,
        conversas_no_periodo: cobertura.no_periodo, conversas_lidas: cobertura.inteiras, cobertura, resumo,
      })
      .select("id").single();
  let gravado = await inserir();
  if (gravado.error?.code === "23505") {
    const outro = await relatorioDaExecucao(ctx);
    if (outro && Date.now() - Date.parse(outro.created_at) < SOBRA_MS) {
      throw new RecusaDaAnalise("entrega_em_andamento", "Esta análise já está sendo gravada. Espere um pouco antes de repetir.");
    }
    if (outro) await ler("sobra", admin.from("trabalhadores_relatorios").delete().eq("organization_id", orgId).eq("id", outro.id));
    gravado = await inserir();
  }
  return (await ler<{ id: string }>("relatório", Promise.resolve(gravado))).id;
}

/** Das citadas, as que alguma execução DESTA tarefa leu: dentro do trecho entregue e legíveis para ela. */
async function mensagensLidas(
  ctx: CtxDaExecucao,
  tarefa: TarefaDaAnalise,
  provas: { conversation_id: string; message_id: string }[],
): Promise<Map<string, Citada>> {
  const { admin, orgId } = ctx;
  const ids = [...new Set(provas.map((p) => p.message_id))];
  const { data, error } = await buscaEmLotes<Citada>(ids, (lote) =>
    mensagensDaTarefa(
      admin, orgId, tarefa, "id, created_at, sent_at, conversation_id, contact_id, direction, sent_via, body, media_derived_text",
    ).in("id", lote).returns<Citada[]>(),
  );
  if (error) throw new Error(`provas: ${error.message}`);
  const lida = await trechosLidos(ctx, [...new Set(data.map((m) => m.conversation_id))]);
  return new Map(data.filter(lida).map((m) => [m.id, m]));
}

/** Se a mensagem está num trecho que alguma execução desta tarefa recebeu. */
async function trechosLidos({ admin, orgId, tarefaId }: CtxDaExecucao, conversas: string[]) {
  const leituras = await leiturasDaTarefa(admin, orgId, tarefaId, conversas);
  const pontos = await pontosDe(admin, orgId, leituras.flatMap((l) => [l.primeira_id, l.ultima_id]).filter((id) => id !== null));
  return (m: Ponto & { conversation_id: string }) =>
    leituras.some((l) => {
      const de = l.primeira_id && pontos.get(l.primeira_id);
      const ate = l.ultima_id && pontos.get(l.ultima_id);
      return l.conversation_id === m.conversation_id && de && ate && !vemDepois(de, m) && !vemDepois(m, ate);
    });
}

async function retratosDaTarefa({ admin, orgId, tarefaId }: CtxDaExecucao, ids: string[]): Promise<Map<string, RetratoDeMetrica>> {
  if (ids.length === 0) return new Map();
  const linhas = await ler<RetratoDeMetrica[]>(
    "retratos",
    admin.from("trabalhadores_metricas").select("id, valor, unidade").eq("organization_id", orgId).eq("tarefa_id", tarefaId).in("id", ids),
  );
  return new Map(linhas.map((l) => [l.id, l]));
}

/** A segunda conferência: o que o banco sabe e que desmente a categoria do achado. */
async function contradicoes(
  ctx: CtxDaExecucao,
  tarefa: TarefaDaAnalise,
  categoria: CategoriaDeAchado,
  provas: Citada[],
): Promise<Omit<Problema, "onde">[]> {
  const { admin, orgId } = ctx;
  const conversas = [...new Set(provas.map((p) => p.conversation_id))];
  switch (categoria) {
    case "pergunta_sem_resposta":
    case "cliente_esperando": {
      const achadas: Omit<Problema, "onde">[] = [];
      for (const conversa of conversas) {
        const daConversa = provas.filter((p) => p.conversation_id === conversa).sort((a, b) => (vemDepois(a, b) ? 1 : -1));
        const fala = daConversa.filter((p) => p.direction === "inbound").at(-1);
        if (!fala) {
          achadas.push({ codigo: "sem_fala_do_cliente" });
          continue;
        }
        // Até agora, e não só até o fim do período: quem perguntou às 23h55 pode ter sido atendido à meia-noite.
        const [resposta] = await ler<{ id: string }[]>(
          "resposta posterior",
          mensagensLegiveis(admin, orgId, "id")
            .eq("conversation_id", conversa).eq("direction", "outbound").or(depoisDe(fala)).order("created_at").order("id").limit(1),
        );
        if (!resposta || daConversa.some((p) => p.id === resposta.id)) continue;
        const [citavel] = await ler<{ id: string }[]>("resposta no período", mensagensDaTarefa(admin, orgId, tarefa, "id").eq("id", resposta.id));
        achadas.push(citavel ? { codigo: "houve_resposta", veja: resposta.id } : { codigo: "houve_resposta_depois" });
      }
      return achadas;
    }
    case "resposta_fora_do_ensinado":
      return provas.some((p) => p.sent_via === "ai") ? [] : [{ codigo: "sem_fala_da_ia" }];
    case "sem_proximo_passo":
      return (await temProximoPasso(ctx, tarefa, [...new Set(provas.map((p) => p.contact_id))])) ? [{ codigo: "ja_tem_proximo_passo" }] : [];
    case "transferencia_evitavel": {
      const passagens = await ler<{ conversation_id: string }[]>(
        "passagens",
        admin.from("passagens_de_atendimento").select("conversation_id").eq("organization_id", orgId).in("conversation_id", conversas),
      );
      const passadas = new Set(passagens.map((p) => p.conversation_id));
      return conversas.every((c) => passadas.has(c)) ? [] : [{ codigo: "sem_transferencia" }];
    }
    default:
      return [];
  }
}

/** A régua de `negocios_sem_proximo_passo` sobre os negócios abertos do cliente, mais a tarefa que é só dele. */
async function temProximoPasso(ctx: CtxDaExecucao, tarefa: TarefaDaAnalise, contatos: string[]): Promise<boolean> {
  const { admin, orgId } = ctx;
  let abertos = admin
    .from("crm_leads").select("id, contact_id")
    .eq("organization_id", orgId).eq("status", "open").is("nao_comercial_em", null).in("contact_id", contatos);
  if (tarefa.pipeline_id) abertos = abertos.eq("pipeline_id", tarefa.pipeline_id);
  const [negocios, tarefas, temPasso] = await Promise.all([
    ler<{ id: string; contact_id: string }[]>("negócios abertos", abertos),
    ler<{ contact_id: string; lead_id: string | null }[]>(
      "tarefas abertas",
      admin
        .from("crm_tasks").select("contact_id, lead_id").eq("organization_id", orgId).in("contact_id", contatos)
        .in("status", [...SITUACOES_ABERTAS_DA_TAREFA]),
    ),
    quemTemProximoPasso(admin, orgId, ctx.agora?.() ?? new Date()),
  ]);
  return contatos.some((contato) => {
    const dele = negocios.filter((n) => n.contact_id === contato);
    if (tarefas.some((t) => t.contact_id === contato && (t.lead_id === null || dele.length === 0))) return true;
    if (!temPasso) return false;
    return dele.length > 0 ? dele.every(temPasso) : temPasso({ id: "", contact_id: contato });
  });
}

/** Mensagem da IA → versão do agente que a escreveu. A ligação dura o que dura a fila de envio. */
async function versoesDoAgente(admin: SupabaseClient, orgId: string, mensagens: string[]): Promise<Map<string, string>> {
  const envios = await buscaEmLotes<{ crm_message_id: string; job_id: string }>(mensagens, (lote) =>
    admin.from("send_ledger").select("crm_message_id, job_id").eq("organization_id", orgId).in("crm_message_id", lote),
  );
  if (envios.error) throw new Error(`envios: ${envios.error.message}`);
  const turnos = await buscaEmLotes<{ job_id: string; agent_version_id: string | null }>(
    [...new Set(envios.data.map((e) => e.job_id))],
    (lote) => admin.from("agent_turn_traces").select("job_id, agent_version_id").eq("organization_id", orgId).in("job_id", lote),
  );
  if (turnos.error) throw new Error(`turnos: ${turnos.error.message}`);
  const doTurno = new Map(turnos.data.map((t) => [t.job_id, t.agent_version_id]));
  // O registro do turno sobrevive à versão apagada.
  const existem = await buscaEmLotes<{ id: string }>([...new Set(turnos.data.flatMap((t) => t.agent_version_id ?? []))], (lote) =>
    admin.from("ai_agent_versions").select("id").eq("organization_id", orgId).in("id", lote),
  );
  if (existem.error) throw new Error(`versões: ${existem.error.message}`);
  const vivas = new Set(existem.data.map((v) => v.id));
  return new Map(envios.data.flatMap((e) => {
    const versao = doTurno.get(e.job_id);
    return versao && vivas.has(versao) ? [[e.crm_message_id, versao] as const] : [];
  }));
}

/** Uma só versão para todas as falas da IA citadas; na dúvida, `null` = versão desconhecida. */
function versaoDoAchado(provas: Citada[], versoes: ReadonlyMap<string, string>): string | null {
  const daIa = provas.filter((p) => p.sent_via === "ai").map((p) => versoes.get(p.id) ?? null);
  return new Set(daIa).size === 1 ? daIa[0]! : null;
}

/** As conversas de que esta tarefa leu alguma mensagem, e até onde. */
async function lidasNaSelecao(admin: SupabaseClient, orgId: string, tarefaId: string) {
  const { linhas, erro } = await lerPaginado<{ conversation_id: string; lida_ate_criada_em: string; lida_ate_id: string }>(
    (inicio, fim, contarTudo) =>
      admin
        .from("trabalhadores_selecao")
        .select("conversation_id, lida_ate_criada_em, lida_ate_id", contarTudo ? { count: "exact" } : undefined)
        .eq("organization_id", orgId).eq("tarefa_id", tarefaId).gt("mensagens_lidas", 0)
        .order("ordem").order("conversation_id").range(inicio, fim),
    21,
  );
  if (erro) throw new Error(`conversas lidas: ${erro}`);
  return linhas;
}

/** Só para a frente. Execução que caiu antes de entregar não anda com o marco. */
async function avancarMarcos({ admin, orgId, tarefaId }: CtxDaExecucao, tarefa: TarefaDaAnalise): Promise<void> {
  const leitor = quemLe(tarefa);
  const linhas = await lidasNaSelecao(admin, orgId, tarefaId);
  const leituras = await leiturasDaTarefa(admin, orgId, tarefaId, linhas.map((l) => l.conversation_id));
  const avancar = async (l: (typeof linhas)[number]) => {
    const marco: Ponto = { created_at: l.lida_ate_criada_em, id: l.lida_ate_id };
    const vistas = await ler<Vista[]>(
      "sobreposição",
      mensagensLegiveis(admin, orgId, "id, created_at, edited_at, revoked_at")
        .eq("conversation_id", l.conversation_id).gte("created_at", antesDoMarco(marco.created_at)).lte("created_at", marco.created_at),
    );
    // A leitura mais antiga manda: mudança depois dela pode não ter sido vista, e volta na próxima rodada.
    const lidaEm = leituras.filter((x) => x.conversation_id === l.conversation_id).map((x) => x.lida_em).sort()[0] ?? null;
    const linha = {
      criada_em: marco.created_at, mensagem_id: marco.id,
      impressao: impressaoDe(vistas.filter((v) => !vemDepois(v, marco)), lidaEm),
    };
    const { error } = await admin
      .from("trabalhadores_marcos").insert({ organization_id: orgId, conversation_id: l.conversation_id, [leitor.coluna]: leitor.id, ...linha });
    if (!error) return;
    if (error.code !== "23505") throw new Error(`marco: ${error.message}`);
    await ler(
      "avançar marco",
      admin
        .from("trabalhadores_marcos").update(linha)
        .eq("organization_id", orgId).eq("conversation_id", l.conversation_id).eq(leitor.coluna, leitor.id)
        .or(`criada_em.lt.${marco.created_at},and(criada_em.eq.${marco.created_at},mensagem_id.lte.${marco.id})`),
    );
  };
  // A leitura completa pode ter centenas, e a ferramenta tem prazo.
  for (let i = 0; i < linhas.length; i += 8) await Promise.all(linhas.slice(i, i + 8).map(avancar));
}
