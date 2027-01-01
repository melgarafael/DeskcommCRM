/** Os modelos de IA a mais de UMA empresa (`lib/ai/modelos-do-plano/regra.ts`). */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EscritaDePlatformAdminNegada } from "@/lib/auth/requirePlatformAdmin";
import { bancoFalso, type Cadeia, type Resposta } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({ ligada: true, escrita: vi.fn(), audit: vi.fn(), banco: null as unknown }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/instalacao/modulos", async (o) => ({ ...(await o<object>()), moduloLigado: async () => h.ligada }));
vi.mock("@/lib/auth/requirePlatformAdmin", async (o) => ({ ...(await o<object>()), requirePlatformAdminEscrita: h.escrita }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco }));

import { PATCH } from "./route";

const EMPRESA = "11111111-1111-4111-8111-111111111111";
const SETTINGS = { branding: { nome: "Loja" }, llm: { provider: "openai", default_model: "gpt-5.6-luna" }, modelos_extras: ["openai/antigo"] };
let org: { settings: unknown } | null;
let salva: { id: string } | null;
let cadeias: Cadeia[];

const salvar = (corpo: unknown, id = EMPRESA) =>
  PATCH(new NextRequest("http://localhost/x", { method: "PATCH", body: JSON.stringify(corpo), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ id }) });
const passo = (c: Cadeia | undefined, metodo: string) => c?.passos.filter((p) => p.metodo === metodo).map((p) => p.args) ?? [];
const escritas = () => cadeias.filter((c) => passo(c, "update").length > 0);

beforeEach(() => {
  vi.clearAllMocks();
  h.ligada = true;
  h.escrita.mockResolvedValue({ user: { id: "dono" } });
  org = { settings: SETTINGS };
  salva = { id: EMPRESA };
  const falso = bancoFalso((c): Resposta => ({ data: passo(c, "update").length > 0 ? salva : org }));
  cadeias = falso.cadeias;
  h.banco = falso.cliente;
});

describe("modelos de IA a mais de uma empresa", () => {
  it("⭐ grava só a lista e preserva a marca e o padrão de IA da empresa", async () => {
    const res = await salvar({ modelos: ["anthropic/claude-sonnet-5-5", "anthropic/claude-sonnet-5-5"] });
    expect(res.status).toBe(200);
    const [escrita] = escritas();
    expect(passo(escrita, "update")).toEqual([[{ settings: { ...SETTINGS, modelos_extras: ["anthropic/claude-sonnet-5-5"] } }]]);
    // só esta empresa, e só sobre o que foi lido
    expect(passo(escrita, "eq")).toEqual([["id", EMPRESA], ["settings", JSON.stringify(SETTINGS)]]);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "cobranca.modelos_salvos", organizationId: EMPRESA, metadata: { de: ["openai/antigo"], para: ["anthropic/claude-sonnet-5-5"] },
    }));
  });

  it("desmarcar tudo volta à lista dos planos", async () => {
    expect((await salvar({ modelos: [] })).status).toBe(200);
    expect(passo(escritas()[0], "update")).toEqual([[{ settings: { ...SETTINGS, modelos_extras: [] } }]]);
  });

  it("⭐ a empresa mudou no meio: 409, sem apagar o que a outra pessoa salvou", async () => {
    salva = null;
    expect((await salvar({ modelos: [] })).status).toBe(409);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("empresa que não existe: 404; modelo mal escrito: 422; nada gravado", async () => {
    expect((await salvar({ modelos: [] }, "nao-e-uuid")).status).toBe(404);
    expect((await salvar({ modelos: ["a/b,c/d"] })).status).toBe(422);
    org = null;
    expect((await salvar({ modelos: [] })).status).toBe(404);
    expect(escritas()).toEqual([]);
  });

  it("só leitura: 403; cobrança desligada: 404", async () => {
    h.escrita.mockRejectedValueOnce(new EscritaDePlatformAdminNegada("forbidden_scope", "somente leitura"));
    expect((await salvar({ modelos: [] })).status).toBe(403);
    h.ligada = false;
    expect((await salvar({ modelos: [] })).status).toBe(404);
    expect(escritas()).toEqual([]);
  });
});
