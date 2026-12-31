import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireRole: vi.fn(),
  requireSupportWrite: vi.fn(),
  estado: vi.fn(),
  decidirLinha: vi.fn(),
  aplicarProposta: vi.fn(),
  reverterProposta: vi.fn(),
  criarEnsaio: vi.fn(),
  verEnsaio: vi.fn(),
  liberarCaso: vi.fn(),
  comIdempotencia: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.requireRole }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: m.requireSupportWrite }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/trabalhadores/modulo", async (original) => ({ ...(await original<object>()), estadoNaEmpresa: m.estado }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => ({}) }));
vi.mock("@/lib/api/idempotency", async (original) => ({ ...(await original<object>()), comIdempotencia: m.comIdempotencia }));
vi.mock("@/lib/trabalhadores/propostas/fila", () => ({ decidirLinha: m.decidirLinha }));
vi.mock("@/lib/trabalhadores/propostas/aplicar", () => ({ aplicarProposta: m.aplicarProposta, reverterProposta: m.reverterProposta }));
vi.mock("@/lib/trabalhadores/ensaio/ensaio", () => ({ criarEnsaio: m.criarEnsaio, verEnsaio: m.verEnsaio, liberarCaso: m.liberarCaso, listarEnsaios: vi.fn() }));

import { GET as verEnsaioRota } from "@/app/api/v1/trabalhadores/ensaios/[id]/route";
import { POST as liberar } from "@/app/api/v1/trabalhadores/ensaios/[id]/liberar/route";
import { POST as criarEnsaioRota } from "@/app/api/v1/trabalhadores/ensaios/route";
import { POST as aplicar } from "@/app/api/v1/trabalhadores/propostas/[id]/aplicar/route";
import { POST as decidir } from "@/app/api/v1/trabalhadores/propostas/[id]/decidir/route";
import { POST as reverter } from "@/app/api/v1/trabalhadores/propostas/[id]/reverter/route";
import { RecusaDeProposta } from "@/lib/trabalhadores/propostas/comum";

const ID = "7a000000-0000-4000-8000-000000000001";
const ORG = "7b000000-0000-4000-8000-000000000001";
const ctx = (id = ID) => ({ params: Promise.resolve({ id }) });
const pedido = (corpo: unknown = {}) =>
  new NextRequest("http://local/api", { method: "POST", body: JSON.stringify(corpo), headers: { "content-type": "application/json" } });
const DECISAO = { impressao: "a".repeat(64), decisao: "aprovar" };
const LIBERAR = { caso_id: ID, motivo: "A regra mudou." };
const sessao = (role: string) => m.requireRole.mockResolvedValue({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: ORG, role } });

beforeEach(() => {
  vi.resetAllMocks();
  sessao("manager");
  m.requireSupportWrite.mockResolvedValue(null);
  m.estado.mockResolvedValue("ligado");
});

const ESCRITAS: Array<[string, () => Promise<Response>]> = [
  ["decidir", () => decidir(pedido(DECISAO), ctx())],
  ["aplicar", () => aplicar(pedido(), ctx())],
  ["reverter", () => reverter(pedido(), ctx())],
  ["criar ensaio", () => criarEnsaioRota(pedido({ proposta_id: ID }))],
  ["liberar caso", () => liberar(pedido(LIBERAR), ctx())],
];
const servicos = () => [m.decidirLinha, m.aplicarProposta, m.reverterProposta, m.criarEnsaio, m.liberarCaso];
const nadaRodou = () => servicos().forEach((s) => expect(s).not.toHaveBeenCalled());

describe.each(ESCRITAS)("%s", (nome, chamar) => {
  it("sem o papel mínimo não chega ao serviço", async () => {
    m.requireRole.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    expect((await chamar()).status).toBe(401);
    expect(m.requireRole).toHaveBeenCalledWith(["criar ensaio", "liberar caso"].includes(nome) ? "admin" : "manager", expect.anything());
    nadaRodou();
  });
  it("suporte só de leitura não escreve", async () => {
    m.requireSupportWrite.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await chamar()).status).toBe(403);
    nadaRodou();
  });
  it("módulo desligado responde 404", async () => {
    m.estado.mockResolvedValue("desligado");
    expect((await chamar()).status).toBe(404);
    nadaRodou();
  });
});

it("a decisão leva a empresa e a pessoa da sessão, nunca do corpo", async () => {
  m.decidirLinha.mockResolvedValue({ id: ID });
  expect((await decidir(pedido(DECISAO), ctx())).status).toBe(200);
  expect(m.decidirLinha.mock.calls[0]![2]).toMatchObject({ orgId: ORG, quem: { userId: "u1", role: "manager" } });
  expect((await decidir(pedido({ ...DECISAO, decisao: "talvez" }), ctx())).status).toBe(422);
  expect((await decidir(pedido(DECISAO), ctx("x"))).status).toBe(404);
  expect(m.decidirLinha).toHaveBeenCalledTimes(1);
});

it("a recusa chega com código, frase e a diferença", async () => {
  const diferencas = [{ onde: "base", codigo: "versao_publicada", antes: "a", depois: "b" }];
  m.aplicarProposta.mockRejectedValue(new RecusaDeProposta("mudou_desde_a_previa", { diferencas, nova_proposta_id: ID }));
  const r = await aplicar(pedido(), ctx());
  expect(r.status).toBe(409);
  expect((await r.json()).error).toMatchObject({ code: "trabalhadores_mudou_desde_a_previa", details: { diferencas, nova_proposta_id: ID } });
});

it("erro inesperado não vaza o que houve por dentro", async () => {
  m.aplicarProposta.mockRejectedValue(new Error("select segredo from tabela"));
  const r = await aplicar(pedido(), ctx());
  expect(r.status).toBe(500);
  expect(await r.text()).not.toContain("segredo");
});

it("o ensaio nasce com 201 e a pessoa vê o caso inteiro", async () => {
  m.criarEnsaio.mockResolvedValue({ id: ID });
  expect((await criarEnsaioRota(pedido({ proposta_id: ID }))).status).toBe(201);
  expect(m.criarEnsaio.mock.calls[0]![2]).toMatchObject({ orgId: ORG, autor: "u1", por: "pessoa" });
  m.verEnsaio.mockResolvedValue({});
  await verEnsaioRota(pedido(), ctx());
  expect(m.verEnsaio).toHaveBeenCalledWith(expect.anything(), expect.anything(), ORG, ID, "pessoa");
});

it("o ensaio aceita até seis perguntas escritas e uma conversa do achado, e recusa o que não entende", async () => {
  m.criarEnsaio.mockResolvedValue({ id: ID });
  const caso = { pergunta: "Vocês trocam?", historico: [{ direction: "inbound", body: "Oi" }], esperado: "Sim.", nao_pode_piorar: true };
  expect((await criarEnsaioRota(pedido({ proposta_id: ID, casos: [caso] }))).status).toBe(201);
  expect(m.criarEnsaio.mock.calls[0]![3]).toEqual({ proposta_id: ID, casos: [caso] });
  for (const corpo of [
    { proposta_id: ID, casos: Array.from({ length: 7 }, () => caso) },
    { proposta_id: ID, casos: [{ ...caso, pergunta: " " }] },
    { proposta_id: ID, casos: [{ ...caso, reservado: true }] },
    { agent_id: ID, versao_candidata_id: ID, conversa_id: ID },
  ]) expect((await criarEnsaioRota(pedido(corpo))).status).toBe(422);
  expect(m.criarEnsaio).toHaveBeenCalledTimes(1);
});

it("liberar leva a pessoa da sessão e exige o motivo", async () => {
  m.liberarCaso.mockResolvedValue({ id: ID });
  expect((await liberar(pedido(LIBERAR), ctx())).status).toBe(200);
  expect(m.liberarCaso.mock.calls[0]!.slice(1)).toEqual([expect.objectContaining({ orgId: ORG, autor: "u1" }), ID, LIBERAR]);
  expect((await liberar(pedido({ caso_id: ID, motivo: "  " }), ctx())).status).toBe(422);
  expect(m.liberarCaso).toHaveBeenCalledTimes(1);
});

it("com Idempotency-Key, a repetição devolve a primeira resposta e a chave fica presa a quem pediu", async () => {
  m.comIdempotencia.mockResolvedValue({ tipo: "replay", resposta: { id: ID }, status: 200 });
  const req = pedido(DECISAO);
  req.headers.set("Idempotency-Key", ID);
  const r = await decidir(req, ctx());
  expect((await r.json()).data).toEqual({ id: ID });
  expect(m.decidirLinha).not.toHaveBeenCalled();
  expect(m.comIdempotencia.mock.calls[0]![0]).toMatchObject({ organizationId: ORG, chave: ID, corpo: { autor: "u1", corpo: { id: ID, decisao: "aprovar" } } });
});
