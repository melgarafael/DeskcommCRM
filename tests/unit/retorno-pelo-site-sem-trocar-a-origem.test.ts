/**
 * O CLIENTE QUE JÁ ESTAVA NA BASE E VOLTOU PELO SITE — #5555.
 *
 * A #5190 parou de trocar a origem de quem foi importado, e junto jogou fora a
 * informação de que ele voltou. Este arquivo mede o outro lado: o clique
 * POSTERIOR ao contato vira `contacts.source_metadata.retorno_pelo_site`, e
 * `source`/`ad_platform` continuam exatamente como estavam.
 *
 * O que se prova aqui, contra o mesmo PostgREST de mentira de
 * `origem-por-horario.test.ts`:
 *
 *   1. o retorno é gravado, e só ele — nenhuma chamada a
 *      `fn_estampar_atribuicao_de_anuncio` (o retorno nunca vira conversão);
 *   2. o clique não é reservado: continua órfão para quem provar o código;
 *   3. clique para outro número, fora da primeira mensagem ou com data
 *      ilegível não vira retorno;
 *   4. o primeiro retorno vence, e a leitura da ficha o reconhece.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { origemDoContato } from "@/lib/leads/origem-do-contato";
import {
  casarOrigemPorHorario,
  esquecerChaveDaOrigemPorHorario,
} from "@/lib/leads/origem-por-horario";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const NUMERO = "+551****7777";

interface Operacao {
  tabela: string;
  tipo: "select" | "update";
  payload?: Record<string, unknown>;
  filtros: Array<[string, string, unknown]>;
}

let operacoes: Operacao[] = [];
let rpcs: Array<{ nome: string; args: Record<string, unknown> }> = [];
let cliquesPendentes: Array<Record<string, unknown>> = [];
let primeiraMensagemId: string | null = "msg-1";
let metadataDoContato: Record<string, unknown> | null = {};
let sourceDoContato = "whatsapp";
let contatoCriadoEm: string | null = null;
let numeroDaSessao: string | null = NUMERO;

function construtor(tabela: string, tipo: Operacao["tipo"], payload?: Record<string, unknown>) {
  const op: Operacao = { tabela, tipo, payload, filtros: [] };
  operacoes.push(op);
  const resultado = (): unknown => {
    if (tabela === "meta_ads_click_refs" && tipo === "select") {
      return { data: cliquesPendentes, error: null };
    }
    if (tabela === "meta_ads_click_refs" && tipo === "update")
      return { data: { id: "c-1" }, error: null };
    if (tabela === "messages") {
      return { data: primeiraMensagemId ? { id: primeiraMensagemId } : null, count: 1, error: null };
    }
    if (tabela === "organizations")
      return { data: { settings: { conversions: { site_origin_by_click_time: true } } }, error: null };
    if (tabela === "contacts") {
      return {
        data: metadataDoContato
          ? {
              source: sourceDoContato,
              source_metadata: metadataDoContato,
              created_at: contatoCriadoEm ?? new Date().toISOString(),
            }
          : null,
        error: null,
      };
    }
    if (tabela === "ad_tracking_links")
      return { data: [{ id: "link-1", whatsapp_e164: NUMERO }], error: null };
    if (tabela === "channel_sessions")
      return { data: { phone_number: numeroDaSessao }, error: null };
    return { data: null, error: null };
  };
  const cadeia: Record<string, unknown> = {};
  for (const metodo of ["eq", "is", "gte", "in", "not"]) {
    cadeia[metodo] = (coluna: string, a: unknown, b?: unknown) => {
      op.filtros.push([metodo, coluna, metodo === "not" ? [a, b] : a]);
      return cadeia;
    };
  }
  for (const metodo of ["select", "order", "limit"]) cadeia[metodo] = () => cadeia;
  cadeia.maybeSingle = async () => resultado();
  cadeia.then = (resolve: (v: unknown) => void) => Promise.resolve(resultado()).then(resolve);
  return cadeia;
}

const admin = {
  from(tabela: string) {
    return {
      select: () => construtor(tabela, "select"),
      update: (payload: Record<string, unknown>) => construtor(tabela, "update", payload),
    };
  },
  async rpc(nome: string, args: Record<string, unknown>) {
    rpcs.push({ nome, args });
    return { error: null };
  },
} as never;

const ENTRADA = {
  organizationId: "org-1",
  contactId: "contato-1",
  messageId: "msg-1",
  channelSessionId: "sessao-1",
};

const estampa = () => rpcs.find((r) => r.nome === "fn_estampar_atribuicao_de_anuncio");
const escritasNoContato = () =>
  operacoes.filter((o) => o.tabela === "contacts" && o.tipo === "update");
const escritasNoClique = () =>
  operacoes.filter((o) => o.tabela === "meta_ads_click_refs" && o.tipo === "update");

const UM_DIA = 24 * 60 * 60_000;

beforeEach(() => {
  operacoes = [];
  rpcs = [];
  cliquesPendentes = [
    {
      id: "c-1",
      utm: { utm_source: "meta", utm_campaign: "Volta ao site", utm_content: "banner-a" },
      created_at: new Date(Date.now() - 2 * 60_000).toISOString(),
      tracking_link_id: "link-1",
    },
  ];
  primeiraMensagemId = "msg-1";
  metadataDoContato = {};
  sourceDoContato = "importacao";
  contatoCriadoEm = new Date(Date.now() - 90 * UM_DIA).toISOString();
  numeroDaSessao = NUMERO;
  esquecerChaveDaOrigemPorHorario();
});

describe("cliente antigo que volta pelo site (#5555)", () => {
  it("grava o retorno no metadata, com o instante do clique e as UTMs", async () => {
    const cliqueEm = cliquesPendentes[0]!.created_at as string;
    await casarOrigemPorHorario(admin, ENTRADA);

    const [escrita] = escritasNoContato();
    const metadata = (escrita?.payload?.source_metadata ?? {}) as Record<string, unknown>;
    expect(metadata.retorno_pelo_site).toEqual({
      em: cliqueEm,
      inferido_por: "horario",
      utm_source: "meta",
      utm_campaign: "Volta ao site",
      utm_content: "banner-a",
    });
  });

  it("NÃO troca a origem: o payload não tem `source` nem `ad_platform`", async () => {
    await casarOrigemPorHorario(admin, ENTRADA);

    const [escrita] = escritasNoContato();
    expect(Object.keys(escrita?.payload ?? {})).toEqual(["source_metadata"]);
    expect(estampa()).toBeUndefined();
    expect(escritasNoClique()).toHaveLength(0);
  });

  it("a escrita é condicional ao retorno ainda ausente (o primeiro vence)", async () => {
    await casarOrigemPorHorario(admin, ENTRADA);

    const [escrita] = escritasNoContato();
    expect(escrita?.filtros).toEqual(
      expect.arrayContaining([
        ["eq", "organization_id", "org-1"],
        ["eq", "id", "contato-1"],
        ["is", "source_metadata->>retorno_pelo_site", null],
      ]),
    );
  });

  it("clique para OUTRO número da organização não é retorno deste cliente", async () => {
    numeroDaSessao = "+553****6666";
    await casarOrigemPorHorario(admin, ENTRADA);

    expect(escritasNoContato()).toHaveLength(0);
    expect(estampa()).toBeUndefined();
  });

  it("fora da primeira mensagem não registra retorno", async () => {
    primeiraMensagemId = "msg-antiga";
    await casarOrigemPorHorario(admin, ENTRADA);

    expect(escritasNoContato()).toHaveLength(0);
    expect(estampa()).toBeUndefined();
  });

  it("retorno já gravado não é sobrescrito por um segundo clique", async () => {
    metadataDoContato = {
      retorno_pelo_site: { em: "2026-09-01T10:00:00.000Z", inferido_por: "horario" },
    };
    await casarOrigemPorHorario(admin, ENTRADA);

    expect(escritasNoContato()).toHaveLength(0);
  });

  it("data ilegível do contato não vira retorno (na dúvida, não grava)", async () => {
    contatoCriadoEm = "ontem";
    await casarOrigemPorHorario(admin, ENTRADA);

    expect(escritasNoContato()).toHaveLength(0);
  });

  it("contato que NASCEU do clique continua ganhando a origem, não o retorno", async () => {
    contatoCriadoEm = null; // acabou de nascer
    await casarOrigemPorHorario(admin, ENTRADA);

    expect(estampa()?.args).toMatchObject({
      p_contact: "contato-1",
      p_platform: "site",
      p_metadata: { origem_inferida_por: "horario" },
    });
    expect(escritasNoContato()).toHaveLength(0);
  });
});

describe("a ficha lê o retorno gravado", () => {
  it("devolve a data do clique em `retornoPeloSiteEm`, sem mexer na origem", () => {
    const origem = origemDoContato(
      {
        retorno_pelo_site: {
          em: "2026-10-02T13:00:00.000Z",
          inferido_por: "horario",
          utm_source: "meta",
        },
      },
      "importacao",
    );

    expect(origem.origem).toBe("importacao");
    expect(origem.retornoPeloSiteEm).toBe("2026-10-02T13:00:00.000Z");
    expect(origem.inferidaPorHorario).toBe(false);
  });

  it("retorno sem data legível é ausência, não `Invalid Date`", () => {
    expect(
      origemDoContato({ retorno_pelo_site: { inferido_por: "horario" } }, "whatsapp")
        .retornoPeloSiteEm,
    ).toBeNull();
    expect(
      origemDoContato({ retorno_pelo_site: { em: 42 } }, "whatsapp").retornoPeloSiteEm,
    ).toBeNull();
    expect(origemDoContato({}, "whatsapp").retornoPeloSiteEm).toBeNull();
  });
});
