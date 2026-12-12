/**
 * Eventos de ETAPA para a Meta (migration 0524).
 *
 * Os modos de falha que este arquivo vigia:
 *  - negócio de anúncio da Meta entra na etapa com regra e NADA sai;
 *  - o evento sai com o nome errado (o do livro-razão, `MetaEtapa:<uuid>`, em
 *    vez do padrão da Meta) ou com um valor que não existiu;
 *  - lead do Google, ou orgânico, indo para a conta de anúncios da Meta;
 *  - a mesma etapa enviada duas vezes, ou o histórico despejado ao ligar a regra;
 *  - o reenvio usando a regra de agora em vez do evento que foi registrado;
 *  - o consumidor da venda ou o do Google tratando um evento de etapa da Meta.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { conversaoDeVendaHandler, processarConversao } from "@/lib/conversoes/envio.handler";
import { conversaoDeEtapaMetaHandler } from "@/lib/conversoes/etapa-meta.handler";
import { conversaoDeQualificacaoHandler } from "@/lib/conversoes/qualificacao.handler";
import {
  EVENTOS_DA_PAGINA,
  VALORES_DE_EVENTO_DA_PAGINA,
  ehEventoDaPagina,
  eventoMetaParaOrigem,
  eventoRecomendadoParaMeta,
  lerRegraMetaDaEtapa,
  listarRegrasMeta,
  rotuloDoEventoDaMeta,
} from "@/lib/conversoes/regras-meta";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { transporteMeta } from "@/lib/plataformas-de-anuncio/meta/conversions";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const ORG = "11111111-1111-1111-1111-111111111111";
const LEAD = "22222222-2222-2222-2222-222222222222";
const CONTATO = "33333333-3333-3333-3333-333333333333";
const ORCAMENTO = "44444444-4444-4444-8444-444444444444";
const CHAVE = `MetaEtapa:${ORCAMENTO}`;
/** O `fbclid` de um clique de página (o mesmo formato que a Meta gera). */
const FBCLID = "IwZXh0bgNhZW0BMABwZG9mA2FkaWQ_aem_sCQGDxQ4J562Tyyhpw7vtg";

let tabelas: Record<string, unknown>;
const upserts: Record<string, unknown>[] = [];

/**
 * O que o banco devolve de verdade: só as colunas pedidas no `.select(...)`.
 *
 * O banco de mentira devolvia a linha inteira, qualquer que fosse a lista
 * pedida. Com isso, tirar `meta_event_da_pagina` de `COLUNAS`
 * (`lib/conversoes/regras-meta.ts`) deixava este arquivo verde: a regra chegava
 * com um campo que o código nem tinha pedido, e só o teste de tela inteira via o
 * recurso desligar (QA do ajuste 3 da #5190). A linha da regra agora passa por
 * este filtro, e os casos de "quem veio pela página" reprovam por COMPORTAMENTO
 * quando a coluna sai da lista.
 *
 * Coluna pedida que a linha de mentira não tem continua ausente — o filtro não
 * inventa `null`. O caso "nulo ≡ ausente" do P5 depende dessa diferença.
 */
function soAsColunasPedidas<T>(linha: T, pedidas: string | undefined): T {
  if (pedidas === undefined || linha === null || typeof linha !== "object") return linha;
  const nomes = new Set(pedidas.split(",").map((coluna) => coluna.trim()));
  if (nomes.has("*")) return linha;
  return Object.fromEntries(Object.entries(linha).filter(([coluna]) => nomes.has(coluna))) as T;
}

/** Banco de mentira com o livro-razão de verdade: o que foi gravado é relido. */
function fakeAdmin() {
  return {
    from(tabela: string) {
      let colunasPedidas: string | undefined;
      const construtor = {
        select: (colunas?: string) => {
          colunasPedidas = colunas;
          return construtor;
        },
        eq: () => construtor,
        neq: () => construtor,
        in: () => construtor,
        // `lerIdentidadeDoClique` (IP e navegador do clique de página) encadeia
        // `.not().gte().or()`. Sem estes três o fake lançava, a leitura caía no
        // `catch` e o P5 nunca via a identidade de página — nem a ausência dela
        // nos contatos que não podem levá-la.
        not: () => construtor,
        gte: () => construtor,
        or: () => construtor,
        order: () => construtor,
        limit: () => construtor,
        maybeSingle: async () => ({
          // Só a regra da etapa é filtrada pela lista pedida: é a leitura que este
          // arquivo vigia. As outras tabelas seguem devolvendo a linha inteira.
          data:
            tabela === "meta_ads_conversion_rules"
              ? soAsColunasPedidas(tabelas[tabela] ?? null, colunasPedidas)
              : (tabelas[tabela] ?? null),
          error: null,
        }),
        upsert: async (valores: Record<string, unknown>) => {
          if (tabela === "ad_conversion_dispatches") {
            upserts.push(valores);
            const antes = tabelas.ad_conversion_dispatches as Record<string, unknown> | null;
            tabelas.ad_conversion_dispatches = { ...(antes ?? {}), ...valores };
          }
          return { error: null };
        },
      };
      return construtor;
    },
    rpc: async () => ({ data: "token-decifrado", error: null }),
  };
}

const daPaginaComUtmMeta = {
  phone_number: "5511988887777",
  source_metadata: { ad_platform: "site", ad_source_id: null, utm_source: "instagram" },
};
const doCliqueParaWhatsApp = {
  phone_number: "5511988887777",
  source_metadata: { ad_platform: "meta_ads", ad_source_id: "ctwa-abc" },
};
const doGoogle = {
  phone_number: "5511988887777",
  source_metadata: {
    ad_platform: "google_ads",
    ad_source_id: "gclid-1",
    ad_raw: { click_identifiers: { gclid: "gclid-1" } },
  },
};

const regra = (extra: Record<string, unknown> = {}) => ({
  id: "r1",
  stage_id: ORCAMENTO,
  event_name: CHAVE,
  meta_event: "InitiateCheckout",
  enabled: true,
  configured_at: "2026-01-01T00:00:00Z",
  ...extra,
});

function base(contato: unknown) {
  tabelas = {
    meta_ads_conversion_rules: regra(),
    ad_conversion_dispatches: null,
    crm_stages: { id: ORCAMENTO },
    crm_leads: {
      id: LEAD,
      status: "open",
      value_cents: 900_00,
      currency: "BRL",
      closed_at: null,
      contact_id: CONTATO,
    },
    contacts: contato,
    ad_platform_connections: {
      dataset_id: "123456789012345",
      access_token_encrypted: "\\xdeadbeef",
      test_event_code: null,
      enabled: true,
    },
  };
  vi.mocked(createAdminClient).mockReturnValue(fakeAdmin() as never);
}

function mudouDeEtapa(extra: Partial<EventRow> = {}): EventRow {
  return {
    id: "evt",
    organization_id: ORG,
    event_type: "lead.stage_changed",
    entity_kind: "crm_lead",
    entity_id: LEAD,
    payload: { to_stage_id: ORCAMENTO },
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: new Date().toISOString(),
    ...extra,
  };
}

const reenvio = (): EventRow =>
  mudouDeEtapa({ event_type: "ad_conversion.retry_requested", payload: { event_name: CHAVE } });

interface EventoEnviado {
  event_name: string;
  event_id: string;
  action_source: string;
  user_data: { ctwa_clid?: string; ph?: string[]; em?: string[]; fn?: string[] };
  custom_data?: unknown;
}

function enviados(spy: ReturnType<typeof vi.spyOn>): EventoEnviado[] {
  return (spy.mock.calls as unknown[][]).map(
    (c) => (JSON.parse(String((c[1] as RequestInit).body)) as { data: EventoEnviado[] }).data[0]!,
  );
}

/** A requisição INTEIRA que foi para a Meta (URL, método e corpo completo), na ordem. */
function requisicoes(spy: ReturnType<typeof vi.spyOn>) {
  return (spy.mock.calls as unknown[][]).map((c) => ({
    url: String(c[0]),
    method: (c[1] as RequestInit).method,
    body: JSON.parse(String((c[1] as RequestInit).body)) as unknown,
  }));
}

const aceito = () =>
  vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

beforeEach(() => {
  upserts.length = 0;
  vi.restoreAllMocks();
});

describe("negócio de anúncio da Meta entra numa etapa com regra", () => {
  it("vindo da página: o evento padrão sai pelo telefone, sem valor, e fica registrado", async () => {
    base(daPaginaComUtmMeta);
    const spy = aceito();

    const r = await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

    expect(r).toMatchObject({ consumer_key: "conversoes.etapa_meta", status: "ok" });
    const [evento] = enviados(spy);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(evento?.event_name).toBe("InitiateCheckout");
    expect(evento?.event_id).toBe(`${LEAD}:${CHAVE}`);
    expect(evento?.action_source).toBe("system_generated");
    expect(evento?.user_data.ph).toHaveLength(1);
    // O negócio tem valor (900), mas etapa não é venda: nada de receita.
    expect(evento?.custom_data).toBeUndefined();
    expect(tabelas.ad_conversion_dispatches).toMatchObject({
      event_name: CHAVE,
      platform: "meta_ads",
      status: "sent",
      meta_event_name: "InitiateCheckout",
      value_cents: null,
    });
  });

  it("vindo do clique-para-WhatsApp: sai como conversa, com o clique", async () => {
    base(doCliqueParaWhatsApp);
    tabelas.meta_ads_conversion_rules = regra({ meta_event: "LeadSubmitted" });
    const spy = aceito();

    await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

    const [evento] = enviados(spy);
    expect(evento?.event_name).toBe("LeadSubmitted");
    expect(evento?.action_source).toBe("business_messaging");
    expect(evento?.user_data.ctwa_clid).toBe("ctwa-abc");
  });

  it("sair e voltar à etapa não envia de novo", async () => {
    base(daPaginaComUtmMeta);
    const spy = aceito();

    await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());
    const r = await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

    expect(r.detail).toBe("ja_enviada");
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("os identificadores que a etapa escolheu (#5391)", () => {
  const comEmail = {
    phone_number: "5511988887777",
    name: "Maria Silva",
    email: "maria@exemplo.com",
    source_metadata: { ad_platform: "site", ad_source_id: null, utm_source: "instagram" },
  };

  it("a lista gravada na regra é a que sai no user_data", async () => {
    base(comEmail);
    tabelas.meta_ads_conversion_rules = regra({ identificadores: ["ph", "em", "fn"] });
    const spy = aceito();

    await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

    const [evento] = enviados(spy);
    expect(evento?.user_data.ph).toHaveLength(1);
    expect(evento?.user_data.em).toHaveLength(1);
    expect(evento?.user_data.fn).toHaveLength(1);
    // `ln` não foi escolhido, ainda que o contato tenha "Silva" no nome.
    expect(evento?.user_data).not.toHaveProperty("ln");
  });

  it("contato anonimizado não leva o dado novo escolhido", async () => {
    base({ ...comEmail, is_anonymized: true });
    tabelas.meta_ads_conversion_rules = regra({ identificadores: ["ph", "em"] });
    const spy = aceito();

    await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

    const [evento] = enviados(spy);
    expect(evento?.user_data.ph).toHaveLength(1);
    expect(evento?.user_data).not.toHaveProperty("em");
  });

  // A nova tentativa (o handler devolveu `retry` e a mesma mudança de etapa
  // roda de novo) e o reenvio manual encontram o registro com retrato. A
  // escolha vem da regra de agora nos dois — sem ela, saíam com o padrão.
  const retrato = {
    event_name: CHAVE,
    status: "failed",
    event_occurred_at: new Date().toISOString(),
    meta_event_name: "InitiateCheckout",
  };

  it("a nova tentativa, com retrato gravado, leva a escolha da regra", async () => {
    base(comEmail);
    tabelas.meta_ads_conversion_rules = regra({ identificadores: ["ph", "em"] });
    tabelas.ad_conversion_dispatches = { ...retrato };
    const spy = aceito();

    await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

    const [evento] = enviados(spy);
    expect(evento?.user_data.em).toHaveLength(1);
  });

  it("o reenvio manual leva a escolha da regra", async () => {
    base(comEmail);
    tabelas.meta_ads_conversion_rules = regra({ identificadores: ["ph", "em"] });
    tabelas.ad_conversion_dispatches = { ...retrato };
    const spy = aceito();

    await conversaoDeEtapaMetaHandler.handle(reenvio());

    const [evento] = enviados(spy);
    expect(evento?.user_data.em).toHaveLength(1);
  });
});

describe("o que não pode sair", () => {
  it("lead do Google não vai para a Meta, e não deixa linha", async () => {
    base(doGoogle);
    const spy = vi.spyOn(globalThis, "fetch");

    const r = await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

    expect(r.detail).toBe("etapa_sem_origem_meta");
    expect(spy).not.toHaveBeenCalled();
    expect(upserts).toHaveLength(0);
  });

  it("movimento anterior a ligar a regra não é despejado", async () => {
    base(daPaginaComUtmMeta);
    tabelas.meta_ads_conversion_rules = regra({ configured_at: new Date().toISOString() });
    const spy = vi.spyOn(globalThis, "fetch");

    const r = await conversaoDeEtapaMetaHandler.handle(
      mudouDeEtapa({ created_at: "2026-01-02T00:00:00Z" }),
    );

    expect(r.detail).toBe("anterior_a_configuracao");
    expect(spy).not.toHaveBeenCalled();
  });

  it("regra desligada, ou etapa sem regra, fica quieta", async () => {
    base(daPaginaComUtmMeta);
    tabelas.meta_ads_conversion_rules = regra({ enabled: false });
    expect((await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa())).detail).toBe(
      "etapa_sem_regra_meta",
    );
    tabelas.meta_ads_conversion_rules = null;
    expect((await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa())).detail).toBe(
      "etapa_sem_regra_meta",
    );
  });

  it("etapa fechada (ganho/perda) não manda evento de etapa", async () => {
    base(daPaginaComUtmMeta);
    tabelas.crm_stages = null;
    const spy = vi.spyOn(globalThis, "fetch");

    const r = await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

    expect(r.detail).toBe("etapa_invalida");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("o reenvio usa o retrato, não a regra de agora", () => {
  it("regra trocada depois do registro: sai o evento registrado", async () => {
    base(daPaginaComUtmMeta);
    tabelas.meta_ads_conversion_rules = regra({ meta_event: "QualifiedLead" });
    tabelas.ad_conversion_dispatches = {
      status: "error",
      platform: "meta_ads",
      event_name: CHAVE,
      event_occurred_at: new Date().toISOString(),
      meta_event_name: "LeadSubmitted",
    };
    const spy = aceito();

    const r = await conversaoDeEtapaMetaHandler.handle(reenvio());

    expect(r.status).toBe("ok");
    expect(enviados(spy)[0]?.event_name).toBe("LeadSubmitted");
  });

  it("os outros consumidores não tratam o evento de etapa da Meta", async () => {
    base(daPaginaComUtmMeta);
    const spy = vi.spyOn(globalThis, "fetch");

    expect((await conversaoDeVendaHandler.handle(reenvio())).detail).toBe("outro_evento");
    expect((await conversaoDeQualificacaoHandler.handle(reenvio())).detail).toBe("outro_evento");
    // E a mudança de etapa de negócio aberto não é venda.
    expect((await conversaoDeVendaHandler.handle(mudouDeEtapa())).detail).toBe("nao_e_ganho");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("o transporte", () => {
  const conversao = {
    organizationId: ORG,
    leadId: LEAD,
    eventoId: `${LEAD}:${CHAVE}`,
    ocorridoEm: new Date(),
    cliqueDeOrigem: "",
    telefone: "5511988887777",
    moeda: "BRL",
  };
  const credencial = { datasetId: "1", accessToken: "t", testEventCode: null };

  it("evento de etapa sem o nome da Meta é recusado sem ir à rede", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    const r = await transporteMeta.enviar(credencial, {
      ...conversao,
      evento: CHAVE,
      valorCentavos: null,
    });
    expect(r.tipo).toBe("permanente");
    expect(spy).not.toHaveBeenCalled();
  });

  it("a compra continua exigindo valor", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    const r = await transporteMeta.enviar(credencial, {
      ...conversao,
      evento: "Purchase",
      eventoId: `${LEAD}:Purchase`,
      valorCentavos: null,
      eventoNaPlataforma: "InitiateCheckout",
    });
    expect(r.tipo).toBe("permanente");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("o recomendado da tela", () => {
  // Com conexão direta, o comportamento é o de sempre — o caso sem conexão
  // (#2890) vive em conversoes-recomendado-respeita-o-canal.test.tsx.
  it.each([
    ["ORÇAMENTO ENVIADO", "InitiateCheckout"],
    ["Proposta", "InitiateCheckout"],
    ["VISITA AGENDADA", "LeadSubmitted"],
    ["Lead qualificado", "QualifiedLead"],
    ["COMPROU", null],
    ["Novo contato", null],
  ])("%s → %s", (nome, esperado) => {
    expect(eventoRecomendadoParaMeta(nome, true)).toBe(esperado);
  });
});

describe("evento da etapa para quem veio pela página (#5190)", () => {
  it("vocabulário, predicado, rótulo e função pura seguem o contrato (P2)", () => {
    expect(EVENTOS_DA_PAGINA).toEqual([{ valor: "Lead", rotulo: "Lead (cadastro)" }]);
    expect(VALORES_DE_EVENTO_DA_PAGINA).toEqual(["Lead"]);
    expect(ehEventoDaPagina("Lead")).toBe(true);
    expect(ehEventoDaPagina("Purchase")).toBe(false);
    expect(ehEventoDaPagina("LeadSubmitted")).toBe(false);
    expect(ehEventoDaPagina(null)).toBe(false);
    expect(rotuloDoEventoDaMeta("Lead")).toBe("Lead (cadastro)");

    expect(
      eventoMetaParaOrigem({ metaEvent: "QualifiedLead", metaEventDaPagina: "Lead" }, true),
    ).toBe("Lead");
    expect(
      eventoMetaParaOrigem({ metaEvent: "QualifiedLead", metaEventDaPagina: "Lead" }, false),
    ).toBe("QualifiedLead");
    expect(
      eventoMetaParaOrigem({ metaEvent: "QualifiedLead", metaEventDaPagina: null }, true),
    ).toBe("QualifiedLead");
    expect(
      eventoMetaParaOrigem({ metaEvent: "QualifiedLead", metaEventDaPagina: null }, false),
    ).toBe("QualifiedLead");
  });

  it("leitura com meta_event_da_pagina desconhecido cai para null sem descartar a regra (P2)", async () => {
    // Este banco de mentira também só devolve as colunas pedidas (ver
    // `soAsColunasPedidas`): é ele que serve a leitura em LISTA, a da tela.
    const adminLista = {
      from: () => {
        let colunasPedidas: string | undefined;
        const q = {
          select: (colunas?: string) => {
            colunasPedidas = colunas;
            return q;
          },
          eq: () => q,
          maybeSingle: async () => ({
            data: soAsColunasPedidas(
              regra({ meta_event: "QualifiedLead", meta_event_da_pagina: "EventoFuturo" }),
              colunasPedidas,
            ),
            error: null,
          }),
          then: (resolve: (v: unknown) => unknown) =>
            Promise.resolve({
              data: [
                regra({ meta_event: "QualifiedLead", meta_event_da_pagina: "EventoFuturo" }),
                regra({ id: "r2", meta_event: "InitiateCheckout", meta_event_da_pagina: "Lead" }),
              ].map((linha) => soAsColunasPedidas(linha, colunasPedidas)),
              error: null,
            }).then(resolve),
        };
        return q;
      },
    };

    const unica = await lerRegraMetaDaEtapa(adminLista as never, ORG, ORCAMENTO);
    expect(unica).not.toBeNull();
    expect(unica?.metaEvent).toBe("QualifiedLead");
    expect(unica?.metaEventDaPagina).toBeNull();

    const lista = await listarRegrasMeta(adminLista as never, ORG);
    expect(lista).toHaveLength(2);
    expect(lista[0]?.metaEventDaPagina).toBeNull();
    expect(lista[1]?.metaEventDaPagina).toBe("Lead");
  });

  // GUARDA DA LEITURA (QA do ajuste 3): a escolha da página só existe para o
  // envio se a leitura da regra PEDIR a coluna ao banco. Tirar
  // `meta_event_da_pagina` de `COLUNAS` (`lib/conversoes/regras-meta.ts`) faz a
  // escolha chegar vazia e o recurso desligar sem erro nenhum. O caso tem duas
  // metades porque a segunda só vale com a primeira: se o banco de mentira voltar
  // a devolver a linha inteira, a guarda deixa de enxergar e todo o resto fica
  // verde outra vez.
  it("a leitura da regra pede `meta_event_da_pagina` ao banco, e o banco de mentira só devolve o que foi pedido", async () => {
    base(daPaginaComUtmMeta);
    tabelas.meta_ads_conversion_rules = regra({
      meta_event: "QualifiedLead",
      meta_event_da_pagina: "Lead",
    });
    const admin = createAdminClient();

    // 1. O banco de mentira filtra: o que não foi pedido não volta.
    const { data: parcial } = await admin
      .from("meta_ads_conversion_rules")
      .select("id, meta_event")
      .maybeSingle();
    expect(parcial).toEqual({ id: "r1", meta_event: "QualifiedLead" });

    // 2. A leitura de verdade pede a coluna, e por isso enxerga a escolha.
    const lida = await lerRegraMetaDaEtapa(admin, ORG, ORCAMENTO);
    expect(lida?.metaEvent).toBe("QualifiedLead");
    expect(
      lida?.metaEventDaPagina,
      "a leitura da regra não trouxe a escolha da página: `meta_event_da_pagina` saiu da lista de colunas?",
    ).toBe("Lead");
  });

  it("página com Lead configurado: sai Lead em system_generated e grava Lead no retrato (P3)", async () => {
    base(daPaginaComUtmMeta);
    tabelas.meta_ads_conversion_rules = regra({
      meta_event: "QualifiedLead",
      meta_event_da_pagina: "Lead",
    });
    const spy = aceito();

    const r = await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

    expect(r).toMatchObject({ consumer_key: "conversoes.etapa_meta", status: "ok" });
    const [evento] = enviados(spy);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(evento?.event_name).toBe("Lead");
    expect(evento?.action_source).toBe("system_generated");
    expect(evento?.user_data.ctwa_clid).toBeUndefined();
    expect(evento?.custom_data).toBeUndefined();
    expect(tabelas.ad_conversion_dispatches).toMatchObject({
      event_name: CHAVE,
      platform: "meta_ads",
      status: "sent",
      meta_event_name: "Lead",
      value_cents: null,
    });
  });

  it("página com Lead sem conexão direta vira pendência evento_fora_do_canal com retrato Lead (P3)", async () => {
    base(daPaginaComUtmMeta);
    tabelas.meta_ads_conversion_rules = regra({
      meta_event: "QualifiedLead",
      meta_event_da_pagina: "Lead",
    });
    tabelas.ad_platform_connections = null;
    // O `fetch` responde AQUI, de mentira, desde o começo do caso. Espião sem
    // implementação só observa: se o código parasse de segurar o envio, a
    // chamada seguiria para a rede de verdade (aconteceu numa sabotagem da
    // auditoria do P3). A asserção de zero chamadas continua sendo a prova.
    const spy = aceito();

    const r = await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

    expect(r).toMatchObject({ status: "skipped", detail: "evento_fora_do_canal" });
    expect(spy).not.toHaveBeenCalled();
    expect(tabelas.ad_conversion_dispatches).toMatchObject({
      status: "skipped",
      reason: "evento_fora_do_canal",
      meta_event_name: "Lead",
      detail: "Evento escolhido: Lead (cadastro) (Lead).",
    });
  });

  it("clique-para-WhatsApp na mesma etapa com Lead: sai meta_event em business_messaging, nunca Lead (P4)", async () => {
    base(doCliqueParaWhatsApp);
    tabelas.meta_ads_conversion_rules = regra({
      meta_event: "QualifiedLead",
      meta_event_da_pagina: "Lead",
    });
    const spy = aceito();

    const r = await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

    expect(r.status).toBe("ok");
    const [evento] = enviados(spy);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(evento?.event_name).toBe("QualifiedLead");
    expect(evento?.action_source).toBe("business_messaging");
    expect(evento?.user_data.ctwa_clid).toBe("ctwa-abc");
    expect(tabelas.ad_conversion_dispatches).toMatchObject({
      status: "sent",
      meta_event_name: "QualifiedLead",
    });
  });

  // ─── P5, REFORÇADO NA AUDITORIA (achado 4) ────────────────────────────────
  //
  // A versão anterior comparava só nome, `action_source` e `status`: um campo
  // vazio que mudasse `user_data`, `event_time` ou qualquer coluna do livro-razão
  // passava. Aqui a rodada é inteira, com o relógio parado (`event_time` e
  // `attempted_at` saem de `Date`), e o que se compara é a REQUISIÇÃO INTEIRA
  // (URL, método, corpo) e TODAS as gravações do livro-razão.
  //
  // Dois tipos de prova, e os dois são necessários:
  //   1. `campo nulo` ≡ `campo ausente` (a linha como era ANTES da migration
  //      9686, sem a chave) — um campo vazio não pode ser um terceiro estado;
  //   2. esse envio é o CONGELADO abaixo — igualdade entre dois caminhos que
  //      mudaram juntos não prova nada. Os congelados foram conferidos contra a
  //      `main` anterior à feature (A/B), e é isso que os ancora ao "de antes".
  //
  // A `meta_ads_click_refs` presente é a armadilha: só quem veio pela página e
  // NÃO é restrito pode levar IP e navegador. Clique-para-WhatsApp e contato
  // restrito têm a identidade de página disponível no banco e não podem usá-la.
  describe("campo vazio mantém o envio de antes, inteiro (P5)", () => {
    const RELOGIO = new Date("2026-12-11T15:00:00.000Z");
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    async function rodada(
      contato: unknown,
      campo: "ausente" | "nulo",
      opcoes: { semConexao?: boolean } = {},
    ) {
      vi.restoreAllMocks();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(RELOGIO);
      // O congelado compara a URL inteira, e o host dela sai de
      // `META_ADS_GRAPH_BASE_URL`. O caso não pode herdar a variável de quem roda
      // a suíte (uma bancada com receptor local a deixa preenchida): vazia aqui,
      // vale o host padrão do produto, que é o que a `main` mandava. A rede
      // continua simulada pelo `aceito()` logo abaixo.
      vi.stubEnv("META_ADS_GRAPH_BASE_URL", "");
      upserts.length = 0;
      base(contato);
      tabelas.meta_ads_click_refs = {
        client_ip_address: "203.0.113.7",
        client_user_agent: "Mozilla/5.0 (Teste)",
      };
      tabelas.meta_ads_conversion_rules = regra({
        meta_event: "InitiateCheckout",
        // Todo o vocabulário (#5391): o padrão manda só `ph`, `fbc` e `fbp`, e um
        // golden que só mostra isso não veria e-mail, nome, endereço, IP nem
        // navegador mudarem de lugar.
        identificadores: TODOS_OS_IDENTIFICADORES,
        ...(campo === "nulo" ? { meta_event_da_pagina: null } : {}),
      });
      if (opcoes.semConexao) tabelas.ad_platform_connections = null;
      const spy = aceito();
      const resultado = await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());
      return { resultado, requisicoes: requisicoes(spy), gravacoes: structuredClone(upserts) };
    }

    const TODOS_OS_IDENTIFICADORES = [
      "ph",
      "em",
      "fn",
      "ln",
      "db",
      "ct",
      "st",
      "zp",
      "country",
      "external_id",
      "client_ip_address",
      "client_user_agent",
      "fbc",
      "fbp",
    ];
    // Dados pessoais de mentira, só para o golden ter o que levar em hash.
    const pessoa = {
      email: "cliente@exemplo.com.br",
      name: "Maria Souza",
      birthdate: "1990-05-17",
      zip_code: "01310-100",
      city: "São Paulo",
      state: "SP",
    };
    const daPaginaCompleta = { ...daPaginaComUtmMeta, ...pessoa };
    const doCliqueCompleto = { ...doCliqueParaWhatsApp, ...pessoa };
    const doFormulario = {
      phone_number: "5511988887777",
      ...pessoa,
      source_metadata: {
        ad_platform: "meta_ads",
        ad_source_id: "120330000000000001",
        ad_click_source: "site",
        fbc: `fb.1.1700000000123.${FBCLID}`,
        fbp: "fb.1.1700000000123.1098115397",
      },
    };
    const daPaginaDeContatoRestrito = {
      phone_number: "5511988887777",
      ...pessoa,
      consent: { marketing: { declined_at: "2026-11-20T10:00:00.000Z" } },
      source_metadata: {
        ad_platform: "site",
        ad_source_id: null,
        utm_source: "instagram",
        fbclid: FBCLID,
        origem_capturada_em: "2026-11-20T12:07:30.000Z",
        fbc: "fb.1.1700000000123.FBC_GRAVADO_QUE_NAO_PODE_SAIR",
        fbp: "fb.1.1700000000123.1098115397",
      },
    };

    // ─── Os valores CONGELADOS ───────────────────────────────────────────────
    // Os hashes são o SHA-256 dos dados fictícios acima. O que se vigia não é o
    // valor, e sim que ele não mude de forma nem de lugar. Conferidos contra a
    // `main` anterior à feature (A/B), com a mesma rodada e o mesmo relógio.
    const PESSOA_EM_HASH = {
      ph: ["fde042094c292fe26c1752aa7760e8090d8dbc01a0f464054c0da6b72d18e8ad"],
      em: ["2c087b60950a6ddd6652eab86036be8c692bf3470157ba559e6fe1d0447a38b8"],
      fn: ["94aec9fbed989ece189a7e172c9cf41669050495152bc4c1dbf2a38d7fd85627"],
      ln: ["8c26ceccea7016553a9644db9550ae571edaafebdfce4d5332934d942f4837ab"],
      db: ["7eaa6e2f3dca12acc11ad21625299f660e38a7510de1e12cf2013dd5274d2926"],
      ct: ["3eda1428ae1aece064071f8d40f08fe2bc59ffa66c171a163caf15122ec4d7f0"],
      st: ["be18b85f77fc024db379acf19e8a1ce62307ab7bb1bca395389ecfc2dafaf741"],
      zp: ["9a4a139dfbfcd2fc89a3cb4302dad65a35abd8d29a56c09a962b69c5cf3bca40"],
      external_id: ["16fea16d024d1e8be41db5981759f00db228e275cb6164d9ea81bc5ad853d0f7"],
    };
    const IDENTIDADE_DA_PAGINA = {
      client_ip_address: "203.0.113.7",
      client_user_agent: "Mozilla/5.0 (Teste)",
    };
    const requisicaoCongelada = (
      doEvento: Record<string, unknown>,
      userData: Record<string, unknown>,
    ) => ({
      url: "https://graph.facebook.com/v22.0/123456789012345/events",
      method: "POST",
      body: {
        data: [
          {
            event_name: "InitiateCheckout",
            event_time: 1797001200, // 2026-12-11T15:00:00Z, o relógio parado
            event_id: `${LEAD}:${CHAVE}`,
            ...doEvento,
            user_data: userData,
          },
        ],
      },
    });
    const gravacaoCongelada = (status: string, reason: string | null) => ({
      organization_id: ORG,
      lead_id: LEAD,
      platform: "meta_ads",
      event_name: CHAVE,
      status,
      reason,
      event_id: `${LEAD}:${CHAVE}`,
      value_cents: null,
      currency: "BRL",
      detail: null,
      event_occurred_at: "2026-12-11T15:00:00.000Z",
      meta_event_name: "InitiateCheckout",
      attempted_at: "2026-12-11T15:00:00.000Z",
    });
    /** O envio feliz grava duas vezes: a reserva (`nova_tentativa_agendada`) e o `sent`. */
    const GRAVACOES_DO_ENVIO = [
      gravacaoCongelada("skipped", "nova_tentativa_agendada"),
      gravacaoCongelada("sent", null),
    ];
    const GRAVACOES_SEM_CONEXAO = [gravacaoCongelada("skipped", "sem_conexao")];

    const CASOS: Array<[string, unknown, { semConexao?: boolean }, unknown]> = [
      [
        "a página, por UTM da Meta",
        daPaginaCompleta,
        {},
        {
          requisicoes: [
            requisicaoCongelada(
              { action_source: "system_generated" },
              { ...PESSOA_EM_HASH, ...IDENTIDADE_DA_PAGINA },
            ),
          ],
          gravacoes: GRAVACOES_DO_ENVIO,
        },
      ],
      [
        "o formulário do site (#2317)",
        doFormulario,
        {},
        {
          requisicoes: [
            requisicaoCongelada(
              { action_source: "system_generated" },
              {
                ...PESSOA_EM_HASH,
                ...IDENTIDADE_DA_PAGINA,
                fbc: `fb.1.1700000000123.${FBCLID}`,
                fbp: "fb.1.1700000000123.1098115397",
              },
            ),
          ],
          gravacoes: GRAVACOES_DO_ENVIO,
        },
      ],
      [
        // Restrito: só o telefone em hash e o `fbc` REMONTADO (hora da mensagem,
        // 2026-11-20T12:07:30Z em ms). Nunca o `fbc` gravado, nunca `fbp`, nem a
        // identidade de página — que está no banco, de armadilha.
        "a página, com contato restrito",
        daPaginaDeContatoRestrito,
        {},
        {
          requisicoes: [
            requisicaoCongelada(
              { action_source: "system_generated" },
              { ph: PESSOA_EM_HASH.ph, fbc: `fb.1.1795176450000.${FBCLID}` },
            ),
          ],
          gravacoes: GRAVACOES_DO_ENVIO,
        },
      ],
      [
        // Clique-para-WhatsApp: o clique é a identidade, e a identidade de PÁGINA
        // (que está no banco, de armadilha) não vai junto.
        "o clique-para-WhatsApp",
        doCliqueCompleto,
        {},
        {
          requisicoes: [
            requisicaoCongelada(
              { action_source: "business_messaging", messaging_channel: "whatsapp" },
              { ctwa_clid: "ctwa-abc", ...PESSOA_EM_HASH },
            ),
          ],
          gravacoes: GRAVACOES_DO_ENVIO,
        },
      ],
      [
        "a página, sem conexão (sem credencial)",
        daPaginaCompleta,
        { semConexao: true },
        { requisicoes: [], gravacoes: GRAVACOES_SEM_CONEXAO },
      ],
      [
        "o clique-para-WhatsApp, sem conexão",
        doCliqueCompleto,
        { semConexao: true },
        { requisicoes: [], gravacoes: GRAVACOES_SEM_CONEXAO },
      ],
    ];

    it.each(CASOS)(
      "%s: nulo ≡ ausente, e é o envio congelado",
      async (_nome, contato, opcoes, esperado) => {
        const deAntes = await rodada(contato, "ausente", opcoes);
        const comCampoNulo = await rodada(contato, "nulo", opcoes);

        // 1. um campo vazio não é um terceiro estado: a linha de antes da migration
        //    (sem a chave) e `null` produzem a MESMA rodada, inteira.
        expect(comCampoNulo).toEqual(deAntes);
        // 2. e essa rodada é a congelada — o que a `main` mandava antes da feature.
        expect({ requisicoes: deAntes.requisicoes, gravacoes: deAntes.gravacoes }).toEqual(
          esperado,
        );
      },
    );
  });

  it("reenvio usa o retrato gravado mesmo se a regra mudou depois (P6)", async () => {
    // Caso 1: retrato era Lead e a regra depois limpou meta_event_da_pagina.
    base(daPaginaComUtmMeta);
    tabelas.meta_ads_conversion_rules = regra({
      meta_event: "QualifiedLead",
      meta_event_da_pagina: null,
    });
    tabelas.ad_conversion_dispatches = {
      status: "error",
      platform: "meta_ads",
      event_name: CHAVE,
      event_occurred_at: new Date().toISOString(),
      meta_event_name: "Lead",
    };
    const spy1 = aceito();
    const r1 = await conversaoDeEtapaMetaHandler.handle(reenvio());
    expect(r1.status).toBe("ok");
    expect(enviados(spy1)[0]?.event_name).toBe("Lead");
    expect(enviados(spy1)[0]?.action_source).toBe("system_generated");

    // Caso 2: retrato era InitiateCheckout e a regra depois ganhou meta_event_da_pagina = Lead.
    vi.restoreAllMocks();
    base(daPaginaComUtmMeta);
    tabelas.meta_ads_conversion_rules = regra({
      meta_event: "QualifiedLead",
      meta_event_da_pagina: "Lead",
    });
    tabelas.ad_conversion_dispatches = {
      status: "error",
      platform: "meta_ads",
      event_name: CHAVE,
      event_occurred_at: new Date().toISOString(),
      meta_event_name: "InitiateCheckout",
    };
    const spy2 = aceito();
    const r2 = await conversaoDeEtapaMetaHandler.handle(reenvio());
    expect(r2.status).toBe("ok");
    expect(enviados(spy2)[0]?.event_name).toBe("InitiateCheckout");

    // Caso 3: mesmo que `processarConversao` receba `eventoMetaDaPagina: "Lead"`,
    // um retrato já gravado continua vencendo a regra atual.
    vi.restoreAllMocks();
    base(daPaginaComUtmMeta);
    tabelas.ad_conversion_dispatches = {
      status: "error",
      platform: "meta_ads",
      event_name: CHAVE,
      event_occurred_at: new Date().toISOString(),
      meta_event_name: "InitiateCheckout",
    };
    const spy3 = aceito();
    const r3 = await processarConversao(reenvio(), {
      ocorridoEm: new Date().toISOString(),
      evento: CHAVE,
      eventoMeta: "QualifiedLead",
      eventoMetaDaPagina: "Lead",
    });
    expect(r3.status).toBe("ok");
    expect(enviados(spy3)[0]?.event_name).toBe("InitiateCheckout");
  });

  it("trava do fio recusa Lead com clique de conversa sem chamar a rede e com motivo legível (P7)", async () => {
    const spy = aceito();
    const r = await transporteMeta.enviar(
      { datasetId: "1", accessToken: "t", testEventCode: null },
      {
        organizationId: ORG,
        leadId: LEAD,
        evento: CHAVE,
        eventoId: `${LEAD}:${CHAVE}`,
        ocorridoEm: new Date(),
        cliqueDeOrigem: "ctwa-abc",
        telefone: "5511988887777",
        moeda: "BRL",
        valorCentavos: null,
        eventoNaPlataforma: "Lead",
      },
    );
    expect(r.tipo).toBe("permanente");
    if (r.tipo === "permanente") {
      expect(r.detalhe).toContain("Lead");
      expect(r.detalhe).toMatch(/página/i);
      // O detalhe diz que ESTE registro não pode sair COM A ORIGEM ATUAL e que a
      // escolha da etapa vale para os próximos movimentos. Ele não promete que
      // trocar a escolha o destrava (o registro guarda o evento com que nasceu),
      // e também não diz "nunca": a trava olha a origem lida NA HORA da tentativa,
      // e um registro recusado ainda aceita nova tentativa (segunda auditoria).
      expect(r.detalhe).toContain("Este registro não pode ser enviado com a origem atual");
      expect(r.detalhe).toContain("vale para os próximos movimentos");
      expect(r.detalhe).not.toContain("não será enviado");
      expect(r.detalhe).not.toContain("escolha um evento da lista principal");
    }
    expect(spy).not.toHaveBeenCalled();
  });

  // ─── ACHADO 1 DA AUDITORIA: o que conta como "veio pela página" ─────────────
  //
  // A origem que decide é a do PRIMEIRO contato do cliente com o anúncio — o que
  // está em `contacts.source_metadata` (a estampa só grava quando o contato ainda
  // não tem origem). É a mesma origem que o CRM já usa nos envios à META, em todo
  // evento de etapa e na venda (no Google a origem vem do negócio): o campo novo
  // não cria uma segunda noção de origem. A prova do `LeadSubmitted` é outra
  // coisa, e nada aqui a consulta: hoje ela é por clique
  // (`meta_ctwa_click_dispatches`), e a que mora no negócio é o caminho legado.
  describe("'veio pela página' é a origem do PRIMEIRO contato com o anúncio (achado 1)", () => {
    const regraComLead = () => regra({ meta_event: "QualifiedLead", meta_event_da_pagina: "Lead" });
    /** O que o negócio guarda de origem (a jornada de agora), à parte do contato. */
    const comOrigemDoNegocio = (origem: Record<string, unknown>) => {
      tabelas.crm_leads = {
        ...(tabelas.crm_leads as Record<string, unknown>),
        source_metadata: origem,
      };
    };
    const FBP = "fb.1.1700000000123.1098115397";
    const primeiroToqueNaPagina = {
      phone_number: "5511988887777",
      source_metadata: {
        ad_platform: "site",
        ad_source_id: null,
        utm_source: "instagram",
        fbclid: FBCLID,
        origem_capturada_em: "2026-11-20T12:07:30.000Z",
        fbp: FBP,
      },
    };

    it("primeiro toque na página e clique-para-WhatsApp depois: recebe Lead em system_generated, com a identidade da página e sem o clique de agora", async () => {
      base(primeiroToqueNaPagina);
      tabelas.meta_ads_conversion_rules = regraComLead();
      comOrigemDoNegocio({ ad_platform: "meta_ads", ad_source_id: "ctwa-depois" });
      const spy = aceito();

      await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

      expect(spy).toHaveBeenCalledTimes(1);
      const [evento] = enviados(spy);
      expect(evento).toMatchObject({ event_name: "Lead", action_source: "system_generated" });
      // A identidade é a da página (telefone, `fbc` remontado e `fbp`)...
      expect(evento?.user_data).toMatchObject({
        fbc: `fb.1.${Date.parse("2026-11-20T12:07:30.000Z")}.${FBCLID}`,
        fbp: FBP,
      });
      expect(evento?.user_data.ph).toHaveLength(1);
      // ...e o clique de agora não vai junto, nem como `ctwa_clid` nem em lugar nenhum.
      expect(evento?.user_data.ctwa_clid).toBeUndefined();
      expect(JSON.stringify(requisicoes(spy))).not.toContain("ctwa-depois");
      expect(tabelas.ad_conversion_dispatches).toMatchObject({
        status: "sent",
        meta_event_name: "Lead",
      });
    });

    it("primeiro toque no clique-para-WhatsApp e visita à página depois: recebe o evento principal em business_messaging, nunca Lead", async () => {
      base(doCliqueParaWhatsApp);
      tabelas.meta_ads_conversion_rules = regraComLead();
      // A visita de depois, onde o sistema a registra: no negócio e como um clique
      // de página casado com o contato.
      comOrigemDoNegocio(primeiroToqueNaPagina.source_metadata);
      tabelas.meta_ads_click_refs = {
        client_ip_address: "203.0.113.7",
        client_user_agent: "Mozilla/5.0 (Teste)",
      };
      const spy = aceito();

      await conversaoDeEtapaMetaHandler.handle(mudouDeEtapa());

      expect(spy).toHaveBeenCalledTimes(1);
      const [evento] = enviados(spy);
      expect(evento).toMatchObject({
        event_name: "QualifiedLead",
        action_source: "business_messaging",
      });
      expect(evento?.user_data.ctwa_clid).toBe("ctwa-abc");
      // Nada da visita de agora vai no envio do clique.
      const fio = JSON.stringify(requisicoes(spy));
      expect(fio).not.toContain('"Lead"');
      expect(fio).not.toContain("203.0.113.7");
      expect(fio).not.toContain(FBP);
      expect(tabelas.ad_conversion_dispatches).toMatchObject({
        status: "sent",
        meta_event_name: "QualifiedLead",
      });
    });
  });

  // ─── ACHADO 4 DA AUDITORIA: o retrato `Lead` com origem de clique ───────────
  //
  // O P7 prova a trava do transporte SOZINHA. Aqui a prova é de ponta a ponta: um
  // reenvio cujo retrato é `Lead` e cujo contato, na hora da tentativa, é do
  // clique-para-WhatsApp. Com conexão direta, a trava recusa antes da rede; só
  // com o canal, nada sai (o canal não conhece `Lead`). Nos dois casos NINGUÉM
  // troca o nome do evento do retrato pelo evento principal da regra.
  describe("retrato `Lead` com origem de clique-para-WhatsApp na hora da tentativa (achado 4)", () => {
    const retratoLead = () => ({
      status: "skipped",
      reason: "evento_fora_do_canal",
      platform: "meta_ads",
      event_name: CHAVE,
      event_occurred_at: new Date().toISOString(),
      meta_event_name: "Lead",
    });

    it("com conexão direta: a trava recusa sem chamar a rede, o motivo fica no livro-razão e o retrato continua Lead", async () => {
      base(doCliqueParaWhatsApp);
      // A regra de AGORA não tem o campo e o evento principal é outro: se alguém
      // reescrevesse o nome na hora do reenvio, sairia `QualifiedLead`.
      tabelas.meta_ads_conversion_rules = regra({
        meta_event: "QualifiedLead",
        meta_event_da_pagina: null,
      });
      tabelas.ad_conversion_dispatches = retratoLead();
      // Resposta local desde o começo (ver o caso P3 acima): sem a trava, o envio
      // cai neste `fetch` de mentira e o vermelho vem da asserção, nunca da rede.
      const spy = aceito();

      const r = await conversaoDeEtapaMetaHandler.handle(reenvio());

      expect(spy).not.toHaveBeenCalled();
      expect(r).toMatchObject({ status: "skipped", detail: "recusado_pela_plataforma" });
      expect(tabelas.ad_conversion_dispatches).toMatchObject({
        status: "error",
        reason: "recusado_pela_plataforma",
        meta_event_name: "Lead",
        detail: expect.stringContaining('O evento "Lead" só vale para quem veio pela página'),
      });
      // O texto que a pessoa lê no Histórico não promete que trocar a escolha da
      // etapa destrava este registro, e diz que a recusa vale para a origem atual.
      const detalheNoHistorico = String(
        (tabelas.ad_conversion_dispatches as Record<string, unknown>).detail,
      );
      expect(detalheNoHistorico).toContain("Este registro não pode ser enviado com a origem atual");
      expect(detalheNoHistorico).toContain("vale para os próximos movimentos");
      expect(detalheNoHistorico).not.toContain("não será enviado");
      expect(detalheNoHistorico).not.toContain("lista principal");
      // Nenhuma gravação carrega outro nome de evento.
      expect(upserts.length).toBeGreaterThan(0);
      for (const gravacao of upserts)
        expect(gravacao.meta_event_name ?? "Lead", JSON.stringify(gravacao)).toBe("Lead");
    });
  });
});
