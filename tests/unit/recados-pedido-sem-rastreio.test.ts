// @vitest-environment node
/**
 * O PEDIDO DOS RECADOS NÃO LEVA CABEÇALHO QUE O CANAL NÃO ESCREVEU — medido no
 * que CHEGA a um servidor HTTP de verdade, com a telemetria ligada do jeito que
 * o produto a liga (`sentry.server.config.ts`).
 *
 * `recados-forma-do-pedido.test.ts` olha o que o canal ENTREGA ao `fetch`. Não
 * basta: a telemetria escreve no pedido depois disso, por dentro do `fetch`, e
 * um dublê de `fetch` nunca vê. Com ela ligada, todo pedido de saída do servidor
 * ganha `sentry-trace` e `baggage`, e o segundo carrega a chave pública e a
 * organização do Sentry de quem instalou: um identificador daquela instalação.
 * O README promete que o pedido não identifica ninguém.
 *
 * ## O controle (sem ele o verde não prova nada)
 *
 * Um `fetch` comum, neste mesmo processo e para este mesmo servidor, tem de
 * chegar COM os dois cabeçalhos. Se não chegar, a telemetria não instrumentou o
 * `fetch` aqui, e "o pedido dos recados chegou limpo" seria silêncio, não medida.
 *
 * ## Os dois jeitos de ligar a telemetria
 *
 * Com DSN próprio o produto amostra todas as transações; no Sentry da comunidade,
 * nenhuma (`tracesSampleRate` 1 ou 0 em `sentry.server.config.ts` — é a única
 * diferença entre os dois). O SDK é iniciado uma vez, pelo arquivo do produto, e
 * a taxa é trocada no cliente já iniciado: o DSN da comunidade é de verdade, e
 * este arquivo não manda nada para fora.
 *
 * Nada sai da máquina: o servidor escuta em 127.0.0.1 e o DSN é falso, apontado
 * para a mesma porta por outro nome de host (o SDK não instrumenta o pedido que
 * vai ao próprio DSN — com o mesmo host, o controle ficaria cego).
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  env: {
    RECADOS_GERAL: "",
    RECADOS_AVISOS: "",
    RECADOS_OPORTUNIDADES: "",
    RECADOS_ORIGEM: "",
    // Qualquer valor acorda o canal; a resposta 404 encerra a busca antes de conferir assinatura.
    RECADOS_CHAVE_PUBLICA: "chave-de-teste",
  },
}));

vi.mock("@/lib/env", () => ({ env: h.env }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/instalacao/config", () => ({
  linhasDaInstalacao: async () => new Map<string, string>(),
  gravarLinhasDaInstalacao: async () => true,
  gravarSeAusente: async () => null,
  trocarLinhaDaInstalacao: async () => "erro",
  voltarAoAmbiente: async () => ({ ok: true }),
}));

// Só o tipo: o SDK é carregado no `beforeAll`, depois de o DSN estar no ambiente.
import type * as ModuloDoSentry from "@sentry/nextjs";

import { atualizarRecados, esquecerRecados } from "@/lib/recados/busca";
import type { EstadoDosRecados } from "@/lib/recados/estado";

/** O que o canal escreve. */
const DO_CANAL = ["accept"];
/** O que o `fetch` do Node põe sozinho em todo pedido (medido; desenho: C4). Nenhum identifica quem pede. */
const DO_FETCH = ["accept-encoding", "accept-language", "cache-control", "connection", "host", "pragma", "sec-fetch-mode", "user-agent"];
const RASTREIO = ["sentry-trace", "baggage"];

const ESTADO_JA_BUSCOU: EstadoDosRecados = {
  linhas: new Map(),
  avisoExibidoEm: null,
  estreiaFechadaEm: null,
  apresentacaoVistaEm: null,
  pediuParaVerEm: null,
  primeiraBuscaEm: 0,
  marcas: {},
  faixaEmExibicao: null,
  ultimaFaixaOportunidadeEm: null,
  revogadas: new Set(),
  pisos: new Map(),
};

let Sentry: typeof ModuloDoSentry;
let servidor: Server;
let base = "";
const chegaram: Array<{ caminho: string; cabecalhos: string[]; valores: Record<string, string> }> = [];

beforeAll(async () => {
  servidor = createServer((pedido, resposta) => {
    const valores = Object.fromEntries(Object.entries(pedido.headers).map(([nome, valor]) => [nome, String(valor)]));
    chegaram.push({ caminho: pedido.url ?? "", cabecalhos: Object.keys(pedido.headers).sort(), valores });
    pedido.resume();
    resposta.statusCode = 404;
    resposta.end();
  });
  await new Promise<void>((pronto) => servidor.listen(0, "127.0.0.1", pronto));
  const { port } = servidor.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;

  // O produto lê o DSN do ambiente ao carregar a configuração: primeiro o DSN, depois o import.
  process.env.SENTRY_DSN = `http://chavepublicadeteste@localhost:${port}/4242`;
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  Sentry = await import("@sentry/nextjs");
  await import("@/sentry.server.config");
});

afterAll(async () => {
  await Sentry.close(2000);
  await new Promise<void>((fechou) => servidor.close(() => fechou()));
});

beforeEach(() => {
  chegaram.length = 0;
  esquecerRecados();
  h.env.RECADOS_ORIGEM = `${base}/v1/publicado.json`;
});

/** O que chegou ao servidor em `caminho`, depois de `pedir` — dentro de uma requisição rastreada ou fora dela. */
async function oQueChegou(caminho: string, pedir: () => Promise<unknown>, dentroDeUmaRequisicao: boolean) {
  if (dentroDeUmaRequisicao) await Sentry.startSpan({ name: "GET /app/settings/recados", op: "http.server" }, pedir);
  else await pedir();
  const recebidos = chegaram.filter((c) => c.caminho === caminho);
  const [recebido] = recebidos;
  if (recebidos.length !== 1 || !recebido) throw new Error(`chegaram ${recebidos.length} pedidos em ${caminho}, e não 1`);
  return recebido;
}

describe.each([
  { telemetria: "DSN próprio (toda transação amostrada)", taxa: 1, onde: "dentro de uma requisição rastreada", dentro: true },
  { telemetria: "DSN próprio (toda transação amostrada)", taxa: 1, onde: "fora de qualquer requisição", dentro: false },
  { telemetria: "amostragem zerada, como no Sentry da comunidade", taxa: 0, onde: "dentro de uma requisição rastreada", dentro: true },
  { telemetria: "amostragem zerada, como no Sentry da comunidade", taxa: 0, onde: "fora de qualquer requisição", dentro: false },
])("telemetria ligada — $telemetria — $onde", ({ taxa, dentro }) => {
  beforeEach(() => {
    const cliente = Sentry.getClient();
    if (!cliente) throw new Error("a configuração do produto não iniciou o Sentry: este arquivo não mede nada");
    cliente.getOptions().tracesSampleRate = taxa;
  });

  it("controle: um fetch comum deste processo CHEGA com os cabeçalhos de rastreio", async () => {
    const recebido = await oQueChegou("/controle", () => fetch(`${base}/controle`), dentro);
    expect(recebido.cabecalhos, "a telemetria não instrumentou o fetch: este arquivo não mede nada").toEqual(
      expect.arrayContaining(RASTREIO),
    );
    // É isto que identifica a instalação: a chave pública do Sentry dela viaja no pedido.
    expect(recebido.valores.baggage).toContain("sentry-public_key=chavepublicadeteste");
  });

  it("o pedido dos recados chega só com o que o canal e o fetch escrevem", async () => {
    const recebido = await oQueChegou("/v1/publicado.json", () => atualizarRecados(ESTADO_JA_BUSCOU, Date.now()), dentro);
    for (const nome of RASTREIO) expect(recebido.cabecalhos).not.toContain(nome);
    expect(recebido.cabecalhos.filter((nome) => !DO_FETCH.includes(nome))).toEqual(DO_CANAL);
    expect(JSON.stringify(recebido.valores)).not.toContain("chavepublicadeteste");
  });
});
