// @vitest-environment node
/**
 * Controle de entrada em grupo no cliente do WAHA (#6346).
 *
 * Mede o contrato das rotas do WAHA 2026.11.1: aprovação de entrada
 * (`settings/security/membership-approval`), pedidos pendentes
 * (`participants/join-requests`), decidir (`/approve`, `/reject`) e remover
 * (`participants/remove`) — URL, método, corpo e leitura do `@lid` com `pn`.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { lerPedidosDeEntrada, WahaClient } from "./client";

let server: Server;
let base = "";
let resposta: { status: number; corpo: unknown };
let chamadas: Array<{ metodo: string; url: string; corpo: unknown; chave: string | string[] | undefined }> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const pedacos: Buffer[] = [];
    req.on("data", (p: Buffer) => pedacos.push(p));
    req.on("end", () => {
      const bruto = Buffer.concat(pedacos).toString("utf8");
      chamadas.push({
        metodo: req.method ?? "",
        url: req.url ?? "",
        corpo: bruto ? JSON.parse(bruto) : null,
        chave: req.headers["x-api-key"],
      });
      res.statusCode = resposta.status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(resposta.corpo));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  chamadas = [];
  resposta = { status: 200, corpo: [] };
});
afterEach(() => {
  resposta = { status: 200, corpo: [] };
});

const cliente = () => new WahaClient(base, "chave-teste");
const GRUPO = "120363000000000000@g.us";

describe("lerPedidosDeEntrada (puro)", () => {
  it("separa o @lid do telefone provado pelo pn e nunca lê dígitos do @lid como telefone", () => {
    const lista = lerPedidosDeEntrada([
      {
        requesterId: "10000000000001@lid",
        requesterPn: "5531988887777@c.us",
        requestMethod: "invite_link",
        timestamp: 1700000000,
      },
      { requesterId: "10000000000002@lid", requesterPn: null, requestMethod: "admin_add", timestamp: null },
      { requesterId: "5531977776666@c.us", requesterPn: null },
    ]);
    expect(lista).toEqual([
      {
        requesterId: "10000000000001@lid",
        requesterPn: "5531988887777@c.us",
        lid: "10000000000001",
        phone: "+5531988887777",
        requestMethod: "invite_link",
        timestamp: 1700000000,
      },
      {
        requesterId: "10000000000002@lid",
        requesterPn: null,
        lid: "10000000000002",
        phone: null,
        requestMethod: "admin_add",
        timestamp: null,
      },
      {
        requesterId: "5531977776666@c.us",
        requesterPn: null,
        lid: null,
        phone: "+5531977776666",
        requestMethod: null,
        timestamp: null,
      },
    ]);
  });

  it("devolve null quando o corpo não é lista (200 estranho não vira fila vazia)", () => {
    expect(lerPedidosDeEntrada({ erro: "talvez" })).toBeNull();
    expect(lerPedidosDeEntrada(null)).toBeNull();
  });
});

describe("WahaClient — controle de entrada em grupo", () => {
  it("lê a exigência de aprovação pelo caminho medido do WAHA", async () => {
    resposta = { status: 200, corpo: { newMembersApprovalRequired: true } };
    const exigir = await cliente().lerAprovacaoDeEntrada("s1", GRUPO);
    expect(exigir).toBe(true);
    expect(chamadas[0]?.metodo).toBe("GET");
    expect(chamadas[0]?.url).toBe(`/api/s1/groups/${encodeURIComponent(GRUPO)}/settings/security/membership-approval`);
    expect(chamadas[0]?.chave).toBe("chave-teste");
  });

  it("define a aprovação e CONFIRMA relendo o estado", async () => {
    resposta = { status: 200, corpo: { newMembersApprovalRequired: true } };
    const confirmado = await cliente().definirAprovacaoDeEntrada("s1", GRUPO, true);
    expect(confirmado).toBe(true);
    expect(chamadas.map((c) => c.metodo)).toEqual(["PUT", "GET"]);
    expect(chamadas[0]?.corpo).toEqual({ newMembersApprovalRequired: true });
  });

  it("lista pedidos pendentes no endpoint de join-requests", async () => {
    resposta = {
      status: 200,
      corpo: [{ requesterId: "10000000000001@lid", requesterPn: "5531988887777@c.us", requestMethod: "invite_link" }],
    };
    const pedidos = await cliente().pedidosDeEntrada("s1", GRUPO);
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0]?.lid).toBe("10000000000001");
    expect(pedidos[0]?.phone).toBe("+5531988887777");
    expect(chamadas[0]?.url).toBe(`/api/s1/groups/${encodeURIComponent(GRUPO)}/participants/join-requests`);
  });

  it("manda o @lid (não o telefone) no corpo de aprovar e de recusar", async () => {
    resposta = { status: 200, corpo: [{ requesterId: "10000000000001@lid", success: true }] };
    const aprovado = await cliente().aprovarPedidosDeEntrada("s1", GRUPO, ["10000000000001@lid"]);
    expect(aprovado).toEqual([{ requesterId: "10000000000001@lid", success: true }]);
    expect(chamadas[0]?.metodo).toBe("POST");
    expect(chamadas[0]?.url).toBe(
      `/api/s1/groups/${encodeURIComponent(GRUPO)}/participants/join-requests/approve`,
    );
    expect(chamadas[0]?.corpo).toEqual({ participants: [{ id: "10000000000001@lid" }] });

    chamadas = [];
    const recusado = await cliente().recusarPedidosDeEntrada("s1", GRUPO, ["10000000000002@lid"]);
    expect(recusado).toEqual([{ requesterId: "10000000000001@lid", success: true }]);
    expect(chamadas[0]?.url).toBe(
      `/api/s1/groups/${encodeURIComponent(GRUPO)}/participants/join-requests/reject`,
    );
    expect(chamadas[0]?.corpo).toEqual({ participants: [{ id: "10000000000002@lid" }] });
  });

  it("remove participante pelo id informado (@lid aceito)", async () => {
    resposta = { status: 200, corpo: { ok: true } };
    await cliente().removerParticipantesDoGrupo("s1", GRUPO, ["10000000000001@lid"]);
    expect(chamadas[0]?.metodo).toBe("POST");
    expect(chamadas[0]?.url).toBe(`/api/s1/groups/${encodeURIComponent(GRUPO)}/participants/remove`);
    expect(chamadas[0]?.corpo).toEqual({ participants: [{ id: "10000000000001@lid" }] });
  });

  it("propaga o status de erro sem fingir sucesso", async () => {
    resposta = { status: 404, corpo: { message: "not found" } };
    await expect(cliente().pedidosDeEntrada("s1", GRUPO)).rejects.toThrow("waha_group_join_requests_404");
    await expect(cliente().aprovarPedidosDeEntrada("s1", GRUPO, ["1@lid"])).rejects.toThrow(
      "waha_group_join_requests_approve_404",
    );
    await expect(cliente().removerParticipantesDoGrupo("s1", GRUPO, ["1@lid"])).rejects.toThrow(
      "waha_group_participants_remove_404",
    );
  });
});
