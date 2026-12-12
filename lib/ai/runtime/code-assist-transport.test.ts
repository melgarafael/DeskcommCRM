/**
 * A TRADUÇÃO DO CODE ASSIST, EXERCITADA SEM CONTA GOOGLE.
 *
 * Nada aqui fala com o Google: os quatro pontos que erram na prática são
 * determinísticos — o `refresh_token` que não vem sem `prompt=consent`, o
 * envelope sem `project` (400 do backend), a resposta embrulhada lida como se
 * fosse o conteúdo, e o evento SSE partido entre dois chunks da rede.
 */
import { describe, expect, it, vi } from "vitest";

import {
  CAMINHO_DO_CALLBACK,
  corpoDaRenovacao,
  corpoDaTroca,
  desembrulharEventoSse,
  desembrulharResposta,
  envelopeDeGeracao,
  instanteDeExpiracao,
  lerConfigDoGeminiCodeAssist,
  lerProjetoDeLoadCodeAssist,
  modeloDaUrl,
  urlDeAutorizacao,
  variaveisFaltando,
} from "@/lib/ai/pontos/gemini-code-assist";
import {
  criarFetchDoCodeAssist,
  fluxoDesembrulhado,
  PedidoForaDoCodeAssistError,
} from "@/lib/ai/runtime/code-assist-transport";

const config = {
  clientId: "cliente-de-teste.apps.googleusercontent.com",
  clientSecret: null,
  redirectUri: `https://app.exemplo.com.br${CAMINHO_DO_CALLBACK}`,
};

describe("configuração da instalação", () => {
  it("sem variável não há configuração — e disso se diz o nome, não 'erro'", () => {
    expect(lerConfigDoGeminiCodeAssist({}, null)).toBeNull();
    expect(variaveisFaltando({}, null)).toEqual(["GOOGLE_CODE_ASSIST_CLIENT_ID", "APP_URL"]);
  });

  it("monta o callback a partir da URL pública, sem barra dupla", () => {
    const lida = lerConfigDoGeminiCodeAssist(
      { GOOGLE_CODE_ASSIST_CLIENT_ID: "abc", GOOGLE_CODE_ASSIST_CLIENT_SECRET: "s3gr3d0" },
      "https://app.exemplo.com.br/",
    );
    expect(lida).toEqual({
      clientId: "abc",
      clientSecret: "s3gr3d0",
      redirectUri: `https://app.exemplo.com.br${CAMINHO_DO_CALLBACK}`,
    });
    expect(variaveisFaltando({ GOOGLE_CODE_ASSIST_CLIENT_ID: "abc" }, "https://x.dev")).toEqual([]);
  });
});

describe("consentimento", () => {
  it("pede offline + consent: sem isso o Google não devolve refresh_token", () => {
    const url = new URL(
      urlDeAutorizacao({
        config,
        state: "estado-1",
        codeChallenge: "desafio",
        loginHint: "dono@empresa.com.br",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const q = url.searchParams;
    expect(q.get("client_id")).toBe(config.clientId);
    expect(q.get("redirect_uri")).toBe(config.redirectUri);
    expect(q.get("response_type")).toBe("code");
    expect(q.get("access_type")).toBe("offline");
    expect(q.get("prompt")).toBe("consent");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("code_challenge")).toBe("desafio");
    expect(q.get("state")).toBe("estado-1");
    expect(q.get("scope")).toContain("https://www.googleapis.com/auth/cloud-platform");
    expect(q.get("login_hint")).toBe("dono@empresa.com.br");
  });

  it("troca e renovação levam o segredo só quando existe", () => {
    expect(corpoDaTroca({ config, code: "c0d3", codeVerifier: "v3r" })).toEqual({
      client_id: config.clientId,
      code: "c0d3",
      code_verifier: "v3r",
      grant_type: "authorization_code",
      redirect_uri: config.redirectUri,
    });
    expect(corpoDaRenovacao({ config, refreshToken: "r3fr3sh" })).not.toHaveProperty("client_secret");
    expect(
      corpoDaRenovacao({ config: { ...config, clientSecret: "s" }, refreshToken: "r3fr3sh" }),
    ).toMatchObject({ client_secret: "s", grant_type: "refresh_token" });
  });
});

describe("projeto e expiração", () => {
  it("lê o projeto nas duas formas que o backend devolve", () => {
    expect(lerProjetoDeLoadCodeAssist({ cloudaicompanionProject: "proj-1" })).toBe("proj-1");
    expect(lerProjetoDeLoadCodeAssist({ cloudaicompanionProject: { id: "proj-2" } })).toBe("proj-2");
    // Sem projeto a conexão NÃO está pronta: devolver "" aqui viraria 400 do
    // backend com cara de defeito nosso.
    expect(lerProjetoDeLoadCodeAssist({ currentTier: { id: "free-tier" } })).toBeNull();
    expect(lerProjetoDeLoadCodeAssist(null)).toBeNull();
  });

  it("expires_in relativo vira instante absoluto", () => {
    // `agora` entra em ms e vira segundos: 1.000.000 ms = 1.000 s, + 3.600 s.
    expect(instanteDeExpiracao(3600, 1_000_000)).toBe(4600);
    expect(instanteDeExpiracao("3599", 0)).toBe(3599);
    expect(instanteDeExpiracao(0, 0)).toBeNull();
    expect(instanteDeExpiracao(null, 0)).toBeNull();
  });
});

describe("envelope e desembrulho", () => {
  it("embrulha o corpo do SDK com modelo, projeto e id do pedido", () => {
    expect(
      envelopeDeGeracao({ modelo: "gemini-3.6-flash", projeto: "p", corpo: { a: 1 }, idDoPedido: "x" }),
    ).toEqual({ model: "gemini-3.6-flash", project: "p", user_prompt_id: "x", request: { a: 1 } });
  });

  it("desembrulha resposta e evento — e preserva o que não é dele", () => {
    expect(desembrulharResposta({ response: { candidates: [{}, {}] } })).toEqual({
      candidates: [{}, {}],
    });
    // Sem envelope (resposta de erro, por exemplo) não se inventa estrutura.
    expect(desembrulharResposta({ error: { code: 403 } })).toEqual({ error: { code: 403 } });

    expect(desembrulharEventoSse('data: {"response":{"candidates":[1]}}')).toBe(
      'data: {"candidates":[1]}',
    );
    expect(desembrulharEventoSse("data: [DONE]")).toBe("data: [DONE]");
    expect(desembrulharEventoSse(": keep-alive")).toBe(": keep-alive");
    expect(desembrulharEventoSse("")).toBe("");
    // Evento corrompido passa como veio: quem reclama é o SDK, com contexto.
    expect(desembrulharEventoSse("data: {quebrado")).toBe("data: {quebrado");
  });

  it("extrai modelo e método da URL do SDK", () => {
    expect(
      modeloDaUrl("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:streamGenerateContent?alt=sse"),
    ).toEqual({ modelo: "gemini-3.6-flash", metodo: "streamGenerateContent" });
    expect(modeloDaUrl("https://x/v1beta/models/a%2Fb:generateContent")).toEqual({
      modelo: "a/b",
      metodo: "generateContent",
    });
    expect(modeloDaUrl("https://x/v1beta/openai/chat/completions")).toBeNull();
  });
});

describe("transporte", () => {
  it("reescreve URL, embrulha o corpo e troca a chave pelo Bearer", async () => {
    const buscar = vi.fn(async () =>
      new Response(JSON.stringify({ response: { candidates: [{ content: "oi" }] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const doCodeAssist = criarFetchDoCodeAssist({
      token: "ya29.token",
      projeto: "projeto-1",
      buscar: buscar as unknown as typeof fetch,
      gerarId: () => "id-fixo",
    });

    const resposta = await doCodeAssist(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent",
      {
        method: "POST",
        headers: { "x-goog-api-key": "AIzaNAO_DEVE_VAZAR", "content-type": "application/json" },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "oi" }] }] }),
      },
    );

    const [destino, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(destino).toBe("https://cloudcode-pa.googleapis.com/v1internal:generateContent");
    const cabecalhos = new Headers(init.headers);
    expect(cabecalhos.get("authorization")).toBe("Bearer ya29.token");
    expect(cabecalhos.get("x-goog-api-key")).toBeNull();
    const enviado = JSON.parse(String(init.body));
    expect(enviado).toEqual({
      model: "gemini-3.6-flash",
      project: "projeto-1",
      user_prompt_id: "id-fixo",
      request: { contents: [{ role: "user", parts: [{ text: "oi" }] }] },
    });
    // A resposta que o SDK vê é a de dentro do envelope.
    expect(await resposta.json()).toEqual({ candidates: [{ content: "oi" }] });
  });

  it("erro do backend volta inteiro — o SERVICE_DISABLED precisa chegar legível", async () => {
    const buscar = vi.fn(async () =>
      new Response(JSON.stringify({ error: { code: 403, status: "PERMISSION_DENIED" } }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );
    const doCodeAssist = criarFetchDoCodeAssist({
      token: "t",
      projeto: "p",
      buscar: buscar as unknown as typeof fetch,
    });
    const resposta = await doCodeAssist(
      "https://x/v1beta/models/gemini-3.6-flash:streamGenerateContent",
      { method: "POST", body: "{}" },
    );
    expect(resposta.status).toBe(403);
    expect(await resposta.json()).toEqual({ error: { code: 403, status: "PERMISSION_DENIED" } });
  });

  it("método sem equivalente no Code Assist recusa com nome", async () => {
    const doCodeAssist = criarFetchDoCodeAssist({ token: "t", projeto: "p", buscar: vi.fn() as never });
    await expect(
      doCodeAssist("https://x/v1beta/models/gemini-3.6-flash:countTokens", { method: "POST", body: "{}" }),
    ).rejects.toBeInstanceOf(PedidoForaDoCodeAssistError);
  });

  it("o stream desembrulha mesmo com a linha partida entre chunks", async () => {
    const pedacos = [
      'data: {"response":{"candidates":[{"content":"o',
      'i"}]}}\n\ndata: {"response":{"candidates":[{"content":"!"}]}}\n\n',
    ];
    const origem = new ReadableStream<Uint8Array>({
      start(controlador) {
        for (const pedaco of pedacos) controlador.enqueue(new TextEncoder().encode(pedaco));
        controlador.close();
      },
    });
    const texto = await new Response(fluxoDesembrulhado(origem)).text();
    const linhas = texto.split("\n").filter((l) => l.startsWith("data:"));
    expect(linhas).toHaveLength(2);
    const [primeira, segunda] = linhas;
    expect(JSON.parse((primeira ?? "").slice("data: ".length))).toEqual({
      candidates: [{ content: "oi" }],
    });
    expect(JSON.parse((segunda ?? "").slice("data: ".length))).toEqual({
      candidates: [{ content: "!" }],
    });
  });
});

describe("projeto descoberto sob demanda", () => {
  it("sem projeto declarado, pergunta ao loadCodeAssist uma vez e memoriza", async () => {
    const chamadas: string[] = [];
    const buscar = vi.fn(async (entrada: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(entrada);
      chamadas.push(url);
      if (url.endsWith(":loadCodeAssist")) {
        return new Response(JSON.stringify({ cloudaicompanionProject: "proj-descoberto" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ response: { candidates: [] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const doCodeAssist = criarFetchDoCodeAssist({
      token: "ya29.t",
      buscar: buscar as unknown as typeof fetch,
      gerarId: () => "id",
    });

    for (const modelo of ["gemini-3.6-flash", "gemini-3.1-pro-preview"]) {
      await doCodeAssist(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`,
        { method: "POST", body: JSON.stringify({ contents: [] }) },
      );
    }

    const loadCodeAssist = chamadas.filter((c) => c.endsWith(":loadCodeAssist"));
    expect(loadCodeAssist).toHaveLength(1);
    // O segundo pedido já sai com o projeto memorizado.
    const geracoes = buscar.mock.calls.filter((c) => String(c[0]).endsWith(":generateContent"));
    expect(geracoes).toHaveLength(2);
    for (const chamada of geracoes) {
      const init = chamada[1] as RequestInit;
      expect(JSON.parse(String(init.body)).project).toBe("proj-descoberto");
    }
  });

  it("conta sem projeto falha com nome, em vez de mandar envelope vazio", async () => {
    const buscar = vi.fn(async () =>
      new Response(JSON.stringify({ currentTier: { id: "free-tier" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const doCodeAssist = criarFetchDoCodeAssist({
      token: "t",
      buscar: buscar as unknown as typeof fetch,
    });
    await expect(
      doCodeAssist("https://x/v1beta/models/gemini-3.6-flash:generateContent", {
        method: "POST",
        body: "{}",
      }),
    ).rejects.toThrow("code_assist_sem_projeto");
  });
});
