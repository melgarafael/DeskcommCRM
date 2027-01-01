import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, role, suporte, agir, lista, analise, audit } = vi.hoisted(() => ({
  rpc: vi.fn(), role: vi.fn(), suporte: vi.fn(), agir: vi.fn(), lista: vi.fn(), analise: vi.fn(), audit: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: suporte }));
const contas = vi.hoisted(() => ({ titulares: [] as string[] }));
vi.mock("@/lib/supabase/admin", () => {
  const consulta = { then: (ok: (r: unknown) => void) => ok({ data: contas.titulares.map((titular) => ({ titular })), error: null }) };
  const cadeia: unknown = new Proxy(consulta, { get: (alvo, m) => (m === "then" ? alvo.then : () => cadeia) });
  return { createAdminClient: () => ({ rpc, from: () => cadeia }) };
});
vi.mock("@/lib/audit", () => ({ audit }));
vi.mock("@/lib/trabalhadores/analise/acoes", () => ({ agirNoAchado: agir }));
vi.mock("@/lib/trabalhadores/analise/consulta", () => ({ lerAnalise: analise, listarConversas: vi.fn() }));
vi.mock("@/lib/trabalhadores/avaliacao/consulta", () => ({ listarAvaliacoes: lista }));

import { codificarCursor } from "@/lib/campanhas/schemas";
import { ler, RecusaDaAnalise } from "@/lib/trabalhadores/analise/banco";

import { POST } from "../achados/[id]/acoes/route";
import { GET as avaliacoes } from "../avaliacoes/route";
import { GET as umaAnalise } from "./[id]/route";

const ORG = "11111111-1111-4111-8111-111111111111";
const EU = "22222222-2222-4222-8222-222222222222";
const ID = "33333333-3333-4333-8333-333333333333";
const CONFERE = { acao: "confere", confere: true };
const com = (id: string) => ({ params: Promise.resolve({ id }) });
const pedido = (corpo?: unknown, url = "http://x/api") =>
  new NextRequest(url, corpo === undefined ? {} : { method: "POST", body: JSON.stringify(corpo) });

beforeEach(() => {
  vi.clearAllMocks();
  suporte.mockResolvedValue(null);
  role.mockResolvedValue({ ok: true, org: { orgId: ORG }, user: { id: EU, idioma: "pt-BR" } });
  rpc.mockResolvedValue({ data: true, error: null });
  agir.mockResolvedValue({ situacao: "aberto", tarefa_id: null });
  lista.mockResolvedValue({ data: [], meta: { cursor: null, has_more: false } });
  analise.mockResolvedValue({ id: ID });
});

describe("porta das rotas de análise", () => {
  it("pede gerente, e sem papel nada é lido", async () => {
    role.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await umaAnalise(pedido(), com(ID))).status).toBe(403);
    expect(role).toHaveBeenCalledWith("manager", expect.anything());
    expect(rpc).not.toHaveBeenCalled();
    expect(analise).not.toHaveBeenCalled();
  });
  it("módulo desligado responde como rota que não existe", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    for (const r of [await umaAnalise(pedido(), com(ID)), await avaliacoes(pedido()), await POST(pedido(CONFERE), com(ID))]) {
      expect(r.status).toBe(404);
    }
    expect(agir).not.toHaveBeenCalled();
  });
  it("não saber se está ligado é erro, não é desligado nem ligado", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "fora" } });
    expect((await umaAnalise(pedido(), com(ID))).status).toBe(500);
    expect(analise).not.toHaveBeenCalled();
  });
  it("lê com a empresa e a pessoa da sessão; id torto e análise de fora são 404", async () => {
    expect((await umaAnalise(pedido(), com(ID))).status).toBe(200);
    expect(analise).toHaveBeenCalledWith(expect.anything(), ORG, EU, ID);
    expect((await umaAnalise(pedido(), com("1"))).status).toBe(404);
    analise.mockResolvedValue(null);
    expect((await umaAnalise(pedido(), com(ID))).status).toBe(404);
  });
});

describe("ação no achado", () => {
  it("suporte só de leitura não age", async () => {
    suporte.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await POST(pedido(CONFERE), com(ID))).status).toBe(403);
    expect(agir).not.toHaveBeenCalled();
  });
  it("age como a pessoa da sessão, recusa empresa vinda no corpo e registra só o que mudou", async () => {
    expect((await POST(pedido(CONFERE), com(ID))).status).toBe(200);
    expect(agir).toHaveBeenCalledWith(expect.objectContaining({ orgId: ORG, autor: EU }), ID, CONFERE);
    expect(audit).toHaveBeenCalledTimes(1);
    expect((await POST(pedido({ ...CONFERE, organization_id: ID }), com(ID))).status).toBe(422);
    agir.mockResolvedValue(null);
    expect((await POST(pedido(CONFERE), com(ID))).status).toBe(404);
    expect(audit).toHaveBeenCalledTimes(1);
  });
  it("corpo inválido e recusa explicada são 422; falha é 500 sem vazar o erro", async () => {
    expect((await POST(pedido({ acao: "apagar" }), com(ID))).status).toBe(422);
    agir.mockRejectedValue(new RecusaDaAnalise("sem_trabalhador", "Contrate um trabalhador."));
    const recusa = await POST(pedido(CONFERE), com(ID));
    expect([recusa.status, (await recusa.json()).error.code]).toEqual([422, "trabalhadores_sem_trabalhador"]);
    agir.mockRejectedValue(new Error("detalhe interno"));
    const falha = await POST(pedido(CONFERE), com(ID));
    expect(falha.status).toBe(500);
    expect(JSON.stringify(await falha.json())).not.toContain("detalhe interno");
  });
});

describe("tarefa a partir do achado com a conta de um colega", () => {
  it.each([
    ["uma pessoa só: diz quem é", ["p1"], /conta de Otávio Lima, e só quem conectou a conta pode fazer isso/],
    ["mais de uma possível: não aponta ninguém", ["p1", "p2"], /conta de outra pessoa, e só quem conectou/],
  ])("%s", async (_, titulares, frase) => {
    contas.titulares = titulares;
    // A recusa como o banco a manda, lida pela mesma função que cria a tarefa.
    agir.mockImplementation(() => ler("criar", Promise.resolve({ data: null, error: { message: "trabalhadores_conta_de_outra_pessoa" } })));
    rpc.mockImplementation(async (nome: string) =>
      nome === "fn_trabalhadores_empresa_ligada"
        ? { data: true, error: null }
        : { data: [{ user_id: "p1", full_name: "Otávio Lima", email: null }], error: null },
    );
    const r = await POST(pedido({ acao: "criar_tarefa" }), com(ID));
    const { error } = await r.json();
    expect([r.status, error.code]).toEqual([403, "trabalhadores_conta_de_outra_pessoa"]);
    expect(error.message).toMatch(frase);
  });
});

describe("avaliações", () => {
  it("cursor válido passa; cursor com filtro dentro é recusado antes da consulta", async () => {
    const bom = { created_at: "2026-03-18T12:00:00.123456+00:00", id: ID };
    const url = (c: unknown) => `http://x/api?cursor=${encodeURIComponent(codificarCursor(c as never))}`;
    expect((await avaliacoes(pedido(undefined, url(bom)))).status).toBe(200);
    expect(lista).toHaveBeenCalledWith(expect.anything(), ORG, expect.objectContaining({ cursor: bom }));
    lista.mockClear();
    expect((await avaliacoes(pedido(undefined, url({ created_at: "2026-01-01,id.gt.0", id: ID })))).status).toBe(422);
    expect((await avaliacoes(pedido(undefined, "http://x/api?tarefa_id=1"))).status).toBe(422);
    expect(lista).not.toHaveBeenCalled();
  });
});
