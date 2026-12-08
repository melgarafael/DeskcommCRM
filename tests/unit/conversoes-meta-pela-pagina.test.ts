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
import { lerAtribuicao } from "@/lib/conversoes/leitura-da-atribuicao";
import { lerValorDaConversa } from "@/lib/conversoes/valor-da-conversa";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { estamparOrigemDaPagina } from "@/lib/leads/origem-do-site";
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
  user_data: { ctwa_clid?: string; ph?: string[]; fbc?: string; fbp?: string };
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
