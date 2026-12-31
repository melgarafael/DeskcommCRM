/**
 * Venda de anúncio reportada à Meta pela ponte do canal intermediado.
 *
 * Os modos de falha que este arquivo vigia:
 *   1. o 200 com `eventsFailed` lido como sucesso — a venda "enviada" que nunca chegou;
 *   2. centavos mandados como unidade — a compra de R$ 1.500 virando R$ 150.000;
 *   3. a mesma venda saindo pelos DOIS caminhos (canal e Meta direta);
 *   4. o canal passando por cima de quem já configurou a Meta direta — inclusive
 *      desligada, que é decisão de quem opera;
 *   5. uma instabilidade na leitura das conversas virando a pendência
 *      `sem_conexao` de uma venda que tem caminho;
 *   6. o evento de ETAPA da Meta (0524) parado em `sem_conexao` quando a
 *      organização só tem o canal — ou saindo com outro nome, outro instante
 *      ou um valor que o transporte direto não mandaria.
 *
 * A feature (`lib/conversoes/`) nunca pergunta QUAL provider atende a conversa:
 * pergunta pela capacidade `reportConversion` do adapter. O provider concreto
 * aparece aqui só porque é ele quem implementa a capacidade hoje.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { conversaoDeVendaHandler } from "@/lib/conversoes/envio.handler";
import { conversaoDeEtapaMetaHandler } from "@/lib/conversoes/etapa-meta.handler";
import { vendaPeloCanalLigada } from "@/lib/conversoes/venda-pelo-canal";
import { MOTIVO_LEGIVEL } from "@/lib/conversoes/estado-da-conexao";
import { EVENTOS_DE_ETAPA_NO_CANAL, rotuloDoEventoDaMeta } from "@/lib/conversoes/regras-meta";
import { zernioReportConversion } from "@/lib/channels/zernio/conversoes";
import { resolveZernioCreds } from "@/lib/channels/zernio/credentials";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/channels/zernio/credentials", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveZernioCreds: vi.fn(),
}));

const ORG = "11111111-1111-1111-1111-111111111111";
const LEAD = "22222222-2222-2222-2222-222222222222";
const CONTATO = "33333333-3333-3333-3333-333333333333";
const CREDS = { accountId: "ACC", apiKey: "k", baseUrl: "https://z.test/api", source: "session" as const };

const VENDA = {
  organizationId: ORG,
  sessionRef: "ACC",
  providerConversationId: "CONV1",
  phone: "5511988880000",
  event: "Purchase" as const,
  eventId: `${LEAD}:Purchase`,
  occurredAt: new Date("2026-09-23T12:00:00Z"),
  valueCents: 150_000,
  currency: "BRL",
};

const resposta = (corpo: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(corpo), { status, headers });

/** O evento que saiu: na v2 ele vai dentro de `events`, um por chamada. */
const eventoEnviado = (f: { mock: { calls: unknown[][] } }) =>
  (JSON.parse((f.mock.calls[0]![1] as RequestInit | undefined)?.body as string) as { events: Record<string, unknown>[] })
    .events[0]!;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(resolveZernioCreds).mockResolvedValue(CREDS);
});

describe("o envio pelo canal (o adapter)", () => {
  it("manda a venda em UNIDADES, com conversa, telefone e id de deduplicação", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      resposta({ eventsReceived: 1, eventsFailed: 0, traceId: "T1" }),
    );

    const r = await zernioReportConversion(VENDA);

    expect(r).toEqual({ outcome: "ok", detail: "via canal (trace T1)" });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://z.test/api/v2/tracking/conversions");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer k");
    expect(JSON.parse(init?.body as string)).toEqual({
      accountId: "ACC",
      events: [
        {
          eventName: "Purchase",
          eventId: `${LEAD}:Purchase`,
          eventTime: Math.floor(VENDA.occurredAt.getTime() / 1000),
          value: 1_500,
          currency: "BRL",
          conversationId: "CONV1",
          phoneE164: "5511988880000",
        },
      ],
    });
  });

  it("200 com eventsFailed é RECUSA, não sucesso", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      resposta({ eventsReceived: 0, eventsFailed: 1, failures: [{ message: "no ctwa_clid" }], traceId: "T2" }),
    );
    expect(await zernioReportConversion(VENDA)).toEqual({
      outcome: "rejected",
      detail: "no ctwa_clid (trace T2)",
    });
  });

  it("429 e 5xx esperam; o Retry-After manda", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(resposta({}, 429, { "retry-after": "30" }));
    expect(await zernioReportConversion(VENDA)).toMatchObject({ outcome: "retry", retryInMs: 30_000 });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(resposta({}, 503));
    expect(await zernioReportConversion(VENDA)).toMatchObject({ outcome: "retry" });
  });

  it("queda de rede espera; 4xx precisa de gente", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await zernioReportConversion(VENDA)).toMatchObject({ outcome: "retry" });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      resposta({ error: { code: "invalid_field_value", message: "currency" } }, 422),
    );
    expect(await zernioReportConversion(VENDA)).toEqual({
      outcome: "rejected",
      detail: "zernio_422 invalid_field_value: currency",
    });
  });

  it("evento de etapa sem valor sai sem `value` e sem `currency` — zero seria mentira", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(resposta({ eventsReceived: 1, eventsFailed: 0 }));
    await zernioReportConversion({ ...VENDA, event: "InitiateCheckout", valueCents: null });
    const corpo = eventoEnviado(f);
    expect(corpo.eventName).toBe("InitiateCheckout");
    expect(corpo).not.toHaveProperty("value");
    expect(corpo).not.toHaveProperty("currency");
  });

  it("sem conversa conhecida, manda só o telefone", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(resposta({ eventsReceived: 1, eventsFailed: 0 }));
    await zernioReportConversion({ ...VENDA, providerConversationId: null });
    const corpo = eventoEnviado(f);
    expect(corpo).not.toHaveProperty("conversationId");
    expect(corpo.phoneE164).toBe("5511988880000");
  });

  it("sem credencial não chama a rede", async () => {
    vi.mocked(resolveZernioCreds).mockResolvedValue(null);
    const f = vi.spyOn(globalThis, "fetch");
    expect(await zernioReportConversion(VENDA)).toEqual({ outcome: "rejected", detail: "zernio_not_configured" });
    expect(f).not.toHaveBeenCalled();
  });
});

// ─── A escolha do caminho no handler ─────────────────────────────────────────

const gravados: Record<string, unknown>[] = [];

type ConexaoDireta = "ausente" | "ligada" | "desligada";

const tabelasLidas: string[] = [];

function fakeAdmin(t: {
  sessao: unknown;
  conexao?: ConexaoDireta;
  conversasIlegiveis?: boolean;
  /** A chave "Enviar vendas pelo canal da conversa" (doc 76). Padrão aqui: ligada. */
  vendaPeloCanal?: boolean;
  /** Linhas a mais (regra da etapa, a etapa, o livro-razão) para o evento de etapa. */
  extras?: Record<string, unknown>;
}) {
  const conexao = t.conexao ?? "ausente";
  // O livro-razão é relido depois de gravado (o retrato da etapa): o que foi
  // escrito precisa voltar na leitura seguinte.
  const estado: Record<string, unknown> = { ...t.extras };
  return {
    from(tabela: string) {
      tabelasLidas.push(tabela);
      const linhas: Record<string, unknown> = {
        crm_leads: {
          id: LEAD,
          status: "won",
          value_cents: 150_000,
          currency: "BRL",
          closed_at: new Date(Date.now() - 60_000).toISOString(),
          contact_id: CONTATO,
        },
        contacts: {
          phone_number: "+55 11 98888-0000",
          source_metadata: { ad_platform: "meta_ads", ad_source_id: "CTWA_X" },
        },
        channel_sessions: t.sessao,
        organizations: { settings: { conversions: { report_via_channel: t.vendaPeloCanal ?? true } } },
        ad_platform_connections:
          conexao === "ausente"
            ? null
            : {
                dataset_id: "1",
                access_token_encrypted: "\\xde",
                test_event_code: null,
                enabled: conexao === "ligada",
              },
        ...estado,
      };
      const q = {
        select: () => q,
        eq: () => q,
        is: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: async () => ({ data: linhas[tabela] ?? null, error: null }),
        upsert: async (v: Record<string, unknown>) => {
          gravados.push(v);
          if (tabela === "ad_conversion_dispatches")
            estado.ad_conversion_dispatches = {
              ...(estado.ad_conversion_dispatches as Record<string, unknown> | undefined),
              ...v,
            };
          return { error: null };
        },
        // Leitura em lista (as conversas do contato).
        then: (ok: (r: unknown) => unknown) =>
          ok(
            tabela === "conversations" && t.conversasIlegiveis
              ? { data: null, error: { message: "timeout" } }
              : {
                  data:
                    tabela === "conversations"
                      ? [{ channel_session_id: "S1", provider_conversation_id: "CONV1" }]
                      : [],
                  error: null,
                },
          ),
      };
      return q;
    },
    rpc: async () => ({ data: "token", error: null }),
  };
}

const evento: EventRow = {
  id: "evt",
  organization_id: ORG,
  event_type: "lead.won",
  entity_kind: "crm_lead",
  entity_id: LEAD,
  payload: {},
  metadata: {},
  consumed_by: [],
  attempts: 0,
  created_at: new Date().toISOString(),
};

const CANAL_COM_PONTE = { provider: "zernio", zernio_account_id: "ACC" };

describe("o handler escolhe UM caminho", () => {
  beforeEach(() => {
    gravados.length = 0;
    tabelasLidas.length = 0;
  });

  it("com a chave DESLIGADA (o padrão), nada sai para o provedor e nem as conversas são lidas", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({ sessao: CANAL_COM_PONTE, vendaPeloCanal: false }) as never,
    );
    const f = vi.spyOn(globalThis, "fetch");

    const r = await conversaoDeVendaHandler.handle(evento);

    expect(r).toMatchObject({ status: "skipped", detail: "sem_conexao" });
    expect(f).not.toHaveBeenCalled();
    expect(tabelasLidas).toContain("organizations");
    expect(tabelasLidas).not.toContain("conversations");
    expect(tabelasLidas).not.toContain("channel_sessions");
    expect(gravados.at(-1)).toMatchObject({ status: "skipped", reason: "sem_conexao" });
  });

  it("organização sem a chave gravada conta como desligada", async () => {
    expect(vendaPeloCanalLigada({})).toBe(false);
    expect(vendaPeloCanalLigada(null)).toBe(false);
    expect(vendaPeloCanalLigada({ conversions: { report_via_channel: "true" } })).toBe(false);
    expect(vendaPeloCanalLigada({ conversions: { report_via_channel: true } })).toBe(true);
  });

  it("chave LIGADA, sem conexão direta e conversa num canal com a capacidade: vai pelo canal", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({ sessao: CANAL_COM_PONTE, vendaPeloCanal: true }) as never,
    );
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(resposta({ eventsReceived: 1, eventsFailed: 0 }));

    const r = await conversaoDeVendaHandler.handle(evento);

    expect(r.status).toBe("ok");
    expect(f).toHaveBeenCalledOnce();
    expect(String(f.mock.calls[0]![0])).toContain("/v2/tracking/conversions");
    expect(eventoEnviado(f)).toMatchObject({
      eventName: "Purchase",
      eventId: `${LEAD}:Purchase`,
      value: 1_500,
      currency: "BRL",
      conversationId: "CONV1",
      phoneE164: "5511988880000",
    });
    expect(gravados.at(-1)).toMatchObject({ status: "sent", platform: "meta_ads", event_name: "Purchase" });
  });

  it("com a conexão direta ligada, a venda segue por ela — UMA vez, e o canal não é chamado", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({ sessao: CANAL_COM_PONTE, conexao: "ligada" }) as never,
    );
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(resposta({ events_received: 1 }));

    const r = await conversaoDeVendaHandler.handle(evento);

    expect(r.status).toBe("ok");
    expect(f).toHaveBeenCalledOnce();
    expect(String(f.mock.calls[0]![0])).toContain("graph.facebook.com");
    expect(String(f.mock.calls[0]![0])).not.toContain("/v2/tracking/conversions");
  });

  it("com a conexão direta DESLIGADA, o canal não passa por cima: a pendência de sempre", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({ sessao: CANAL_COM_PONTE, conexao: "desligada" }) as never,
    );
    const f = vi.spyOn(globalThis, "fetch");

    const r = await conversaoDeVendaHandler.handle(evento);

    expect(r).toMatchObject({ status: "skipped", detail: "conexao_desabilitada" });
    expect(f).not.toHaveBeenCalled();
  });

  it("canal sem a capacidade, ou sem sessão ativa: a pendência `sem_conexao` de sempre", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({ sessao: { provider: "waha", waha_session_name: "default" } }) as never,
    );
    const f = vi.spyOn(globalThis, "fetch");

    expect(await conversaoDeVendaHandler.handle(evento)).toMatchObject({
      status: "skipped",
      detail: "sem_conexao",
    });

    // O canal social é do mesmo provedor intermediado, mas a ponte é de
    // WhatsApp: uma conversa de Instagram/Facebook não reporta a venda.
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({ sessao: { provider: "zernio_social", zernio_account_id: "ACC" } }) as never,
    );
    expect(await conversaoDeVendaHandler.handle(evento)).toMatchObject({
      status: "skipped",
      detail: "sem_conexao",
    });

    vi.mocked(createAdminClient).mockReturnValue(fakeAdmin({ sessao: null }) as never);
    expect(await conversaoDeVendaHandler.handle(evento)).toMatchObject({
      status: "skipped",
      detail: "sem_conexao",
    });
    expect(f).not.toHaveBeenCalled();
    expect(gravados.at(-1)).toMatchObject({ status: "skipped", reason: "sem_conexao" });
  });

  it("leitura das conversas falhou: espera e tenta de novo, sem gravar pendência", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({ sessao: CANAL_COM_PONTE, conversasIlegiveis: true }) as never,
    );
    const f = vi.spyOn(globalThis, "fetch");

    const r = await conversaoDeVendaHandler.handle(evento);

    expect(r.status).toBe("retry");
    expect(r.detail).toContain("leitura do canal falhou");
    expect(f).not.toHaveBeenCalled();
    expect(gravados).toEqual([]);
  });

  it("o canal recusou: a tela mostra a recusa, com o motivo que o canal leu", async () => {
    vi.mocked(createAdminClient).mockReturnValue(fakeAdmin({ sessao: CANAL_COM_PONTE }) as never);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      resposta({ eventsReceived: 0, eventsFailed: 1, failures: [{ message: "no dataset" }] }),
    );

    const r = await conversaoDeVendaHandler.handle(evento);

    expect(r).toMatchObject({ status: "skipped", detail: "recusado_pela_plataforma" });
    expect(gravados.at(-1)).toMatchObject({
      status: "error",
      reason: "recusado_pela_plataforma",
      detail: "no dataset",
    });
  });
});

// ─── O evento de ETAPA da Meta pelo canal ────────────────────────────────────

const ETAPA = "44444444-4444-4444-8444-444444444444";
const CHAVE_DA_ETAPA = `MetaEtapa:${ETAPA}`;
/**
 * ⚠️ RELATIVO, e não uma data fixa — e o porquê é uma bomba que já estourou.
 *
 * O transporte direto da Meta RECUSA evento com mais de 7 dias
 * (`lib/plataformas-de-anuncio/meta/conversions.ts`, teto da plataforma). Este
 * arquivo usava `"2026-10-06T16:32:50.000Z"`; em 13/10 a data cruzou o teto e o
 * caso do caminho direto virou vermelho na `main` **sem ninguém tocar em
 * nada** — verde no CI de 13/10 01:44Z (merge #2805) e vermelho no dia
 * seguinte. Data fixa como instante de evento é a mesma classe do `[contact]`:
 * envelhece sozinha.
 *
 * Uma hora atrás é recente para o teto, e todas as asserções que dependem do
 * instante calculam a partir DESTA constante — nada aqui afirma o valor
 * absoluto. O fixture de venda já usava data relativa (`closed_at`):
 * `new Date(Date.now() - 60_000)`.
 */
const ENTROU_NA_ETAPA = new Date(Date.now() - 60 * 60 * 1000).toISOString();

const regraDaEtapa = (metaEvent = "InitiateCheckout") => ({
  meta_ads_conversion_rules: {
    id: "r1",
    stage_id: ETAPA,
    event_name: CHAVE_DA_ETAPA,
    meta_event: metaEvent,
    enabled: true,
    configured_at: "2026-10-01T00:00:00Z",
  },
  crm_stages: { id: ETAPA },
});

const entrouNaEtapa: EventRow = {
  ...evento,
  event_type: "lead.stage_changed",
  payload: { to_stage_id: ETAPA },
  created_at: ENTROU_NA_ETAPA,
};

describe("o evento de ETAPA da Meta também sai pelo canal", () => {
  beforeEach(() => {
    gravados.length = 0;
    tabelasLidas.length = 0;
  });

  it("sem conexão direta e com a chave ligada: sai pelo canal com o nome padrão, o instante da etapa e sem valor", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({ sessao: CANAL_COM_PONTE, extras: regraDaEtapa() }) as never,
    );
    const f = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(resposta({ eventsReceived: 1, eventsFailed: 0 }));

    const r = await conversaoDeEtapaMetaHandler.handle(entrouNaEtapa);

    expect(r.status).toBe("ok");
    expect(f).toHaveBeenCalledOnce();
    expect(String(f.mock.calls[0]![0])).toContain("/v2/tracking/conversions");
    const corpo = eventoEnviado(f);
    expect(corpo).toMatchObject({
      eventName: "InitiateCheckout",
      eventId: `${LEAD}:${CHAVE_DA_ETAPA}`,
      eventTime: Math.floor(Date.parse(ENTROU_NA_ETAPA) / 1000),
      conversationId: "CONV1",
      phoneE164: "5511988880000",
    });
    // O transporte direto não manda valor em evento de etapa; o canal também não.
    expect(corpo).not.toHaveProperty("value");
    expect(corpo).not.toHaveProperty("currency");
    expect(gravados.at(-1)).toMatchObject({
      status: "sent",
      platform: "meta_ads",
      event_name: CHAVE_DA_ETAPA,
      meta_event_name: "InitiateCheckout",
      value_cents: null,
    });
  });

  it("com a chave DESLIGADA, a etapa fica na pendência de sempre e nada sai", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({ sessao: CANAL_COM_PONTE, vendaPeloCanal: false, extras: regraDaEtapa() }) as never,
    );
    const f = vi.spyOn(globalThis, "fetch");

    const r = await conversaoDeEtapaMetaHandler.handle(entrouNaEtapa);

    expect(r).toMatchObject({ status: "skipped", detail: "sem_conexao" });
    expect(f).not.toHaveBeenCalled();
    expect(tabelasLidas).not.toContain("conversations");
  });

  it("com a conexão direta ligada, a etapa segue por ela — e o canal não é chamado", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({ sessao: CANAL_COM_PONTE, conexao: "ligada", extras: regraDaEtapa() }) as never,
    );
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(resposta({ events_received: 1 }));

    const r = await conversaoDeEtapaMetaHandler.handle(entrouNaEtapa);

    expect(r.status).toBe("ok");
    expect(f).toHaveBeenCalledOnce();
    expect(String(f.mock.calls[0]![0])).toContain("graph.facebook.com");
    expect(String(f.mock.calls[0]![0])).not.toContain("/v2/tracking/conversions");
  });

  it("o reprocessamento de uma etapa parada em `sem_conexao` sai pelo canal com o RETRATO, não com a regra de agora", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        sessao: CANAL_COM_PONTE,
        extras: {
          ...regraDaEtapa("AddToCart"),
          ad_conversion_dispatches: {
            status: "skipped",
            platform: "meta_ads",
            value_cents: null,
            currency: "BRL",
            remote_request_id: null,
            event_occurred_at: ENTROU_NA_ETAPA,
            meta_event_name: "InitiateCheckout",
          },
        },
      }) as never,
    );
    const f = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(resposta({ eventsReceived: 1, eventsFailed: 0 }));

    const r = await conversaoDeEtapaMetaHandler.handle({
      ...evento,
      event_type: "ad_conversion.retry_requested",
      payload: { event_name: CHAVE_DA_ETAPA },
    });

    expect(r.status).toBe("ok");
    expect(eventoEnviado(f)).toMatchObject({
      eventName: "InitiateCheckout",
      eventTime: Math.floor(Date.parse(ENTROU_NA_ETAPA) / 1000),
    });
  });

  // Até 27/10/2026 `QualifiedLead` e `ViewContent` estavam na lista da tela
  // (EVENTOS_DA_META) e fora da do canal: a regra ficava em
  // `evento_fora_do_canal` e nada saía. O provedor os aceita em
  // `POST /v1/whatsapp/conversions` (changelog de 23/10/2026; OpenAPI v1.370.0) — na v2, `POST /v2/tracking/conversions`.
  it.each(["QualifiedLead", "ViewContent"] as const)(
    "⭐ %s sai pelo canal com o nome padrão, o instante da etapa e sem valor",
    async (eventoMeta) => {
      vi.mocked(createAdminClient).mockReturnValue(
        fakeAdmin({ sessao: CANAL_COM_PONTE, extras: regraDaEtapa(eventoMeta) }) as never,
      );
      const f = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(resposta({ eventsReceived: 1, eventsFailed: 0 }));

      const r = await conversaoDeEtapaMetaHandler.handle(entrouNaEtapa);

      expect(r.status).toBe("ok");
      expect(f).toHaveBeenCalledOnce();
      expect(String(f.mock.calls[0]![0])).toContain("/v2/tracking/conversions");
      const corpo = eventoEnviado(f);
      expect(corpo).toMatchObject({
        eventName: eventoMeta,
        eventId: `${LEAD}:${CHAVE_DA_ETAPA}`,
        eventTime: Math.floor(Date.parse(ENTROU_NA_ETAPA) / 1000),
      });
      expect(corpo).not.toHaveProperty("value");
      expect(gravados.at(-1)).toMatchObject({ status: "sent", meta_event_name: eventoMeta });
    },
  );

  // A guarda do #2457 continua de pé para o nome que o canal NÃO conhece — hoje,
  // só um retrato gravado por uma versão futura da tela. Sem ela a regra cairia
  // em `sem_conexao` e mandaria a pessoa preencher uma conexão direta que esta
  // instalação só-com-canal nunca vai ter.
  it("um nome que o canal não conhece (retrato gravado): pendência nomeada, sem chamar a rede", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        sessao: CANAL_COM_PONTE,
        extras: {
          ...regraDaEtapa("QualifiedLead"),
          ad_conversion_dispatches: {
            status: "skipped",
            platform: "meta_ads",
            value_cents: null,
            currency: "BRL",
            remote_request_id: null,
            event_occurred_at: ENTROU_NA_ETAPA,
            meta_event_name: "OrderCreated",
          },
        },
      }) as never,
    );
    const f = vi.spyOn(globalThis, "fetch");

    const r = await conversaoDeEtapaMetaHandler.handle({
      ...evento,
      event_type: "ad_conversion.retry_requested",
      payload: { event_name: CHAVE_DA_ETAPA },
    });

    expect(r).toMatchObject({ status: "skipped", detail: "evento_fora_do_canal" });
    expect(gravados.at(-1)).toMatchObject({
      status: "skipped",
      reason: "evento_fora_do_canal",
      detail: expect.stringContaining("OrderCreated"),
    });
    expect(f).not.toHaveBeenCalled();
  });

  // ─── AUDITORIA DO P3 (achado 4) ────────────────────────────────────────────
  //
  // Retrato `Lead` com origem de clique-para-WhatsApp na hora da tentativa, só com
  // o canal (sem conexão direta): o canal não conhece `Lead`, então NADA sai — e
  // ninguém troca o nome do retrato pelo evento principal da regra (`QualifiedLead`,
  // aqui), que foi o que a regra de AGORA mandaria. A origem do contato neste fake
  // já é o clique (`CTWA_X`).
  it("retrato `Lead` e contato do clique-para-WhatsApp, só com o canal: nada sai e o nome do retrato não é trocado", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        sessao: CANAL_COM_PONTE,
        extras: {
          ...regraDaEtapa("QualifiedLead"),
          ad_conversion_dispatches: {
            status: "skipped",
            platform: "meta_ads",
            value_cents: null,
            currency: "BRL",
            remote_request_id: null,
            event_occurred_at: ENTROU_NA_ETAPA,
            meta_event_name: "Lead",
          },
        },
      }) as never,
    );
    // O `fetch` responde aqui, de mentira, desde o começo do caso. Espião sem
    // implementação só observa: se o nome do retrato fosse trocado, o envio
    // seguiria para a rede de verdade. A asserção de zero chamadas continua.
    const f = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(resposta({ eventsReceived: 1, eventsFailed: 0 }));

    const r = await conversaoDeEtapaMetaHandler.handle({
      ...evento,
      event_type: "ad_conversion.retry_requested",
      payload: { event_name: CHAVE_DA_ETAPA },
    });

    expect(r).toMatchObject({ status: "skipped", detail: "evento_fora_do_canal" });
    expect(f).not.toHaveBeenCalled();
    expect(gravados.at(-1)).toMatchObject({
      status: "skipped",
      reason: "evento_fora_do_canal",
      meta_event_name: "Lead",
      detail: expect.stringContaining("Lead"),
    });
    // Nenhuma gravação carrega outro nome de evento.
    expect(gravados.length).toBeGreaterThan(0);
    for (const gravacao of gravados)
      expect(gravacao.meta_event_name ?? "Lead", JSON.stringify(gravacao)).toBe("Lead");
  });

  // P5, pelo canal: sem conexão direta, o campo da página vazio (`null`) e a linha
  // de antes da migration 9695 (sem a chave) produzem o MESMO envio — a chamada
  // inteira ao provedor e TODAS as gravações do livro-razão —, e esse envio é o
  // congelado abaixo (conferido contra a `main` anterior à feature, A/B).
  it("campo da página vazio ou ausente: o envio pelo canal e o livro-razão são idênticos e são o congelado (P5)", async () => {
    const relogio = new Date();
    const rodada = async (campo: "ausente" | "nulo") => {
      vi.restoreAllMocks();
      vi.mocked(resolveZernioCreds).mockResolvedValue(CREDS);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(relogio);
      gravados.length = 0;
      const extras = regraDaEtapa();
      vi.mocked(createAdminClient).mockReturnValue(
        fakeAdmin({
          sessao: CANAL_COM_PONTE,
          extras:
            campo === "nulo"
              ? {
                  ...extras,
                  meta_ads_conversion_rules: {
                    ...extras.meta_ads_conversion_rules,
                    meta_event_da_pagina: null,
                  },
                }
              : extras,
        }) as never,
      );
      const f = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(resposta({ eventsReceived: 1, eventsFailed: 0 }));
      const r = await conversaoDeEtapaMetaHandler.handle(entrouNaEtapa);
      return {
        r,
        chamadas: f.mock.calls.map(([url, init]) => ({
          url: String(url),
          corpo: JSON.parse(init?.body as string) as unknown,
        })),
        gravacoes: structuredClone(gravados),
      };
    };
    try {
      const deAntes = await rodada("ausente");
      const comCampoNulo = await rodada("nulo");

      expect(comCampoNulo).toEqual(deAntes);
      expect(deAntes.chamadas).toEqual([
        {
          url: "https://z.test/api/v2/tracking/conversions",
          corpo: {
            accountId: "ACC",
            events: [
              {
                eventName: "InitiateCheckout",
                eventId: `${LEAD}:${CHAVE_DA_ETAPA}`,
                eventTime: Math.floor(Date.parse(ENTROU_NA_ETAPA) / 1000),
                conversationId: "CONV1",
                phoneE164: "5511988880000",
              },
            ],
          },
        },
      ]);
      expect(deAntes.gravacoes).toEqual([
        {
          organization_id: ORG,
          lead_id: LEAD,
          platform: "meta_ads",
          event_name: CHAVE_DA_ETAPA,
          status: "sent",
          reason: null,
          event_id: `${LEAD}:${CHAVE_DA_ETAPA}`,
          value_cents: null,
          currency: "BRL",
          detail: "via canal",
          event_occurred_at: ENTROU_NA_ETAPA,
          meta_event_name: "InitiateCheckout",
          attempted_at: relogio.toISOString(),
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

// #2457: o texto da pendência lista o que o ENVIO aceita, pelo nome da tela.
// Escrito à mão, ele já ofereceu `Purchase` — que não é opção de etapa — e os
// nomes da Meta em inglês, que a tela não mostra.
describe("o texto de `evento_fora_do_canal` sai da mesma lista que o envio usa", () => {
  it("nomeia cada evento que o canal repassa pelo rótulo da tela, e não oferece a compra", () => {
    const texto = MOTIVO_LEGIVEL.evento_fora_do_canal;
    for (const e of EVENTOS_DE_ETAPA_NO_CANAL) expect(texto).toContain(rotuloDoEventoDaMeta(e));
    expect(texto).not.toContain("Purchase");
  });

  // Auditorias do P3: o motivo é lido em quatro situações — o canal ainda não
  // repassa o evento (o `Lead` da página); o canal passou a repassar depois; a
  // conexão direta foi configurada depois; nada mudou. Por isso o texto fala da
  // ÚLTIMA TENTATIVA (não de um "não sai" permanente), manda tentar de novo pelo
  // botão e só pede a conexão direta quando o canal não repassa o evento. O
  // registro guarda o evento com que nasceu: mudar os eventos da etapa vale para
  // os PRÓXIMOS movimentos e não troca o evento DESTE registro.
  it("fala da última tentativa, manda tentar de novo pelo botão e não promete que mudar a etapa destrava o registro", () => {
    const texto = MOTIVO_LEGIVEL.evento_fora_do_canal ?? "";
    // A parte fixa, inteira. A lista que vem depois é conferida no caso acima.
    const [antesDaLista, lista] = texto.split("pelo canal saem ");
    expect(antesDaLista).toBe(
      "Na última tentativa, este evento de etapa não saiu pelo canal da conversa. " +
        "Este registro mantém o evento com que foi criado. " +
        "Para tentar de novo, use o botão “Verificar ou tentar novamente”; " +
        "se o canal não repassar o evento (é o caso do Lead de quem veio pela página do anúncio), " +
        "configure antes a conexão direta da Meta no formulário acima. " +
        "Mudar os eventos da etapa vale só para os próximos movimentos: ",
    );
    expect(lista).toMatch(/^".+" ou ".+"\.$/);
    // Nunca mais as formulações reprovadas: o "não sai" permanente, a conexão
    // direta como única saída e a troca de evento como conserto do registro.
    expect(texto).not.toContain("não sai pelo canal");
    expect(texto).not.toContain("Para enviá-lo, configure");
    expect(texto).not.toContain("Para esta etapa, escolha");
    // Os identificadores e o mínimo exigido vêm da regra atual a cada tentativa.
    expect(texto).not.toContain("as escolhas da etapa");
  });

  // Este caso só prova que a FRASE existe no arquivo do botão. Que o botão é
  // desenhado na linha do Histórico e pede a nova tentativa do evento certo está
  // em `tests/unit/conversoes-historico-reprocessa-etapa-da-meta.test.tsx`.
  it("o botão que o texto manda apertar existe, com esse nome, no Histórico", () => {
    const botao = readFileSync(
      join(process.cwd(), "app/app/settings/conversoes/_reprocessar.tsx"),
      "utf8",
    );
    expect(botao).toContain("Verificar ou tentar novamente");
  });
});
