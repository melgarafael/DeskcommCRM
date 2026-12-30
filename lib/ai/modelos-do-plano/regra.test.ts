import { beforeEach, describe, expect, it, vi } from "vitest";

import { bancoFalso, type Cadeia, type Resposta } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({ lista: null as string | null, cobranca: true }));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: async () => ({ fonte: "banco", valor: h.lista }) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => h.cobranca }));

import { lerListaDeModelos, modelosDoPlano, modelosExtras, versaoForaDoPlano, type ModelosDaVersao } from "./regra";

const LUNA: ModelosDaVersao = { provider: "openai", model: "gpt-5.6-luna", credential_id: null, operator_enabled: false, operator_model: null };
const SONNET: ModelosDaVersao = { ...LUNA, provider: "anthropic", model: "claude-sonnet-5-5" };

let assinatura: { organization_id: string } | null;
let chaves: { id: string }[];
let noAr: ModelosDaVersao | null;
let erroEm: string | null;
let extras: unknown;
const responder = (c: Cadeia): Resposta => {
  if (c.tabela === erroEm) return { data: null, error: { code: "08006", message: "caiu" } } as Resposta;
  if (c.tabela === "cobranca_assinaturas") return { data: assinatura };
  if (c.tabela === "ai_provider_credentials") return { data: chaves };
  if (c.tabela === "organizations") return { data: { settings: { llm: { provider: "openai", default_model: "gpt-5.6-luna" }, modelos_extras: extras } } };
  if (c.tabela === "ai_agents") return { data: { published_version_id: noAr ? "v1" : null } };
  if (c.tabela === "ai_agent_versions") return { data: noAr };
  return { data: null };
};
const banco = () => bancoFalso(responder).cliente as never;
const fora = (v: ModelosDaVersao) => versaoForaDoPlano(banco(), "org", "agente", v);

beforeEach(() => {
  h.lista = "openai/gpt-5.6-luna,anthropic/claude-haiku-5-5";
  h.cobranca = true;
  assinatura = { organization_id: "org" };
  chaves = [];
  noAr = LUNA;
  erroEm = null;
  extras = undefined;
});

describe("versaoForaDoPlano", () => {
  it("⭐ trocar para o modelo caro com a chave da instalação é recusado", async () => {
    expect(await fora(SONNET)).toBe(true);
    expect(await fora(LUNA)).toBe(false);
  });
  it("⭐ o operador é o segundo modelo que a versão gasta", async () => {
    const comOperador = { ...LUNA, operator_model: "gpt-6-pro" };
    expect(await fora({ ...comOperador, operator_enabled: true })).toBe(true);
    expect(await fora({ ...comOperador, operator_enabled: false })).toBe(false);
  });
  it("com chave própria, a da versão ou a da empresa, usa qualquer um", async () => {
    expect(await fora({ ...SONNET, credential_id: "minha" })).toBe(false);
    chaves = [{ id: "k" }];
    expect(await fora(SONNET)).toBe(false);
  });
  it("⭐ quem já atende com o modelo continua podendo mudar as instruções", async () => {
    noAr = SONNET;
    expect(await fora(SONNET)).toBe(false);
    noAr = { ...SONNET, credential_id: "minha" }; // pagava ela; agora pagaria a instalação
    expect(await fora(SONNET)).toBe(true);
  });
  it("primeira publicação: sem nada no ar, vale a lista", async () => {
    noAr = null;
    expect(await fora(SONNET)).toBe(true);
    expect(await fora(LUNA)).toBe(false);
  });
});

describe("modelosDoPlano", () => {
  it.each<[string, () => void]>([
    ["lista vazia", () => { h.lista = null; }],
    ["cobrança desligada", () => { h.cobranca = false; }],
    ["empresa isenta", () => { assinatura = null; }],
  ])("%s: sem limite", async (_nome, preparar) => {
    preparar();
    expect(await modelosDoPlano(banco(), "org", "openai")).toBeNull();
    expect(await fora(SONNET)).toBe(false);
  });
  it("⭐ o modelo com que a empresa nasceu vale mesmo fora da lista", async () => {
    h.lista = "anthropic/claude-haiku-5-5";
    noAr = null;
    expect(await fora(LUNA)).toBe(false);
  });
  it("⭐ o modelo liberado só para esta empresa vale, e só ele", async () => {
    extras = ["anthropic/claude-sonnet-5-5"];
    expect(await fora(SONNET)).toBe(false);
    expect(await fora({ ...SONNET, model: "claude-opus-5-5" })).toBe(true);
  });
  it("extras estragados no banco não derrubam nem liberam", () => {
    for (const lixo of [null, {}, { modelos_extras: "a/b" }]) expect(modelosExtras(lixo)).toEqual([]);
    expect(modelosExtras({ modelos_extras: ["a/b", 3] })).toEqual(["a/b"]);
  });
  it("⭐ banco fora do ar não libera a troca", async () => {
    erroEm = "cobranca_assinaturas";
    await expect(fora(SONNET)).rejects.toThrow("assinatura ilegível");
    erroEm = "organizations";
    await expect(fora(SONNET)).rejects.toThrow("empresa ilegível");
    erroEm = "ai_provider_credentials";
    await expect(fora(SONNET)).rejects.toThrow("chave própria ilegível");
  });
  it("lê a lista com espaços e repetidos", () => {
    expect(lerListaDeModelos(" a/b , a/b,, c/d ")).toEqual(["a/b", "c/d"]);
    expect(lerListaDeModelos(null)).toEqual([]);
  });
});
