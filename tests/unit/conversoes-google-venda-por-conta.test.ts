import { beforeEach, describe, expect, it, vi } from "vitest";
import { conversaoDeVendaHandler } from "@/lib/conversoes/envio.handler";
import type { EventRow } from "@/lib/event-log/dispatcher";

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  enviar: vi.fn(),
  consultar: vi.fn(),
  transporte: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: async () => "token-teste" }));
vi.mock("@/lib/plataformas-de-anuncio/meta/identidade", () => ({
  lerIdentidadeDaMeta: async () => ({}),
}));
vi.mock("@/lib/plataformas-de-anuncio/registry", () => ({
  ehPlataformaConhecida: (p: string) => ["google_ads", "meta_ads"].includes(p),
  transporteDe: mocks.transporte,
}));

const A = "1111111111";
const B = "2222222222";
const ORG = "org";
const QUANDO = "2026-11-27T12:00:00.000Z";
const row: EventRow = {
  id: "evento",
  organization_id: ORG,
  entity_id: "negocio",
  entity_kind: "crm_lead",
  event_type: "lead.won",
  payload: {},
  metadata: {},
  attempts: 0,
  consumed_by: [],
  created_at: QUANDO,
};
const origem = (conta: string | undefined) => ({
  ad_platform: "google_ads",
  ad_source_id: "clique-do-negocio",
  ...(conta ? { google_customer_id: conta } : {}),
});
const destino = (conta = B, enabled = true) => ({
  id: `destino-${conta}`,
  organization_id: ORG,
  google_customer_id: conta,
  google_login_customer_id: null,
  google_action_id: "202",
  enabled,
  configured_at: "2026-11-26T00:00:00Z",
  created_at: "2026-11-26T00:00:00Z",
});
let lead: Record<string, unknown>;
let contact: Record<string, unknown>;
let connection: Record<string, unknown>;
let destinations: Array<Record<string, unknown>>;
let reporting: Array<Record<string, unknown>>;
let stageRules: Array<Record<string, unknown>>;
let receipt: Record<string, unknown> | null;
let queries: Array<{ table: string; filters: Record<string, unknown> }>;
let writes: Array<Record<string, unknown>>;
let failWrite: boolean;
let competingSnapshot: Record<string, unknown> | null;

beforeEach(() => {
  vi.clearAllMocks();
  lead = {
    id: "negocio",
    organization_id: ORG,
    status: "won",
    value_cents: 65000,
    currency: "BRL",
    closed_at: QUANDO,
    contact_id: "contato",
    source_metadata: origem(B),
  };
  contact = {
    id: "contato",
    organization_id: ORG,
    phone_number: "5511999999999",
    source_metadata: origem(A),
  };
  connection = {
    organization_id: ORG,
    platform: "google_ads",
    enabled: true,
    google_customer_id: A,
    google_login_customer_id: "9999999999",
    google_conversion_action_id: "101",
    google_refresh_token_encrypted: "cifrado",
    google_api: "data_manager",
    test_event_code: null,
    google_purchase_value_mode: "obrigatorio",
    google_send_hashed_phone: false,
    dataset_id: "meta",
    access_token_encrypted: "cifrado",
  };
  destinations = [destino()];
  reporting = [];
  stageRules = [];
  receipt = null;
  queries = [];
  writes = [];
  failWrite = false;
  competingSnapshot = null;
  mocks.enviar.mockResolvedValue({ tipo: "ok" });
  mocks.consultar.mockResolvedValue({ tipo: "ok" });
  mocks.transporte.mockReturnValue({ enviar: mocks.enviar, consultar: mocks.consultar });
  mocks.admin.mockReturnValue({
    from(table: string) {
      const filters: Record<string, unknown> = {};
      queries.push({ table, filters });
      const rows = () => {
        const values =
          table === "crm_leads"
            ? [lead]
            : table === "contacts"
              ? [contact]
              : table === "ad_platform_connections"
                ? [connection]
                : table === "ad_conversion_dispatches"
                  ? receipt
                    ? [receipt]
                    : []
                  : table === "google_ads_purchase_destinations"
                    ? destinations
                    : table === "google_ads_reporting_accounts"
                      ? reporting
                      : table === "google_ads_conversion_rules"
                        ? stageRules
                        : [];
        return values.filter((value) =>
          Object.entries(filters).every(([key, expected]) =>
            key.startsWith("neq.")
              ? value[key.slice(4)] != null && value[key.slice(4)] !== expected
              : value[key] === expected,
          ),
        );
      };
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => {
          filters[key] = value;
          return query;
        },
        neq: (key: string, value: unknown) => {
          filters[`neq.${key}`] = value;
          return query;
        },
        order: () => query,
        limit: () => query,
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: rows(), error: null }).then(resolve),
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        upsert: async (value: Record<string, unknown>) => {
          filters.organization_id = value.organization_id;
          if (failWrite) return { error: { message: "escrita indisponível" } };
          writes.push(value);
          if (competingSnapshot && !receipt) receipt = competingSnapshot;
          const old = receipt;
          if (old?.status === "sent") return { error: null };
          receipt = { ...old, ...value };
          for (const key of [
            "event_occurred_at",
            "google_action_id",
            "google_customer_id",
            "google_api",
            "google_destination_explicit",
          ])
            if (old?.[key] != null) receipt[key] = old[key];
          if (old?.google_customer_id)
            receipt.google_login_customer_id = old.google_login_customer_id;
          if (old?.remote_request_id) {
            receipt.value_cents = old.value_cents;
            receipt.currency = old.currency;
          }
          return { error: null };
        },
      };
      return query;
    },
  });
});

function salvo(extra: Record<string, unknown> = {}) {
  return {
    organization_id: ORG,
    lead_id: "negocio",
    event_name: "Purchase",
    event_id: "negocio:Purchase",
    platform: "google_ads",
    status: "skipped",
    google_customer_id: B,
    google_login_customer_id: null,
    google_action_id: "202",
    google_api: "data_manager",
    google_destination_explicit: true,
    event_occurred_at: QUANDO,
    ...extra,
  };
}

describe("venda Google por conta", () => {
  it("preserva o fallback de data quando o negócio e o evento legado não têm horário", async () => {
    lead.closed_at = null;
    destinations[0]!.configured_at = "2000-01-01T00:00:00Z";
    const antes = Date.now();
    expect((await conversaoDeVendaHandler.handle({ ...row, created_at: undefined })).status).toBe(
      "ok",
    );
    const enviado = mocks.enviar.mock.calls[0]![1].ocorridoEm as Date;
    expect(enviado.getTime()).toBeGreaterThanOrEqual(antes);
    expect(enviado.getTime()).toBeLessThanOrEqual(Date.now());
    expect(receipt?.event_occurred_at).toBe(enviado.toISOString());
  });

  it("usa conta e clique do negócio, com uma única venda e recibo antes do envio", async () => {
    connection.google_conversion_action_id = "";
    mocks.enviar.mockImplementation(async (credential, conversion) => {
      expect(receipt).toMatchObject(salvo({ status: "skipped" }));
      expect(credential.google).toMatchObject({
        customerId: B,
        loginCustomerId: null,
        conversionActionId: "202",
      });
      expect(conversion).toMatchObject({
        evento: "Purchase",
        eventoId: "negocio:Purchase",
        cliqueDeOrigem: "clique-do-negocio",
        valorCentavos: 65000,
      });
      return { tipo: "ok" };
    });
    expect((await conversaoDeVendaHandler.handle(row)).status).toBe("ok");
    expect(mocks.enviar).toHaveBeenCalledOnce();
    expect(receipt?.status).toBe("sent");
    expect(queries.every((query) => query.filters.organization_id === ORG)).toBe(true);
  });

  it("envia ao Google do negócio mesmo quando o primeiro toque do contato é Meta", async () => {
    contact.source_metadata = {
      ad_platform: "meta_ads",
      ad_source_id: "clique-meta-do-contato",
    };

    expect((await conversaoDeVendaHandler.handle(row)).status).toBe("ok");
    expect(mocks.transporte).toHaveBeenCalledOnce();
    expect(mocks.transporte).toHaveBeenCalledWith("google_ads");
    expect(mocks.enviar).toHaveBeenCalledOnce();
    expect(mocks.enviar).toHaveBeenCalledWith(
      expect.objectContaining({
        google: expect.objectContaining({ customerId: B, conversionActionId: "202" }),
      }),
      expect.objectContaining({
        evento: "Purchase",
        cliqueDeOrigem: "clique-do-negocio",
      }),
    );
    expect(receipt).toMatchObject(salvo({ status: "sent" }));
    expect(mocks.consultar).not.toHaveBeenCalled();
  });

  it.each([undefined, "3333333333"])(
    "duas contas recusam origem %s em vez de enviar ao padrão",
    async (account) => {
      lead.source_metadata = origem(account);
      const result = await conversaoDeVendaHandler.handle(row);
      expect(result.detail).toBe(
        account ? "conta_google_do_clique_divergente" : "conta_google_do_clique_ausente",
      );
      expect(mocks.enviar).not.toHaveBeenCalled();
    },
  );

  it("registra conta ausente quando há outra conta só de relatório e nenhum destino explícito", async () => {
    lead.source_metadata = origem(undefined);
    destinations = [];
    reporting = [{ organization_id: ORG, customer_id: B }];

    expect(await conversaoDeVendaHandler.handle(row)).toMatchObject({
      status: "skipped",
      detail: "conta_google_do_clique_ausente",
    });
    expect(receipt).toMatchObject({
      organization_id: ORG,
      lead_id: "negocio",
      event_name: "Purchase",
      platform: "google_ads",
      status: "skipped",
      reason: "conta_google_do_clique_ausente",
    });
    expect(receipt).not.toHaveProperty("google_customer_id");
    expect(receipt).not.toHaveProperty("google_action_id");
    expect(mocks.enviar).not.toHaveBeenCalled();
    expect(mocks.consultar).not.toHaveBeenCalled();
  });

  it("destino pausado não cai na ação global da mesma conta", async () => {
    connection.google_customer_id = B;
    destinations = [destino(B, false)];
    expect((await conversaoDeVendaHandler.handle(row)).detail).toBe("destino_google_venda_pausado");
    expect(mocks.enviar).not.toHaveBeenCalled();
  });

  it("clique da conta global continua nela quando existe um destino para outra conta", async () => {
    lead.source_metadata = origem(A);
    expect((await conversaoDeVendaHandler.handle(row)).status).toBe("ok");
    expect(mocks.enviar).toHaveBeenCalledOnce();
    expect(mocks.enviar.mock.calls[0]![0].google).toMatchObject({
      customerId: A,
      conversionActionId: "101",
    });
    expect(receipt).toMatchObject({ google_customer_id: A, google_destination_explicit: false });
  });

  it("origem recusada não congela uma conta arbitrária e permite corrigir a rota", async () => {
    lead.source_metadata = origem("3333333333");
    expect((await conversaoDeVendaHandler.handle(row)).detail).toBe(
      "conta_google_do_clique_divergente",
    );
    expect(receipt).not.toHaveProperty("google_customer_id");
    expect(receipt).not.toHaveProperty("google_action_id");
    destinations.push(destino("3333333333"));
    expect(
      (
        await conversaoDeVendaHandler.handle({
          ...row,
          event_type: "ad_conversion.retry_requested",
        })
      ).status,
    ).toBe("ok");
    expect(mocks.enviar.mock.calls[0]![0].google.customerId).toBe("3333333333");
  });

  it("não despeja vendas antigas ao cadastrar um destino, mas aceita reprocessamento manual", async () => {
    destinations[0]!.configured_at = "2026-11-28T00:00:00Z";
    expect((await conversaoDeVendaHandler.handle(row)).detail).toBe("anterior_a_configuracao");
    expect(mocks.enviar).not.toHaveBeenCalled();
    expect(
      (
        await conversaoDeVendaHandler.handle({
          ...row,
          event_type: "ad_conversion.retry_requested",
        })
      ).status,
    ).toBe("ok");
  });

  it("mantém o legado de uma conta sem snapshot, sem rotas novas", async () => {
    delete lead.source_metadata;
    destinations = [];
    expect((await conversaoDeVendaHandler.handle(row)).status).toBe("ok");
    expect(mocks.enviar.mock.calls[0]![0].google.customerId).toBe(A);
  });

  it("metadata operacional de canal não é uma origem de anúncio e preserva o legado", async () => {
    lead.source_metadata = { canal: "whatsapp" };
    destinations = [];
    expect((await conversaoDeVendaHandler.handle(row)).status).toBe("ok");
    expect(mocks.enviar.mock.calls[0]![0].google.customerId).toBe(A);
  });

  it("chaves de origem vazias no negócio (ex.: utm_source: '') preservam o legado", async () => {
    lead.source_metadata = { gclid: "gclid-1", utm_source: "", ad_platform: "" };
    destinations = [];
    expect((await conversaoDeVendaHandler.handle(row)).status).toBe("ok");
    expect(mocks.enviar.mock.calls[0]![0].google.customerId).toBe(A);
  });

  it.each(["destino", "relatorio"])(
    "legado sem snapshot não herda o contato ao configurar outra conta: %s",
    async (source) => {
      delete lead.source_metadata;
      if (source === "relatorio") {
        destinations = [];
        reporting = [{ organization_id: ORG, customer_id: B }];
      }
      expect((await conversaoDeVendaHandler.handle(row)).detail).toBe(
        "origem_google_do_negocio_ausente",
      );
      expect(receipt?.reason).toBe("origem_google_do_negocio_ausente");
      expect(mocks.enviar).not.toHaveBeenCalled();
    },
  );

  it.each(["organico", "meta_ads", "origem-desconhecida"])(
    "snapshot %s não é substituído pelo primeiro toque Google do contato",
    async (platform) => {
      lead.source_metadata = { ad_platform: platform };
      destinations = [];
      expect((await conversaoDeVendaHandler.handle(row)).detail).toBe(
        "origem_google_do_negocio_ausente",
      );
      expect(mocks.enviar).not.toHaveBeenCalled();
    },
  );

  it("não envia a venda Meta do negócio usando o primeiro toque Google do contato", async () => {
    lead.source_metadata = {
      ad_platform: "meta_ads",
      ad_source_id: "clique-meta-do-negocio",
    };
    destinations = [];

    expect(await conversaoDeVendaHandler.handle(row)).toMatchObject({
      status: "skipped",
      detail: "origem_google_do_negocio_ausente",
    });
    expect(receipt).toMatchObject({
      status: "skipped",
      reason: "origem_google_do_negocio_ausente",
    });
    expect(mocks.enviar).not.toHaveBeenCalled();
    expect(mocks.consultar).not.toHaveBeenCalled();
  });

  it.each([undefined, B])(
    "uma conta global preserva compatibilidade legada com clique %s",
    async (account) => {
      lead.source_metadata = origem(account);
      destinations = [];
      expect((await conversaoDeVendaHandler.handle(row)).status).toBe("ok");
    },
  );

  it("retentativa conserva ação, API e destino do recibo após editar configuração", async () => {
    receipt = salvo();
    destinations[0]!.google_action_id = "303";
    connection.google_api = "google_ads";
    expect((await conversaoDeVendaHandler.handle(row)).status).toBe("ok");
    expect(mocks.enviar.mock.calls[0]![0].google).toMatchObject({
      customerId: B,
      loginCustomerId: null,
      conversionActionId: "202",
      api: "data_manager",
    });
  });

  it("retentativa com recibo Google não troca para a Meta após mudar a origem", async () => {
    receipt = salvo();
    lead.source_metadata = { ad_platform: "meta_ads", ad_source_id: "meta" };
    contact.source_metadata = { ad_platform: "meta_ads", ad_source_id: "meta" };
    expect((await conversaoDeVendaHandler.handle(row)).detail).toBe(
      "origem_google_do_negocio_ausente",
    );
    expect(receipt?.platform).toBe("google_ads");
    expect(mocks.enviar).not.toHaveBeenCalled();
  });

  it("protocolo aceito só é consultado no destino original mesmo pausado e negócio reaberto", async () => {
    receipt = salvo({ remote_request_id: "protocolo", remote_requested_at: QUANDO });
    lead.status = "open";
    destinations = [destino(B, false)];
    connection.google_customer_id = "3333333333";
    expect((await conversaoDeVendaHandler.handle(row)).status).toBe("ok");
    expect(mocks.enviar).not.toHaveBeenCalled();
    expect(mocks.consultar).toHaveBeenCalledWith(
      expect.objectContaining({
        google: expect.objectContaining({ customerId: B, conversionActionId: "202" }),
      }),
      "protocolo",
    );
  });

  it("protocolo legado sem retrato não ganha destino inferido nem novo POST", async () => {
    receipt = {
      organization_id: ORG,
      lead_id: "negocio",
      event_name: "Purchase",
      platform: "google_ads",
      status: "skipped",
      remote_request_id: "legado",
    };
    expect((await conversaoDeVendaHandler.handle(row)).status).toBe("ok");
    expect(mocks.enviar).not.toHaveBeenCalled();
    expect(mocks.consultar.mock.calls[0]![0].google.customerId).toBe(A);
    expect(receipt).not.toHaveProperty("google_customer_id");
  });

  it("o primeiro retrato concorrente vence e não envia para outra conta", async () => {
    competingSnapshot = salvo({ google_customer_id: A, google_action_id: "999" });
    expect((await conversaoDeVendaHandler.handle(row)).detail).toBe(
      "conta_google_do_clique_divergente",
    );
    expect(mocks.enviar).not.toHaveBeenCalled();
  });

  it.each(["sent", "processing"])("não repete POST após concorrente concluir %s", async (state) => {
    competingSnapshot = salvo(
      state === "sent"
        ? { status: "sent" }
        : { remote_request_id: "protocolo-concorrente", value_cents: 49000, currency: "BRL" },
    );
    const result = await conversaoDeVendaHandler.handle(row);
    expect(result.status).toBe(state === "sent" ? "skipped" : "retry");
    expect(mocks.enviar).not.toHaveBeenCalled();
    if (state === "processing") {
      expect(receipt?.remote_request_id).toBe("protocolo-concorrente");
      expect(receipt?.value_cents).toBe(49000);
      expect((await conversaoDeVendaHandler.handle(row)).status).toBe("ok");
      expect(mocks.consultar).toHaveBeenCalledOnce();
    }
  });

  it("falha ao persistir impede qualquer envio", async () => {
    failWrite = true;
    expect((await conversaoDeVendaHandler.handle(row)).status).toBe("retry");
    expect(mocks.enviar).not.toHaveBeenCalled();
  });

  it("não duplica uma venda já enviada mesmo que a configuração mude", async () => {
    receipt = salvo({ status: "sent" });
    expect((await conversaoDeVendaHandler.handle(row)).detail).toBe("ja_enviada");
    expect(mocks.enviar).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
  });

  it("Meta mantém atribuição do contato e não lê destinos Google", async () => {
    lead.source_metadata = { ad_platform: "meta_ads", ad_source_id: "outro" };
    contact.source_metadata = { ad_platform: "meta_ads", ad_source_id: "meta-contato" };
    connection.platform = "meta_ads";
    expect((await conversaoDeVendaHandler.handle(row)).status).toBe("ok");
    expect(mocks.enviar.mock.calls[0]![1].cliqueDeOrigem).toBe("meta-contato");
    expect(queries.some((q) => q.table === "google_ads_purchase_destinations")).toBe(false);
  });
});
