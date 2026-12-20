/**
 * Issue #6272 — envio da venda Google Ads sem clique.
 *
 * O evento sai só com o telefone em hash; sem telefone/opt-in fica pulado com
 * motivo próprio no Histórico, em vez de virar um evento sem identidade.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { montarEvento } from "@/lib/plataformas-de-anuncio/google/data-manager";
import type { ConversaoOffline, CredencialDeConversao } from "@/lib/plataformas-de-anuncio/types";

const mocks = vi.hoisted(() => ({
  enviar: vi.fn(),
  admin: vi.fn(),
  atribuicao: vi.fn(),
  credencial: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/conversoes/leitura-da-atribuicao", () => ({
  lerAtribuicao: mocks.atribuicao,
  lerAtribuicaoDaVenda: mocks.atribuicao,
  motivoDeContaDaEtapaGoogle: async () => null,
  haOutraContaGoogle: async () => false,
}));
vi.mock("@/lib/conversoes/destinos-venda-google", () => ({
  listarDestinosVendaGoogle: async () => [],
  selecionarDestinoVendaGoogle: () => null,
}));
vi.mock("@/lib/plataformas-de-anuncio/credenciais", () => ({ lerCredencial: mocks.credencial }));
vi.mock("@/lib/plataformas-de-anuncio/registry", () => ({
  ehPlataformaConhecida: (p: string) => ["google_ads", "meta_ads"].includes(p),
  transporteDe: () => ({ enviar: mocks.enviar }),
}));

const { conversaoDeVendaHandler } = await import("@/lib/conversoes/envio.handler");

const ORG = "org";
const TELEFONE = "5531999998888";

let lead: Record<string, unknown>;
let registros: Record<string, Record<string, unknown>>;
const row: EventRow = {
  id: "e",
  entity_id: "lead",
  entity_kind: "crm_lead",
  organization_id: ORG,
  event_type: "lead.won",
  payload: {},
  metadata: {},
  attempts: 0,
  consumed_by: [],
  created_at: "2026-12-15T10:00:00.000Z",
};

function credencialGoogle(enviarTelefone: boolean) {
  return {
    ok: true,
    credencial: {
      datasetId: "1234567890",
      accessToken: "",
      testEventCode: null,
      google: {
        api: "data_manager",
        refreshToken: "r",
        customerId: "1234567890",
        loginCustomerId: null,
        conversionActionId: "99",
        modoDeValorDaVenda: "obrigatorio",
        enviarTelefone,
      },
    } satisfies CredencialDeConversao,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  registros = {};
  lead = {
    id: "lead",
    status: "won",
    value_cents: 10000,
    currency: "BRL",
    closed_at: "2026-12-15T09:00:00.000Z",
    contact_id: "contato",
  };
  mocks.enviar.mockResolvedValue({ tipo: "ok" });
  mocks.atribuicao.mockResolvedValue({
    temAtribuicao: true,
    atribuicao: {
      plataforma: "google_ads",
      cliqueDeOrigem: "",
      telefone: TELEFONE,
      contaGoogleDoClique: "1234567890",
      dadosDoContato: { telefone: TELEFONE },
    },
  });
  mocks.credencial.mockResolvedValue(credencialGoogle(true));
  mocks.admin.mockReturnValue({
    from: (tabela: string) => {
      const filtros: Record<string, unknown> = {};
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => {
          filtros[k] = v;
          return q;
        },
        maybeSingle: async () => ({
          data:
            tabela === "crm_leads"
              ? lead
              : tabela === "ad_conversion_dispatches"
                ? (registros[String(filtros.event_name)] ?? null)
                : null,
          error: null,
        }),
        upsert: async (d: Record<string, unknown>) => {
          registros[String(d.event_name)] = { ...registros[String(d.event_name)], ...d };
          return { error: null };
        },
      };
      return q;
    },
  });
});

describe("venda Google sem clique", () => {
  it("envia só com o telefone em hash — sem adIdentifiers", async () => {
    expect(await conversaoDeVendaHandler.handle(row)).toMatchObject({ status: "ok" });
    expect(mocks.enviar).toHaveBeenCalledTimes(1);
    const [credencial, conversao] = mocks.enviar.mock.calls[0] as [
      CredencialDeConversao,
      ConversaoOffline,
    ];
    expect(conversao.cliqueDeOrigem).toBe("");
    expect(conversao.identificadoresGoogle).toBeUndefined();
    const evento = montarEvento(credencial, conversao) as {
      events: Array<Record<string, unknown>>;
    };
    expect(evento.events[0]).not.toHaveProperty("adIdentifiers");
    expect(evento.events[0]?.userData).toEqual({
      userIdentifiers: [{ phoneNumber: expect.any(String) }],
    });
    expect(registros.Purchase).toMatchObject({ status: "sent" });
  });

  it("sem opt-in de telefone, pula com google_sem_clique_sem_telefone", async () => {
    mocks.credencial.mockResolvedValue(credencialGoogle(false));
    expect(await conversaoDeVendaHandler.handle(row)).toMatchObject({
      status: "skipped",
      detail: "google_sem_clique_sem_telefone",
    });
    expect(mocks.enviar).not.toHaveBeenCalled();
    expect(registros.Purchase).toMatchObject({
      status: "skipped",
      reason: "google_sem_clique_sem_telefone",
    });
  });

  it("sem telefone válido no contato, também pula com o motivo próprio", async () => {
    mocks.atribuicao.mockResolvedValue({
      temAtribuicao: true,
      atribuicao: {
        plataforma: "google_ads",
        cliqueDeOrigem: "",
        telefone: null,
        dadosDoContato: {},
      },
    });
    expect(await conversaoDeVendaHandler.handle(row)).toMatchObject({
      status: "skipped",
      detail: "google_sem_clique_sem_telefone",
    });
    expect(mocks.enviar).not.toHaveBeenCalled();
  });
});
