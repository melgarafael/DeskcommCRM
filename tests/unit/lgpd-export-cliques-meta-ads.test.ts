import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ admin: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mock.admin }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));

import { copiaDoTitular } from "@/lib/lgpd/copia-do-titular";
import { collectExportData } from "@/lib/lgpd/export-collector";
import { CHAVES_DE_COOKIES_DA_META } from "@/lib/plataformas-de-anuncio/meta/fbc";

/**
 * O CLIQUE NO LINK DE UM ANÚNCIO DA META CHEGA AO TITULAR — #5391, fatia 4b.
 *
 * `meta_ads_click_refs` guarda, ligados ao contato, o IP e o navegador de quem
 * clicou e os cookies `fbc` e `fbp` do clique (migration 9673). O prazo de 90
 * dias, a anonimização e a exclusão tiram os quatro; enquanto existem, são dado
 * dele, e o acesso precisa entregá-los — o que se apaga a pedido do titular é o
 * que se entrega a pedido dele.
 *
 * O molde é `lgpd-export-cliques-ctwa.test.ts`. O que este arquivo acrescenta é a
 * prova do isolamento: o clique de OUTRO contato da mesma organização, o de OUTRA
 * organização com o mesmo id de contato e o clique sem dono nunca chegam ao arquivo.
 *
 * Dados sintéticos: IP do bloco de documentação (192.0.2.0/24) e navegador inventado.
 */

type Row = Record<string, unknown>;
const ORG = "org-a";
const CONTACT = "contato-a";
const TABELA = "meta_ads_click_refs";
const COLUNAS = "created_at, matched_at, utm, query_raw, client_ip_address, client_user_agent";
const pedido = {
  organizationId: ORG,
  requestId: "pedido-sintetico",
  contactId: CONTACT,
  externalCustomerId: null,
};

let rows: Record<string, Row[]>;
let falha: { message: string } | null;
const leituras: Array<{
  tabela: string;
  colunas: string;
  ordens: string[];
  faixa: [number, number];
  filtros: Array<[string, unknown]>;
}> = [];

/** O transporte aplica filtros, ordem, página e colunas pedidos pelo coletor real. */
class Consulta {
  colunas = "";
  ordens: string[] = [];
  filtros: Array<[string, unknown]> = [];
  faixa: [number, number] = [0, 999];
  constructor(readonly tabela: string) {}
  select(colunas: string) {
    this.colunas = colunas;
    return this;
  }
  eq(campo: string, valor: unknown) {
    this.filtros.push([campo, valor]);
    return this;
  }
  in() {
    return this;
  }
  order(campo: string) {
    this.ordens.push(campo);
    return this;
  }
  limit(total: number) {
    this.faixa = [0, total - 1];
    return this;
  }
  range(inicio: number, fim: number) {
    this.faixa = [inicio, fim];
    return this;
  }
  or() {
    return this;
  }
  async maybeSingle() {
    const r = await this.executar();
    return { ...r, data: r.data?.[0] ?? null };
  }
  then(resolve: (r: unknown) => unknown, reject?: (e: unknown) => unknown) {
    return this.executar().then(resolve, reject);
  }
  async executar() {
    leituras.push({
      tabela: this.tabela,
      colunas: this.colunas,
      ordens: this.ordens,
      faixa: this.faixa,
      filtros: this.filtros,
    });
    if (this.tabela === TABELA && falha) return { data: null, error: falha };
    const dados = (rows[this.tabela] ?? [])
      .filter((r) => this.filtros.every(([campo, valor]) => r[campo] === valor))
      .sort((a, b) => {
        for (const campo of this.ordens) {
          const c = String(a[campo]).localeCompare(String(b[campo]));
          if (c !== 0) return c;
        }
        return 0;
      })
      .slice(this.faixa[0], this.faixa[1] + 1)
      .map((r) =>
        Object.fromEntries(
          this.colunas
            .split(",")
            .map((c) => c.trim())
            .map((c) => [c, r[c]]),
        ),
      );
    return { data: dados, error: null };
  }
}

/** O que o banco guarda, com tudo o que é interno marcado PRIVADO para o teste achar se vazar. */
function clique(
  id: string,
  organization_id = ORG,
  contact_id: string | null = CONTACT,
  extra: Row = {},
): Row {
  return {
    id,
    organization_id,
    contact_id,
    token: `PRIVADO-TOKEN-${id}`,
    tracking_link_id: "PRIVADO-LINK",
    created_at: "2026-10-26T12:00:00Z",
    matched_at: "2026-10-26T12:01:00Z",
    utm: { utm_source: "meta", utm_campaign: `campanha-${id}`, fbclid: `fbclid-${id}` },
    query_raw: {
      utm_source: "meta",
      utm_campaign: `campanha-${id}`,
      fbclid: `fbclid-${id}`,
      fbc: `fb.1.1700000000000.fbclid-${id}`,
      fbp: "fb.1.1700000000000.1234567890",
      chave_fora_da_lista: "PRIVADO-QUE-NAO-ATRAVESSA",
    },
    client_ip_address: "192.0.2.10",
    client_user_agent: "NavegadorSintetico/1.0",
    ...extra,
  };
}

/** A linha que o arquivo do titular leva para o clique `id`. */
function esperado(id: string, extra: Row = {}): Row {
  return {
    created_at: "2026-10-26T12:00:00Z",
    matched_at: "2026-10-26T12:01:00Z",
    utm: { utm_source: "meta", utm_campaign: `campanha-${id}`, fbclid: `fbclid-${id}` },
    fbclid: `fbclid-${id}`,
    fbc: `fb.1.1700000000000.fbclid-${id}`,
    fbp: "fb.1.1700000000000.1234567890",
    client_ip_address: "192.0.2.10",
    client_user_agent: "NavegadorSintetico/1.0",
    ...extra,
  };
}

beforeEach(() => {
  falha = null;
  leituras.length = 0;
  rows = {
    organizations: [
      {
        id: ORG,
        legal_name: "Empresa sintética",
        display_name: "Sintética",
        country: "BR",
        settings: {},
      },
    ],
    contacts: [
      {
        id: CONTACT,
        organization_id: ORG,
        name: "Pessoa sintética",
        phone_number: null,
        wa_lid: null,
        tags: [],
        custom_fields: {},
      },
    ],
  };
  mock.admin.mockReturnValue({ from: (tabela: string) => new Consulta(tabela) });
});

describe("acesso LGPD aos cliques de anúncio da Meta", () => {
  it("entrega só os cliques do titular, com o que o identifica, e nada do que é interno", async () => {
    rows[TABELA] = [
      clique("proprio"),
      clique("outro-contato", ORG, "contato-b"),
      clique("outro-tenant", "org-b", CONTACT),
      clique("sem-dono", ORG, null),
    ];
    const payload = await collectExportData(pedido);
    expect(payload.meta_ads_click_refs).toEqual([esperado("proprio")]);
    expect(copiaDoTitular(payload, "BR").meta_ads_click_refs).toEqual([esperado("proprio")]);
    // nada do que é do sistema atravessa, nem do arquivo nem da cópia
    for (const saida of [
      payload.meta_ads_click_refs,
      copiaDoTitular(payload, "BR").meta_ads_click_refs,
    ]) {
      expect(JSON.stringify(saida)).not.toMatch(
        /PRIVADO|outro-|sem-dono|token|tracking_link|contact_id|organization_id/,
      );
    }
    expect(leituras.filter((l) => l.tabela === TABELA)[0]?.colunas).toBe(COLUNAS);
  });

  it("filtra por organização E por contato na própria leitura, e a chave do titular é a do pedido", async () => {
    rows[TABELA] = [clique("proprio")];
    await collectExportData(pedido);
    expect(leituras.find((l) => l.tabela === TABELA)?.filtros).toEqual([
      ["organization_id", ORG],
      ["contact_id", CONTACT],
    ]);
  });

  it("o arquivo entrega as chaves de cookie que o clique guarda: fbc e fbp (CHAVES_DE_COOKIES_DA_META)", async () => {
    rows[TABELA] = [clique("proprio")];
    const linha = (await collectExportData(pedido)).meta_ads_click_refs?.[0] ?? {};
    for (const chave of CHAVES_DE_COOKIES_DA_META) expect(linha, chave).toHaveProperty(chave);
  });

  it("um clique que o prazo de 90 dias já limpou segue no arquivo, com o que sobrou", async () => {
    rows[TABELA] = [
      clique("limpo", ORG, CONTACT, {
        client_ip_address: null,
        client_user_agent: null,
        query_raw: { utm_source: "meta", utm_campaign: "campanha-limpo", fbclid: "fbclid-limpo" },
      }),
    ];
    const payload = await collectExportData(pedido);
    expect(payload.meta_ads_click_refs).toEqual([
      esperado("limpo", { fbc: null, fbp: null, client_ip_address: null, client_user_agent: null }),
    ]);
  });

  it("o clique só reservado pela inferência por horário (sem casamento) sai com matched_at nulo", async () => {
    rows[TABELA] = [clique("reservado", ORG, CONTACT, { matched_at: null })];
    const payload = await collectExportData(pedido);
    expect(payload.meta_ads_click_refs).toEqual([esperado("reservado", { matched_at: null })]);
  });

  it.each([
    ["escalar", "fbc"],
    ["lista", ["fbc"]],
    ["nulo", null],
    ["objeto vazio", {}],
  ])(
    "query_raw %s não derruba o acesso: sai sem fbc e fbp, e o fbclid vem da UTM",
    async (_forma, queryRaw) => {
      rows[TABELA] = [clique("estranho", ORG, CONTACT, { query_raw: queryRaw })];
      const payload = await collectExportData(pedido);
      expect(payload.meta_ads_click_refs).toEqual([esperado("estranho", { fbc: null, fbp: null })]);
    },
  );

  it("IPv6 chega como o banco devolve, sem conversão", async () => {
    rows[TABELA] = [clique("v6", ORG, CONTACT, { client_ip_address: "2001:db8::10" })];
    const payload = await collectExportData(pedido);
    expect(payload.meta_ads_click_refs?.[0]?.client_ip_address).toBe("2001:db8::10");
  });

  it("pagina além de 500 por created_at e id, mesmo com datas empatadas", async () => {
    rows[TABELA] = Array.from({ length: 501 }, (_, i) =>
      clique(String(i).padStart(4, "0")),
    ).reverse();
    const payload = await collectExportData(pedido);
    expect(payload.meta_ads_click_refs).toHaveLength(501);
    expect(payload.meta_ads_click_refs?.at(0)?.fbclid).toBe("fbclid-0000");
    expect(payload.meta_ads_click_refs?.at(-1)?.fbclid).toBe("fbclid-0500");
    expect(leituras.filter((l) => l.tabela === TABELA).map((l) => [l.ordens, l.faixa])).toEqual([
      [
        ["created_at", "id"],
        [0, 499],
      ],
      [
        ["created_at", "id"],
        [500, 999],
      ],
    ]);
  });

  it("falha alto em vez de entregar vazio se a consulta do clique falhar", async () => {
    falha = { message: "consulta_sintetica_recusada" };
    await expect(collectExportData(pedido)).rejects.toEqual(falha);
  });

  it("preserva o formato anterior vazio e não consulta cliques sem identificador do titular", async () => {
    expect(await collectExportData(pedido)).not.toHaveProperty("meta_ads_click_refs");
    leituras.length = 0;
    expect(await collectExportData({ ...pedido, contactId: null })).not.toHaveProperty(
      "meta_ads_click_refs",
    );
    expect(leituras.map((l) => l.tabela)).toEqual(["organizations"]);
  });
});
