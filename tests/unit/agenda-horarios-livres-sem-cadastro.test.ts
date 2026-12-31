/**
 * QUEM NUNCA CADASTROU A DISPONIBILIDADE não é erro na tela (#7069).
 *
 * Sem linha em `attendant_availability`, a rota respondia 422 e uma única pessoa
 * assim fazia o Quadro inteiro dizer "Não consegui carregar os horários". A rota
 * roda de verdade aqui, com `horariosLivresDaOrg` de verdade; falsos são só a
 * autorização e o banco. O RLS e o Postgres não são medidos neste arquivo.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { GET } from "@/app/api/v1/agenda/horarios-livres/route";
import { horariosLivresDaOrg } from "@/lib/agenda/consulta";

const ORG = "org-1";
const DONO = "22222222-2222-4222-8222-222222222222";
const TIPO_ID = "11111111-1111-4111-8111-111111111111";

const estado = vi.hoisted(() => ({ disponibilidade: null as { schedule: unknown } | null }));

function clienteFalso() {
  const daTabela = (tabela: string) => {
    const linha =
      tabela === "calendar_event_types"
        ? {
            id: TIPO_ID,
            organization_id: ORG,
            name: "Consulta",
            is_active: true,
            duration_minutes: 30,
            buffer_before_minutes: 0,
            buffer_after_minutes: 0,
            minimum_notice_minutes: 0,
            slot_interval_minutes: 30,
            booking_window_days: 365,
            default_owner_user_id: DONO,
          }
        : tabela === "attendant_availability"
          ? estado.disponibilidade
          : null;
    const api: Record<string, unknown> = {
      maybeSingle: async () => ({ data: linha, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
    };
    for (const metodo of ["select", "eq", "gte", "lte", "lt", "gt", "in", "is", "neq", "or", "order", "limit"]) {
      api[metodo] = () => api;
    }
    return api;
  };
  return {
    from: daTabela,
    rpc: async (fn: string) => ({ data: fn === "fn_google_coverage" ? false : [], error: null }),
  };
}

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({
    ok: true,
    organizationId: ORG,
    idioma: "pt-BR",
    supabase: clienteFalso(),
  }),
  tetoDeEscritaDoToken: async () => null,
}));

const DE = "2026-09-16T12:00:00.000Z";
const ATE = "2026-09-17T12:00:00.000Z";

async function consultarRota() {
  const url = new URL("http://localhost/api/v1/agenda/horarios-livres");
  url.searchParams.set("event_type_id", TIPO_ID);
  url.searchParams.set("owner_user_id", DONO);
  url.searchParams.set("de", DE);
  url.searchParams.set("ate", ATE);
  const res = await GET(new NextRequest(url));
  return { status: res.status, corpo: await res.json() };
}

function consultarMotor() {
  return horariosLivresDaOrg(clienteFalso() as unknown as Parameters<typeof horariosLivresDaOrg>[0], ORG, {
    eventTypeId: TIPO_ID,
    ownerUserId: DONO,
    de: new Date(DE),
    ate: new Date(ATE),
    agora: new Date(DE),
  });
}

beforeEach(() => {
  estado.disponibilidade = null;
});

describe("a rota da tela, para quem não tem linha de disponibilidade", () => {
  it("responde 200 sem horário publicado, igual a quem tem a jornada vazia", async () => {
    const semLinha = await consultarRota();
    estado.disponibilidade = { schedule: {} };
    const jornadaVazia = await consultarRota();

    expect(semLinha.status).toBe(200);
    expect(semLinha.corpo.data.publicou_horarios).toBe(false);
    expect(semLinha.corpo.data.slots).toEqual([]);
    expect(jornadaVazia.status).toBe(200);
    expect(semLinha.corpo.data).toEqual(jornadaVazia.corpo.data);
  });

  it("continua respondendo 422 para a jornada gravada em formato inválido", async () => {
    estado.disponibilidade = { schedule: { windows: null } };
    const { status, corpo } = await consultarRota();
    expect(status).toBe(422);
    expect(corpo.error.message).toMatch(/mal configurada/);
  });
});

describe("a consulta que a IA também usa", () => {
  it("segue recusando nos dois casos, e só marca a falta de cadastro", async () => {
    const semLinha = await consultarMotor();
    estado.disponibilidade = { schedule: { windows: null } };
    const invalida = await consultarMotor();

    expect(semLinha).toMatchObject({ ok: false, codigo: "jornada_mal_configurada", semCadastro: true });
    expect(invalida).toMatchObject({ ok: false, codigo: "jornada_mal_configurada" });
    expect(invalida).not.toHaveProperty("semCadastro");
    if (!semLinha.ok) expect(semLinha.motivoParaCliente).toMatch(/não diga que está/i);
  });
});
