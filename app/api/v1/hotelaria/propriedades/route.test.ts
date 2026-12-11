import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/require-role", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.requireRole);
vi.mock("@/lib/hotelaria/modulo", async (original) => ({
  ...(await original<object>()),
  ...(await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.modulo,
}));
vi.mock("@/lib/audit", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.audit);
vi.mock("@/lib/impersonate/support", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.suporte);
vi.mock("@/lib/supabase/admin", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.admin);
vi.mock("@/lib/webhooks/secrets", async (original) => {
  const { dublesDaPorta } = await import("@/tests/helpers/porta-da-hotelaria");
  return { ...(await original<object>()), encryptWebhookSecret: dublesDaPorta.cifrar, decryptWebhookSecret: dublesDaPorta.decifrar };
});

import { corpoDe, hotelGravado, ORG_A, ORG_B, pedido, porta } from "@/tests/helpers/porta-da-hotelaria";

import { GET, POST } from "./route";

const NUMERO_A = "66666666-6666-4666-8666-666666666666";
const NUMERO_B = "77777777-7777-4777-8777-777777777777";

function cadastrar(corpo: unknown) {
  return POST(pedido("/api/v1/hotelaria/propriedades", "POST", corpo) as never);
}

describe("POST /api/v1/hotelaria/propriedades", () => {
  beforeEach(() => {
    porta.reiniciar();
    porta.banco.semear("channel_sessions", [
      { id: NUMERO_A, organization_id: ORG_A },
      { id: NUMERO_B, organization_id: ORG_B },
    ]);
  });

  it("devolve o segredo em texto UMA vez; o GET seguinte não tem segredo nem segredo_cifrado", async () => {
    const res = await cadastrar({ nome: "Pousada do Farol", channel_session_id: NUMERO_A });
    expect(res.status).toBe(201);
    const { data } = await corpoDe(res);
    const segredo = data!.segredo as string;
    expect(segredo).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(data!.propriedade)).not.toContain("segredo");

    const gravada = porta.banco.linhas("hotelaria_propriedades")[0]!;
    expect(gravada.segredo_cifrado).toBe(`cifrado:${segredo}`);
    expect(String(gravada.path_token)).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(gravada.organization_id).toBe(ORG_A);
    expect(data!.caminho_da_entrada).toBe(`/api/v1/hotelaria/entrada/${gravada.path_token}`);

    const lista = await corpoDe(await GET());
    expect(JSON.stringify(lista)).not.toMatch(/segredo/);
    expect((lista.data as unknown as Array<{ nome: string }>)[0]!.nome).toBe("Pousada do Farol");
    // O detalhe sem segredo: "[id]/route.test.ts" (o id do dublê não é uuid).
  });

  it("primeira propriedade sem funil → cria o Hospedagem e grava etapa_por_status; audita", async () => {
    const res = await cadastrar({ nome: "Pousada do Farol" });
    expect(res.status).toBe(201);
    const gravada = porta.banco.linhas("hotelaria_propriedades")[0]!;
    const funil = porta.banco.linhas("crm_pipelines")[0]!;
    expect(funil).toMatchObject({ organization_id: ORG_A, name: "Hospedagem" });
    expect(gravada.funil_id).toBe(funil.id);
    const etapas = gravada.etapa_por_status as Record<string, string>;
    expect(Object.keys(etapas).sort()).toEqual(["cancelada", "confirmada", "finalizada", "hospedada", "nao_compareceu", "pendente"]);
    expect(porta.acoesAuditadas()).toEqual(["hotelaria.property_created", "hotelaria.funnel_created"]);
  });

  it("segundo hotel reaproveita o mesmo funil (não audita funil novo)", async () => {
    await cadastrar({ nome: "Hotel A" });
    porta.auditou.mockClear();
    await cadastrar({ nome: "Hotel B" });
    expect(porta.banco.linhas("crm_pipelines")).toHaveLength(1);
    const [a, b] = porta.banco.linhas("hotelaria_propriedades");
    expect(b!.funil_id).toBe(a!.funil_id);
    expect(porta.acoesAuditadas()).toEqual(["hotelaria.property_created"]);
  });

  it("número de WhatsApp de outra organização → 422, nada gravado", async () => {
    const res = await cadastrar({ nome: "Hotel", channel_session_id: NUMERO_B });
    expect(res.status).toBe(422);
    expect(porta.banco.linhas("hotelaria_propriedades")).toHaveLength(0);
  });

  it("organization_id no corpo é recusado (a org vem da sessão)", async () => {
    const res = await cadastrar({ nome: "Hotel", organization_id: ORG_B });
    expect(res.status).toBe(422);
    expect(porta.banco.linhas("hotelaria_propriedades")).toHaveLength(0);
  });

  it("fuso desconhecido e link sem https → 422", async () => {
    expect((await cadastrar({ nome: "Hotel", fuso: "Marte/Olympus" })).status).toBe(422);
    expect((await cadastrar({ nome: "Hotel", link_de_avaliacao: "javascript:alert(1)" })).status).toBe(422);
  });

  it("cifra indisponível → 422 e nada gravado (nunca segredo em claro)", async () => {
    porta.cifraAtiva = false;
    const res = await cadastrar({ nome: "Hotel" });
    expect(res.status).toBe(422);
    expect(porta.banco.linhas("hotelaria_propriedades")).toHaveLength(0);
  });

  it("agent → 403; hotelaria desligada → 404", async () => {
    porta.papel = "agent";
    expect((await cadastrar({ nome: "Hotel" })).status).toBe(403);
    porta.papel = "manager";
    porta.ligada.set(ORG_A, false);
    expect((await cadastrar({ nome: "Hotel" })).status).toBe(404);
    expect(porta.banco.escritas()).toHaveLength(0);
  });
});

describe("GET /api/v1/hotelaria/propriedades", () => {
  beforeEach(() => porta.reiniciar());

  it("lista só os hotéis da organização, com o estado da conexão", async () => {
    porta.banco.semear("hotelaria_propriedades", [
      hotelGravado("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", ORG_A, { nome: "A", ultimo_recebimento_em: "2026-12-10T10:00:00Z" }),
      hotelGravado("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", ORG_A, { nome: "B", falhas_seguidas: 3 }),
      hotelGravado("cccccccc-cccc-4ccc-8ccc-cccccccccccc", ORG_A, { nome: "C" }),
      hotelGravado("dddddddd-dddd-4ddd-8ddd-dddddddddddd", ORG_B, { nome: "De outra empresa" }),
    ]);
    const { data } = await corpoDe(await GET());
    const lista = data as unknown as Array<{ nome: string; estado_da_conexao: string }>;
    expect(lista.map((h) => [h.nome, h.estado_da_conexao])).toEqual([
      ["A", "recebendo"],
      ["B", "falhando"],
      ["C", "nunca_recebeu"],
    ]);
  });

  it("hotelaria desligada → 404", async () => {
    porta.ligada.set(ORG_A, false);
    expect((await GET()).status).toBe(404);
  });
});
