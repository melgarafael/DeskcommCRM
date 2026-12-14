/**
 * `GET /api/v1/webchat/bolha/<chave>`: a aparência da bolha, pedida pelo `webchat.js` no site do
 * cliente. O que não pode errar: só sai aparência; os casos de "não existe" dão o MESMO 404; o
 * limite por IP barra antes do banco; e a resposta pode ser lida de outra origem, sem credencial.
 * O banco é um dublê que filtra as colunas que a rota pede, como o cliente real.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/webchat/bolha/[chave]/route";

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
    cenario("ok");
  });

  it("sem tema de bolha responde 200 com tudo nulo", async () => {
    cenario("ok", { webchat: { titulo: "Atendimento", cor: "#0b3d91" } });
    expect(await resposta(CHAVE)).toEqual({
      status: 200,
      body: { data: { texto: null, imagem_url: null, cor: null, cor_texto: null } },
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
      },
    });
  });

  it("só sai aparência: nada da coleta, das aberturas, do agente, da organização ou da conexão", async () => {
    cenario("ok", TEMA_COMPLETO);
    const res = await pedir(CHAVE);
    const corpo = await res.text();
    const dados = (JSON.parse(corpo) as { data: Record<string, unknown> }).data;
    expect(Object.keys(dados).sort()).toEqual(["cor", "cor_texto", "imagem_url", "texto"]);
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
      body: { data: { texto: null, imagem_url: null, cor: null, cor_texto: null } },
    });
  });

  it("bolha posta DENTRO de `webchat` não vale: o tema só é lido da chave irmã", async () => {
    cenario("ok", { webchat: { cor: "#0b3d91", bolha: { texto: "Oi" } } });
    expect(await resposta(CHAVE)).toEqual({
      status: 200,
      body: { data: { texto: null, imagem_url: null, cor: null, cor_texto: null } },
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
