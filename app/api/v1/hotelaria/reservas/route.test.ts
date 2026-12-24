import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Ingestao from "@/lib/hotelaria/ingestao";
import { bancoFalsoDaHotelaria } from "@/tests/helpers/banco-falso-da-hotelaria";

const estado = vi.hoisted(() => ({
  banco: null as unknown as ReturnType<typeof bancoFalsoDaHotelaria>,
  ligada: new Map<string, boolean>(),
  orgDoToken: new Map<string, string>(),
  processadas: [] as unknown[],
  auditou: vi.fn(),
  pedidosDeAuth: [] as unknown[],
  suporte: null as Response | null,
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.banco.cliente }));
vi.mock("@/lib/hotelaria/modulo", () => ({
  hotelariaLigada: async (_db: unknown, orgId: string) => estado.ligada.get(orgId) ?? false,
}));
vi.mock("@/lib/audit", () => ({ audit: estado.auditou }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => estado.suporte }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async (req: Request, opcoes: unknown) => {
    estado.pedidosDeAuth.push(opcoes);
    const token = (req.headers.get("authorization") ?? "").replace("Bearer ", "");
    const org = estado.orgDoToken.get(token);
    if (!org) return { ok: false, response: new Response(null, { status: 401 }) };
    return {
      ok: true,
      organizationId: org,
      actor: { type: "user", id: "44444444-4444-4444-8444-444444444444" },
      supabase: estado.banco.cliente,
      via: "token",
    };
  },
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/hotelaria/ingestao", async (original) => {
  const real = await original<typeof Ingestao>();
  // A ingestão é a da T3 (testada lá); aqui só importa o que a rota passa e devolve.
  return {
    ...real,
    processarEntrega: async (_db: unknown, entrada: { payload: unknown }) => {
      estado.processadas.push(entrada);
      const payload = entrada.payload as { id_externo?: string; chegada?: string };
      if (!payload.chegada) {
        return { http: 422, recibos: [{ external_id: null, estado: "recusado", reserva_id: null }], erros: [{ indice: 0, campo: "chegada", motivo: "obrigatório" }] };
      }
      return { http: 200, recibos: [{ external_id: payload.id_externo ?? null, estado: "processado", reserva_id: "res-1" }] };
    },
  };
});

import { GET, POST } from "./route";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "33333333-3333-4333-8333-333333333333";
const PROP_A = "22222222-2222-4222-8222-222222222222";
const PROP_B = "55555555-5555-4555-8555-555555555555";
const CONTATO = "66666666-6666-4666-8666-666666666666";

function propriedade(id: string, org: string) {
  return {
    id,
    organization_id: org,
    nome: `Hotel ${id.slice(0, 2)}`,
    fuso: "America/Sao_Paulo",
    adaptador: "universal",
    mapeamento: {},
    funil_id: null,
    etapa_por_status: {},
    falhas_seguidas: 0,
    capturando_amostra: false,
    channel_session_id: null,
    ativa: true,
    path_token: `token-${id}`,
    segredo_cifrado: "x",
  };
}

const RESERVA = {
  id_externo: "R-1",
  status: "confirmada",
  chegada: "2027-01-10",
  saida: "2027-01-12",
  hospede: { nome: "Ana", telefone: "+5511999990000" },
};

function post(corpo: unknown, cabecalhos: Record<string, string> = {}) {
  return POST(
    new NextRequest("http://localhost/api/v1/hotelaria/reservas", {
      method: "POST",
      body: JSON.stringify(corpo),
      headers: { "content-type": "application/json", authorization: "Bearer tok-a", ...cabecalhos },
    }),
  );
}

function get(consulta: string, token = "tok-a") {
  return GET(
    new NextRequest(`http://localhost/api/v1/hotelaria/reservas?${consulta}`, {
      headers: { authorization: `Bearer ${token}` },
    }),
  );
}

beforeEach(() => {
  estado.banco = bancoFalsoDaHotelaria();
  estado.banco.semear("hotelaria_propriedades", [propriedade(PROP_A, ORG_A), propriedade(PROP_B, ORG_B)]);
  estado.ligada = new Map([[ORG_A, true], [ORG_B, true]]);
  estado.orgDoToken = new Map([["tok-a", ORG_A], ["tok-b", ORG_B]]);
  estado.processadas = [];
  estado.auditou.mockClear();
  estado.pedidosDeAuth = [];
  estado.suporte = null;
});

describe("POST /api/v1/hotelaria/reservas", () => {
  it("propriedade de outra organização é 404", async () => {
    const r = await post({ propriedade_id: PROP_B, ...RESERVA });
    expect(r.status).toBe(404);
    expect((await r.json()).error.code).toBe("hotelaria_property_unknown");
    expect(estado.processadas).toEqual([]);
  });

  it("propriedade da própria organização processa como API canônica e audita", async () => {
    const r = await post({ propriedade_id: PROP_A, ...RESERVA });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ data: { recibos: [{ external_id: "R-1", estado: "processado", reserva_id: "res-1" }] } });
    expect(estado.processadas).toHaveLength(1);
    expect(estado.processadas[0]).toMatchObject({ origem: "api", canonico: true, propriedade: { id: PROP_A, organization_id: ORG_A } });
    expect(estado.auditou).toHaveBeenCalledTimes(1);
    expect(estado.auditou.mock.calls[0]![0]).toMatchObject({ action: "hotelaria.reservation_received", organizationId: ORG_A });
    expect(estado.pedidosDeAuth[0]).toMatchObject({ resource: "hotelaria_reservas", role: "manager", scope: "mcp:write", tokenRole: "manager" });
  });

  it("org_id no corpo é ignorado", async () => {
    const r = await post({ propriedade_id: PROP_A, organization_id: ORG_B, ...RESERVA });
    expect(r.status).toBe(200);
    const entrada = estado.processadas[0] as { propriedade: { organization_id: string }; payload: Record<string, unknown> };
    expect(entrada.propriedade.organization_id).toBe(ORG_A);
    expect(entrada.payload).not.toHaveProperty("organization_id");
    expect(entrada.payload).not.toHaveProperty("propriedade_id");
  });

  it("mesma Idempotency-Key devolve o mesmo recibo sem reprocessar", async () => {
    const chave = "77777777-7777-4777-8777-777777777777";
    const primeira = await post({ propriedade_id: PROP_A, ...RESERVA }, { "Idempotency-Key": chave });
    const segunda = await post({ propriedade_id: PROP_A, ...RESERVA }, { "Idempotency-Key": chave });
    expect(primeira.status).toBe(200);
    expect(segunda.status).toBe(200);
    expect(await segunda.json()).toEqual(await primeira.json());
    expect(estado.processadas).toHaveLength(1);
    expect(estado.auditou).toHaveBeenCalledTimes(1);
  });

  it("mesma chave com outro corpo é 409", async () => {
    const chave = "88888888-8888-4888-8888-888888888888";
    await post({ propriedade_id: PROP_A, ...RESERVA }, { "Idempotency-Key": chave });
    const r = await post({ propriedade_id: PROP_A, ...RESERVA, quarto: "12" }, { "Idempotency-Key": chave });
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("idempotency_conflict");
  });

  it("reserva fora do contrato é 422 com o campo, sem auditar", async () => {
    const { chegada: _c, ...semChegada } = RESERVA;
    const r = await post({ propriedade_id: PROP_A, ...semChegada });
    expect(r.status).toBe(422);
    const json = await r.json();
    expect(json.error.code).toBe("validation_error");
    expect(json.error.details.erros).toEqual([{ indice: 0, campo: "chegada", motivo: "obrigatório" }]);
    expect(estado.auditou).not.toHaveBeenCalled();
  });

  it("propriedade_id fora do formato é 422 antes de ler o banco", async () => {
    const r = await post({ propriedade_id: "nao-e-uuid", ...RESERVA });
    expect(r.status).toBe(422);
    expect(estado.processadas).toEqual([]);
  });

  it("acompanhamento de suporte em só-leitura não grava", async () => {
    estado.suporte = new Response(null, { status: 403 });
    const r = await post({ propriedade_id: PROP_A, ...RESERVA });
    expect(r.status).toBe(403);
    expect(estado.processadas).toEqual([]);
  });

  it("hotelaria desligada na organização é 404", async () => {
    estado.ligada.set(ORG_A, false);
    const r = await post({ propriedade_id: PROP_A, ...RESERVA });
    expect(r.status).toBe(404);
    expect(estado.processadas).toEqual([]);
  });
});

describe("GET /api/v1/hotelaria/reservas", () => {
  function reserva(id: string, org: string, prop: string, chegada: string, contato: string | null) {
    return {
      id,
      organization_id: org,
      propriedade_id: prop,
      external_id: `E-${id.slice(0, 4)}`,
      contact_id: contato,
      lead_id: null,
      status: "confirmada",
      chegada,
      saida: "2027-02-01",
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    };
  }

  beforeEach(() => {
    estado.banco.semear("contacts", [
      { id: CONTATO, organization_id: ORG_A, is_personal: false },
      { id: CONTATO, organization_id: ORG_B, is_personal: false },
    ]);
    estado.banco.semear("hotelaria_reservas", [
      reserva("a1000000-0000-4000-8000-000000000001", ORG_A, PROP_A, "2027-01-10", CONTATO),
      reserva("a1000000-0000-4000-8000-000000000002", ORG_A, PROP_A, "2027-01-10", CONTATO),
      reserva("a1000000-0000-4000-8000-000000000003", ORG_A, PROP_A, "2027-01-20", CONTATO),
      reserva("a1000000-0000-4000-8000-000000000004", ORG_A, PROP_A, "2027-01-05", null),
      // Mesmo contato (id), outra organização: nunca aparece para a org A.
      reserva("b2000000-0000-4000-8000-000000000001", ORG_B, PROP_B, "2027-01-01", CONTATO),
    ]);
  });

  it("GET filtra por contato e pagina por cursor opaco", async () => {
    const p1 = await get(`contato_id=${CONTATO}&limit=2`);
    expect(p1.status).toBe(200);
    const j1 = await p1.json();
    expect(j1.data.map((r: { id: string }) => r.id)).toEqual([
      "a1000000-0000-4000-8000-000000000001",
      "a1000000-0000-4000-8000-000000000002",
    ]);
    expect(j1.meta.has_more).toBe(true);
    expect(typeof j1.meta.cursor).toBe("string");

    const p2 = await get(`contato_id=${CONTATO}&limit=2&cursor=${encodeURIComponent(j1.meta.cursor)}`);
    const j2 = await p2.json();
    expect(j2.data.map((r: { id: string }) => r.id)).toEqual(["a1000000-0000-4000-8000-000000000003"]);
    expect(j2.meta).toEqual({ cursor: null, has_more: false });

    const adulterado = `${j1.meta.cursor.slice(0, -2)}zz`;
    const p3 = await get(`contato_id=${CONTATO}&limit=2&cursor=${encodeURIComponent(adulterado)}`);
    expect(p3.status).toBe(400);
    expect((await p3.json()).error.code).toBe("invalid_cursor");

    const lixo = Buffer.from(JSON.stringify({ c: "2027-01-10' or 1=1", i: "x" })).toString("base64url");
    const p4 = await get(`limit=2&cursor=${lixo}`);
    expect(p4.status).toBe(400);
  });

  it("filtra por chegada e por propriedade, e nunca devolve outra organização", async () => {
    const r = await get(`chegada_de=2027-01-01&chegada_ate=2027-01-10&propriedade_id=${PROP_A}`);
    const j = await r.json();
    expect(j.data.map((x: { id: string }) => x.id)).toEqual([
      "a1000000-0000-4000-8000-000000000004",
      "a1000000-0000-4000-8000-000000000001",
      "a1000000-0000-4000-8000-000000000002",
    ]);
    const deB = await (await get("", "tok-b")).json();
    expect(deB.data.map((x: { organization_id: string }) => x.organization_id)).toEqual([ORG_B]);
  });

  it("ordem=-chegada devolve da mais recente para a mais antiga, e o cursor continua na mesma direção (T7)", async () => {
    const p1 = await get(`contato_id=${CONTATO}&ordem=-chegada&limit=2`);
    expect(p1.status).toBe(200);
    const j1 = await p1.json();
    expect(j1.data.map((r: { id: string }) => r.id)).toEqual([
      "a1000000-0000-4000-8000-000000000003",
      "a1000000-0000-4000-8000-000000000002",
    ]);
    const p2 = await get(`contato_id=${CONTATO}&ordem=-chegada&limit=2&cursor=${encodeURIComponent(j1.meta.cursor)}`);
    const j2 = await p2.json();
    expect(j2.data.map((r: { id: string }) => r.id)).toEqual(["a1000000-0000-4000-8000-000000000001"]);
    expect(j2.meta.has_more).toBe(false);

    expect((await get("ordem=qualquer")).status).toBe(422);
  });

  it("cada reserva traz o nome do hotel (`propriedade_nome`), lido só da própria organização (T7)", async () => {
    const j = await (await get(`contato_id=${CONTATO}&limit=1`)).json();
    expect(j.data[0].propriedade_nome).toBe(`Hotel ${PROP_A.slice(0, 2)}`);
    const leituras = estado.banco.chamadas.filter(
      (c) => c.tabela === "hotelaria_propriedades" && c.operacao === "select",
    );
    expect(leituras.length).toBeGreaterThan(0);
    for (const l of leituras) expect(l.filtros).toContainEqual(["organization_id", ORG_A]);
  });

  it("limit acima de 100 é 422", async () => {
    const r = await get("limit=101");
    expect(r.status).toBe(422);
  });

  it("hotelaria desligada é 404", async () => {
    estado.ligada.set(ORG_A, false);
    const r = await get("");
    expect(r.status).toBe(404);
  });
});
