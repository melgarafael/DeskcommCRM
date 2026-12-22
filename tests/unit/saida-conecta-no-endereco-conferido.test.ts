/**
 * A chamada de saída conecta exatamente no endereço que a guarda conferiu.
 *
 * A guarda resolve o nome e julga o endereço. A conexão tem de usar ESSE
 * endereço — não o de uma consulta nova, que ninguém julgou. O teste observa o
 * endereço que cada socket recebeu para conectar, não a chamada da guarda.
 *
 * Bancada, sem rede de fora:
 *  - um resolvedor dublê responde `CONFERIDO` na primeira consulta e `OUTRO`
 *    em todas as seguintes;
 *  - todo socket aberto para `NOME` tem o endereço que recebeu anotado em
 *    `conexoes` e é levado ao receptor local (o endereço conferido é público,
 *    e teste não sai da máquina).
 */
import { createServer, type Server } from "node:http";
import net from "node:net";
import type { LookupAddress } from "node:dns";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CONFERIDO: LookupAddress = { address: "93.184.216.34", family: 4 };
const OUTRO: LookupAddress = { address: "127.0.0.1", family: 4 };
const NOME = "receptor.exemplo.test";

const duble = vi.hoisted(() => ({ consultas: 0 }));
function proximaResposta(): LookupAddress {
  duble.consultas += 1;
  return duble.consultas === 1 ? CONFERIDO : OUTRO;
}

vi.mock("node:dns/promises", () => {
  const lookup = async () => [proximaResposta()];
  return { lookup, default: { lookup } };
});

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/channels/zernio/credentials", () => ({
  resolveZernioCreds: async () => ({ accountId: "conta", apiKey: "sk_test", baseUrl: "https://zernio.com/api" }),
}));

import { zernioAdapter } from "@/lib/channels/adapters/zernio";
import { socialAdapter } from "@/lib/channels/social/adapter";
import { executeCallWebhook } from "@/lib/automation/actions/call-webhook";
import type { ActionCtx } from "@/lib/automation/types";
import { fetchDeSaida } from "@/lib/mcp/servidor-externo/chamada";

type Feito = (erro: Error | null, endereco?: string | LookupAddress[], familia?: number) => void;
type Lookup = (host: string, opcoes: { all?: boolean }, feito: Feito) => void;

/** O endereço que cada socket para `NOME` recebeu para conectar. */
let conexoes: string[] = [];
let recebidos: Array<{ metodo: string; corpo: string; evento: string | undefined }> = [];
let servidor: Server;
let porta = 0;
let espiao: { mockRestore: () => void };

beforeEach(async () => {
  duble.consultas = 0;
  conexoes = [];
  recebidos = [];
  servidor = createServer((req, res) => {
    const pedacos: Buffer[] = [];
    req.on("data", (p: Buffer) => pedacos.push(p));
    req.on("end", () => {
      recebidos.push({
        metodo: req.method ?? "",
        corpo: Buffer.concat(pedacos).toString("utf8"),
        evento: req.headers["x-deskcomm-event"] as string | undefined,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  porta = (servidor.address() as net.AddressInfo).port;

  const conectar = net.Socket.prototype.connect;
  espiao = vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function (this: net.Socket, ...args: unknown[]) {
    const opcoes = (Array.isArray(args[0]) ? args[0][0] : args[0]) as { host?: string; lookup?: Lookup } | undefined;
    if (opcoes && typeof opcoes === "object" && opcoes.host === NOME) {
      const doChamador = opcoes.lookup;
      opcoes.lookup = (host, opcoesDoLookup, feito) => {
        const entregar = (endereco: string) => {
          conexoes.push(endereco);
          if (opcoesDoLookup.all) feito(null, [OUTRO]);
          else feito(null, OUTRO.address, OUTRO.family);
        };
        // Sem lookup próprio, o socket consulta o resolvedor de novo.
        if (!doChamador) return entregar(proximaResposta().address);
        doChamador(host, opcoesDoLookup, (erro, endereco) => {
          if (erro || endereco === undefined) return feito(erro ?? new Error("sem endereço"));
          entregar(typeof endereco === "string" ? endereco : endereco[0]!.address);
        });
      };
    }
    return (conectar as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect);
});

afterEach(async () => {
  espiao.mockRestore();
  servidor.closeAllConnections();
  await new Promise<void>((ok) => servidor.close(() => ok()));
});

function ctx(): ActionCtx {
  return {
    admin: {} as ActionCtx["admin"],
    organizationId: "org-1",
    ruleId: "rule-1",
    ruleName: "Automação de teste",
    requestId: "req-1",
    event: {
      id: "evt-1",
      organization_id: "org-1",
      event_type: "lead.created",
      entity_kind: "crm_lead",
      entity_id: "lead-1",
      payload: { foo: "bar" },
      metadata: {},
      consumed_by: [],
      attempts: 0,
    },
    context: { lead: { id: "lead-1", title: "Fulano" } },
  };
}

describe("a chamada de saída conecta no endereço que a guarda conferiu", () => {
  it("controle da bancada: uma chamada que resolve por conta própria recebe o que o resolvedor disser", async () => {
    duble.consultas = 1; // a primeira resposta já foi dada a outro
    await fetch(`http://${NOME}:${porta}/controle`);
    expect(conexoes).toEqual([OUTRO.address]);
  });

  it("webhook de saída: conecta no endereço conferido e a entrega chega inteira", async () => {
    const resultado = await executeCallWebhook(ctx(), { url: `http://${NOME}:${porta}/hook` }, { retryDelaysMs: [] });

    expect(conexoes).toEqual([CONFERIDO.address]);
    expect(resultado.status).toBe("success");
    expect(recebidos).toHaveLength(1);
    expect(recebidos[0]!.metodo).toBe("POST");
    expect(recebidos[0]!.evento).toBe("lead.created");
    expect(JSON.parse(recebidos[0]!.corpo).event).toBe("lead.created");
  });

  it("servidor MCP externo: conecta no endereço conferido, com método e corpo", async () => {
    const url = `http://${NOME}:${porta}/mcp`;
    const resposta = await fetchDeSaida(url)(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"jsonrpc":"2.0"}',
    });

    expect(conexoes).toEqual([CONFERIDO.address]);
    expect(resposta.status).toBe(200);
    expect(await resposta.text()).toBe("{}");
    expect(recebidos).toEqual([{ metodo: "POST", corpo: '{"jsonrpc":"2.0"}', evento: undefined }]);
  });

  it.each([
    ["provedor parceiro", zernioAdapter],
    ["redes sociais", socialAdapter],
  ])("mídia recebida (%s): conecta no endereço conferido e o arquivo chega inteiro", async (_canal, adapter) => {
    const midia = await adapter.fetchInboundMedia!({
      organizationId: "org-1",
      sessionRef: "conta",
      url: `http://${NOME}:${porta}/foto.png`,
    });

    expect(conexoes).toEqual([CONFERIDO.address]);
    expect(midia.buffer.toString("utf8")).toBe("{}");
    expect(recebidos).toEqual([{ metodo: "GET", corpo: "", evento: undefined }]);
  });
});
