import type { SupabaseClient } from "@supabase/supabase-js";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { costCentsComDegrau, temPrecoNoMotor, type TokenUsage } from "@/lib/agent-engine/edge/llm/pricing";
import { CredentialUnavailableError, loadCredential } from "@/lib/ai/credentials";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { fail } from "@/lib/api/wrappers";
import { logger } from "@/lib/logger";
import { instanteDoBanco } from "@/lib/tempo/agora";

import type { FornecedorDaChave } from "./contas";
import { abrirPortaDoExecutor } from "./executor-porta";
import { contagens, estimarEntrada, guardarContagem } from "./executor-repasse-entrada";
import { BETAS, conferirAnthropic, conferirOpenAi, lerPedido, LIMITE_DO_CORPO, PedidoRecusado, type Pedido } from "./executor-repasse-regras";
import { chamar, ler } from "./modulo";
import { emTransacao } from "./propostas/comum";

/** Destinos fixos: nada do pedido escolhe para onde a chave vai. */
const DESTINOS = {
  "anthropic/v1/messages": { fornecedor: "anthropic", url: "https://api.anthropic.com/v1/messages", conta: true },
  "anthropic/v1/messages/count_tokens": { fornecedor: "anthropic", url: "https://api.anthropic.com/v1/messages/count_tokens", conta: false },
  "openai/v1/responses": { fornecedor: "openai", url: "https://api.openai.com/v1/responses", conta: true },
} as const satisfies Record<string, { fornecedor: FornecedorDaChave; url: string; conta: boolean }>;
export type RotaDoRepasse = keyof typeof DESTINOS;

const CABECALHOS_DE_IDA = ["accept", "user-agent", "anthropic-version", "openai-beta"];
const CABECALHOS_DE_VOLTA = [
  "content-type", "retry-after", "x-request-id", "openai-model", "openai-processing-ms",
  "etag", "x-models-etag", "x-reasoning-included", "x-should-retry",
];

interface Execucao {
  id: string;
  organization_id: string;
  posse_id: string;
  modelo: string | null;
  conta_id: string | null;
  prazo_em: string;
}

async function execucaoAberta(admin: SupabaseClient, id: string, posse: string): Promise<Execucao | null> {
  return ler<Execucao | null>(
    admin
      .from("trabalhadores_execucoes")
      .select("id, organization_id, posse_id, modelo, conta_id, prazo_em")
      .eq("id", id)
      .eq("posse_id", posse)
      .eq("situacao", "rodando")
      .eq("modalidade", "chave")
      .gt("prazo_em", new Date().toISOString())
      .maybeSingle(),
    "trabalhadores_execucoes",
  );
}

/** Soma o consumo no banco, que responde se a verba acabou. Sem consumo, só pergunta. */
const somar = (admin: SupabaseClient, e: Execucao, uso: Record<string, number | null>) =>
  chamar<"continue" | "pare">(admin, "fn_trabalhadores_somar_uso", { p_execucao: e.id, p_posse: e.posse_id, p_uso: uso });

type Limite = "limite_de_verba" | "limite_do_mes";
interface Reserva {
  /** Custo da execução antes dela. */
  antes: number;
  reservado: number;
  /** Nem o mínimo coube, mas caberia sem o que outra chamada em andamento está segurando: ainda pode voltar. */
  espere?: true;
  /** Nem o mínimo coube, e o que falta já foi gasto. */
  limite?: Limite;
}

/** Segura no banco o que a chamada pode custar, na mesma conta dos testes de correção. `null`: a execução já não está rodando. */
const reservar = (admin: SupabaseClient, e: Execucao, minimo: number, maximo: number) =>
  chamar<Reserva | null>(admin, "fn_trabalhadores_reservar", { p_execucao: e.id, p_posse: e.posse_id, p_minimo: minimo, p_maximo: maximo });

async function pararPelaVerba(admin: SupabaseClient, e: Execucao, limite: Limite): Promise<void> {
  await ler(
    admin
      .from("trabalhadores_execucoes")
      .update({ situacao: "parando", motivo_falha: limite })
      .eq("organization_id", e.organization_id)
      .eq("id", e.id)
      .eq("posse_id", e.posse_id)
      .eq("situacao", "rodando"),
    "trabalhadores_execucoes",
  );
}

async function chaveDaConta(admin: SupabaseClient, e: Execucao, fornecedor: FornecedorDaChave): Promise<string | null> {
  const conta = await ler<{ credential_id: string | null } | null>(
    admin
      .from("trabalhadores_contas")
      .select("credential_id")
      .eq("organization_id", e.organization_id)
      .eq("id", e.conta_id)
      .eq("modalidade", "chave")
      .maybeSingle(),
    "trabalhadores_contas",
  );
  if (!conta?.credential_id) return null;
  try {
    const credencial = await loadCredential(conta.credential_id, e.organization_id);
    return credencial.provider === fornecedor ? credencial.apiKey : null;
  } catch (erro) {
    if (erro instanceof CredentialUnavailableError) return null;
    throw erro;
  }
}

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** Resposta maior que isto não é lida para achar o consumo: vale o máximo autorizado. */
const LIMITE_DA_LEITURA = 16 * 1024 * 1024;

/**
 * Lê o consumo que o fornecedor declara enquanto a resposta passa: evento a evento, ou o JSON inteiro no fim.
 * O que ele não declarou conta pelo previsto, que é o máximo autorizado: o que não aparece no corpo também é cobrado.
 */
export function medidor(fornecedor: FornecedorDaChave, tipoDaResposta: string | null, previsto: TokenUsage) {
  const emEventos = (tipoDaResposta ?? "").toLowerCase().includes("text/event-stream");
  const decodificador = new TextDecoder();
  let resto = "";
  let declarado: Record<string, unknown> = {};
  let terminou = false;

  const ler = (texto: string) => {
    if (!texto.includes('"usage"')) return;
    let evento: Record<string, unknown> | null;
    try {
      evento = JSON.parse(texto) as Record<string, unknown> | null;
    } catch {
      return; // Pedaço que não é JSON não declara consumo; sem declaração vale o previsto.
    }
    const dentro = (evento?.message ?? evento?.response ?? evento) as Record<string, unknown> | null;
    const uso = dentro?.usage ?? evento?.usage;
    if (typeof uso !== "object" || uso === null) return;
    declarado = { ...declarado, ...uso };
    terminou = evento?.type !== "message_start";
  };

  return {
    receber(pedaco: Uint8Array) {
      resto += decodificador.decode(pedaco, { stream: true });
      if (emEventos) {
        const linhas = resto.split("\n");
        resto = linhas.pop()!;
        for (const linha of linhas) if (linha.startsWith("data:")) ler(linha.slice(5));
      }
      if (resto.length > LIMITE_DA_LEITURA) resto = "";
    },
    /** A entrada que o fornecedor disse ter contado, com o cache. `null`: não disse. */
    entradaContada(): number | null {
      if (typeof declarado.input_tokens !== "number") return null;
      const doCache = fornecedor === "anthropic" ? n(declarado.cache_read_input_tokens) + n(declarado.cache_creation_input_tokens) : 0;
      return n(declarado.input_tokens) + doCache;
    },
    fim(): TokenUsage {
      if (!emEventos) ler(resto);
      else if (resto.startsWith("data:")) ler(resto.slice(5));
      const declarouSaida = terminou && typeof declarado.output_tokens === "number";
      const outputTokens = declarouSaida ? n(declarado.output_tokens) : Math.max(n(declarado.output_tokens), previsto.outputTokens);
      if (typeof declarado.input_tokens !== "number") return { ...previsto, outputTokens };
      if (fornecedor === "anthropic") {
        const lidos = n(declarado.cache_read_input_tokens);
        const gravados = n(declarado.cache_creation_input_tokens);
        const umaHora = (declarado.cache_creation as Record<string, unknown> | undefined)?.ephemeral_1h_input_tokens;
        return {
          inputTokens: n(declarado.input_tokens) + lidos + gravados,
          outputTokens,
          cacheReadTokens: lidos,
          cacheWriteTokens: gravados,
          ...(umaHora === undefined ? {} : { cacheWrite1hTokens: n(umaHora) }),
        };
      }
      const detalhe = declarado.input_tokens_details as Record<string, unknown> | undefined;
      return {
        inputTokens: n(declarado.input_tokens),
        outputTokens,
        cacheReadTokens: n(detalhe?.cached_tokens),
        cacheWriteTokens: n(detalhe?.cache_write_tokens),
      };
    },
  };
}

/** Microdólares, arredondados para cima. `null`: modelo sem preço conhecido. */
export function custoEmMicrodolares(modelo: string, uso: TokenUsage): number | null {
  const centavos = costCentsComDegrau(modelo, uso);
  return centavos === null ? null : Math.ceil(centavos * 10_000);
}

/** O pedido como sai daqui: modelo da execução e nada que mude o preço ou o esconda. */
function pedidoFixado(pedido: Pedido, modelo: string): Pedido {
  const {
    service_tier: _prioridade, speed: _velocidade, background: _segundoPlano, inference_geo: _regiao, prompt_cache_retention: _guarda,
    ...resto
  } = pedido;
  return { ...resto, model: modelo };
}

const CAMPO_DA_SAIDA = { anthropic: "max_tokens", openai: "max_output_tokens" } as const satisfies Record<FornecedorDaChave, string>;
const SAIDA_MAXIMA = 64_000;
/** Menos que isto não dá uma resposta útil: a verba acabou. */
const SAIDA_MINIMA = 1024;
/**
 * Limita a saída ao que resta depois da entrada, que conta como gravada no cache, o preço maior. `minimo` e `maximo`: quanto
 * custa a menor resposta útil e a que foi pedida. `null`: nem a menor cabe.
 */
export function caberNaVerba(
  fornecedor: FornecedorDaChave,
  modelo: string,
  pedido: Pedido,
  resta: number,
  entrada = estimarEntrada(fornecedor, pedido).tokens,
): { pedido: Pedido; previsto: TokenUsage; minimo: number; maximo: number } | null {
  const campo = CAMPO_DA_SAIDA[fornecedor];
  const corpo = JSON.stringify(pedido);
  const previsto = (saida: number): TokenUsage => ({
    inputTokens: entrada,
    outputTokens: saida,
    cacheReadTokens: 0,
    cacheWriteTokens: entrada,
    // Guardar por uma hora custa mais, e só acontece quando o pedido diz isso.
    cacheWrite1hTokens: corpo.includes('"1h"') ? entrada : 0,
  });
  const pediu = n(pedido[campo]) || SAIDA_MAXIMA;
  const raciocinio = n((pedido.thinking as Pedido | null | undefined)?.budget_tokens);
  const menor = Math.max(Math.min(pediu, SAIDA_MINIMA), raciocinio + 1);
  const semSaida = custoEmMicrodolares(modelo, previsto(0));
  const comUmMilhao = custoEmMicrodolares(modelo, previsto(1_000_000));
  const [minimo, maximo] = [custoEmMicrodolares(modelo, previsto(menor)), custoEmMicrodolares(modelo, previsto(pediu))];
  if (semSaida === null || comUmMilhao === null || minimo === null || maximo === null || menor > pediu || resta < minimo) return null;
  const cabem = resta >= maximo ? pediu : Math.floor(((resta - semSaida) * 1_000_000) / (comUmMilhao - semSaida));
  const saida = Math.max(menor, Math.min(pediu, cabem));
  return { pedido: { ...pedido, [campo]: saida }, previsto: previsto(saida), minimo, maximo };
}

/** Com o cliente fora ou o prazo vencido, a espera acaba sem a vez. */
const ESPERA_PELA_VEZ_MS = 120_000;
/**
 * Quem espera a reserva de outra chamada tenta de novo depois disto. O Claude Code repete dez vezes sozinho, e o Codex, por
 * docker/trabalhadores/codex-config.toml: juntas passam dos dez minutos em que a reserva de um teste de correção vence.
 */
const ESPERA_PELA_RESERVA_S = "60";
/** ponytail: fila na memória, porque o app do kit é um processo só; com réplicas, trava no banco. */
const filas = new Map<string, Promise<void>>();

/** Uma chamada paga por vez em cada execução: duas juntas caberiam no que resta, e somadas não. Devolve quem solta a vez. */
export async function pegarAVez(execucaoId: string, desistir: AbortSignal): Promise<(() => void) | null> {
  const anterior = filas.get(execucaoId) ?? Promise.resolve();
  let soltar!: () => void;
  const minha = new Promise<void>((resolver) => (soltar = resolver));
  const depoisDeMim = anterior.then(() => minha);
  filas.set(execucaoId, depoisDeMim);
  void depoisDeMim.then(() => {
    if (filas.get(execucaoId) === depoisDeMim) filas.delete(execucaoId);
  });
  const desistiu = new Promise<false>((resolver) => {
    if (desistir.aborted) resolver(false);
    else desistir.addEventListener("abort", () => resolver(false), { once: true });
  });
  if (await Promise.race([desistiu, anterior.then(() => true)])) return soltar;
  soltar();
  return null;
}

/** Falha antes de qualquer byte sair daqui: não há o que cobrar. Fora destas, conta como enviado. */
const NAO_SAIU = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
const naoSaiu = (erro: unknown) => NAO_SAIU.has(String(((erro as Error | null)?.cause as { code?: unknown } | undefined)?.code));

export async function repassar(req: Request, rota: RotaDoRepasse): Promise<Response> {
  const porta = await abrirPortaDoExecutor(req);
  if (!porta.ok) return porta.response;
  const { admin, requestId } = porta;
  const destino = DESTINOS[rota];
  const recusar = (codigo: string, mensagem: string, status: number, headers?: Record<string, string>) =>
    fail(codigo, mensagem, status, { requestId, headers });
  const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const [id, posse] = [req.headers.get("x-execucao") ?? "", req.headers.get("x-posse") ?? ""];
  let soltarAVez: (() => void) | null = null;
  try {
    const execucao = uuid.test(id) && uuid.test(posse) ? await execucaoAberta(admin, id, posse) : null;
    if (!execucao) return recusar("forbidden", "No open run.", 403);
    const { modelo } = execucao;
    if (!modelo || !temPrecoNoMotor(modelo)) return recusar("trabalhadores_modelo_sem_preco", "Model without a known price.", 403);

    if ((req.headers.get("content-encoding") ?? "identity").toLowerCase() !== "identity") {
      return recusar("trabalhadores_model_request_refused", "Compressed body.", 415);
    }
    const lido = await lerCorpoComTeto(req, LIMITE_DO_CORPO, { requestId });
    if (!lido.ok) return lido.response;
    const recebido = lerPedido(await lido.corpo.text());
    (destino.fornecedor === "anthropic" ? conferirAnthropic : conferirOpenAi)(recebido);
    const chave = await chaveDaConta(admin, execucao, destino.fornecedor);
    if (!chave) return recusar("trabalhadores_chave_indisponivel", "No usable key.", 401);

    // Hora ilegível vale como vencida: sem prazo, a chamada não teria quem a cortasse.
    const prazoEm = new Date(instanteDoBanco(execucao.prazo_em) ?? 0).getTime();
    const prazo = AbortSignal.any([req.signal, AbortSignal.timeout(Math.max(1, prazoEm - Date.now()))]);
    if (destino.conta) {
      soltarAVez = await pegarAVez(execucao.id, AbortSignal.any([prazo, AbortSignal.timeout(ESPERA_PELA_VEZ_MS)]));
      if (!soltarAVez) return recusar("trabalhadores_tentativa_em_andamento", "Another model call is open.", 429, { "Retry-After": "5" });
    }
    if (destino.conta) await acertarPendente(execucao.id);
    // Com a vez na mão: só agora o que já foi gasto não muda até esta chamada terminar.
    const encerrada = () => recusar("trabalhadores_execucao_encerrada", "The run must stop.", 403);
    if ((await somar(admin, execucao, {})) === "pare") return encerrada();
    const fixado = pedidoFixado(recebido, modelo);

    const cabecalhos = new Headers({ "content-type": "application/json" });
    for (const nome of CABECALHOS_DE_IDA) {
      const valor = req.headers.get(nome);
      if (valor) cabecalhos.set(nome, valor);
    }
    if (destino.fornecedor === "anthropic") {
      const betas = (req.headers.get("anthropic-beta") ?? "").split(",").map((b) => b.trim()).filter((b) => BETAS.has(b));
      if (betas.length > 0) cabecalhos.set("anthropic-beta", betas.join(","));
      cabecalhos.set("x-api-key", chave);
    } else cabecalhos.set("authorization", `Bearer ${chave}`);

    // Daqui até o acerto, o máximo autorizado conta como gasto, aconteça o que acontecer.
    const estimada = destino.conta ? estimarEntrada(destino.fornecedor, fixado, contagens.get(execucao.id)) : null;
    const inteira = estimada && caberNaVerba(destino.fornecedor, modelo, fixado, Infinity, estimada.tokens);
    const verba = inteira ? await reservar(admin, execucao, inteira.minimo, inteira.maximo) : null;
    if (inteira && !verba) return encerrada();
    if (verba?.espere) return recusar("trabalhadores_verba_reservada", "Budget held by another open call.", 429, { "Retry-After": ESPERA_PELA_RESERVA_S });
    const cabe = estimada ? verba && caberNaVerba(destino.fornecedor, modelo, fixado, verba.reservado, estimada.tokens) : { pedido: fixado, previsto: null };
    if (!cabe) {
      await pararPelaVerba(admin, execucao, verba?.limite ?? "limite_de_verba");
      return encerrada();
    }
    const { previsto } = cabe;
    const reservado = verba?.reservado ?? 0;
    /** Troca a reserva pelo que foi gasto. `null`: nada foi cobrado. */
    const contar = async (uso: TokenUsage | null) => {
      if (!verba) return;
      const custo = uso ? (custoEmMicrodolares(modelo, uso) ?? reservado) : 0;
      await acertar({ orgId: execucao.organization_id, execucaoId: execucao.id, antes: verba.antes, reservado, uso, custo }, requestId);
    };
    let resposta: Response;
    let saiu = false;
    try {
      prazo.throwIfAborted();
      saiu = true;
      resposta = await fetch(destino.url, { method: "POST", headers: cabecalhos, body: JSON.stringify(cabe.pedido), redirect: "manual", signal: prazo });
    } catch (erro) {
      // O pedido já tinha saído: o fornecedor pode ter cobrado.
      await contar(saiu && !naoSaiu(erro) ? previsto : null);
      throw erro;
    }
    if (resposta.status >= 300 && resposta.status < 400) {
      await contar(null);
      await resposta.body?.cancel();
      return recusar("ai_provider_error", "Provider redirected.", 502);
    }
    const volta = new Headers({ "x-crm-request-id": requestId });
    for (const nome of CABECALHOS_DE_VOLTA) {
      const valor = resposta.headers.get(nome);
      if (valor) volta.set(nome, valor);
    }
    if (!previsto || !resposta.ok) {
      await contar(null);
      return new Response(resposta.body, { status: resposta.status, headers: volta });
    }
    if (!resposta.body) {
      await contar(previsto);
      return new Response(null, { status: resposta.status, headers: volta });
    }
    const conta = medidor(destino.fornecedor, resposta.headers.get("content-type"), previsto);
    const soltarNoFim = soltarAVez!;
    soltarAVez = null; // Agora quem solta é o fim da resposta.
    const fechar = async (uso: TokenUsage) => {
      if (estimada) guardarContagem(execucao.id, estimada.ate, conta.entradaContada());
      await contar(uso).finally(soltarNoFim);
    };
    return new Response(medido(resposta.body, conta, fechar), { status: resposta.status, headers: volta });
  } catch (erro) {
    if (erro instanceof PedidoRecusado) return recusar("trabalhadores_model_request_refused", erro.message, erro.status);
    // Só o tipo do erro: a mensagem do fornecedor pode repetir o pedido.
    logger.error("[trabalhadores.repasse] o pedido ao modelo falhou", { request_id: requestId, tipo: erro instanceof Error ? erro.name : "desconhecido" });
    return recusar("ai_provider_error", "Model request failed.", 502);
  } finally {
    soltarAVez?.();
  }
}

interface Acerto {
  orgId: string;
  execucaoId: string;
  /** Custo da execução antes da reserva. Com a reserva em cima, é a marca de que o acerto ainda não foi feito. */
  antes: number;
  reservado: number;
  uso: TokenUsage | null;
  custo: number;
}

/**
 * Acertos que o banco não aceitou, no máximo um por execução: a chamada seguinte dela não sai antes de resolver.
 * ponytail: na memória, como as filas; se o processo reiniciar, fica valendo o reservado, que nunca é menos que o gasto autorizado.
 */
const pendentes = new Map<string, Acerto>();

/** Não falha: quem pediu recebe a resposta, e a reserva continua contando até o acerto entrar. */
async function acertar(acerto: Acerto, requestId: string): Promise<void> {
  pendentes.set(acerto.execucaoId, acerto);
  try {
    await acertarPendente(acerto.execucaoId);
  } catch (erro) {
    logger.error("[trabalhadores.repasse] o consumo não foi gravado; vale o reservado", {
      request_id: requestId,
      execucao_id: acerto.execucaoId,
      error: erro instanceof Error ? erro.message.slice(0, 300) : "desconhecido",
    });
  }
}

/** Repetir não conta duas vezes: só mexe enquanto o custo ainda é o de antes mais a reserva. */
export async function acertarPendente(execucaoId: string): Promise<void> {
  const a = pendentes.get(execucaoId);
  if (!a) return;
  await emTransacao(getRequestPool(), async (db) => {
    // A tarefa antes da execução, na ordem das funções do banco.
    await db.query(
      `select 1 from public.trabalhadores_tarefas where (organization_id, id) in (
         select organization_id, tarefa_id from public.trabalhadores_execucoes where organization_id = $1 and id = $2) for no key update`,
      [a.orgId, a.execucaoId],
    );
    const { rows } = await db.query<{ tarefa_id: string; situacao: string }>(
      `update public.trabalhadores_execucoes
          set custo_microdolares = $4, reservado_microdolares = 0, entrada = entrada + $5, entrada_em_cache = entrada_em_cache + $6, saida = saida + $7
        where organization_id = $1 and id = $2 and custo_microdolares = $3
        returning tarefa_id, situacao`,
      [
        a.orgId, a.execucaoId, a.antes + a.reservado, a.antes + a.custo,
        a.uso?.inputTokens ?? 0, a.uso?.cacheReadTokens ?? 0, a.uso?.outputTokens ?? 0,
      ],
    );
    const e = rows[0];
    // Encerrada nesse meio-tempo, a tarefa já somou a reserva.
    if (e && !["na_fila", "rodando", "parando"].includes(e.situacao)) {
      await db.query(
        "update public.trabalhadores_tarefas set gasto_microdolares = gasto_microdolares + $3 where organization_id = $1 and id = $2",
        [a.orgId, e.tarefa_id, a.custo - a.reservado],
      );
    }
  });
  if (pendentes.get(execucaoId) === a) pendentes.delete(execucaoId);
}

/** A resposta passa inteira e, no fim ou no corte, o consumo entra na conta uma vez só. */
function medido(
  origem: ReadableStream<Uint8Array>,
  conta: ReturnType<typeof medidor>,
  contar: (uso: TokenUsage) => Promise<void>,
): ReadableStream<Uint8Array> {
  const leitor = origem.getReader();
  let contado: Promise<void> | null = null;
  const fechar = () => (contado ??= contar(conta.fim()));
  return new ReadableStream<Uint8Array>({
    async pull(controle) {
      let lido: Awaited<ReturnType<typeof leitor.read>>;
      try {
        lido = await leitor.read();
      } catch (erro) {
        await fechar();
        throw erro;
      }
      if (lido.done) {
        await fechar();
        controle.close();
        return;
      }
      conta.receber(lido.value);
      controle.enqueue(lido.value);
    },
    async cancel(motivo) {
      await Promise.allSettled([leitor.cancel(motivo), fechar()]);
    },
  });
}
