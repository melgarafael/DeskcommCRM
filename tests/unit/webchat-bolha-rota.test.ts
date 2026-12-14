/**
 * `GET /api/v1/webchat/bolha/<chave>`: a aparência da bolha, pedida pelo `webchat.js` no site do
 * cliente. O que não pode errar: só sai aparência; os casos de "não existe" dão o MESMO 404; o
 * limite por IP barra antes do banco; e a resposta pode ser lida de outra origem, sem credencial.
 * O banco é um dublê que filtra as colunas que a rota pede, como o cliente real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/webchat/bolha/[chave]/route";
import {
  esquecerBolha,
  esvaziarCacheDaBolha,
  guardarNoCacheDaBolha,
  lerDoCacheDaBolha,
  TAMANHO_MAXIMO_DO_CACHE_DA_BOLHA,
  tamanhoDoCacheDaBolha,
  VALIDADE_DO_CACHE_DA_BOLHA_MS,
} from "@/lib/channels/webchat/bolha-cache";

const h = vi.hoisted(() => ({
  banco: null as unknown,
  moduloLigado: true,
  contador: new Map<string, number>(),
  consultas: 0,
  logErro: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    error: (...args: unknown[]) => h.logErro(...args),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.com" } }));
vi.mock("@/lib/webhooks/url-publica", () => ({ enderecoDaPropriaMaquina: () => false }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco }));
vi.mock("@/lib/http/ip-do-cliente", () => ({ ipDoCliente: () => "203.0.113.7" }));
vi.mock("@/lib/channels/webchat/modulo", () => ({ chatNoSiteLigado: async () => h.moduloLigado }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async (bucket: string, limit: number, windowSec: number) => {
    const count = (h.contador.get(bucket) ?? 0) + 1;
    h.contador.set(bucket, count);
    return { allowed: count <= limit, count, limit, window_sec: windowSec };
  },
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const CS = "11111111-1111-4111-8111-111111111111";
const AGENTE = "55555555-5555-4555-8555-555555555555";
const CHAVE = `wck_${"A".repeat(43)}`;

type Cenario = "ok" | "inexistente" | "arquivada" | "org_suspensa" | "modulo_desligado";

/** Banco que filtra por `eq` e `is`, como o cliente real, e devolve a primeira linha. */
function bancoFalso(tabelas: Record<string, Array<Record<string, unknown>>>) {
  return {
    from(nome: string) {
      h.consultas += 1;
      const filtros: Array<(linha: Record<string, unknown>) => boolean> = [];
      const consulta = {
        select: () => consulta,
        eq: (coluna: string, valor: unknown) => {
          filtros.push((linha) => linha[coluna] === valor);
          return consulta;
        },
        is: (coluna: string, valor: null) => {
          filtros.push((linha) => (linha[coluna] ?? null) === valor);
          return consulta;
        },
        maybeSingle: async () => {
          const achadas = (tabelas[nome] ?? []).filter((linha) => filtros.every((f) => f(linha)));
          return { data: achadas[0] ?? null, error: null };
        },
      };
      return consulta;
    },
  };
}

function cenario(opcao: Cenario, metadata: Record<string, unknown> = {}): void {
  const conexao = {
    id: CS,
    organization_id: ORG,
    provider: "webchat",
    webchat_public_key: CHAVE,
    webchat_allowed_origins: ["https://cliente.example.com"],
    archived_at: null,
    metadata,
  };
  const linhas =
    opcao === "inexistente"
      ? []
      : [opcao === "arquivada" ? { ...conexao, archived_at: "2026-11-01T00:00:00Z" } : conexao];
  h.banco = bancoFalso({
    channel_sessions: linhas,
    organizations: [{ id: ORG, status: opcao === "org_suspensa" ? "suspended" : "active" }],
  });
  h.moduloLigado = opcao !== "modulo_desligado";
}

function pedir(chave: string): Promise<Response> {
  return GET(new Request(`https://crm.example.com/api/v1/webchat/bolha/${chave}`, { method: "GET" }), {
    params: Promise.resolve({ chave }),
  });
}

async function resposta(chave: string): Promise<{ status: number; body: unknown }> {
  const res = await pedir(chave);
  return { status: res.status, body: await res.json() };
}

const TEMA_COMPLETO = {
  webchat: {
    titulo: "Atendimento",
    cor: "#0b3d91",
    coleta: { nome: "obrigatorio" },
    respostas_rapidas: ["Sim"],
    aberturas: [{ botao: "Vendas", agent_id: AGENTE, texto: "texto interno da abertura" }],
    teto_anonimo: 50,
  },
  // O tema mora na chave irmã de `webchat`.
  webchat_tema: {
    bolha: { texto: "Olá! Como posso ajudar?", imagem_url: "https://cdn.example.com/mascote.gif" },
    cor_secundaria: "#ff5500",
    fonte: "sora",
  },
};

describe("GET /api/v1/webchat/bolha/<chave>", () => {
  beforeEach(() => {
    h.contador.clear();
    h.consultas = 0;
    h.logErro.mockClear();
    // Cada caso troca o cenário da MESMA chave: sem zerar, valeria a resposta do caso anterior.
    esvaziarCacheDaBolha();
    cenario("ok");
  });

  it("sem tema de bolha responde 200 com tudo nulo", async () => {
    cenario("ok", { webchat: { titulo: "Atendimento", cor: "#0b3d91" } });
    expect(await resposta(CHAVE)).toEqual({
      status: 200,
      body: { data: { texto: null, imagem_url: null, cor: null, cor_texto: null, janela_com_tema: false } },
    });
  });

  it("com tema devolve a frase, a imagem, a cor e a cor do texto", async () => {
    cenario("ok", TEMA_COMPLETO);
    const r = await resposta(CHAVE);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      data: {
        texto: "Olá! Como posso ajudar?",
        imagem_url: "https://cdn.example.com/mascote.gif",
        cor: "#0b3d91",
        cor_texto: expect.stringMatching(/^#[0-9a-f]{6}$/i),
        // O tema de exemplo tem cor secundária e fonte: a janela tem tema.
        janela_com_tema: true,
      },
    });
  });

  it("a cor do texto reflete `texto_sobre_cor` do tema", async () => {
    cenario("ok", { webchat_tema: { bolha: { cor: "#0db044" }, texto_sobre_cor: "claro" } });
    expect(((await resposta(CHAVE)).body as { data: { cor_texto: string } }).data.cor_texto).toBe("#ffffff");
    esvaziarCacheDaBolha();
    cenario("ok", { webchat_tema: { bolha: { cor: "#0db044" } } });
    expect(((await resposta(CHAVE)).body as { data: { cor_texto: string } }).data.cor_texto).not.toBe("#ffffff");
  });

  it("só sai aparência: nada da coleta, das aberturas, do agente, da organização ou da conexão", async () => {
    cenario("ok", TEMA_COMPLETO);
    const res = await pedir(CHAVE);
    const corpo = await res.text();
    const dados = (JSON.parse(corpo) as { data: Record<string, unknown> }).data;
    expect(Object.keys(dados).sort()).toEqual(["cor", "cor_texto", "imagem_url", "janela_com_tema", "texto"]);
    for (const proibido of [
      "texto interno da abertura",
      AGENTE,
      ORG,
      CS,
      "coleta",
      "aberturas",
      "teto_anonimo",
      "cliente.example.com",
      CHAVE,
      // Do próprio tema, só a bolha sai: a cor secundária e a fonte são da janela.
      "#ff5500",
      "sora",
    ]) {
      expect(corpo).not.toContain(proibido);
    }
  });

  it("pode ser lida de outra origem, sem credencial, e fica um minuto no cache do navegador", async () => {
    const res = await pedir(CHAVE);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBeNull();
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=60");
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });

  it("chave inexistente, conexão arquivada, organização suspensa e módulo desligado dão o mesmo 404", async () => {
    const respostas: Array<{ status: number; body: unknown }> = [];
    for (const caso of ["inexistente", "arquivada", "org_suspensa", "modulo_desligado"] as const) {
      h.contador.clear();
      esvaziarCacheDaBolha();
      cenario(caso, TEMA_COMPLETO);
      respostas.push(await resposta(CHAVE));
    }
    const primeira = respostas[0];
    expect(primeira).toBeDefined();
    expect(primeira!.status).toBe(404);
    for (const r of respostas) expect(r).toEqual(primeira);
  });

  it("chat pausado dá o mesmo 404 de chave inexistente, mesmo com tema", async () => {
    cenario("inexistente");
    const inexistente = await resposta(CHAVE);
    esvaziarCacheDaBolha();
    cenario("ok", { ...TEMA_COMPLETO, webchat: { ...TEMA_COMPLETO.webchat, pausado: true } });
    const pausado = await resposta(CHAVE);
    expect(pausado.status).toBe(404);
    expect(pausado).toEqual(inexistente);
  });

  it("o 404 não vai para o cache e também pode ser lido de outra origem", async () => {
    cenario("inexistente");
    const res = await pedir(CHAVE);
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("chave malformada dá 404 sem consultar o banco", async () => {
    const r = await resposta("wck_com espaco");
    expect(r.status).toBe(404);
    expect(h.consultas).toBe(0);
  });

  it("o 61º pedido do mesmo IP em um minuto dá 429 com Retry-After, sem consultar o banco", async () => {
    for (let i = 0; i < 60; i++) await pedir(CHAVE);
    const antes = h.consultas;
    const res = await pedir(CHAVE);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(h.consultas).toBe(antes);
  });

  it("tema gravado fora do schema vira sem tema: 200 com tudo nulo, e nada derruba a rota", async () => {
    cenario("ok", { webchat: { cor: "#0b3d91" }, webchat_tema: { bolha: { texto: "Oi", onclick: "alert(1)" } } });
    expect(await resposta(CHAVE)).toEqual({
      status: 200,
      body: { data: { texto: null, imagem_url: null, cor: null, cor_texto: null, janela_com_tema: false } },
    });
  });

  it("bolha posta DENTRO de `webchat` não vale: o tema só é lido da chave irmã", async () => {
    cenario("ok", { webchat: { cor: "#0b3d91", bolha: { texto: "Oi" } } });
    expect(await resposta(CHAVE)).toEqual({
      status: 200,
      body: { data: { texto: null, imagem_url: null, cor: null, cor_texto: null, janela_com_tema: false } },
    });
  });

  it("erro inesperado do banco vira 500 registrado, sem a chave no log", async () => {
    h.banco = {
      from: () => {
        throw new Error("falha de teste");
      },
    };
    const res = await pedir(CHAVE);
    expect(res.status).toBe(500);
    expect(h.logErro).toHaveBeenCalled();
    expect(JSON.stringify(h.logErro.mock.calls)).not.toContain(CHAVE);
  });
});

describe("GET /api/v1/webchat/bolha/<chave>: cache em memória", () => {
  const AGORA = new Date("2026-12-01T12:00:00.000Z").getTime();

  beforeEach(() => {
    h.contador.clear();
    h.consultas = 0;
    esvaziarCacheDaBolha();
    cenario("ok", TEMA_COMPLETO);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AGORA);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("o segundo pedido da mesma chave não consulta o banco e devolve a mesma resposta", async () => {
    const primeira = await resposta(CHAVE);
    const consultasDaPrimeira = h.consultas;
    expect(consultasDaPrimeira).toBeGreaterThan(0);

    const segundaRes = await pedir(CHAVE);
    expect(h.consultas).toBe(consultasDaPrimeira);
    expect(segundaRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(segundaRes.headers.get("Cache-Control")).toBe("public, max-age=60");
    expect({ status: segundaRes.status, body: await segundaRes.json() }).toEqual(primeira);
  });

  it("vale por um minuto: aos 59 s ainda é o cache, aos 60 s o banco é consultado de novo", async () => {
    await pedir(CHAVE);
    const consultasDaPrimeira = h.consultas;

    vi.setSystemTime(AGORA + VALIDADE_DO_CACHE_DA_BOLHA_MS - 1_000);
    await pedir(CHAVE);
    expect(h.consultas).toBe(consultasDaPrimeira);

    vi.setSystemTime(AGORA + VALIDADE_DO_CACHE_DA_BOLHA_MS);
    await pedir(CHAVE);
    expect(h.consultas).toBe(consultasDaPrimeira * 2);
  });

  it("o tema trocado no banco só aparece depois que o cache vence", async () => {
    await pedir(CHAVE);
    cenario("ok", { webchat_tema: { bolha: { texto: "Frase nova" } } });
    expect(((await resposta(CHAVE)).body as { data: { texto: string } }).data.texto).toBe("Olá! Como posso ajudar?");

    vi.setSystemTime(AGORA + VALIDADE_DO_CACHE_DA_BOLHA_MS);
    expect(((await resposta(CHAVE)).body as { data: { texto: string } }).data.texto).toBe("Frase nova");
  });

  it("o `não existe` também é guardado: o segundo 404 não consulta o banco", async () => {
    cenario("inexistente");
    expect((await pedir(CHAVE)).status).toBe(404);
    const consultasDaPrimeira = h.consultas;
    const segunda = await pedir(CHAVE);
    expect(segunda.status).toBe(404);
    expect(segunda.headers.get("Cache-Control")).toBe("no-store");
    expect(h.consultas).toBe(consultasDaPrimeira);
  });

  it("os casos de 404 ficam indistinguíveis também no cache: a entrada guardada é a mesma", async () => {
    const guardadas: unknown[] = [];
    const respostas: unknown[] = [];
    for (const caso of ["inexistente", "arquivada", "org_suspensa", "modulo_desligado"] as const) {
      esvaziarCacheDaBolha();
      cenario(caso, TEMA_COMPLETO);
      await pedir(CHAVE);
      guardadas.push(lerDoCacheDaBolha(CHAVE, AGORA));
      // E a resposta que sai do cache é a mesma que saiu do banco.
      respostas.push(await resposta(CHAVE));
    }
    esvaziarCacheDaBolha();
    cenario("ok", { webchat: { pausado: true }, ...{ webchat_tema: TEMA_COMPLETO.webchat_tema } });
    await pedir(CHAVE);
    guardadas.push(lerDoCacheDaBolha(CHAVE, AGORA));
    respostas.push(await resposta(CHAVE));

    for (const g of guardadas) expect(g).toEqual({ achou: true, aparencia: null });
    for (const r of respostas) expect(r).toEqual(respostas[0]);
  });

  it("pedido respondido do cache também conta no limite: o 61º dá 429", async () => {
    for (let i = 0; i < 60; i++) expect((await pedir(CHAVE)).status).toBe(200);
    expect((await pedir(CHAVE)).status).toBe(429);
  });

  it("chave malformada não entra no cache", async () => {
    await pedir("wck_com espaco");
    await pedir("outra-coisa");
    expect(tamanhoDoCacheDaBolha()).toBe(0);
  });

  it("erro do banco não é guardado: o pedido seguinte consulta de novo e responde", async () => {
    h.banco = {
      from: () => {
        throw new Error("falha de teste");
      },
    };
    expect((await pedir(CHAVE)).status).toBe(500);
    expect(tamanhoDoCacheDaBolha()).toBe(0);
    cenario("ok", TEMA_COMPLETO);
    expect((await pedir(CHAVE)).status).toBe(200);
  });

  it("o sim ou não de a janela ter tema vai junto no cache, e sai igual do banco e da memória", async () => {
    const doBanco = await resposta(CHAVE);
    const daMemoria = await resposta(CHAVE);
    expect((doBanco.body as { data: { janela_com_tema: boolean } }).data.janela_com_tema).toBe(true);
    expect(daMemoria).toEqual(doBanco);
  });

  it("o que fica guardado é só a aparência: nada da conexão nem da organização", async () => {
    await pedir(CHAVE);
    const guardada = JSON.stringify(lerDoCacheDaBolha(CHAVE, AGORA));
    for (const proibido of [ORG, CS, AGENTE, "texto interno da abertura", "cliente.example.com"]) {
      expect(guardada).not.toContain(proibido);
    }
  });
});

describe("cache da bolha: tamanho limitado e esquecimento", () => {
  const AGORA = 1_000_000;
  const SEM_TEMA = { texto: null, imagem_url: null, cor: null, cor_texto: null, janela_com_tema: false };

  beforeEach(() => {
    esvaziarCacheDaBolha();
  });

  it("não passa do tamanho máximo: cheio, sai a entrada mais antiga", () => {
    for (let i = 0; i < TAMANHO_MAXIMO_DO_CACHE_DA_BOLHA + 50; i++) {
      guardarNoCacheDaBolha(`wck_${i}`, null, AGORA);
    }
    expect(tamanhoDoCacheDaBolha()).toBe(TAMANHO_MAXIMO_DO_CACHE_DA_BOLHA);
    expect(lerDoCacheDaBolha("wck_0", AGORA)).toEqual({ achou: false });
    expect(lerDoCacheDaBolha("wck_49", AGORA)).toEqual({ achou: false });
    expect(lerDoCacheDaBolha("wck_50", AGORA)).toEqual({ achou: true, aparencia: null });
    expect(lerDoCacheDaBolha(`wck_${TAMANHO_MAXIMO_DO_CACHE_DA_BOLHA + 49}`, AGORA)).toEqual({
      achou: true,
      aparencia: null,
    });
  });

  it("regravar a mesma chave não cresce o cache e renova a validade", () => {
    guardarNoCacheDaBolha("wck_a", null, AGORA);
    guardarNoCacheDaBolha("wck_a", SEM_TEMA, AGORA + 30_000);
    expect(tamanhoDoCacheDaBolha()).toBe(1);
    expect(lerDoCacheDaBolha("wck_a", AGORA + VALIDADE_DO_CACHE_DA_BOLHA_MS + 1_000)).toEqual({
      achou: true,
      aparencia: SEM_TEMA,
    });
  });

  it("entrada vencida sai na leitura", () => {
    guardarNoCacheDaBolha("wck_a", SEM_TEMA, AGORA);
    expect(lerDoCacheDaBolha("wck_a", AGORA + VALIDADE_DO_CACHE_DA_BOLHA_MS)).toEqual({ achou: false });
    expect(tamanhoDoCacheDaBolha()).toBe(0);
  });

  it("esquecer tira só a chave pedida, e aceita chave ausente sem lançar", () => {
    guardarNoCacheDaBolha("wck_a", SEM_TEMA, AGORA);
    guardarNoCacheDaBolha("wck_b", SEM_TEMA, AGORA);
    esquecerBolha("wck_a");
    esquecerBolha(null);
    esquecerBolha(undefined);
    expect(lerDoCacheDaBolha("wck_a", AGORA)).toEqual({ achou: false });
    expect(lerDoCacheDaBolha("wck_b", AGORA)).toEqual({ achou: true, aparencia: SEM_TEMA });
  });
});
