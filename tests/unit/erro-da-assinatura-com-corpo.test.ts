/**
 * O 400 DA ASSINATURA NÃO PODE FICAR SÓ COMO "Bad Request" (#6305).
 *
 * O SDK monta `APICallError.message` com o texto do status (`Response.statusText`)
 * quando o corpo não cabe no schema de erro dele. Era o caso dos 400 da
 * assinatura: `llm_calls.error_message` gravava "Bad Request" e não dava para
 * saber se era a cota da assinatura ou um payload recusado. O corpo real fica
 * em `responseBody` e agora completa a mensagem — redigido e truncado — e é o
 * MESMO texto que `classificarFalhaDaAssinatura` lê na decisão da queda.
 *
 * Controles negativos: sem corpo a mensagem continua a do status; um 400 de
 * payload (sem a frase da assinatura) continua `erro_de_pedido` e NÃO cai para
 * a reserva.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  limitarMensagemDoProvedor,
  normalizarErroDoProvedor,
  redigirSegredoDoProvedor,
} from "@/lib/agent-engine/edge/llm/erro-do-provedor";
import {
  PROVEDOR_POR_ASSINATURA,
  classificarFalhaDaAssinatura,
  decidirQuedaDoProvedor,
} from "@/lib/ai/pontos/reserva-da-assinatura";

import type { ErroNormalizado } from "@/lib/agent-engine/edge/llm/erro-do-provedor";

/** A redação de segredo da produção; o `scrubMessage` entra no seam, fora daqui. */
const redacao = (texto: string) => limitarMensagemDoProvedor(redigirSegredoDoProvedor(texto));

const CORPO_DO_INCIDENTE =
  "The ChatGPT user has reached their Subscription Sharing usage limit. " +
  "Ask the user to try again after their usage limit resets or use an API key instead.";

/** O erro como o SDK entrega: `Error` com statusText na mensagem e corpo à parte. */
function erroDoSdk(corpo: string | undefined, statusCode = 400): Error {
  return Object.assign(new Error("Bad Request"), {
    statusCode,
    ...(corpo === undefined ? {} : { responseBody: corpo }),
  });
}

function normalizar(erro: unknown): ErroNormalizado {
  return normalizarErroDoProvedor(erro, redacao);
}

describe("o corpo da recusa completa o 'Bad Request' (#6305)", () => {
  it("400 com corpo JSON: a mensagem do corpo é registrada, não só o texto do status", () => {
    const erro = erroDoSdk(
      JSON.stringify({
        error: { message: "invalid parameter: temperature", type: "invalid_request_error" },
      }),
    );

    const { http_status, error_message } = normalizar(erro);

    expect(http_status).toBe(400);
    expect(error_message).not.toBe("Bad Request");
    expect(error_message).toContain("invalid parameter: temperature");
  });

  it("400 com corpo JSON que ecoa o cabeçalho de autorização: redigido e truncado", () => {
    const segredo = "tok_abcdefghijklmnop";
    const corpo = JSON.stringify({
      error: {
        message: `recusa ecoando Authorization: Bearer ${segredo} e ${"detalhe ".repeat(120)}`,
      },
    });

    const { error_message } = normalizar(erroDoSdk(corpo));

    expect(error_message).not.toContain(segredo);
    expect(error_message).not.toMatch(/Bearer\s+tok_/);
    expect(error_message).toContain("[CHAVE]");
    expect(error_message.length).toBeLessThanOrEqual(500);
  });

  it("400 com corpo de texto puro também completa a mensagem", () => {
    const { error_message } = normalizar(erroDoSdk("invalid prompt: maximum context length exceeded"));

    expect(error_message).not.toBe("Bad Request");
    expect(error_message).toContain("invalid prompt: maximum context length exceeded");
  });

  it("controle: 400 SEM corpo continua sendo o texto do status", () => {
    const { http_status, error_message } = normalizar(erroDoSdk(undefined));

    expect(http_status).toBe(400);
    expect(error_message).toBe("Bad Request");
  });
});

describe("o seam continua ligado à régua pura (#6305)", () => {
  it("normalizarErro aplica a mesma redação e o mesmo complemento de corpo", () => {
    const fonte = readFileSync(
      join(process.cwd(), "lib/agent-engine/edge/llm/run-model-call.ts"),
      "utf8",
    );

    expect(fonte).toMatch(/normalizarErroDoProvedor\(err,\s*redigirMensagemDoProvedor\)/);
    expect(fonte).toMatch(
      /redigirMensagemDoProvedor\(bruto:\s*string\): string \{\s*return limitarMensagemDoProvedor\(redigirTextoDoProvedor\(bruto\)\);/,
    );
    expect(fonte).toMatch(
      /redigirTextoDoProvedor\(bruto:\s*string\): string \{\s*return scrubMessage\(redigirSegredoDoProvedor\(bruto\)\);/,
    );
  });
});

describe("o 400 da assinatura com o limite só no corpo cai na reserva (#6305)", () => {
  it("a frase 'Subscription Sharing usage limit' no corpo classifica como limite_de_uso e tenta a reserva", () => {
    const erro = erroDoSdk(JSON.stringify({ error: { message: CORPO_DO_INCIDENTE } }));

    const normalizado = normalizar(erro);
    expect(normalizado.http_status).toBe(400);
    expect(normalizado.error_message).toContain("Subscription Sharing usage limit");

    const motivo = classificarFalhaDaAssinatura(
      normalizado.http_status,
      normalizado.error_message,
    );
    expect(motivo).toBe("limite_de_uso");
    expect(motivo).not.toBe("erro_de_pedido");

    const decisao = decidirQuedaDoProvedor({
      provider: PROVEDOR_POR_ASSINATURA,
      status: normalizado.http_status,
      detalhe: normalizado.error_message,
      temChaveDeReserva: true,
    });
    expect(decisao).toEqual({
      acao: "tentar_reserva",
      provedorDeReserva: "openai",
      motivo: "limite_de_uso",
    });
  });

  it("controle: 400 de payload (sem a frase da assinatura) continua erro_de_pedido", () => {
    const erro = erroDoSdk(JSON.stringify({ error: { message: "invalid tool schema" } }));
    const normalizado = normalizar(erro);

    expect(
      classificarFalhaDaAssinatura(normalizado.http_status, normalizado.error_message),
    ).toBe("erro_de_pedido");
    expect(
      decidirQuedaDoProvedor({
        provider: PROVEDOR_POR_ASSINATURA,
        status: normalizado.http_status,
        detalhe: normalizado.error_message,
        temChaveDeReserva: true,
      }),
    ).toBeNull();
  });
});
