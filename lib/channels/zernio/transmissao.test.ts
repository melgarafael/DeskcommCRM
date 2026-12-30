import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A transmissão pelo parceiro: o que vai em cada chamada e como o relatório
 * volta. Os corpos de resposta são os da especificação publicada e os da prova
 * real de 16/10/2026 (`cfg/172`), não inventados — desde 11/12/2026 na forma da
 * v2 (openapi-v2): transmissão na raiz, envio como tarefa, relatório por cursor
 * e o erro no corpo único `error.{code, message}`.
 */

vi.mock("./credentials", async (orig) => ({
  ...(await orig<typeof import("./credentials")>()),
  resolveZernioCreds: vi.fn(async () => ({
    accountId: "acc_1",
    apiKey: "chave-de-teste",
    baseUrl: "https://parceiro.test/api",
    source: "session",
  })),
}));

import { ErroDaTransmissao } from "../transmissao-tipos";
import { destinatarioDoParceiro, transmissaoDoParceiro } from "./transmissao";

const admin = {
  from: () => {
    const q = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () => ({ data: { zernio_account_id: "acc_1" }, error: null }),
    };
    return q;
  },
} as never;

const chamadas: Array<{ metodo: string; url: string; corpo: unknown; chave: string | null }> = [];
let respostas: Array<{ status: number; corpo: unknown }> = [];

beforeEach(() => {
  chamadas.length = 0;
  respostas = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL | string, init?: RequestInit) => {
      chamadas.push({
        metodo: init?.method ?? "GET",
        url: String(url),
        corpo: init?.body ? JSON.parse(String(init.body)) : undefined,
        chave: (init?.headers as Record<string, string> | undefined)?.["Idempotency-Key"] ?? null,
      });
      const r = respostas.shift() ?? { status: 200, corpo: {} };
      return new Response(JSON.stringify(r.corpo), { status: r.status });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

/** `GET /v2/accounts/acc_1`: na v2 o `profileId` é um id simples (na v1 era `{_id, name}`). */
const CONTA = { status: 200, corpo: { id: "acc_1", platform: "whatsapp", profileId: "perfil_1" } };

const erroV2 = (status: number, code: string, message: string) => ({
  status,
  corpo: { error: { code, message, type: "invalid_request_error", requestId: "req_1" } },
});

describe("criar", () => {
  it("manda o modelo com o valor já escrito em `components` e o mesmo valor no mapeamento", async () => {
    respostas = [CONTA, { status: 201, corpo: { broadcast: { id: "bc_1", status: "draft" }, recipients: null, job: null } }];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    const { id } = await ops.criar({
      nome: "Oferta da Cafeteira",
      modelo: {
        name: "recordatorio_pedido_web",
        language: "pt_BR",
        components: [{ type: "body", parameters: [{ type: "text", text: "Cafeteira Elétrica" }] }],
        valoresDoCorpo: ["Cafeteira Elétrica"],
      },
    });
    expect(id).toBe("bc_1");
    expect(chamadas[0]!.url).toBe("https://parceiro.test/api/v2/accounts/acc_1");
    const criar = chamadas[1]!;
    expect(criar.url).toBe("https://parceiro.test/api/v2/broadcasts");
    // Criar pede Idempotency-Key na v2.
    expect(criar.chave).toBeTruthy();
    expect(criar.corpo).toEqual({
      profileId: "perfil_1",
      accountId: "acc_1",
      platform: "whatsapp",
      name: "Oferta da Cafeteira",
      template: {
        name: "recordatorio_pedido_web",
        language: "pt_BR",
        components: [{ type: "body", parameters: [{ type: "text", text: "Cafeteira Elétrica" }] }],
        // Medido: o mapeamento não é aplicado — o texto de `components` é o que
        // sai. Ele vai com o MESMO valor para não dizer outra coisa se um dia for.
        variableMapping: { "1": { field: "custom", customValue: "Cafeteira Elétrica" } },
      },
    });
  });

  it("modelo sem variável vai só com nome e idioma", async () => {
    respostas = [CONTA, { status: 201, corpo: { broadcast: { id: "bc_2" } } }];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    await ops.criar({ nome: "x", modelo: { name: "oferta_cafeteira", language: "pt_BR", components: [], valoresDoCorpo: [] } });
    const corpo = chamadas.at(-1)!.corpo as { template: unknown };
    expect(corpo.template).toEqual({ name: "oferta_cafeteira", language: "pt_BR" });
  });
});

describe("adicionar, enviar, ler", () => {
  it("telefones vão em E.164 com o `+`, e o desfecho volta somado", async () => {
    respostas = [{ status: 200, corpo: { added: 2, skipped: 1 } }];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    const r = await ops.adicionar("bc_1", ["+5511987654321", "5511912345678", "+55 11 90000 0000"]);
    expect(r).toEqual({ adicionados: 2, pulados: 1 });
    expect(chamadas[0]!.url).toBe("https://parceiro.test/api/v2/broadcasts/bc_1/recipients");
    expect(chamadas[0]!.corpo).toEqual({ phones: ["+5511987654321", "+5511912345678", "+5511900000000"] });
  });

  it("a v2 aceita até 1.000 telefones por chamada: a lista maior vai em lotes", async () => {
    const telefones = Array.from({ length: 2_500 }, (_, i) => `55119${String(i).padStart(8, "0")}`);
    respostas = [
      { status: 200, corpo: { added: 1000, skipped: 0 } },
      { status: 200, corpo: { added: 1000, skipped: 0 } },
      { status: 200, corpo: { added: 499, skipped: 1 } },
    ];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    expect(await ops.adicionar("bc_1", telefones)).toEqual({ adicionados: 2_499, pulados: 1 });
    expect(chamadas.map((c) => (c.corpo as { phones: string[] }).phones.length)).toEqual([1000, 1000, 500]);
  });

  it("mandar responde com a TAREFA: na fila é `sending`, e com Idempotency-Key", async () => {
    respostas = [{ status: 202, corpo: { id: "job_1", status: "queued", type: "broadcast_send", progress: { done: 0, total: 2 } } }];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    expect(await ops.enviar("bc_1")).toEqual({ estado: "sending" });
    expect(chamadas[0]).toMatchObject({ metodo: "POST", url: "https://parceiro.test/api/v2/broadcasts/bc_1/send" });
    expect(chamadas[0]!.chave).toBeTruthy();
  });

  it("tarefa já concluída: o estado final é o da transmissão, relida — e estado desconhecido é erro", async () => {
    respostas = [
      { status: 202, corpo: { id: "job_1", status: "succeeded", type: "broadcast_send" } },
      { status: 200, corpo: { id: "bc_1", status: "completed" } },
      { status: 200, corpo: { id: "bc_1", status: "paused_by_meta" } },
    ];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    expect(await ops.enviar("bc_1")).toEqual({ estado: "completed" });
    expect(chamadas[1]).toMatchObject({ metodo: "GET", url: "https://parceiro.test/api/v2/broadcasts/bc_1" });
    await expect(ops.ler("bc_1")).rejects.toBeInstanceOf(ErroDaTransmissao);
  });

  it("tarefa que falhou é recusa, com o código da tarefa", async () => {
    respostas = [
      {
        status: 202,
        corpo: { id: "job_1", status: "failed", type: "broadcast_send", errors: [{ code: "payment_required", message: "pague" }] },
      },
    ];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    await expect(ops.enviar("bc_1")).rejects.toMatchObject({ codigo: "payment_required", message: "pague" });
  });

  it("recusa do provedor vira ErroDaTransmissao com o status e o código — 429 é limite de velocidade", async () => {
    respostas = [
      erroV2(403, "message_allowance_exceeded", "Monthly message allowance exceeded"),
      erroV2(429, "rate_limited", "Rate limit exceeded"),
      { status: 502, corpo: "<html>bad gateway</html>" },
    ];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    const recusa = await ops.enviar("bc_1").catch((e: unknown) => e);
    expect(recusa).toMatchObject({ status: 403, codigo: "message_allowance_exceeded", ehLimiteDeVelocidade: false });
    const limite = await ops.enviar("bc_1").catch((e: unknown) => e);
    expect(limite).toMatchObject({ status: 429, codigo: "rate_limited", ehLimiteDeVelocidade: true });
    // Sem o corpo da v2, o código é o status — nunca vazio.
    const semCorpo = await ops.enviar("bc_1").catch((e: unknown) => e);
    expect(semCorpo).toMatchObject({ status: 502, codigo: "http_502" });
  });

  it("409 invalid_resource_state é 'não dá neste estado'", async () => {
    respostas = [erroV2(409, "invalid_resource_state", "already sending")];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    const recusa = await ops.enviar("bc_1").catch((e: unknown) => e);
    expect(recusa).toMatchObject({ status: 409, ehEstadoQueNaoPermite: true });
  });
});

describe("o relatório por destinatário", () => {
  it("lê a linha como a prova real a trouxe", () => {
    expect(
      destinatarioDoParceiro({
        id: "6ad297966c6c507b49d606a0",
        platformIdentifier: "5511912345678",
        contactName: "+5511912345678",
        status: "delivered",
        messageId: "wamid.HBgMNTk1OTgyNDYxMDE3",
        error: null,
        errorCode: null,
        sentAt: "2026-10-16T21:31:04.508Z",
        deliveredAt: "2026-10-16T21:31:07.000Z",
        readAt: null,
      }),
    ).toEqual({
      telefone: "5511912345678",
      status: "delivered",
      idDaMensagem: "wamid.HBgMNTk1OTgyNDYxMDE3",
      codigoDoErro: null,
      erro: null,
      enviadoEm: "2026-10-16T21:31:04.508Z",
      entregueEm: "2026-10-16T21:31:07.000Z",
      lidoEm: null,
    });
  });

  it("falha traz o código numérico como texto e a explicação na frente da mensagem curta", () => {
    expect(
      destinatarioDoParceiro({
        platformIdentifier: "5511900000000",
        status: "failed",
        errorCode: 131049,
        error: "Message failed",
        errorExplanation: "Meta chose not to deliver this marketing message.",
      }),
    ).toMatchObject({ status: "failed", codigoDoErro: "131049", erro: "Meta chose not to deliver this marketing message." });
  });

  it("linha sem telefone ou com status fora do vocabulário é ignorada", () => {
    expect(destinatarioDoParceiro({ status: "sent" })).toBeNull();
    expect(destinatarioDoParceiro({ platformIdentifier: "5511900000000", status: "queued_somewhere" })).toBeNull();
  });

  it("a página diz quantas linhas vieram — é o que avança `pular`, legíveis ou não", async () => {
    respostas = [
      {
        status: 200,
        corpo: {
          data: [{ platformIdentifier: "5511987654321", status: "read" }, { status: "estranho" }],
          pagination: { nextCursor: "c2", hasMore: true },
          summary: { total: 3 },
        },
      },
    ];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    const p = await ops.destinatarios("bc_1", { pular: 0, quantos: 2 });
    expect(p.lidos).toBe(2);
    expect(p.itens).toHaveLength(1);
    expect(p.temMais).toBe(true);
    expect(p.total).toBe(3);
    expect(chamadas[0]!.url).toBe("https://parceiro.test/api/v2/broadcasts/bc_1/recipients?limit=2");
  });

  it("a página seguinte vai pelo CURSOR guardado — a v2 não pagina por deslocamento", async () => {
    respostas = [
      {
        status: 200,
        corpo: {
          data: [
            { platformIdentifier: "5511900000001", status: "sent" },
            { platformIdentifier: "5511900000002", status: "sent" },
          ],
          pagination: { nextCursor: "c2", hasMore: true },
          summary: { total: 3 },
        },
      },
      {
        status: 200,
        corpo: {
          data: [{ platformIdentifier: "5511900000003", status: "delivered" }],
          pagination: { nextCursor: null, hasMore: false },
          summary: { total: 3 },
        },
      },
    ];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    await ops.destinatarios("bc_1", { pular: 0, quantos: 2 });
    const segunda = await ops.destinatarios("bc_1", { pular: 2, quantos: 2 });
    expect(chamadas[1]!.url).toBe("https://parceiro.test/api/v2/broadcasts/bc_1/recipients?limit=2&cursor=c2");
    expect(segunda).toMatchObject({ lidos: 1, temMais: false, total: 3 });
  });

  it("deslocamento sem cursor guardado é leitura fora de ordem — recusa em vez de devolver a página errada", async () => {
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    await expect(ops.destinatarios("bc_1", { pular: 50, quantos: 50 })).rejects.toMatchObject({
      codigo: "pagina_fora_de_ordem",
    });
    expect(chamadas).toHaveLength(0);
  });

  it("resposta sem lista ou sem paginação não vira página vazia", async () => {
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    for (const corpo of [{}, { data: [] }, { data: [], pagination: {} }, { pagination: { hasMore: false } }]) {
      respostas = [{ status: 200, corpo }];
      await expect(ops.destinatarios("bc_1", { pular: 0, quantos: 2 })).rejects.toMatchObject({
        status: 502,
        codigo: "relatorio_inesperado",
      });
    }
  });

  it("sem `total` no resumo, o total fica desconhecido", async () => {
    respostas = [{ status: 200, corpo: { data: [], pagination: { nextCursor: null, hasMore: false } } }];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    await expect(ops.destinatarios("bc_1", { pular: 0, quantos: 2 })).resolves.toMatchObject({ lidos: 0, total: null });
  });
});

describe("cancelar", () => {
  it("409 invalid_resource_state (já terminou ou nem saiu do rascunho) não é falha de quem cancela", async () => {
    respostas = [erroV2(409, "invalid_resource_state", "Cannot cancel in current status")];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    await expect(ops.cancelar("bc_1")).resolves.toBeUndefined();
    expect(chamadas[0]!.url).toBe("https://parceiro.test/api/v2/broadcasts/bc_1/cancel");
  });

  it.each([
    ["500", { status: 500, corpo: { error: "boom" } }],
    ["400, campo inválido", erroV2(400, "invalid_request", "Invalid broadcast id")],
  ])("outra recusa sobe (%s) — a campanha registra que não conseguiu parar o provedor", async (_caso, recusa) => {
    respostas = [recusa];
    const ops = (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;
    await expect(ops.cancelar("bc_1")).rejects.toBeInstanceOf(ErroDaTransmissao);
  });
});

describe("descartar", () => {
  const abrir = async () =>
    (await transmissaoDoParceiro(admin, { organizationId: "org-1", channelSessionId: "sess-1" }))!;

  it("apaga o rascunho pelo DELETE da especificação", async () => {
    const ops = await abrir();
    await expect(ops.descartar("bc_1")).resolves.toBe(true);
    expect(chamadas[0]).toMatchObject({ metodo: "DELETE", url: "https://parceiro.test/api/v2/broadcasts/bc_1" });
  });

  it("404: já não existe, é o que se queria", async () => {
    respostas = [{ status: 404, corpo: { error: "Not found" } }];
    await expect((await abrir()).descartar("bc_1")).resolves.toBe(true);
  });

  it("409: já não é rascunho, nada foi apagado", async () => {
    respostas = [erroV2(409, "invalid_resource_state", "Only drafts can be deleted")];
    await expect((await abrir()).descartar("bc_1")).resolves.toBe(false);
  });

  it("outra recusa sobe: sem isto, o id seria esquecido com o rascunho ainda lá", async () => {
    respostas = [{ status: 500, corpo: { error: "boom" } }];
    await expect((await abrir()).descartar("bc_1")).rejects.toBeInstanceOf(ErroDaTransmissao);
  });
});
