/**
 * Venda de quem veio de anúncio da Meta para a PÁGINA — e o valor lido da conversa.
 *
 * Os modos de falha que este arquivo vigia:
 *  - lead da página com UTM da Meta ganho e NADA no Histórico (o silêncio que
 *    originou a mudança);
 *  - venda orgânica (ou de outra plataforma) indo para a conta de anúncios;
 *  - evento sem clique saindo como `business_messaging`, que a Meta recusa;
 *  - valor inventado pelo modelo chegando à Meta;
 *  - o produto lido da conversa (texto livre, em clínica dado de saúde) indo
 *    para a Meta ao lado do telefone em hash;
 *  - a IA lendo a conversa de uma venda que não tem para onde ir (sem conexão
 *    com a Meta, conexão desligada, chave do canal desligada).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { canalQueReportaConversao } from "@/lib/channels/conversao-pelo-canal";
import { conversaoDeVendaHandler } from "@/lib/conversoes/envio.handler";
import { montarUserDataDaMeta } from "@/lib/conversoes/identificadores-do-envio";
import { lerAtribuicao } from "@/lib/conversoes/leitura-da-atribuicao";
import { lerValorDaConversa } from "@/lib/conversoes/valor-da-conversa";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { estamparOrigemDaPagina } from "@/lib/leads/origem-do-site";
import { logger } from "@/lib/logger";
import { casarClickRef } from "@/lib/plataformas-de-anuncio/meta/captura-de-clique";
import { INTERNOS, transporteMeta } from "@/lib/plataformas-de-anuncio/meta/conversions";
import type { ConversaoOffline } from "@/lib/plataformas-de-anuncio/types";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/conversoes/valor-da-conversa", () => ({ lerValorDaConversa: vi.fn() }));
vi.mock("@/lib/channels/conversao-pelo-canal", () => ({ canalQueReportaConversao: vi.fn() }));

const ORG = "11111111-1111-1111-1111-111111111111";
const LEAD = "22222222-2222-2222-2222-222222222222";
const CONTATO = "33333333-3333-3333-3333-333333333333";

const upserts: { tabela: string; valores: Record<string, unknown> }[] = [];

function fakeAdmin(tabelas: Record<string, unknown>) {
  return {
    from(tabela: string) {
      const construtor = {
        select: () => construtor,
        eq: () => construtor,
        neq: () => construtor,
        not: () => construtor,
        gte: () => construtor,
        or: () => construtor,
        order: () => construtor,
        limit: () => construtor,
        maybeSingle: async () => ({ data: tabelas[tabela] ?? null, error: null }),
        upsert: async (valores: Record<string, unknown>) => {
          upserts.push({ tabela, valores });
          return { error: null };
        },
      };
      return construtor;
    },
    rpc: async () => ({ data: "token-decifrado", error: null }),
  };
}

const contatoDaPagina = (utm_source: string) => ({
  phone_number: "+55 (11) 98888-7777",
  source_metadata: { ad_platform: "site", ad_source_id: null, origem: "site", utm_source },
});

const leadGanhoSemValor = {
  id: LEAD,
  status: "won",
  value_cents: null,
  currency: "BRL",
  closed_at: new Date().toISOString(),
  contact_id: CONTATO,
};

const conexaoAtiva = {
  dataset_id: "123456789012345",
  access_token_encrypted: "\\xdeadbeef",
  test_event_code: null,
  enabled: true,
};

function evento(tipo: string): EventRow {
  return {
    id: "evt",
    organization_id: ORG,
    event_type: tipo,
    entity_kind: "crm_lead",
    entity_id: LEAD,
    payload: {},
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: new Date().toISOString(),
  };
}

interface EventoEnviado {
  action_source: string;
  messaging_channel?: string;
  user_data: {
    ctwa_clid?: string;
    ph?: string[];
    fbc?: string;
    fbp?: string;
    client_ip_address?: string;
    client_user_agent?: string;
  };
  custom_data: { value: number; currency: string; contentName?: string; content_name?: string };
}

function corpoEnviado(spy: ReturnType<typeof vi.spyOn>): EventoEnviado {
  const init = spy.mock.calls[0]?.[1] as RequestInit;
  return (JSON.parse(String(init.body)) as { data: EventoEnviado[] }).data[0]!;
}

beforeEach(() => {
  upserts.length = 0;
  vi.restoreAllMocks();
  vi.mocked(lerValorDaConversa).mockReset();
  vi.mocked(canalQueReportaConversao).mockReset();
  vi.mocked(canalQueReportaConversao).mockResolvedValue(null);
});

describe("quem veio da página com UTM da Meta conta como anúncio", () => {
  // `an`, `th` e `msg` são os valores de `{{site_source_name}}` para Audience
  // Network, Threads e Messenger (#5190).
  it.each(["meta", "facebook", "fb", "instagram", "ig", " Meta ", "an", "th", "msg", " AN "])(
    "utm_source=%s vira atribuição da Meta, identificada pelo telefone",
    async (utm) => {
      const r = await lerAtribuicao(
        fakeAdmin({ contacts: contatoDaPagina(utm) }) as never,
        ORG,
        CONTATO,
      );
      expect(r).toEqual({
        temAtribuicao: true,
        atribuicao: {
          plataforma: "meta_ads",
          cliqueDeOrigem: "",
          telefone: "5511988887777",
          // Retrato do contato (#5391): o fixture da página só traz telefone e
          // source_metadata, então todo dado pessoal sai null.
          dadosDoContato: {
            telefone: "5511988887777",
            email: null,
            nome: null,
            nascimento: null,
            cep: null,
            cidade: null,
            estado: null,
            idContato: CONTATO,
            ip: null,
            userAgent: null,
            fbc: null,
            fbp: null,
          },
        },
      });
    },
  );

  it.each(["google", "facebook_organico", "newsletter", "", "anuncio", "threads", "msg_organico"])(
    "utm_source=%s NÃO vai para a Meta — venda orgânica fica fora",
    async (utm) => {
      const r = await lerAtribuicao(
        fakeAdmin({ contacts: contatoDaPagina(utm) }) as never,
        ORG,
        CONTATO,
      );
      expect(r).toEqual({ temAtribuicao: false, motivo: "sem_atribuicao" });
    },
  );
});

describe("origem deduzida pelo horário do clique não vira conversão (#5190)", () => {
  const contatoDeduzido = (utm_source: string) => {
    const base = contatoDaPagina(utm_source);
    return {
      ...base,
      source_metadata: {
        ...base.source_metadata,
        origem_inferida_por: "horario",
        origem_inferida_source_anterior: "importacao",
      },
    };
  };

  it.each(["meta", "ig", "fb"])(
    "utm_source=%s deduzido pelo horário fica sem atribuição",
    async (utm) => {
      const r = await lerAtribuicao(
        fakeAdmin({ contacts: contatoDeduzido(utm) }) as never,
        ORG,
        CONTATO,
      );
      expect(r).toEqual({ temAtribuicao: false, motivo: "sem_atribuicao" });
    },
  );

  it("venda de contato com origem deduzida não chama a Meta nem lê a conversa", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: leadGanhoSemValor,
        contacts: contatoDeduzido("meta"),
        ad_platform_connections: conexaoAtiva,
      }) as never,
    );
    const spy = vi.spyOn(globalThis, "fetch");

    const r = await conversaoDeVendaHandler.handle(evento("lead.won"));

    expect(r.detail).toBe("sem_atribuicao");
    expect(lerValorDaConversa).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
    expect(upserts).toHaveLength(0);
  });
});

describe("o envio sem clique", () => {
  const conversao = (extra: Partial<ConversaoOffline> = {}): ConversaoOffline => ({
    organizationId: ORG,
    leadId: LEAD,
    evento: "Purchase",
    eventoId: `${LEAD}:Purchase`,
    ocorridoEm: new Date(),
    cliqueDeOrigem: "",
    telefone: "5511988887777",
    valorCentavos: 497_90,
    moeda: "BRL",
    ...extra,
  });
  const credencial = { datasetId: "123", accessToken: "tok", testEventCode: null };

  it("sai como system_generated, sem ctwa_clid, com telefone em hash e sem nome de produto", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

    const r = await transporteMeta.enviar(credencial, conversao());

    expect(r.tipo).toBe("ok");
    const ev = corpoEnviado(spy);
    expect(ev.action_source).toBe("system_generated");
    expect(ev.messaging_channel).toBeUndefined();
    expect(ev.user_data.ctwa_clid).toBeUndefined();
    expect(ev.user_data.ph).toEqual([INTERNOS.hash("5511988887777")]);
    expect(ev.custom_data).toEqual({ value: 497.9, currency: "BRL" });
  });

  it("com clique, continua business_messaging (o caminho de sempre não muda)", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

    await transporteMeta.enviar(credencial, conversao({ cliqueDeOrigem: "CLIQUE" }));

    const ev = corpoEnviado(spy);
    expect(ev.action_source).toBe("business_messaging");
    expect(ev.messaging_channel).toBe("whatsapp");
    expect(ev.user_data.ctwa_clid).toBe("CLIQUE");
    expect(ev.custom_data.content_name).toBeUndefined();
  });

  it("sem clique e sem telefone é recusa permanente, sem falar com a rede", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    const r = await transporteMeta.enviar(credencial, conversao({ telefone: null }));
    expect(r.tipo).toBe("permanente");
    expect(spy).not.toHaveBeenCalled();
  });

  /**
   * A RÉGUA DA IDENTIDADE MUDOU (issue #3149). No ramo sem clique o telefone era
   * a identidade, e o lead de FORMULÁRIO sem telefone era recusado aqui — mesmo
   * quando trazia `fbc`/`fbp`, que é o que a Meta casa. O `fbc` passou a ser
   * identidade suficiente; a recusa continua quando não há nenhuma das três.
   */
  it("com `fbc`/`fbp` e SEM telefone o envio passa e leva os dois identificadores", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

    const r = await transporteMeta.enviar(
      credencial,
      conversao({
        telefone: null,
        identidadeDoNavegador: { fbc: "fb.1.1750000000000.IwAR1abc", fbp: "fb.1.1750000000000.7788" },
      }),
    );

    expect(r.tipo).toBe("ok");
    const ev = corpoEnviado(spy);
    expect(ev.action_source).toBe("system_generated");
    expect(ev.user_data.fbc).toBe("fb.1.1750000000000.IwAR1abc");
    expect(ev.user_data.fbp).toBe("fb.1.1750000000000.7788");
    expect(ev.user_data.ph).toBeUndefined();
    expect(ev.user_data.ctwa_clid).toBeUndefined();
  });

  it("CONTROLE: sem clique, sem `fbc` e sem telefone continua recusada, com a mensagem de sempre", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    const r = await transporteMeta.enviar(
      credencial,
      conversao({ telefone: null, identidadeDoNavegador: { fbc: null, fbp: null } }),
    );
    expect(r).toEqual({
      tipo: "permanente",
      detalhe: "Sem o clique do anúncio e sem telefone no contato, a Meta não tem como reconhecer o cliente.",
    });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("a venda ganha sem valor, de ponta a ponta no handler", () => {
  it("usa o valor lido da conversa, envia sem o produto e registra no Histórico com o trecho e o produto", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: leadGanhoSemValor,
        contacts: contatoDaPagina("meta"),
        ad_platform_connections: conexaoAtiva,
      }) as never,
    );
    vi.mocked(lerValorDaConversa).mockResolvedValue({
      ok: true,
      valorCentavos: 497_00,
      moeda: "BRL",
      produto: "Mentoria",
      trecho: "fechado, 497 no pix",
    });
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

    const r = await conversaoDeVendaHandler.handle(evento("lead.won"));

    expect(r.status).toBe("ok");
    expect(corpoEnviado(spy).custom_data).toEqual({ value: 497, currency: "BRL" });
    const linha = upserts.at(-1)?.valores;
    expect(linha?.status).toBe("sent");
    expect(linha?.platform).toBe("meta_ads");
    expect(linha?.value_cents).toBe(497_00);
    expect(String(linha?.detail)).toContain("fechado, 497 no pix");
    expect(String(linha?.detail)).toContain("Mentoria");
  });

  it("sem valor na conversa: pendência sem_valor VISÍVEL, com o motivo, e nada sai", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: leadGanhoSemValor,
        contacts: contatoDaPagina("meta"),
        ad_platform_connections: conexaoAtiva,
      }) as never,
    );
    vi.mocked(lerValorDaConversa).mockResolvedValue({
      ok: false,
      motivo: "A IA não encontrou o valor da venda dito na conversa.",
    });
    const spy = vi.spyOn(globalThis, "fetch");

    const r = await conversaoDeVendaHandler.handle(evento("lead.won"));

    expect(r.detail).toBe("sem_valor");
    expect(spy).not.toHaveBeenCalled();
    const linha = upserts.at(-1)?.valores;
    expect(linha?.status).toBe("skipped");
    expect(linha?.reason).toBe("sem_valor");
    expect(linha?.detail).toBe("A IA não encontrou o valor da venda dito na conversa.");
  });

  it("valor preenchido no negócio vence: a conversa nem é lida", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: { ...leadGanhoSemValor, value_cents: 250_00 },
        contacts: contatoDaPagina("meta"),
        ad_platform_connections: conexaoAtiva,
      }) as never,
    );
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

    await conversaoDeVendaHandler.handle(evento("lead.won"));

    expect(lerValorDaConversa).not.toHaveBeenCalled();
    expect(corpoEnviado(spy).custom_data.value).toBe(250);
  });

  it("venda orgânica continua fora: sem leitura de conversa, sem envio, sem linha", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: leadGanhoSemValor,
        contacts: contatoDaPagina("google"),
        ad_platform_connections: conexaoAtiva,
      }) as never,
    );
    const spy = vi.spyOn(globalThis, "fetch");

    const r = await conversaoDeVendaHandler.handle(evento("lead.won"));

    expect(r.detail).toBe("sem_atribuicao");
    expect(lerValorDaConversa).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
    expect(upserts).toHaveLength(0);
  });
});

describe("a conversa só é lida quando a venda tem para onde ir", () => {
  const chaveDoCanalLigada = { settings: { conversions: { report_via_channel: true } } };
  const contatoDoClique = {
    phone_number: "+5511988887777",
    source_metadata: { ad_platform: "meta_ads", ad_source_id: "CLIQUE" },
  };

  it.each([
    ["sem conexão com a Meta e a chave do canal desligada (o padrão)", contatoDaPagina("meta"), {}],
    [
      "conexão com a Meta desligada",
      contatoDaPagina("meta"),
      { ad_platform_connections: { ...conexaoAtiva, enabled: false } },
    ],
    [
      "sem conexão, chave do canal ligada, mas nenhum canal que reporte",
      contatoDaPagina("meta"),
      { organizations: chaveDoCanalLigada },
    ],
    ["clique-para-WhatsApp sem conexão com a Meta", contatoDoClique, {}],
  ])("%s: a IA não lê a conversa e a venda fica sem_valor", async (_caso, contato, extra) => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({ crm_leads: leadGanhoSemValor, contacts: contato, ...extra }) as never,
    );
    vi.mocked(lerValorDaConversa).mockResolvedValue({ ok: false, motivo: "não deveria ser lido" });
    const spy = vi.spyOn(globalThis, "fetch");

    const r = await conversaoDeVendaHandler.handle(evento("lead.won"));

    expect(lerValorDaConversa).not.toHaveBeenCalled();
    expect(r.detail).toBe("sem_valor");
    expect(spy).not.toHaveBeenCalled();
    expect(upserts.at(-1)?.valores.reason).toBe("sem_valor");
  });

  it("sem conexão, chave do canal ligada e canal que reporta: lê a conversa e manda pelo canal", async () => {
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: leadGanhoSemValor,
        contacts: contatoDaPagina("meta"),
        organizations: chaveDoCanalLigada,
      }) as never,
    );
    const reportar = vi.fn().mockResolvedValue({ outcome: "ok", detail: "via canal" });
    vi.mocked(canalQueReportaConversao).mockResolvedValue({ reportar });
    vi.mocked(lerValorDaConversa).mockResolvedValue({
      ok: true,
      valorCentavos: 497_00,
      moeda: "BRL",
      produto: "Mentoria",
      trecho: "fechado, 497 no pix",
    });

    const r = await conversaoDeVendaHandler.handle(evento("lead.won"));

    expect(r.status).toBe("ok");
    expect(lerValorDaConversa).toHaveBeenCalledTimes(1);
    expect(reportar).toHaveBeenCalledWith(
      expect.objectContaining({ valueCents: 497_00, currency: "BRL" }),
    );
    expect(upserts.at(-1)?.valores.status).toBe("sent");
  });
});

/**
 * #5190 — quem veio pelo link da página traz o `fbclid`, e a Meta casa o `fbc`.
 * Até aqui a leitura só entregava `fbc` de formulário: o lead do link saía só
 * com o telefone em hash.
 */
describe("o `fbc` de quem veio pelo link da página", () => {
  const FBCLID = "IwZXh0bgNhZW0BMABwZG9mA2FkaWQ_aem_sCQGDxQ4J562Tyyhpw7vtg";
  const CLIQUE_EM = "2026-11-20T12:00:00.000Z";
  const MENSAGEM_EM = "2026-11-20T12:07:30.000Z";

  const contatoDoLink = (extra: Record<string, unknown>) => {
    const base = contatoDaPagina("an");
    return { ...base, source_metadata: { ...base.source_metadata, utm_source: "ig", ...extra } };
  };

  it("`fbc` gravado pela estampa segue como está, com a hora do clique", async () => {
    const fbc = `fb.1.${Date.parse(CLIQUE_EM)}.${FBCLID}`;
    const r = await lerAtribuicao(
      fakeAdmin({
        contacts: contatoDoLink({ fbclid: FBCLID, fbc, origem_capturada_em: MENSAGEM_EM }),
      }) as never,
      ORG,
      CONTATO,
    );
    expect(r).toEqual({
      temAtribuicao: true,
      atribuicao: {
        plataforma: "meta_ads",
        cliqueDeOrigem: "",
        telefone: "5511988887777",
        identidadeDoNavegador: { fbc, fbp: null },
        // Retrato do contato (#5391): o `fbc` gravado pela estampa sai também
        // dentro de `dadosDoContato`; o fixture não traz os demais campos.
        dadosDoContato: {
          telefone: "5511988887777",
          email: null,
          nome: null,
          nascimento: null,
          cep: null,
          cidade: null,
          estado: null,
          idContato: CONTATO,
          ip: null,
          userAgent: null,
          fbc,
          fbp: null,
        },
      },
    });
  });

  it("contato estampado antes (só `fbclid`): monta o `fbc` com a hora em que a origem foi lida", async () => {
    const r = await lerAtribuicao(
      fakeAdmin({
        contacts: contatoDoLink({ fbclid: FBCLID, origem_capturada_em: MENSAGEM_EM }),
      }) as never,
      ORG,
      CONTATO,
    );
    expect(r.temAtribuicao && r.atribuicao.identidadeDoNavegador).toEqual({
      fbc: `fb.1.${Date.parse(MENSAGEM_EM)}.${FBCLID}`,
      fbp: null,
    });
  });

  it("`fbclid` antigo de exatamente 200 caracteres pode estar cortado: segue só o telefone", async () => {
    const r = await lerAtribuicao(
      fakeAdmin({
        contacts: contatoDoLink({ fbclid: "a".repeat(200), origem_capturada_em: MENSAGEM_EM }),
      }) as never,
      ORG,
      CONTATO,
    );
    expect(r).toEqual({
      temAtribuicao: true,
      atribuicao: {
        plataforma: "meta_ads",
        cliqueDeOrigem: "",
        telefone: "5511988887777",
        // `fbclid` cortado em 200 não monta `fbc`: o retrato sai todo nulo
        // menos o telefone, exatamente como o `dadosDoContato` da estampa.
        dadosDoContato: {
          telefone: "5511988887777",
          email: null,
          nome: null,
          nascimento: null,
          cep: null,
          cidade: null,
          estado: null,
          idContato: CONTATO,
          ip: null,
          userAgent: null,
          fbc: null,
          fbp: null,
        },
      },
    });
  });

  it("sem a hora da origem não inventa `fbc`", async () => {
    const r = await lerAtribuicao(
      fakeAdmin({ contacts: contatoDoLink({ fbclid: FBCLID }) }) as never,
      ORG,
      CONTATO,
    );
    expect(r.temAtribuicao && r.atribuicao.identidadeDoNavegador).toBeUndefined();
  });

  it("origem deduzida pelo horário nunca ganha `fbc` a partir do `fbclid`", async () => {
    const r = await lerAtribuicao(
      fakeAdmin({
        contacts: contatoDoLink({
          fbclid: FBCLID,
          origem_capturada_em: MENSAGEM_EM,
          origem_inferida_por: "horario",
        }),
      }) as never,
      ORG,
      CONTATO,
    );
    expect(r.temAtribuicao ? r.atribuicao.identidadeDoNavegador : undefined).toBeUndefined();
  });

  it("a venda sai com `user_data.fbc` intacto (caixa preservada), o telefone em hash e `system_generated`", async () => {
    const fbc = `fb.1.${Date.parse(CLIQUE_EM)}.${FBCLID}`;
    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: { ...leadGanhoSemValor, value_cents: 350_00 },
        contacts: contatoDoLink({ fbclid: FBCLID, fbc, origem_capturada_em: MENSAGEM_EM }),
        ad_platform_connections: conexaoAtiva,
      }) as never,
    );
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

    const r = await conversaoDeVendaHandler.handle(evento("lead.won"));

    expect(r.status).toBe("ok");
    const ev = corpoEnviado(spy);
    expect(ev.action_source).toBe("system_generated");
    expect(ev.user_data.ctwa_clid).toBeUndefined();
    expect(ev.user_data.fbc).toBe(fbc);
    expect(ev.user_data.fbc).toContain("IwZXh0bgNhZW0BMABwZG9mA2FkaWQ_aem_sCQGDxQ4J562Tyyhpw7vtg");
    expect(ev.user_data.ph).toEqual([INTERNOS.hash("5511988887777")]);
  });

  it("cadeia completa (#5391): casarClickRef → estamparOrigemDaPagina → lerAtribuicao → transporteMeta leva fbc do cookie e fbp", async () => {
    const cookieFbc = `fb.2.1700000000123.${FBCLID}`;
    const cookieFbp = "fb.1.1700000000123.1098115397";
    const clickBuilder = {
      select: () => clickBuilder,
      update: () => clickBuilder,
      eq: () => clickBuilder,
      is: () => clickBuilder,
      maybeSingle: async () => ({
        data: {
          utm: { utm_source: "ig", fbclid: FBCLID },
          created_at: CLIQUE_EM,
          query_raw: { utm_source: "ig", fbclid: FBCLID, fbc: cookieFbc, fbp: cookieFbp },
        },
        error: null,
      }),
    };
    const casado = await casarClickRef(
      { from: () => clickBuilder } as never,
      ORG,
      "K7M2P9",
      CONTATO,
    );
    expect(casado).not.toBeNull();

    let sourceMetadataEstampado: Record<string, unknown> = {};
    const adminEstampa = {
      rpc: async (_nome: string, args: { p_metadata: Record<string, unknown> }) => {
        sourceMetadataEstampado = args.p_metadata;
        return { error: null };
      },
    };
    await estamparOrigemDaPagina(adminEstampa as never, ORG, CONTATO, {
      utm: casado!.utm,
      capturadaEm: MENSAGEM_EM,
      cliqueEm: casado!.criadoEm,
      ...(casado!.cookiesDoPixel ? { cookiesDoPixel: casado!.cookiesDoPixel } : {}),
    });

    const contatoEstampado = {
      phone_number: "+55 (11) 98888-7777",
      source_metadata: sourceMetadataEstampado,
    };

    const atribuicao = await lerAtribuicao(
      fakeAdmin({ contacts: contatoEstampado }) as never,
      ORG,
      CONTATO,
    );
    expect(atribuicao.temAtribuicao && atribuicao.atribuicao.identidadeDoNavegador).toEqual({
      fbc: cookieFbc,
      fbp: cookieFbp,
    });
    expect(atribuicao.temAtribuicao && atribuicao.atribuicao.dadosDoContato?.fbc).toBe(cookieFbc);
    expect(atribuicao.temAtribuicao && atribuicao.atribuicao.dadosDoContato?.fbp).toBe(cookieFbp);

    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: { ...leadGanhoSemValor, value_cents: 420_00 },
        contacts: contatoEstampado,
        ad_platform_connections: conexaoAtiva,
      }) as never,
    );
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

    const r = await conversaoDeVendaHandler.handle(evento("lead.won"));

    expect(r.status).toBe("ok");
    const ev = corpoEnviado(spy);
    expect(ev.action_source).toBe("system_generated");
    expect(ev.user_data.ctwa_clid).toBeUndefined();
    expect(ev.user_data.fbc).toBe(cookieFbc);
    expect(ev.user_data.fbp).toBe(cookieFbp);
    expect(ev.user_data.ph).toEqual([INTERNOS.hash("5511988887777")]);
  });

  it("contato da página restrito (recusou marketing) com fbclid válido e cookies leva ph e fbc remontado, nunca o cookie nem fbp (C12/C18)", async () => {
    const cookieFbc = `fb.2.1700000000123.${FBCLID}.ABcDEFGh`;
    const cookieFbp = "fb.1.1700000000123.1098115397";
    const fbcRemontado = `fb.1.${Date.parse(MENSAGEM_EM)}.${FBCLID}`;
    const contatoRestrito = {
      ...contatoDoLink({
        fbclid: FBCLID,
        fbc: cookieFbc,
        fbp: cookieFbp,
        origem_capturada_em: MENSAGEM_EM,
      }),
      consent: { marketing: { declined_at: "2026-11-20T10:00:00.000Z" } },
    };

    const atribuicao = await lerAtribuicao(
      fakeAdmin({ contacts: contatoRestrito }) as never,
      ORG,
      CONTATO,
    );
    expect(atribuicao.temAtribuicao && atribuicao.atribuicao.identidadeDoNavegador).toEqual({
      fbc: fbcRemontado,
      fbp: null,
    });
    expect(atribuicao.temAtribuicao && atribuicao.atribuicao.identidadeDoNavegador?.fbc).not.toBe(
      cookieFbc,
    );

    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: { ...leadGanhoSemValor, value_cents: 420_00 },
        contacts: contatoRestrito,
        ad_platform_connections: conexaoAtiva,
      }) as never,
    );
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

    const r = await conversaoDeVendaHandler.handle(evento("lead.won"));
    expect(r.status).toBe("ok");
    const ev = corpoEnviado(spy);
    expect(ev.user_data.ph).toEqual([INTERNOS.hash("5511988887777")]);
    expect(ev.user_data.fbc).toBe(fbcRemontado);
    expect(ev.user_data.fbc).not.toBe(cookieFbc);
    expect(ev.user_data.fbp).toBeUndefined();
  });

  it("contato da página restrito com fbclid de 200 caracteres (corte antigo) e cookie de cauda igual NÃO leva fbc nem fbp (C18)", async () => {
    const fbclid200 = "a".repeat(200);
    const cookieFbc = `fb.2.1700000000123.${fbclid200}`;
    const cookieFbp = "fb.1.1700000000123.1098115397";
    const contatoRestrito200 = {
      ...contatoDoLink({
        fbclid: fbclid200,
        fbc: cookieFbc,
        fbp: cookieFbp,
        origem_capturada_em: MENSAGEM_EM,
      }),
      consent: { marketing: { declined_at: "2026-11-20T10:00:00.000Z" } },
    };

    const atribuicao = await lerAtribuicao(
      fakeAdmin({ contacts: contatoRestrito200 }) as never,
      ORG,
      CONTATO,
    );
    expect(
      atribuicao.temAtribuicao && atribuicao.atribuicao.identidadeDoNavegador,
    ).toBeUndefined();

    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: { ...leadGanhoSemValor, value_cents: 420_00 },
        contacts: contatoRestrito200,
        ad_platform_connections: conexaoAtiva,
      }) as never,
    );
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

    const r = await conversaoDeVendaHandler.handle(evento("lead.won"));
    expect(r.status).toBe("ok");
    const ev = corpoEnviado(spy);
    expect(ev.user_data.ph).toEqual([INTERNOS.hash("5511988887777")]);
    expect(ev.user_data.fbc).toBeUndefined();
    expect(ev.user_data.fbp).toBeUndefined();
  });

  it("contato da página restrito só com fbp (sem fbc) omite identidadeDoNavegador (C12)", async () => {
    const contatoRestritoSoFbp = {
      ...contatoDoLink({ fbp: "fb.1.1700000000123.1098115397", origem_capturada_em: MENSAGEM_EM }),
      consent: { marketing: { declined_at: "2026-11-20T10:00:00.000Z" } },
    };
    const atribuicao = await lerAtribuicao(
      fakeAdmin({ contacts: contatoRestritoSoFbp }) as never,
      ORG,
      CONTATO,
    );
    expect(atribuicao.temAtribuicao && atribuicao.atribuicao.identidadeDoNavegador).toBeUndefined();
  });

  it("contato da página restrito sem fbclid válido mas com fbc do cookie NÃO leva fbc nem fbp (C14/C21)", async () => {
    const cookieFbc = `fb.2.1700000000123.${FBCLID}`;
    const cookieFbp = "fb.1.1700000000123.1098115397";

    for (const extra of [
      { fbc: cookieFbc, fbp: cookieFbp, origem_capturada_em: MENSAGEM_EM },
      { fbclid: "fbclid invalido", fbc: cookieFbc, fbp: cookieFbp, origem_capturada_em: MENSAGEM_EM },
      { fbclid: "a".repeat(513), fbc: cookieFbc, fbp: cookieFbp, origem_capturada_em: MENSAGEM_EM },
      { fbclid: "<script>", fbc: cookieFbc, fbp: cookieFbp, origem_capturada_em: MENSAGEM_EM },
    ]) {
      const contatoRestritoSemFbclid = {
        ...contatoDoLink(extra),
        consent: { marketing: { declined_at: "2026-11-20T10:00:00.000Z" } },
      };

      const atribuicao = await lerAtribuicao(
        fakeAdmin({ contacts: contatoRestritoSemFbclid }) as never,
        ORG,
        CONTATO,
      );
      expect(
        atribuicao.temAtribuicao && atribuicao.atribuicao.identidadeDoNavegador,
      ).toBeUndefined();

      vi.mocked(createAdminClient).mockReturnValue(
        fakeAdmin({
          crm_leads: { ...leadGanhoSemValor, value_cents: 420_00 },
          contacts: contatoRestritoSemFbclid,
          ad_platform_connections: conexaoAtiva,
        }) as never,
      );
      const spy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

      const r = await conversaoDeVendaHandler.handle(evento("lead.won"));
      expect(r.status).toBe("ok");
      const ev = corpoEnviado(spy);
      expect(ev.user_data.ph).toEqual([INTERNOS.hash("5511988887777")]);
      expect(ev.user_data.fbc).toBeUndefined();
      expect(ev.user_data.fbp).toBeUndefined();
      spy.mockRestore();
    }
  });

  it.each([
    ["anonimizado", { is_anonymized: true }],
    ["bloqueado", { is_blocked: true }],
    ["contato pessoal", { is_personal: true }],
    ["recusou marketing", { consent: { marketing: { declined_at: "2026-11-20T10:00:00.000Z" } } }],
  ])(
    "guarda de restrição cobre o motivo '%s': nunca envia cookies; sem fbclid fica sem fbc, com fbclid leva só o remontado (C14/C18/C21)",
    async (_motivo, restricao) => {
      const cookieFbc = `fb.2.1700000000123.${FBCLID}`;
      const cookieFbp = "fb.1.1700000000123.1098115397";
      const fbcRemontado = `fb.1.${Date.parse(MENSAGEM_EM)}.${FBCLID}`;

      const semFbclid = {
        ...contatoDoLink({ fbc: cookieFbc, fbp: cookieFbp, origem_capturada_em: MENSAGEM_EM }),
        ...restricao,
      };
      const atribSemFbclid = await lerAtribuicao(
        fakeAdmin({ contacts: semFbclid }) as never,
        ORG,
        CONTATO,
      );
      expect(
        atribSemFbclid.temAtribuicao && atribSemFbclid.atribuicao.identidadeDoNavegador,
      ).toBeUndefined();

      vi.mocked(createAdminClient).mockReturnValue(
        fakeAdmin({
          crm_leads: { ...leadGanhoSemValor, value_cents: 420_00 },
          contacts: semFbclid,
          ad_platform_connections: conexaoAtiva,
        }) as never,
      );
      const spy1 = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));
      const r1 = await conversaoDeVendaHandler.handle(evento("lead.won"));
      expect(r1.status).toBe("ok");
      const ev1 = corpoEnviado(spy1);
      expect(ev1.user_data.ph).toEqual([INTERNOS.hash("5511988887777")]);
      expect(ev1.user_data.fbc).toBeUndefined();
      expect(ev1.user_data.fbp).toBeUndefined();
      spy1.mockRestore();

      const comFbclid = {
        ...contatoDoLink({
          fbclid: FBCLID,
          fbc: cookieFbc,
          fbp: cookieFbp,
          origem_capturada_em: MENSAGEM_EM,
        }),
        ...restricao,
      };
      const atribComFbclid = await lerAtribuicao(
        fakeAdmin({ contacts: comFbclid }) as never,
        ORG,
        CONTATO,
      );
      expect(atribComFbclid.temAtribuicao && atribComFbclid.atribuicao.identidadeDoNavegador).toEqual({
        fbc: fbcRemontado,
        fbp: null,
      });
    },
  );

  it("contato da página NÃO restrito sem fbclid mas com fbc do cookie leva o fbc (C14)", async () => {
    const cookieFbc = `fb.2.1700000000123.${FBCLID}`;
    const contatoLivreSemFbclid = contatoDoLink({
      fbc: cookieFbc,
      origem_capturada_em: MENSAGEM_EM,
    });

    const atribuicao = await lerAtribuicao(
      fakeAdmin({ contacts: contatoLivreSemFbclid }) as never,
      ORG,
      CONTATO,
    );
    expect(atribuicao.temAtribuicao && atribuicao.atribuicao.identidadeDoNavegador).toEqual({
      fbc: cookieFbc,
      fbp: null,
    });

    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: { ...leadGanhoSemValor, value_cents: 420_00 },
        contacts: contatoLivreSemFbclid,
        ad_platform_connections: conexaoAtiva,
      }) as never,
    );
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

    const r = await conversaoDeVendaHandler.handle(evento("lead.won"));
    expect(r.status).toBe("ok");
    const ev = corpoEnviado(spy);
    expect(ev.user_data.fbc).toBe(cookieFbc);
    expect(ev.user_data.fbp).toBeUndefined();
  });

  it("contato de formulário restrito mantém o comportamento atual (fbc e fbp continuam saindo, #2317) (C12/C14/C22)", async () => {
    const cookieFbc = `fb.1.1700000000123.${FBCLID}`;
    const cookieFbp = "fb.1.1700000000123.1098115397";

    for (const adPlatformExtra of [{ ad_platform: "meta_ads" }, {}]) {
      const contatoFormularioRestrito = {
        phone_number: "+55 (11) 98888-7777",
        consent: { marketing: { declined_at: "2026-11-20T10:00:00.000Z" } },
        source_metadata: {
          ...adPlatformExtra,
          ad_source_id: FBCLID,
          ad_click_source: "site",
          fbc: cookieFbc,
          fbp: cookieFbp,
        },
      };

      const atribuicao = await lerAtribuicao(
        fakeAdmin({ contacts: contatoFormularioRestrito }) as never,
        ORG,
        CONTATO,
      );
      expect(atribuicao.temAtribuicao && atribuicao.atribuicao.identidadeDoNavegador).toEqual({
        fbc: cookieFbc,
        fbp: cookieFbp,
      });
    }
  });

  it("contato restrito com ad_click_source 'site' herdado + estampa do link (ad_platform 'site') não envia cookies (C22)", async () => {
    const cookieFbc = `fb.2.1700000000123.${FBCLID}.ABcDEFGh`;
    const cookieFbp = "fb.1.1700000000123.1098115397";
    const fbcRemontado = `fb.1.${Date.parse(MENSAGEM_EM)}.${FBCLID}`;

    const comFbclid = {
      ...contatoDoLink({
        ad_click_source: "site",
        fbclid: FBCLID,
        fbc: cookieFbc,
        fbp: cookieFbp,
        origem_capturada_em: MENSAGEM_EM,
      }),
      consent: { marketing: { declined_at: "2026-11-20T10:00:00.000Z" } },
    };
    const atribComFbclid = await lerAtribuicao(
      fakeAdmin({ contacts: comFbclid }) as never,
      ORG,
      CONTATO,
    );
    expect(atribComFbclid.temAtribuicao && atribComFbclid.atribuicao.identidadeDoNavegador).toEqual({
      fbc: fbcRemontado,
      fbp: null,
    });

    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: { ...leadGanhoSemValor, value_cents: 420_00 },
        contacts: comFbclid,
        ad_platform_connections: conexaoAtiva,
      }) as never,
    );
    const spy1 = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));
    const r1 = await conversaoDeVendaHandler.handle(evento("lead.won"));
    expect(r1.status).toBe("ok");
    const ev1 = corpoEnviado(spy1);
    expect(ev1.user_data.fbc).toBe(fbcRemontado);
    expect(ev1.user_data.fbc).not.toBe(cookieFbc);
    expect(ev1.user_data.fbp).toBeUndefined();
    spy1.mockRestore();

    const semFbclid = {
      ...contatoDoLink({
        ad_click_source: "site",
        fbc: cookieFbc,
        fbp: cookieFbp,
        origem_capturada_em: MENSAGEM_EM,
      }),
      consent: { marketing: { declined_at: "2026-11-20T10:00:00.000Z" } },
    };
    const atribSemFbclid = await lerAtribuicao(
      fakeAdmin({ contacts: semFbclid }) as never,
      ORG,
      CONTATO,
    );
    expect(
      atribSemFbclid.temAtribuicao && atribSemFbclid.atribuicao.identidadeDoNavegador,
    ).toBeUndefined();

    vi.mocked(createAdminClient).mockReturnValue(
      fakeAdmin({
        crm_leads: { ...leadGanhoSemValor, value_cents: 420_00 },
        contacts: semFbclid,
        ad_platform_connections: conexaoAtiva,
      }) as never,
    );
    const spy2 = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));
    const r2 = await conversaoDeVendaHandler.handle(evento("lead.won"));
    expect(r2.status).toBe("ok");
    const ev2 = corpoEnviado(spy2);
    expect(ev2.user_data.fbc).toBeUndefined();
    expect(ev2.user_data.fbp).toBeUndefined();
  });

  it("contato NÃO restrito com ad_click_source 'site' herdado + estampa do link leva os cookies normalmente (C22)", async () => {
    const cookieFbc = `fb.2.1700000000123.${FBCLID}.ABcDEFGh`;
    const cookieFbp = "fb.1.1700000000123.1098115397";
    const contatoLivre = contatoDoLink({
      ad_click_source: "site",
      fbclid: FBCLID,
      fbc: cookieFbc,
      fbp: cookieFbp,
      origem_capturada_em: MENSAGEM_EM,
    });

    const atribuicao = await lerAtribuicao(
      fakeAdmin({ contacts: contatoLivre }) as never,
      ORG,
      CONTATO,
    );
    expect(atribuicao.temAtribuicao && atribuicao.atribuicao.identidadeDoNavegador).toEqual({
      fbc: cookieFbc,
      fbp: cookieFbp,
    });
  });
});

describe("IP e navegador do clique no envio (#5391, fatia 4b — K6/K7/K9)", () => {
  interface LinhaDeClique {
    id?: string;
    created_at?: string;
    organization_id: string;
    contact_id: string | null;
    matched_at: string | null;
    client_ip_address: string | null;
    client_user_agent: string | null;
  }

  function diasAtrasIso(dias: number, deslocamentoMs = 0): string {
    return new Date(Date.now() - dias * 24 * 60 * 60 * 1000 + deslocamentoMs).toISOString();
  }

  interface ConsultaRegistrada {
    filtrosEq: Array<[string, unknown]>;
    filtrosNot: Array<[string, string, unknown]>;
    filtrosGte: Array<[string, unknown]>;
    filtrosOr: string[];
    ordenacoes: Array<{ campo: string; ascending: boolean }>;
    limite: number | null;
  }

  /**
   * Dublê que executa e registra de verdade eq, not("matched_at", "is", null),
   * gte("created_at", ...), or("client_ip_address.not.is.null,client_user_agent.not.is.null"),
   * order multi-chave e limit sobre `meta_ads_click_refs`.
   */
  function adminComCliques(opts: {
    contato: Record<string, unknown>;
    cliques?: LinhaDeClique[];
    erroCliques?: { code?: string; message: string } | Error | null;
  }) {
    let consultouCliques = 0;
    let ultimaConsulta: ConsultaRegistrada | null = null;
    const from = (tabela: string) => {
      if (tabela === "contacts") {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: opts.contato, error: null }),
        };
        return q;
      }
      if (tabela === "meta_ads_click_refs") {
        consultouCliques += 1;
        const registro: ConsultaRegistrada = {
          filtrosEq: [],
          filtrosNot: [],
          filtrosGte: [],
          filtrosOr: [],
          ordenacoes: [],
          limite: null,
        };
        ultimaConsulta = registro;
        const q = {
          select: () => q,
          eq: (campo: string, valor: unknown) => {
            registro.filtrosEq.push([campo, valor]);
            return q;
          },
          not: (campo: string, op: string, valor: unknown) => {
            registro.filtrosNot.push([campo, op, valor]);
            return q;
          },
          gte: (campo: string, valor: unknown) => {
            registro.filtrosGte.push([campo, valor]);
            return q;
          },
          or: (expr: string) => {
            registro.filtrosOr.push(expr);
            return q;
          },
          order: (campo: string, cfg?: { ascending?: boolean }) => {
            registro.ordenacoes.push({ campo, ascending: cfg?.ascending !== false });
            return q;
          },
          limit: (n: number) => {
            registro.limite = n;
            return q;
          },
          maybeSingle: async () => {
            if (opts.erroCliques instanceof Error) throw opts.erroCliques;
            if (opts.erroCliques) return { data: null, error: opts.erroCliques };
            let linhas = (opts.cliques ?? []).map((l) => ({
              ...l,
              created_at: l.created_at ?? diasAtrasIso(1),
            }));
            for (const [campo, valor] of registro.filtrosEq) {
              linhas = linhas.filter(
                (l) => (l as unknown as Record<string, unknown>)[campo] === valor,
              );
            }
            for (const [campo, op, valor] of registro.filtrosNot) {
              if (op === "is" && valor === null) {
                linhas = linhas.filter(
                  (l) => (l as unknown as Record<string, unknown>)[campo] !== null,
                );
              }
            }
            for (const [campo, valor] of registro.filtrosGte) {
              const corteMs = Date.parse(String(valor));
              linhas = linhas.filter((l) => {
                const atual = (l as unknown as Record<string, unknown>)[campo];
                if (typeof atual !== "string") return false;
                const atualMs = Date.parse(atual);
                return !Number.isNaN(atualMs) && !Number.isNaN(corteMs) && atualMs >= corteMs;
              });
            }
            for (const expr of registro.filtrosOr) {
              const ramos = expr.split(",").map((r) => r.trim());
              linhas = linhas.filter((l) =>
                ramos.some((ramo) => {
                  const m = /^([a-z_]+)\.not\.is\.null$/.exec(ramo);
                  if (!m) return true;
                  return (l as unknown as Record<string, unknown>)[m[1]!] !== null;
                }),
              );
            }
            if (registro.ordenacoes.length > 0) {
              linhas.sort((a, b) => {
                for (const { campo, ascending } of registro.ordenacoes) {
                  const va = String((a as unknown as Record<string, unknown>)[campo] ?? "");
                  const vb = String((b as unknown as Record<string, unknown>)[campo] ?? "");
                  const cmp = ascending ? va.localeCompare(vb) : vb.localeCompare(va);
                  if (cmp !== 0) return cmp;
                }
                return 0;
              });
            }
            if (registro.limite !== null) linhas = linhas.slice(0, registro.limite);
            const primeira = linhas[0] ?? null;
            return {
              data: primeira
                ? {
                    client_ip_address: primeira.client_ip_address,
                    client_user_agent: primeira.client_user_agent,
                  }
                : null,
              error: null,
            };
          },
        };
        return q;
      }
      const vazio = {
        select: () => vazio,
        eq: () => vazio,
        maybeSingle: async () => ({ data: null, error: null }),
      };
      return vazio;
    };
    return {
      admin: { from },
      get consultouCliques() {
        return consultouCliques;
      },
      get ultimaConsulta() {
        return ultimaConsulta;
      },
    };
  }

  it("casarClickRef e estamparOrigemDaPagina não gravam client_ip_address nem client_user_agent em source_metadata (K6)", async () => {
    const ipDoClique = "192.0.2.61";
    const uaDoClique = "NavegadorSintetico/1.0 (K6)";
    const clickBuilder = {
      select: () => clickBuilder,
      update: () => clickBuilder,
      eq: () => clickBuilder,
      is: () => clickBuilder,
      maybeSingle: async () => ({
        data: {
          utm: { utm_source: "ig", fbclid: "IwSinteticoK6" },
          created_at: "2026-11-20T12:00:00.000Z",
          client_ip_address: ipDoClique,
          client_user_agent: uaDoClique,
          query_raw: {
            utm_source: "ig",
            fbclid: "IwSinteticoK6",
            client_ip_address: ipDoClique,
            client_user_agent: uaDoClique,
          },
        },
        error: null,
      }),
    };
    const casado = await casarClickRef(
      { from: () => clickBuilder } as never,
      ORG,
      "K7M2P9",
      CONTATO,
    );
    expect(casado).not.toBeNull();

    let sourceMetadataEstampado: Record<string, unknown> | null = null;
    const rpcEstampa = vi.fn(
      async (_nome: string, args: { p_metadata: Record<string, unknown> }) => {
        sourceMetadataEstampado = args.p_metadata;
        return { error: null };
      },
    );
    await estamparOrigemDaPagina({ rpc: rpcEstampa } as never, ORG, CONTATO, {
      utm: casado!.utm,
      capturadaEm: "2026-11-20T12:01:00.000Z",
      cliqueEm: casado!.criadoEm,
      ...(casado!.cookiesDoPixel ? { cookiesDoPixel: casado!.cookiesDoPixel } : {}),
    });

    expect(rpcEstampa).toHaveBeenCalledTimes(1);
    expect(sourceMetadataEstampado).not.toBeNull();
    expect(sourceMetadataEstampado).toMatchObject({
      utm_source: "ig",
      fbclid: "IwSinteticoK6",
    });
    expect(sourceMetadataEstampado).not.toHaveProperty("client_ip_address");
    expect(sourceMetadataEstampado).not.toHaveProperty("client_user_agent");
    expect(JSON.stringify(sourceMetadataEstampado)).not.toContain(ipDoClique);
    expect(JSON.stringify(sourceMetadataEstampado)).not.toContain(uaDoClique);
  });

  it("lê IP e navegador do clique casado mais recente (com filtros, corte de idade, ordem tripla e limit 1) e chega a montarUserDataDaMeta e ao fio (K7)", async () => {
    const mock = adminComCliques({
      contato: contatoDaPagina("meta"),
      cliques: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          created_at: diasAtrasIso(2, 0),
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: diasAtrasIso(2, 60_000),
          client_ip_address: "192.0.2.10",
          client_user_agent: "NavegadorAntigo/1.0",
        },
        {
          id: "00000000-0000-4000-8000-000000000002",
          created_at: diasAtrasIso(1, 0),
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: diasAtrasIso(1, 60_000),
          client_ip_address: "2001:db8::20",
          client_user_agent: "NavegadorMaisRecente/2.0",
        },
        // Cliques de outra org ou outro contato com matched_at ainda mais novo ficam de fora.
        {
          id: "00000000-0000-4000-8000-000000000003",
          created_at: diasAtrasIso(0, -120_000),
          organization_id: "99999999-9999-4999-8999-999999999999",
          contact_id: CONTATO,
          matched_at: diasAtrasIso(0, -60_000),
          client_ip_address: "192.0.2.99",
          client_user_agent: "NavegadorOutraOrg/9.0",
        },
        {
          id: "00000000-0000-4000-8000-000000000004",
          created_at: diasAtrasIso(0, -120_000),
          organization_id: ORG,
          contact_id: "44444444-4444-4444-8444-444444444444",
          matched_at: diasAtrasIso(0, -30_000),
          client_ip_address: "192.0.2.98",
          client_user_agent: "NavegadorOutroContato/9.0",
        },
      ],
    });

    const r = await lerAtribuicao(mock.admin as never, ORG, CONTATO);
    expect(r.temAtribuicao).toBe(true);
    if (!r.temAtribuicao) return;
    expect(r.atribuicao.dadosDoContato?.ip).toBe("2001:db8::20");
    expect(r.atribuicao.dadosDoContato?.userAgent).toBe("NavegadorMaisRecente/2.0");

    // Confere explicitamente filtros, corte de 90 dias, ordem tripla determinística e limit 1.
    expect(mock.ultimaConsulta).toEqual({
      filtrosEq: [
        ["organization_id", ORG],
        ["contact_id", CONTATO],
      ],
      filtrosNot: [["matched_at", "is", null]],
      filtrosGte: [["created_at", expect.any(String)]],
      filtrosOr: ["client_ip_address.not.is.null,client_user_agent.not.is.null"],
      ordenacoes: [
        { campo: "matched_at", ascending: false },
        { campo: "created_at", ascending: false },
        { campo: "id", ascending: false },
      ],
      limite: 1,
    });

    // Prova direta em montarUserDataDaMeta com IP e navegador escolhidos na etapa.
    const userDataDireto = montarUserDataDaMeta(
      ["ph", "client_ip_address", "client_user_agent"],
      r.atribuicao.dadosDoContato,
    );
    expect(userDataDireto.client_ip_address).toBe("2001:db8::20");
    expect(userDataDireto.client_user_agent).toBe("NavegadorMaisRecente/2.0");
    expect(userDataDireto.ph).toEqual([INTERNOS.hash("5511988887777")]);

    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));
    const envio = await transporteMeta.enviar(
      { datasetId: "123", accessToken: "tok", testEventCode: null },
      {
        organizationId: ORG,
        leadId: LEAD,
        evento: "Purchase",
        eventoId: `${LEAD}:Purchase`,
        ocorridoEm: new Date(),
        cliqueDeOrigem: r.atribuicao.cliqueDeOrigem,
        telefone: r.atribuicao.telefone,
        dadosDoContato: r.atribuicao.dadosDoContato,
        identificadores: ["ph", "client_ip_address", "client_user_agent"],
        valorCentavos: 199_00,
        moeda: "BRL",
      },
    );
    expect(envio.tipo).toBe("ok");
    const ev = corpoEnviado(spy);
    expect(ev.user_data.client_ip_address).toBe("2001:db8::20");
    expect(ev.user_data.client_user_agent).toBe("NavegadorMaisRecente/2.0");
  });

  it("desempata matched_at igual por created_at desc e depois por id desc, e pula clique casado sem IP nem navegador (K7)", async () => {
    const empatePorCreatedAt = adminComCliques({
      contato: contatoDaPagina("meta"),
      cliques: [
        {
          id: "00000000-0000-4000-8000-000000000009",
          created_at: diasAtrasIso(2, 0),
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: diasAtrasIso(1, 0),
          client_ip_address: "192.0.2.11",
          client_user_agent: "NavegadorCriadoAntes/1.0",
        },
        {
          id: "00000000-0000-4000-8000-000000000001",
          created_at: diasAtrasIso(2, 1_800_000),
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: diasAtrasIso(1, 0),
          client_ip_address: "192.0.2.12",
          client_user_agent: "NavegadorCriadoDepois/1.0",
        },
      ],
    });
    const r1 = await lerAtribuicao(empatePorCreatedAt.admin as never, ORG, CONTATO);
    expect(r1.temAtribuicao && r1.atribuicao.dadosDoContato?.ip).toBe("192.0.2.12");

    const empatePorId = adminComCliques({
      contato: contatoDaPagina("meta"),
      cliques: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          created_at: diasAtrasIso(2, 1_800_000),
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: diasAtrasIso(1, 0),
          client_ip_address: "192.0.2.13",
          client_user_agent: "NavegadorIdMenor/1.0",
        },
        {
          id: "00000000-0000-4000-8000-000000000009",
          created_at: diasAtrasIso(2, 1_800_000),
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: diasAtrasIso(1, 0),
          client_ip_address: "192.0.2.14",
          client_user_agent: "NavegadorIdMaior/1.0",
        },
      ],
    });
    const r2 = await lerAtribuicao(empatePorId.admin as never, ORG, CONTATO);
    expect(r2.temAtribuicao && r2.atribuicao.dadosDoContato?.ip).toBe("192.0.2.14");

    // Mais recente sem IP nem navegador (ex.: ambos descartados) é pulado pelo filtro .or(...)
    // e o anterior casado que tem identidade vence.
    const maisRecenteSemIdentidade = adminComCliques({
      contato: contatoDaPagina("meta"),
      cliques: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          created_at: diasAtrasIso(2, 0),
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: diasAtrasIso(2, 60_000),
          client_ip_address: "192.0.2.15",
          client_user_agent: "NavegadorComIdentidade/1.0",
        },
        {
          id: "00000000-0000-4000-8000-000000000002",
          created_at: diasAtrasIso(1, 0),
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: diasAtrasIso(1, 60_000),
          client_ip_address: null,
          client_user_agent: null,
        },
      ],
    });
    const r3 = await lerAtribuicao(maisRecenteSemIdentidade.admin as never, ORG, CONTATO);
    expect(r3.temAtribuicao && r3.atribuicao.dadosDoContato?.ip).toBe("192.0.2.15");
    expect(r3.temAtribuicao && r3.atribuicao.dadosDoContato?.userAgent).toBe(
      "NavegadorComIdentidade/1.0",
    );
  });

  it("só reservado (i): contato com origem_inferida_por = 'horario' fica sem atribuição e nem consulta cliques (K7)", async () => {
    const base = contatoDaPagina("meta");
    const mock = adminComCliques({
      contato: {
        ...base,
        source_metadata: { ...base.source_metadata, origem_inferida_por: "horario" },
      },
      cliques: [
        {
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: null,
          client_ip_address: "192.0.2.70",
          client_user_agent: "NavegadorHorario/1.0",
        },
      ],
    });

    const r = await lerAtribuicao(mock.admin as never, ORG, CONTATO);
    expect(r).toEqual({ temAtribuicao: false, motivo: "sem_atribuicao" });
    expect(mock.consultouCliques).toBe(0);
  });

  it("só reservado (ii): sem origem_inferida_por, só o filtro matched_at is not null impede ler clique reservado (K7)", async () => {
    const soReservado = adminComCliques({
      contato: contatoDaPagina("meta"),
      cliques: [
        {
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: null,
          client_ip_address: "192.0.2.71",
          client_user_agent: "NavegadorReservado/1.0",
        },
      ],
    });
    const r1 = await lerAtribuicao(soReservado.admin as never, ORG, CONTATO);
    expect(r1.temAtribuicao).toBe(true);
    if (!r1.temAtribuicao) return;
    expect(r1.atribuicao.dadosDoContato?.ip).toBeNull();
    expect(r1.atribuicao.dadosDoContato?.userAgent).toBeNull();

    const casadoMaisReservado = adminComCliques({
      contato: contatoDaPagina("meta"),
      cliques: [
        {
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: null,
          client_ip_address: "192.0.2.72",
          client_user_agent: "NavegadorReservado/1.0",
        },
        {
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: "2026-11-20T10:00:00.000Z",
          client_ip_address: "192.0.2.73",
          client_user_agent: "NavegadorCasado/1.0",
        },
      ],
    });
    const r2 = await lerAtribuicao(casadoMaisReservado.admin as never, ORG, CONTATO);
    expect(r2.temAtribuicao).toBe(true);
    if (!r2.temAtribuicao) return;
    expect(r2.atribuicao.dadosDoContato?.ip).toBe("192.0.2.73");
    expect(r2.atribuicao.dadosDoContato?.userAgent).toBe("NavegadorCasado/1.0");
  });

  it("SÓ o ramo Meta de página/ref lê meta_ads_click_refs — CTWA e Google não consultam a tabela (K7)", async () => {
    const ctwa = adminComCliques({
      contato: {
        phone_number: "+55 (11) 98888-7777",
        source_metadata: { ad_platform: "meta_ads", ad_source_id: "CTWA_CLID_123" },
      },
      cliques: [
        {
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: "2026-11-20T12:00:00.000Z",
          client_ip_address: "192.0.2.81",
          client_user_agent: "NavegadorNaoDeveEntrar/1.0",
        },
      ],
    });
    const rCtwa = await lerAtribuicao(ctwa.admin as never, ORG, CONTATO);
    expect(rCtwa.temAtribuicao).toBe(true);
    if (rCtwa.temAtribuicao) {
      expect(rCtwa.atribuicao.dadosDoContato?.ip).toBeNull();
      expect(rCtwa.atribuicao.dadosDoContato?.userAgent).toBeNull();
    }
    expect(ctwa.consultouCliques).toBe(0);

    const google = adminComCliques({
      contato: {
        phone_number: "+55 (11) 98888-7777",
        source_metadata: { ad_platform: "google_ads", ad_source_id: "gclid-sintetico-1" },
      },
      cliques: [
        {
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: "2026-11-20T12:00:00.000Z",
          client_ip_address: "192.0.2.82",
          client_user_agent: "NavegadorNaoDeveEntrar/1.0",
        },
      ],
    });
    const rGoogle = await lerAtribuicao(google.admin as never, ORG, CONTATO);
    expect(rGoogle.temAtribuicao).toBe(true);
    if (rGoogle.temAtribuicao) {
      expect(rGoogle.atribuicao.dadosDoContato?.ip).toBeNull();
      expect(rGoogle.atribuicao.dadosDoContato?.userAgent).toBeNull();
    }
    expect(google.consultouCliques).toBe(0);
  });

  it("IP e navegador saem em PAR do mesmo clique — campo que faltar fica ausente, sem completar pela ficha nem por outro clique (K7)", async () => {
    const contatoComFallback = {
      phone_number: "+55 (11) 98888-7777",
      source_metadata: {
        ad_platform: "site",
        ad_source_id: null,
        origem: "site",
        utm_source: "meta",
        client_ip_address: "192.0.2.90",
        client_user_agent: "NavegadorDoMetadata/0.9",
      },
    };

    const soIpNoMaisRecente = adminComCliques({
      contato: contatoComFallback,
      cliques: [
        {
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: "2026-11-20T10:00:00.000Z",
          client_ip_address: "192.0.2.10",
          client_user_agent: "NavegadorAntigo/1.0",
        },
        {
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: "2026-11-20T12:00:00.000Z",
          client_ip_address: "192.0.2.20",
          client_user_agent: null,
        },
      ],
    });
    const r1 = await lerAtribuicao(soIpNoMaisRecente.admin as never, ORG, CONTATO);
    expect(r1.temAtribuicao).toBe(true);
    if (!r1.temAtribuicao) return;
    expect(r1.atribuicao.dadosDoContato?.ip).toBe("192.0.2.20");
    expect(r1.atribuicao.dadosDoContato?.userAgent).toBeNull();

    const soUaNoMaisRecente = adminComCliques({
      contato: contatoComFallback,
      cliques: [
        {
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: "2026-11-20T12:00:00.000Z",
          client_ip_address: null,
          client_user_agent: "NavegadorNovo/2.0",
        },
      ],
    });
    const r2 = await lerAtribuicao(soUaNoMaisRecente.admin as never, ORG, CONTATO);
    expect(r2.temAtribuicao).toBe(true);
    if (!r2.temAtribuicao) return;
    expect(r2.atribuicao.dadosDoContato?.ip).toBeNull();
    expect(r2.atribuicao.dadosDoContato?.userAgent).toBe("NavegadorNovo/2.0");
  });

  it("sem nenhum clique com identidade (nenhum clique ou todos já redigidos), preserva fallback de source_metadata (K7)", async () => {
    const contatoComFallback = {
      phone_number: "+55 (11) 98888-7777",
      source_metadata: {
        ad_platform: "site",
        ad_source_id: null,
        origem: "site",
        utm_source: "meta",
        client_ip_address: "192.0.2.80",
        client_user_agent: "NavegadorDoMetadata/1.0",
      },
    };

    const semClique = adminComCliques({ contato: contatoComFallback, cliques: [] });
    const r1 = await lerAtribuicao(semClique.admin as never, ORG, CONTATO);
    expect(r1.temAtribuicao && r1.atribuicao.dadosDoContato?.ip).toBe("192.0.2.80");
    expect(r1.temAtribuicao && r1.atribuicao.dadosDoContato?.userAgent).toBe(
      "NavegadorDoMetadata/1.0",
    );

    const todosRedigidos = adminComCliques({
      contato: contatoComFallback,
      cliques: [
        {
          organization_id: ORG,
          contact_id: CONTATO,
          matched_at: "2026-11-20T12:00:00.000Z",
          client_ip_address: null,
          client_user_agent: null,
        },
      ],
    });
    const r2 = await lerAtribuicao(todosRedigidos.admin as never, ORG, CONTATO);
    expect(r2.temAtribuicao && r2.atribuicao.dadosDoContato?.ip).toBe("192.0.2.80");
    expect(r2.temAtribuicao && r2.atribuicao.dadosDoContato?.userAgent).toBe(
      "NavegadorDoMetadata/1.0",
    );
  });

  it.each([
    ["anonimizado", { is_anonymized: true }],
    ["bloqueado", { is_blocked: true }],
    ["contato pessoal", { is_personal: true }],
    ["recusou marketing", { consent: { marketing: { declined_at: "2026-11-20T10:00:00.000Z" } } }],
  ])(
    "contato restringido (%s) nunca leva IP nem navegador do clique (K7)",
    async (_motivo, restricao) => {
      const mock = adminComCliques({
        contato: { ...contatoDaPagina("meta"), ...restricao },
        cliques: [
          {
            organization_id: ORG,
            contact_id: CONTATO,
            matched_at: "2026-11-20T12:00:00.000Z",
            client_ip_address: "192.0.2.66",
            client_user_agent: "NavegadorRestrito/1.0",
          },
        ],
      });

      const r = await lerAtribuicao(mock.admin as never, ORG, CONTATO);
      expect(r.temAtribuicao).toBe(true);
      if (!r.temAtribuicao) return;
      expect(r.atribuicao.dadosDoContato).toEqual({ telefone: "5511988887777" });
      expect(mock.consultouCliques).toBe(0);
    },
  );

  it("erro de leitura na tabela de cliques não derruba o envio e nunca loga IP nem navegador (K7/K9)", async () => {
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});

    for (const erroCliques of [
      { code: "08006", message: "falha perto de 192.0.2.77 NavegadorSecreto/1.0" },
      new Error("timeout 192.0.2.77 NavegadorSecreto/1.0"),
    ]) {
      warnSpy.mockClear();
      errorSpy.mockClear();
      const mock = adminComCliques({
        contato: contatoDaPagina("meta"),
        erroCliques,
      });

      const r = await lerAtribuicao(mock.admin as never, ORG, CONTATO);
      expect(r.temAtribuicao).toBe(true);
      if (!r.temAtribuicao) return;
      expect(r.atribuicao.dadosDoContato?.ip).toBeNull();
      expect(r.atribuicao.dadosDoContato?.userAgent).toBeNull();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const tudoLogado = JSON.stringify([...warnSpy.mock.calls, ...errorSpy.mock.calls]);
      expect(tudoLogado).not.toContain("192.0.2.77");
      expect(tudoLogado).not.toContain("NavegadorSecreto/1.0");
    }
  });

  it("não usa identidade de clique com mais de 90 dias mesmo ainda preenchido; aceita 89 dias e fronteira exata de 90 dias, descarta 91 dias e cai na ficha (K7-bis)", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-09T12:00:00.000Z"));

      // Só clique de 91 dias ainda preenchido (ex.: entre rodadas do cron ou resto de lote) →
      // ignorado; sem identidade elegível no clique, cai no que source_metadata já trazia.
      const base = contatoDaPagina("meta");
      const soVencidoComFallback = adminComCliques({
        contato: {
          ...base,
          source_metadata: {
            ...base.source_metadata,
            client_ip_address: "192.0.2.88",
            client_user_agent: "NavegadorDaFicha/1.0",
          },
        },
        cliques: [
          {
            id: "00000000-0000-4000-8000-000000000091",
            created_at: diasAtrasIso(91),
            organization_id: ORG,
            contact_id: CONTATO,
            matched_at: diasAtrasIso(1),
            client_ip_address: "192.0.2.91",
            client_user_agent: "NavegadorVencido91d/1.0",
          },
        ],
      });
      const rVencido = await lerAtribuicao(soVencidoComFallback.admin as never, ORG, CONTATO);
      expect(rVencido.temAtribuicao).toBe(true);
      if (!rVencido.temAtribuicao) return;
      expect(rVencido.atribuicao.dadosDoContato?.ip).toBe("192.0.2.88");
      expect(rVencido.atribuicao.dadosDoContato?.userAgent).toBe("NavegadorDaFicha/1.0");

      // Fronteira exata de 90 dias (created_at === now - 90d) → aceita (>= o corte, espelhando `<` do expurgo).
      const fronteira90 = adminComCliques({
        contato: contatoDaPagina("meta"),
        cliques: [
          {
            id: "00000000-0000-4000-8000-000000000090",
            created_at: diasAtrasIso(90),
            organization_id: ORG,
            contact_id: CONTATO,
            matched_at: diasAtrasIso(1),
            client_ip_address: "192.0.2.90",
            client_user_agent: "NavegadorFronteira90d/1.0",
          },
        ],
      });
      const r90 = await lerAtribuicao(fronteira90.admin as never, ORG, CONTATO);
      expect(r90.temAtribuicao).toBe(true);
      if (!r90.temAtribuicao) return;
      expect(r90.atribuicao.dadosDoContato?.ip).toBe("192.0.2.90");
      expect(r90.atribuicao.dadosDoContato?.userAgent).toBe("NavegadorFronteira90d/1.0");

      // Clique de 89 dias ainda preenchido convive com um de 91 dias (mesmo com matched_at mais novo):
      // o de 91 dias fica fora pelo corte de created_at e o de 89 dias entra.
      const ambos = adminComCliques({
        contato: contatoDaPagina("meta"),
        cliques: [
          {
            id: "00000000-0000-4000-8000-000000000091",
            created_at: diasAtrasIso(91),
            organization_id: ORG,
            contact_id: CONTATO,
            matched_at: diasAtrasIso(0, -60_000),
            client_ip_address: "192.0.2.91",
            client_user_agent: "NavegadorVencido91d/1.0",
          },
          {
            id: "00000000-0000-4000-8000-000000000089",
            created_at: diasAtrasIso(89),
            organization_id: ORG,
            contact_id: CONTATO,
            matched_at: diasAtrasIso(2),
            client_ip_address: "2001:db8::89",
            client_user_agent: "NavegadorDentro89d/1.0",
          },
        ],
      });
      const rAmbos = await lerAtribuicao(ambos.admin as never, ORG, CONTATO);
      expect(rAmbos.temAtribuicao).toBe(true);
      if (!rAmbos.temAtribuicao) return;
      expect(rAmbos.atribuicao.dadosDoContato?.ip).toBe("2001:db8::89");
      expect(rAmbos.atribuicao.dadosDoContato?.userAgent).toBe("NavegadorDentro89d/1.0");
    } finally {
      vi.useRealTimers();
    }
  });

  it("redige IP, navegador (literal com metacaracteres), fbc e fbp ANTES do slice(0, 400) em 4xx, 429 e 5xx, sem trocar vazio/ausente (K9-bis)", async () => {
    const ipEnviado = "2001:db8::42";
    // Metacaracteres de RegExp propositais: ( ) + . / [ ] * ? ^ $
    const uaEnviado = "Mozilla/5.0 (Linux; Android 14; +Test.*[a-z]?^$) AppleWebKit/537.36";
    const fbcEnviado = "fb.1.1700000000123.IwSinteticoK9bis";
    const fbpEnviado = "fb.1.1700000000123.9876543210";

    const conversaoBase = {
      organizationId: ORG,
      leadId: LEAD,
      evento: "Purchase" as const,
      eventoId: `${LEAD}:Purchase`,
      ocorridoEm: new Date(),
      cliqueDeOrigem: "",
      telefone: "5511988887777",
      identidadeDoNavegador: { fbc: fbcEnviado, fbp: fbpEnviado },
      dadosDoContato: {
        telefone: "5511988887777",
        ip: ipEnviado,
        userAgent: uaEnviado,
        fbc: fbcEnviado,
        fbp: fbpEnviado,
      },
      identificadores: ["ph", "fbc", "fbp", "client_ip_address", "client_user_agent"] as const,
      valorCentavos: 199_00,
      moeda: "BRL",
    };
    const credencial = { datasetId: "123", accessToken: "tok", testEventCode: null };

    // 1) Recusa 400 em JSON refletindo todos os quatro valores (inclusive repetidos e IPv6 em maiúsculas).
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 100,
            message: `Invalid user_data ip=${ipEnviado} fbc=${fbcEnviado}`,
            error_user_title: `ua=${uaEnviado}`,
            error_user_msg: `fbp=${fbpEnviado} repeat_ip=${ipEnviado.toUpperCase()}`,
          },
        }),
        { status: 400 },
      ),
    );
    const r400 = await transporteMeta.enviar(credencial, {
      ...conversaoBase,
      identificadores: [...conversaoBase.identificadores],
    });
    expect(r400.tipo).toBe("permanente");
    if (r400.tipo !== "ok") {
      expect(r400.detalhe).toContain("[redigido]");
      expect(r400.detalhe.toLowerCase()).not.toContain(ipEnviado.toLowerCase());
      expect(r400.detalhe).not.toContain(uaEnviado);
      expect(r400.detalhe).not.toContain("AppleWebKit");
      expect(r400.detalhe).not.toContain(fbcEnviado);
      expect(r400.detalhe).not.toContain(fbpEnviado);
    }

    // 2) Armadilha (a): navegador longo posicionado na fronteira do corte de 400 caracteres em 500 texto cru.
    // Sem redigir ANTES do slice(0, 400), sobraria um pedaço do navegador cortado ao meio no fim.
    const prefixo = "gateway_err ".repeat(31); // 372 chars -> uaEnviado atravessa a marca 400
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        `${prefixo}ua=${uaEnviado} ip=${ipEnviado} fbc=${fbcEnviado} fbp=${fbpEnviado}`,
        { status: 500 },
      ),
    );
    const r500 = await transporteMeta.enviar(credencial, {
      ...conversaoBase,
      identificadores: [...conversaoBase.identificadores],
    });
    expect(r500.tipo).toBe("transitorio");
    if (r500.tipo !== "ok") {
      expect(r500.detalhe).toMatch(/^500: /);
      expect(r500.detalhe).toContain("[redigido]");
      expect(r500.detalhe).not.toContain("Mozilla/5.0");
      expect(r500.detalhe).not.toContain("Android 14");
      expect(r500.detalhe.toLowerCase()).not.toContain(ipEnviado.toLowerCase());
      expect(r500.detalhe).not.toContain(fbcEnviado);
      expect(r500.detalhe).not.toContain(fbpEnviado);
    }

    // 3) 429 (status na frente -> transitorio) refletindo todos os quatro valores.
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        `rate_limited ip=${ipEnviado} ua=${uaEnviado} fbc=${fbcEnviado} fbp=${fbpEnviado}`,
        { status: 429 },
      ),
    );
    const r429 = await transporteMeta.enviar(credencial, {
      ...conversaoBase,
      identificadores: [...conversaoBase.identificadores],
    });
    expect(r429.tipo).toBe("transitorio");
    if (r429.tipo !== "ok") {
      expect(r429.detalhe).toMatch(/^429: /);
      expect(r429.detalhe).toContain("[redigido]");
      expect(r429.detalhe.toLowerCase()).not.toContain(ipEnviado.toLowerCase());
      expect(r429.detalhe).not.toContain("Mozilla/5.0");
      expect(r429.detalhe).not.toContain(fbcEnviado);
      expect(r429.detalhe).not.toContain(fbpEnviado);
    }

    // 4) Throttle 400 (code 613 -> transitorio) refletindo os quatro valores.
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 613,
            message: `Calls throttled for ${ipEnviado} / ${uaEnviado} / ${fbcEnviado} / ${fbpEnviado}`,
          },
        }),
        { status: 400 },
      ),
    );
    const r613 = await transporteMeta.enviar(credencial, {
      ...conversaoBase,
      identificadores: [...conversaoBase.identificadores],
    });
    expect(r613.tipo).toBe("transitorio");
    if (r613.tipo !== "ok") {
      expect(r613.detalhe).toContain("[redigido]");
      expect(r613.detalhe.toLowerCase()).not.toContain(ipEnviado.toLowerCase());
      expect(r613.detalhe).not.toContain("Mozilla/5.0");
      expect(r613.detalhe).not.toContain(fbcEnviado);
      expect(r613.detalhe).not.toContain(fbpEnviado);
    }

    // 5) Armadilha (c): valores ausentes ou vazios não corrompem a mensagem (não espalham [redigido]).
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: 100, message: "Invalid parameter" } }), {
        status: 400,
      }),
    );
    const rVazio = await transporteMeta.enviar(credencial, {
      ...conversaoBase,
      identidadeDoNavegador: { fbc: "", fbp: "   " },
      dadosDoContato: {
        telefone: "5511988887777",
        ip: "",
        userAgent: null,
        fbc: null,
        fbp: "",
      },
      identificadores: [...conversaoBase.identificadores],
    });
    expect(rVazio).toEqual({ tipo: "permanente", detalhe: "Invalid parameter" });
  });

  it("U18: quando a ficha TEM IP e navegador e a leitura do clique ERRA, o envio sai SEM IP e SEM navegador (K7)", async () => {
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const base = contatoDaPagina("meta");
      const contatoComIdentidadeNaFicha = {
        ...base,
        source_metadata: {
          ...base.source_metadata,
          client_ip_address: "192.0.2.84",
          client_user_agent: "NavegadorDaFichaU18/1.0",
        },
      };

      for (const erroCliques of [
        { code: "08006", message: "erro de leitura" },
        new Error("timeout na tabela de cliques"),
      ]) {
        const mock = adminComCliques({
          contato: contatoComIdentidadeNaFicha,
          erroCliques,
        });
        const r = await lerAtribuicao(mock.admin as never, ORG, CONTATO);
        expect(r.temAtribuicao).toBe(true);
        if (!r.temAtribuicao) return;
        expect(r.atribuicao.dadosDoContato?.ip).toBeNull();
        expect(r.atribuicao.dadosDoContato?.userAgent).toBeNull();

        const fetchSpy = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValueOnce(new Response('{"events_received":1}', { status: 200 }));
        const envio = await transporteMeta.enviar(
          { datasetId: "123", accessToken: "tok", testEventCode: null },
          {
            organizationId: ORG,
            leadId: LEAD,
            evento: "Purchase",
            eventoId: `${LEAD}:Purchase`,
            ocorridoEm: new Date(),
            cliqueDeOrigem: r.atribuicao.cliqueDeOrigem,
            telefone: r.atribuicao.telefone,
            dadosDoContato: r.atribuicao.dadosDoContato,
            identificadores: ["ph", "client_ip_address", "client_user_agent"],
            valorCentavos: 199_00,
            moeda: "BRL",
          },
        );
        expect(envio.tipo).toBe("ok");
        const ev = corpoEnviado(fetchSpy);
        expect(ev.user_data).not.toHaveProperty("client_ip_address");
        expect(ev.user_data).not.toHaveProperty("client_user_agent");
      }
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("redige TODAS as ocorrências repetidas do mesmo valor em message e error_user_msg (replaceAll, não replace) (K9-bis)", async () => {
    const ipEnviado = "192.0.2.42";
    const uaEnviado = "NavegadorRepetido/1.0 (Linux)";
    const fbcEnviado = "fb.1.1700000000123.IwRepetido";
    const fbpEnviado = "fb.1.1700000000123.4242424242";

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 100,
            message: `ip=${ipEnviado} e de novo ${ipEnviado}; ua=${uaEnviado} / ${uaEnviado}`,
            error_user_msg: `ip=${ipEnviado}; fbc=${fbcEnviado} ${fbcEnviado}; fbp=${fbpEnviado} ${fbpEnviado}`,
          },
        }),
        { status: 400 },
      ),
    );
    const res = await transporteMeta.enviar(
      { datasetId: "123", accessToken: "tok", testEventCode: null },
      {
        organizationId: ORG,
        leadId: LEAD,
        evento: "Purchase",
        eventoId: `${LEAD}:Purchase`,
        ocorridoEm: new Date(),
        cliqueDeOrigem: "",
        telefone: "5511988887777",
        identidadeDoNavegador: { fbc: fbcEnviado, fbp: fbpEnviado },
        dadosDoContato: {
          telefone: "5511988887777",
          ip: ipEnviado,
          userAgent: uaEnviado,
          fbc: fbcEnviado,
          fbp: fbpEnviado,
        },
        identificadores: ["ph", "fbc", "fbp", "client_ip_address", "client_user_agent"],
        valorCentavos: 199_00,
        moeda: "BRL",
      },
    );
    expect(res.tipo).toBe("permanente");
    if (res.tipo !== "ok") {
      expect(res.detalhe).not.toContain(ipEnviado);
      expect(res.detalhe).not.toContain(uaEnviado);
      expect(res.detalhe).not.toContain(fbcEnviado);
      expect(res.detalhe).not.toContain(fbpEnviado);
      // 3x IP + 2x UA + 2x fbc + 2x fbp = 9 ocorrências redigidas.
      expect(res.detalhe.match(/\[redigido\]/g)?.length).toBe(9);
    }
  });

  it("logger.warn de envio recusado não registra IP, navegador, fbc, fbp nem o texto remoto (K9)", async () => {
    const infoSpy = vi.spyOn(logger, "info").mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    const debugSpy = vi.spyOn(logger, "debug").mockImplementation(() => {});
    try {
      const ipEnviado = "192.0.2.43";
      const uaEnviado = "NavegadorLogRecusa/1.0";
      const fbcEnviado = "fb.1.1700000000123.IwLogRecusa";
      const fbpEnviado = "fb.1.1700000000123.4343434343";
      const marcadorRemoto = "MARCADOR_TEXTO_REMOTO_META_9981";

      const conversao = {
        organizationId: ORG,
        leadId: LEAD,
        evento: "Purchase" as const,
        eventoId: `${LEAD}:Purchase`,
        ocorridoEm: new Date(),
        cliqueDeOrigem: "",
        telefone: "5511988887777",
        identidadeDoNavegador: { fbc: fbcEnviado, fbp: fbpEnviado },
        dadosDoContato: {
          telefone: "5511988887777",
          ip: ipEnviado,
          userAgent: uaEnviado,
          fbc: fbcEnviado,
          fbp: fbpEnviado,
        },
        identificadores: ["ph", "fbc", "fbp", "client_ip_address", "client_user_agent"],
        valorCentavos: 199_00,
        moeda: "BRL",
      };
      const credencial = { datasetId: "123", accessToken: "tok", testEventCode: null };

      // 1) Recusa JSON 400
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 100,
              message: `${marcadorRemoto} ${ipEnviado} ${uaEnviado} ${fbcEnviado} ${fbpEnviado}`,
            },
          }),
          { status: 400 },
        ),
      );
      await transporteMeta.enviar(credencial, conversao);

      // 2) Recusa texto cru 500
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(`${marcadorRemoto} ${ipEnviado} ${uaEnviado} ${fbcEnviado} ${fbpEnviado}`, {
          status: 500,
        }),
      );
      await transporteMeta.enviar(credencial, conversao);

      expect(warnSpy).toHaveBeenCalledTimes(2);
      expect(warnSpy).toHaveBeenCalledWith("[conversoes.meta] envio recusado", expect.any(Object));
      const tudoLogado = JSON.stringify([
        ...infoSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errorSpy.mock.calls,
        ...debugSpy.mock.calls,
      ]);
      expect(tudoLogado).not.toContain(ipEnviado);
      expect(tudoLogado).not.toContain(uaEnviado);
      expect(tudoLogado).not.toContain(fbcEnviado);
      expect(tudoLogado).not.toContain(fbpEnviado);
      expect(tudoLogado).not.toContain(marcadorRemoto);
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
      debugSpy.mockRestore();
    }
  });

  it("erro de rede no catch do fetch redige IP, navegador, fbc e fbp antes de devolver o detalhe (K9-bis)", async () => {
    const ipEnviado = "192.0.2.44";
    const uaEnviado = "NavegadorCatchFetch/1.0 (Linux; +Test)";
    const fbcEnviado = "fb.1.1700000000123.IwCatchFetch";
    const fbpEnviado = "fb.1.1700000000123.4444444444";

    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(
      new Error(
        `socket hang up ip=${ipEnviado} ua=${uaEnviado} fbc=${fbcEnviado} fbp=${fbpEnviado}`,
      ),
    );
    const res = await transporteMeta.enviar(
      { datasetId: "123", accessToken: "tok", testEventCode: null },
      {
        organizationId: ORG,
        leadId: LEAD,
        evento: "Purchase",
        eventoId: `${LEAD}:Purchase`,
        ocorridoEm: new Date(),
        cliqueDeOrigem: "",
        telefone: "5511988887777",
        identidadeDoNavegador: { fbc: fbcEnviado, fbp: fbpEnviado },
        dadosDoContato: {
          telefone: "5511988887777",
          ip: ipEnviado,
          userAgent: uaEnviado,
          fbc: fbcEnviado,
          fbp: fbpEnviado,
        },
        identificadores: ["ph", "fbc", "fbp", "client_ip_address", "client_user_agent"],
        valorCentavos: 199_00,
        moeda: "BRL",
      },
    );
    expect(res.tipo).toBe("transitorio");
    if (res.tipo !== "ok") {
      expect(res.detalhe).toContain("[redigido]");
      expect(res.detalhe).not.toContain(ipEnviado);
      expect(res.detalhe).not.toContain(uaEnviado);
      expect(res.detalhe).not.toContain(fbcEnviado);
      expect(res.detalhe).not.toContain(fbpEnviado);
    }
  });

  it("JSON sem campos de texto (message numérico/objeto com escapes \\u002e e \\/, ou sem error) usa detalhe local; não-JSON redige encodeURIComponent; todo detalhe remoto corta em 400 (K9-ter/K9-quater)", async () => {
    const ipEnviado = "192.0.2.45";
    const ipV6Enviado = "2001:db8::45";
    const uaEnviado = "NavegadorK9Quater/1.0 (Linux; Test)";
    const fbcEnviado = "fb.1.1700000000123.IwK9Quater";
    const fbpEnviado = "fb.1.1700000000123.4545454545";

    const credencial = { datasetId: "123", accessToken: "tok", testEventCode: null };
    const conversao = {
      organizationId: ORG,
      leadId: LEAD,
      evento: "Purchase" as const,
      eventoId: `${LEAD}:Purchase`,
      ocorridoEm: new Date(),
      cliqueDeOrigem: "",
      telefone: "5511988887777",
      identidadeDoNavegador: { fbc: fbcEnviado, fbp: fbpEnviado },
      dadosDoContato: {
        telefone: "5511988887777",
        ip: ipEnviado,
        userAgent: uaEnviado,
        fbc: fbcEnviado,
        fbp: fbpEnviado,
      },
      identificadores: ["ph", "fbc", "fbp", "client_ip_address", "client_user_agent"],
      valorCentavos: 199_00,
      moeda: "BRL",
    };

    // 1) 429 e 500 com error.message numérico ou objeto contendo escapes JSON equivalentes
    // (`\u002e` no IP e `\/` no navegador): corpo JSON NUNCA vira detalhe bruto; sai detalhe local.
    const corpoJsonEscapes500 =
      '{"error":{"code":2,"message":{"ip":"192\\u002e0\\u002e2\\u002e45","ua":"NavegadorK9Quater\\/1.0 (Linux; Test)","fbc":"fb\\u002e1\\u002e1700000000123\\u002eIwK9Quater"}}}';
    const corpoJsonEscapes429 =
      '{"error":{"code":613,"message":{"ip":"192\\u002e0\\u002e2\\u002e45","ua":"NavegadorK9Quater\\/1.0 (Linux; Test)"}}}';
    const casosJsonSemTexto: Array<{
      status: number;
      corpoBruto: string;
      codigoEsperado: number | null;
    }> = [
      {
        status: 429,
        corpoBruto: JSON.stringify({ error: { code: 613, message: 12345, detail: ipEnviado } }),
        codigoEsperado: 613,
      },
      {
        status: 500,
        corpoBruto: JSON.stringify({ error: { code: 1, message: 999, ua: uaEnviado } }),
        codigoEsperado: 1,
      },
      {
        status: 429,
        corpoBruto: corpoJsonEscapes429,
        codigoEsperado: 613,
      },
      {
        status: 500,
        corpoBruto: corpoJsonEscapes500,
        codigoEsperado: 2,
      },
      // JSON válido sem campo `error`
      {
        status: 500,
        corpoBruto:
          '{"ok":false,"ip":"192\\u002e0\\u002e2\\u002e45","ua":"NavegadorK9Quater\\/1.0 (Linux; Test)"}',
        codigoEsperado: null,
      },
    ];

    for (const { status, corpoBruto, codigoEsperado } of casosJsonSemTexto) {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(corpoBruto, { status }));
      const res = await transporteMeta.enviar(credencial, conversao);
      expect(res.tipo).toBe("transitorio");
      if (res.tipo !== "ok") {
        const detalheEsperado =
          codigoEsperado !== null
            ? `${status}: A Meta respondeu HTTP ${status} sem mensagem de texto (código ${codigoEsperado})`
            : `${status}: A Meta respondeu HTTP ${status} sem mensagem de texto`;
        expect(res.detalhe).toBe(detalheEsperado);
        // Garante também que nenhum pedaço do detalhe pode ser decodificado via JSON.parse
        // recuperando IP, navegador, fbc ou fbp (ex.: `\u002e` ou `\/`).
        const inicioJson = res.detalhe.indexOf("{");
        if (inicioJson >= 0) {
          const decodificado = JSON.stringify(JSON.parse(res.detalhe.slice(inicioJson)));
          expect(decodificado).not.toContain(ipEnviado);
          expect(decodificado).not.toContain(uaEnviado);
        }
        expect(res.detalhe).not.toContain(ipEnviado);
        expect(res.detalhe).not.toContain("\\u002e");
        expect(res.detalhe).not.toContain(uaEnviado);
        expect(res.detalhe).not.toContain("NavegadorK9Quater");
        expect(res.detalhe).not.toContain(fbcEnviado);
        expect(res.detalhe).not.toContain(fbpEnviado);
        expect(res.detalhe).not.toContain("{");
      }
    }

    // JSON 400 com `error.message` string contendo escapes `\u002e` e `\/` no fio:
    // JSON.parse decodifica para a string real e a redação troca tudo por [redigido].
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        '{"error":{"code":100,"message":"Parametro invalido ip=192\\u002e0\\u002e2\\u002e45 ua=NavegadorK9Quater\\/1.0 (Linux; Test)"}}',
        { status: 400 },
      ),
    );
    const r400StringEscapes = await transporteMeta.enviar(credencial, conversao);
    expect(r400StringEscapes.tipo).toBe("permanente");
    if (r400StringEscapes.tipo !== "ok") {
      expect(r400StringEscapes.detalhe).toBe("Parametro invalido ip=[redigido] ua=[redigido]");
      expect(r400StringEscapes.detalhe).not.toContain(ipEnviado);
      expect(r400StringEscapes.detalhe).not.toContain(uaEnviado);
    }

    // JSON válido sem campo `error` em 400 também cai no detalhe local sem vazar o corpo
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        '{"status":"bad_request","ip":"192\\u002e0\\u002e2\\u002e45","ua":"NavegadorK9Quater\\/1.0 (Linux; Test)"}',
        { status: 400 },
      ),
    );
    const r400SemError = await transporteMeta.enviar(credencial, conversao);
    expect(r400SemError.tipo).toBe("permanente");
    if (r400SemError.tipo !== "ok") {
      expect(r400SemError.detalhe).toBe("A Meta respondeu HTTP 400 sem mensagem de texto");
      expect(r400SemError.detalhe).not.toContain("192");
      expect(r400SemError.detalhe).not.toContain("NavegadorK9Quater");
    }

    // 2) Corpo NÃO-JSON (gateway/WAF) com valores em encodeURIComponent (inclusive IPv6)
    const conversaoV6 = {
      ...conversao,
      dadosDoContato: { ...conversao.dadosDoContato, ip: ipV6Enviado },
    };
    const ipEnc = encodeURIComponent(ipV6Enviado);
    const uaEnc = encodeURIComponent(uaEnviado);
    const fbcEnc = encodeURIComponent(fbcEnviado);
    const fbpEnc = encodeURIComponent(fbpEnviado);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(`<html>WAF blocked ip=${ipEnc}&ua=${uaEnc}&fbc=${fbcEnc}&fbp=${fbpEnc}</html>`, {
        status: 502,
      }),
    );
    const rWafEnc = await transporteMeta.enviar(credencial, conversaoV6);
    expect(rWafEnc.tipo).toBe("transitorio");
    if (rWafEnc.tipo !== "ok") {
      expect(rWafEnc.detalhe).toContain("[redigido]");
      expect(rWafEnc.detalhe).not.toContain(ipEnc);
      expect(rWafEnc.detalhe).not.toContain(uaEnc);
      expect(rWafEnc.detalhe).not.toContain(fbcEnc);
      expect(rWafEnc.detalhe).not.toContain(fbpEnc);
      expect(rWafEnc.detalhe).not.toContain("2001%3Adb8");
      expect(rWafEnc.detalhe).not.toContain("NavegadorK9Quater");
    }

    // 3) error_user_title numérico e error_user_msg objeto não lançam TypeError no trim()
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 100,
            message: `Invalid ip=${ipEnviado}`,
            error_user_title: 4001,
            error_user_msg: `Faltou dado ua=${uaEnviado}`,
          },
        }),
        { status: 400 },
      ),
    );
    const rTitleNum = await transporteMeta.enviar(credencial, conversao);
    expect(rTitleNum.tipo).toBe("permanente");
    if (rTitleNum.tipo !== "ok") {
      expect(rTitleNum.detalhe).toContain("[redigido]");
      expect(rTitleNum.detalhe).toContain("Faltou dado");
      expect(rTitleNum.detalhe).not.toContain(ipEnviado);
      expect(rTitleNum.detalhe).not.toContain(uaEnviado);
    }

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 100,
            message: `Invalid fbc=${fbcEnviado}`,
            error_user_title: "Titulo",
            error_user_msg: { texto: fbpEnviado },
          },
        }),
        { status: 400 },
      ),
    );
    const rMsgObj = await transporteMeta.enviar(credencial, conversao);
    expect(rMsgObj.tipo).toBe("permanente");
    if (rMsgObj.tipo !== "ok") {
      expect(rMsgObj.detalhe).toContain("Titulo");
      expect(rMsgObj.detalhe).toContain("[redigido]");
      expect(rMsgObj.detalhe).not.toContain(fbcEnviado);
      expect(rMsgObj.detalhe).not.toContain(fbpEnviado);
    }

    // 4) Corte em 400 após a redação: message de 430 caracteres com título só de espaços
    // sai com até 400 (e redige antes de cortar).
    const msgLonga430 = `${"a".repeat(385)} ip=${ipEnviado} ${"b".repeat(30)}`;
    expect(msgLonga430.length).toBeGreaterThanOrEqual(430);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 100,
            message: msgLonga430,
            error_user_title: "    ",
          },
        }),
        { status: 400 },
      ),
    );
    const rCorteTituloEspacos = await transporteMeta.enviar(credencial, conversao);
    expect(rCorteTituloEspacos.tipo).toBe("permanente");
    if (rCorteTituloEspacos.tipo !== "ok") {
      expect(rCorteTituloEspacos.detalhe.length).toBeLessThanOrEqual(400);
      expect(rCorteTituloEspacos.detalhe).toContain("[redigido]");
      expect(rCorteTituloEspacos.detalhe).not.toContain(ipEnviado);
    }

    // Também corta em 400 depois da redação quando há título preenchido
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 100,
            message: msgLonga430,
            error_user_title: "Parametro invalido",
          },
        }),
        { status: 400 },
      ),
    );
    const rCorteComTitulo = await transporteMeta.enviar(credencial, conversao);
    expect(rCorteComTitulo.tipo).toBe("permanente");
    if (rCorteComTitulo.tipo !== "ok") {
      expect(rCorteComTitulo.detalhe.length).toBeLessThanOrEqual(400);
      expect(rCorteComTitulo.detalhe).toContain("[redigido]");
      expect(rCorteComTitulo.detalhe).not.toContain(ipEnviado);
    }
  });
});

describe("detalhe remoto da Meta (#5391, K9-quinquies)", () => {
  const credencial = { datasetId: "123", accessToken: "tok", testEventCode: null };
  const identidade = {
    ip: "203.0.113.42",
    userAgent: "NavegadorK9Unicode/1.0",
    fbc: "fb.1.1700000000123.IwK9Unicode",
    fbp: "fb.1.1700000000123.4242424242",
  };

  function conversaoComIdentidade(valores = identidade): ConversaoOffline {
    return {
      organizationId: ORG,
      leadId: LEAD,
      evento: "Purchase",
      eventoId: LEAD + ":Purchase",
      ocorridoEm: new Date(),
      cliqueDeOrigem: "",
      telefone: "5511988887777",
      identidadeDoNavegador: { fbc: valores.fbc, fbp: valores.fbp },
      dadosDoContato: { ...valores, telefone: "5511988887777" },
      identificadores: ["ph", "fbc", "fbp", "client_ip_address", "client_user_agent"],
      valorCentavos: 199_00,
      moeda: "BRL",
    };
  }

  const mensagemJson = (texto: string) => JSON.stringify({ error: { message: texto } });
  const corpoBruto = (texto: string) => texto;
  const formatos = [
    ["message", mensagemJson],
    [
      "message com título",
      (texto: string) => JSON.stringify({ error: { message: texto, error_user_title: "Título" } }),
    ],
    ["error_user_msg", (texto: string) => JSON.stringify({ error: { error_user_msg: texto } })],
    ["não-JSON", corpoBruto],
  ] as const;
  const cortes = [
    { inicio: 397, sufixoEsperado: "😀x" },
    { inicio: 398, sufixoEsperado: "😀" },
    { inicio: 399, sufixoEsperado: "" },
  ];
  const casosUnicode = [400, 429, 500].flatMap((status) =>
    formatos.flatMap(([formato, montarCorpo]) =>
      cortes.map((corte) => ({ status, formato, montarCorpo, ...corte })),
    ),
  );

  it.each(casosUnicode)(
    "preserva pares UTF-16 em $formato, HTTP $status, emoji no índice $inicio",
    async ({ status, montarCorpo, inicio, sufixoEsperado }) => {
      const preenchimento = "a".repeat(inicio);
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(montarCorpo(preenchimento + "😀xyz"), { status }),
      );

      const resultado = await transporteMeta.enviar(credencial, conversaoComIdentidade());
      const prefixo = status === 400 ? "" : status + ": ";
      expect(resultado).toEqual({
        tipo: status === 400 ? "permanente" : "transitorio",
        detalhe: prefixo + preenchimento + sufixoEsperado,
      });
      if (resultado.tipo !== "ok") {
        const surrogateIsolado =
          /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/;
        expect(resultado.detalhe).not.toMatch(surrogateIsolado);
        expect(resultado.detalhe.slice(prefixo.length).length).toBeLessThanOrEqual(400);
      }
    },
  );

  it("substitui surrogate isolado no texto JSON por U+FFFD", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response('{"error":{"message":"Ponta \\ud83d solta"}}', { status: 400 }),
    );

    await expect(transporteMeta.enviar(credencial, conversaoComIdentidade())).resolves.toEqual({
      tipo: "permanente",
      detalhe: "Ponta \uFFFD solta",
    });
  });

  // O teste acima só cobre o surrogate ALTO: trocar apenas ele deixaria o BAIXO passar.
  it("substitui surrogate BAIXO isolado no texto JSON por U+FFFD", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response('{"error":{"message":"Ponta \\udc00 solta"}}', { status: 400 }),
    );

    await expect(transporteMeta.enviar(credencial, conversaoComIdentidade())).resolves.toEqual({
      tipo: "permanente",
      detalhe: "Ponta \uFFFD solta",
    });
  });

  it.each(["userAgent", "fbc", "fbp"] as const)(
    "chega ao fetch com surrogate isolado em %s",
    async (campo) => {
      const valor = identidade[campo] + "\ud83d";
      const fetchMock = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response(mensagemJson(valor), { status: 400 }));

      await expect(
        transporteMeta.enviar(
          credencial,
          conversaoComIdentidade({ ...identidade, [campo]: valor }),
        ),
      ).resolves.toEqual({ tipo: "permanente", detalhe: "[redigido]" });
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );

  const formatosDeRedacao = [
    ["JSON", mensagemJson],
    ["não-JSON", corpoBruto],
  ] as const;
  const casosDeRedacao = formatosDeRedacao.flatMap(([formato, montarCorpo]) =>
    Object.entries(identidade).map(([campo, valor]) => ({ formato, montarCorpo, campo, valor })),
  );

  it.each(casosDeRedacao)(
    "redige o identificador inteiro antes de cortar $campo em $formato",
    async ({ montarCorpo, valor }) => {
      const preenchimento = "a".repeat(395);
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(montarCorpo(preenchimento + valor), { status: 400 }),
      );

      await expect(transporteMeta.enviar(credencial, conversaoComIdentidade())).resolves.toEqual({
        tipo: "permanente",
        detalhe: preenchimento + "[redi",
      });
    },
  );

  // Robô que se identifica com "+http://<ip>/robo": o navegador contém o IP. Os alvos maiores
  // saem primeiro; trocando o IP antes, o navegador deixa de casar e o resto dele fica legível.
  const navegadorComIp = `Mozilla/5.0 (compatible; RoboK9/1.0; +http://${identidade.ip}/robo)`;
  const casosDeNavegadorComIp = formatosDeRedacao.map(([formato, montarCorpo]) => ({
    formato,
    montarCorpo,
  }));

  it.each(casosDeNavegadorComIp)(
    "redige por inteiro o navegador que contém o IP, em $formato",
    async ({ montarCorpo }) => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(montarCorpo("recusou ua=" + navegadorComIp), { status: 400 }),
      );

      await expect(
        transporteMeta.enviar(
          credencial,
          conversaoComIdentidade({ ...identidade, userAgent: navegadorComIp }),
        ),
      ).resolves.toEqual({ tipo: "permanente", detalhe: "recusou ua=[redigido]" });
    },
  );

  // String ou array no topo também é JSON: o corpo cru nunca vira detalhe, porque o IP escapado
  // (`\u002e`) não casa a troca literal e volta a ser legível quando decodificado.
  const ipEscapado = identidade.ip.replaceAll(".", "\\u002e");

  it.each([
    { forma: "string", corpo: `"${ipEscapado}"` },
    { forma: "array", corpo: `["${ipEscapado}"]` },
  ])("corpo JSON com $forma no topo sai com o diagnóstico local", async ({ corpo }) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(corpo, { status: 400 }));

    const resultado = await transporteMeta.enviar(credencial, conversaoComIdentidade());

    const detalhe = resultado.tipo === "ok" ? "" : resultado.detalhe;
    const decodificado = detalhe.replace(/\\u([0-9a-f]{4})/gi, (_trecho, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
    expect(decodificado).not.toContain(identidade.ip);
    expect(resultado).toEqual({
      tipo: "permanente",
      detalhe: "A Meta respondeu HTTP 400 sem mensagem de texto",
    });
  });

  // Gateway que devolve o corpo como texto, com o navegador na forma de escape JSON: só a
  // variante escapada dos alvos casa esse eco.
  it.each([
    {
      caso: "aspas",
      userAgent: 'NavegadorK9Escape/1.0 ("modo")',
      eco: 'NavegadorK9Escape/1.0 (\\"modo\\")',
    },
    {
      caso: "barra invertida",
      userAgent: "NavegadorK9Escape/1.0 (C:\\agente)",
      eco: "NavegadorK9Escape/1.0 (C:\\\\agente)",
    },
  ])(
    "redige o navegador com $caso ecoado com escape JSON em corpo não-JSON",
    async ({ userAgent, eco }) => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(`WAF bloqueou ua="${eco}"`, { status: 400 }),
      );

      await expect(
        transporteMeta.enviar(credencial, conversaoComIdentidade({ ...identidade, userAgent })),
      ).resolves.toEqual({ tipo: "permanente", detalhe: 'WAF bloqueou ua="[redigido]"' });
    },
  );
});
