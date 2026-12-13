/**
 * A POLÍTICA DE QUEDA DA ASSINATURA É O QUE O ITEM 3 DA ISSUE #1639 PEDE.
 *
 * A issue descreve o caminho novo em quatro itens, e três deles dependem de
 * decisões que o mantenedor ainda não tomou (como o login do Codex é obtido,
 * guardado e renovado; onde mora o token; se nasce desligado). O item 3 é o
 * único escrito por inteiro — e é o que dói: uma queda mal classificada troca a
 * conta da empresa errada, manda o mesmo corpo recusado para outra credencial, ou
 * deixa o cliente sem resposta.
 *
 * Cada caso aqui é um formato de falha REAL do caminho por assinatura: janela de
 * uso estourada, token do login vencido, assinatura inativa, 5xx do provedor e
 * rede — mais o 4xx que NÃO é da credencial, que sem reserva passa para um
 * humano em vez de calar (#3371, fatias 1 e 2).
 */
import { describe, expect, it } from "vitest";

import { IDS_DE_PROVEDOR } from "@/lib/ai/pontos/provedores";
import {
  PROVEDOR_DE_RESERVA_DA_ASSINATURA,
  PROVEDOR_POR_ASSINATURA,
  classificarFalhaDaAssinatura,
  decidirQuedaDaAssinatura,
  decidirQuedaDoProvedor,
  provedorDeReserva,
  type DecisaoDaQueda,
  type MotivoDaQueda,
} from "@/lib/ai/pontos/reserva-da-assinatura";

describe("classificarFalhaDaAssinatura — o que aconteceu", () => {
  const casos: [string, number | null, string | null, MotivoDaQueda | null][] = [
    ["janela de uso estourada", 429, null, "limite_de_uso"],
    ["crédito esgotado devolve 402", 402, null, "limite_de_uso"],
    [
      // #3371: o incidente, com o corpo INTEIRO que ficou em `llm_calls`.
      "400 do ChatGPT dizendo Subscription Sharing usage limit (#3371)",
      400,
      "The ChatGPT user has reached their Subscription Sharing usage limit. Ask the user to try again after their usage limit resets or use an API key instead.",
      "limite_de_uso",
    ],
    [
      // A cauda da mesma frase, sozinha: é o que sobra quando o provedor corta o
      // começo do corpo. Continua sendo o MESMO limite da assinatura.
      '400 com a cauda "Ask the user to try again after their usage limit resets"',
      400,
      "Ask the user to try again after their usage limit resets",
      "limite_de_uso",
    ],
    [
      "400 do ChatGPT em caixa alta e com quebra de linha no meio da frase",
      400,
      "THE CHATGPT USER HAS REACHED THEIR SUBSCRIPTION SHARING\nUSAGE LIMIT",
      "limite_de_uso",
    ],
    [
      // O casamento é ANCORADO na frase: "usage limit" solto é o 429 genérico de
      // qualquer provedor OpenRouter-compatível, e um 400 dele é payload nosso —
      // tratá-lo como cota mandaria o corpo recusado para a reserva.
      "400 de OUTRO provedor que também fala em usage limit não é a assinatura",
      400,
      "OpenRouter: usage limit exceeded for this workspace",
      "erro_de_pedido",
    ],
    [
      // "Subscription Sharing" sozinho é configuração da conta, não cota
      // estourada — a frase completa é a única que diz limite de uso.
      "400 que só menciona Subscription Sharing não é limite de uso",
      400,
      "Subscription Sharing is not enabled for this workspace",
      "erro_de_pedido",
    ],
    [
      "400 de prompt inválido: a chamada é que está errada",
      400,
      "invalid prompt: maximum context length exceeded",
      "erro_de_pedido",
    ],
    [
      // O 422 com "usage_limit" era o caso do regex FROUXO: nenhum provedor
      // devolve este texto, e a frase da assinatura chega em 400. Fica no
      // genérico até alguém medir o contrário.
      "422 com usage_limit colado, sem a frase da assinatura",
      422,
      "usage_limit reached",
      "erro_de_pedido",
    ],
    ["400 de payload: a chamada é que está errada", 400, "invalid tool schema", "erro_de_pedido"],
    ["404 de rota desconhecida", 404, "not found", "erro_de_pedido"],
    ["422 de parâmetro", 422, "unprocessable", "erro_de_pedido"],
    ["401 sem sinal de expiração: assinatura recusada", 401, "invalid api key", "sem_autorizacao"],
    ["403 idem", 403, "forbidden", "sem_autorizacao"],
    ["401 dizendo que venceu", 401, "token expired", "token_expirado"],
    ["401 dizendo que expirou, em português", 401, "login expirado", "token_expirado"],
    ["401 de refresh recusado", 401, "invalid_grant", "token_expirado"],
    ["500 do provedor", 500, null, "falha_do_provedor"],
    ["503 do provedor", 503, null, "falha_do_provedor"],
    ["sem resposta: rede", null, null, "rede"],
    ["sem resposta com detalhe de rede", null, "fetch failed", "rede"],
  ];

  it.each(casos)("%s", (_nome, status, detalhe, esperado) => {
    expect(classificarFalhaDaAssinatura(status, detalhe)).toBe(esperado);
  });

  it("200 e 201 não são queda", () => {
    expect(classificarFalhaDaAssinatura(200)).toBeNull();
    expect(classificarFalhaDaAssinatura(201, "created")).toBeNull();
  });
});

describe("decidirQuedaDaAssinatura — para onde vai", () => {
  it("com reserva, cai para a chave de API da organização", () => {
    const decisao = decidirQuedaDaAssinatura({ motivo: "limite_de_uso", temChaveDeReserva: true });
    expect(decisao).toEqual({
      acao: "tentar_reserva",
      provedorDeReserva: PROVEDOR_DE_RESERVA_DA_ASSINATURA,
      motivo: "limite_de_uso",
    });
  });

  it("vida longa ao 429: a queda vale para os cinco motivos", () => {
    const motivos: MotivoDaQueda[] = [
      "limite_de_uso",
      "token_expirado",
      "sem_autorizacao",
      "falha_do_provedor",
      "rede",
    ];
    for (const motivo of motivos) {
      const decisao = decidirQuedaDaAssinatura({ motivo, temChaveDeReserva: true });
      expect(decisao?.acao, `${motivo} deveria cair para a reserva`).toBe("tentar_reserva");
    }
  });

  it("sem chave de reserva, a conversa vai para um humano — nunca fica calada", () => {
    const decisao = decidirQuedaDaAssinatura({
      motivo: "token_expirado",
      temChaveDeReserva: false,
    });
    expect(decisao).toEqual({ acao: "passar_para_humano", motivo: "token_expirado" });
    // O motivo é o que o chamador registra no painel para explicar a troca.
    expect(decisao && "motivo" in decisao ? decisao.motivo : null).toBe("token_expirado");
  });

  it("sem reserva, o erro de pedido TAMBÉM passa para um humano — a falha não vira silêncio (#3371)", () => {
    // Antes da #3371 o 400 nosso não gerava motivo nenhum: sem reserva, o turno
    // morria calado, do mesmo jeito que o 400 de cota estourada.
    const decisao = decidirQuedaDaAssinatura({
      motivo: "erro_de_pedido",
      temChaveDeReserva: false,
    });
    expect(decisao).toEqual({ acao: "passar_para_humano", motivo: "erro_de_pedido" });
  });

  it("com reserva, o erro de pedido NÃO cai: o mesmo corpo seria recusado de novo", () => {
    expect(
      decidirQuedaDaAssinatura({ motivo: "erro_de_pedido", temChaveDeReserva: true }),
    ).toBeNull();
  });

  it("sem falha não há decisão", () => {
    expect(decidirQuedaDaAssinatura({ motivo: null, temChaveDeReserva: true })).toBeNull();
    expect(decidirQuedaDaAssinatura({ motivo: null, temChaveDeReserva: false })).toBeNull();
  });
});

describe("decidirQuedaDoProvedor — quem tem direito a cair", () => {
  it("a assinatura que falhou cai para a chave da organização", () => {
    const decisao = decidirQuedaDoProvedor({
      provider: PROVEDOR_POR_ASSINATURA,
      status: 429,
      temChaveDeReserva: true,
    });
    expect(decisao?.acao).toBe("tentar_reserva");
  });

  it("o 400 NÃO cai, mesmo com reserva cadastrada", () => {
    // O corpo recusado seria recusado de novo pela outra credencial: duas
    // chamadas para colher dois erros, e o defeito nosso sai de vista.
    const decisao: DecisaoDaQueda | null = decidirQuedaDoProvedor({
      provider: PROVEDOR_POR_ASSINATURA,
      status: 400,
      detalhe: "invalid request",
      temChaveDeReserva: true,
    });
    expect(decisao).toBeNull();
  });

  it("o 400 que DIZ ser limite de uso é limite de uso — e cai para a reserva (#3371)", () => {
    // O caso do incidente de 23/10/2026: o ChatGPT por assinatura devolveu
    // HTTP 400 com a cota estourada, o status sozinho classificava como erro
    // nosso, a reserva não era tentada e o agente ficou ~30 minutos calado.
    const decisao = decidirQuedaDoProvedor({
      provider: PROVEDOR_POR_ASSINATURA,
      status: 400,
      detalhe: "The ChatGPT user has reached their Subscription Sharing usage limit",
      temChaveDeReserva: true,
    });
    expect(decisao).toEqual({
      acao: "tentar_reserva",
      provedorDeReserva: PROVEDOR_DE_RESERVA_DA_ASSINATURA,
      motivo: "limite_de_uso",
    });
  });

  it("o 400 que é nosso, sem reserva, passa para um humano — nunca silêncio (#3371)", () => {
    const decisao = decidirQuedaDoProvedor({
      provider: PROVEDOR_POR_ASSINATURA,
      status: 400,
      detalhe: "invalid tool schema",
      temChaveDeReserva: false,
    });
    expect(decisao).toEqual({ acao: "passar_para_humano", motivo: "erro_de_pedido" });
  });

  it("provedor nativo que falha segue com o desfecho de sempre — não cai para chave alheia", () => {
    // A assinatura fica de fora do laço COM PROPÓSITO: para
    // `decidirQuedaDoProvedor` a regra é POR VOCABULÁRIO — `openai-assinatura`
    // É o caminho por assinatura, e é exatamente o que os casos acima cobrem.
    // Este laço mede os provedores NATIVOS, que não têm esse direito.
    for (const id of IDS_DE_PROVEDOR.filter((x) => x !== PROVEDOR_POR_ASSINATURA)) {
      expect(
        decidirQuedaDoProvedor({ provider: id, status: 401, temChaveDeReserva: true }),
        `${id} não é proveniente do caminho por assinatura e não pode cair para outra credencial`,
      ).toBeNull();
    }
  });

  it("o provedor desconhecido também não cai", () => {
    expect(
      decidirQuedaDoProvedor({
        provider: "openai-assinatura-antiga",
        status: 429,
        temChaveDeReserva: true,
      }),
    ).toBeNull();
  });
});

describe("a reserva é um par declarado, e a queda é assimétrica", () => {
  it("a assinatura tem reserva, e é a chave de API da OpenAI", () => {
    expect(provedorDeReserva(PROVEDOR_POR_ASSINATURA)).toBe("openai");
    expect(PROVEDOR_DE_RESERVA_DA_ASSINATURA).toBe("openai");
  });

  it("o id da assinatura é NOVO — não se disfarça de `openai`", () => {
    // Se os dois fossem o mesmo id, a reserva seria o caminho que falhou: a
    // queda cairia em si mesma e o cliente ficaria sem resposta.
    expect(PROVEDOR_POR_ASSINATURA).not.toBe(PROVEDOR_DE_RESERVA_DA_ASSINATURA);
  });

  it("`openai` não tem reserva: a queda nunca é da chave para a assinatura", () => {
    expect(provedorDeReserva("openai")).toBeNull();
    expect(provedorDeReserva("anthropic")).toBeNull();
    expect(provedorDeReserva("custom")).toBeNull();
  });
});
