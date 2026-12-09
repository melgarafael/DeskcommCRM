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
 * clicou e os cookies `fbc` e `fbp` do clique (migration 9676). O prazo de 90
 * dias, a anonimização e a exclusão tiram os quatro; enquanto existem, são dado
 * dele, e o acesso precisa entregá-los — o que se apaga a pedido do titular é o
 * que se entrega a pedido dele.
 *
 * O molde é `lgpd-export-cliques-ctwa.test.ts`. O que este arquivo acrescenta é a
 * prova do isolamento: o clique de OUTRO contato da mesma organização, o de OUTRA
 * organização com o mesmo id de contato e o clique sem dono nunca chegam ao arquivo.
 *
 * ─── Só o clique CASADO (K13-bis) ──────────────────────────────────────────
 *
 * O isolamento por organização e por contato não basta. A inferência por horário
 * RESERVA um clique para um contato novo (`contact_id` gravado, `matched_at` nulo),
 * e isso é palpite: se A clica e B abre uma conversa na janela, o clique de A pode
 * ficar reservado para B. A cópia de B, então, levaria o IP, o navegador e os
 * cookies de A. Por isso a leitura exige `matched_at` não nulo (o `[ref:]` da
 * mensagem provou o vínculo), e a primeira versão deste arquivo, que EXIGIA a
 * entrega da reserva, foi invertida.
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
  negacoes: Array<[string, string, unknown]>;
}> = [];

/** O transporte aplica filtros, ordem, página e colunas pedidos pelo coletor real. */
class Consulta {
  colunas = "";
  ordens: string[] = [];
  filtros: Array<[string, unknown]> = [];
  negacoes: Array<[string, string, unknown]> = [];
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
  /**
   * `.not(campo, "is", null)`, o `campo=not.is.null` do PostgREST. O dublê APLICA o
   * filtro (um que só o registrasse deixaria o teste vazio: a reserva atravessaria e
   * nada reprovaria) e recusa qualquer outro uso, para uma negação nova não passar
   * sem que alguém ensine ao dublê o que ela significa.
   */
  not(campo: string, operador: string, valor: unknown) {
    if (operador !== "is" || valor !== null) {
      throw new Error(`o transporte só conhece not(campo, "is", null), recebeu "${operador}"`);
    }
    this.negacoes.push([campo, operador, valor]);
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
      negacoes: this.negacoes,
    });
    if (this.tabela === TABELA && falha) return { data: null, error: falha };
    const dados = (rows[this.tabela] ?? [])
      .filter((r) => this.filtros.every(([campo, valor]) => r[campo] === valor))
      // `not.is.null`: só fica a linha em que a coluna TEM valor
      .filter((r) => this.negacoes.every(([campo]) => r[campo] !== null && r[campo] !== undefined))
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

  it("filtra por organização E por contato E por casamento na própria leitura, e a chave do titular é a do pedido", async () => {
    rows[TABELA] = [clique("proprio")];
    await collectExportData(pedido);
    const leitura = leituras.find((l) => l.tabela === TABELA);
    expect(leitura?.filtros).toEqual([
      ["organization_id", ORG],
      ["contact_id", CONTACT],
    ]);
    // o casamento é exigido NA CONSULTA, não depois dela: `matched_at` não nulo
    expect(leitura?.negacoes).toEqual([["matched_at", "is", null]]);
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

  describe("a reserva da inferência por horário é palpite: não vai ao titular", () => {
    /**
     * Cada valor da reserva é único e leva RESERVA no nome, para achar o que atravessar.
     * `created_at` também difere (12:00:30) pela mesma razão. O IP é do bloco de
     * documentação, como o resto.
     */
    const VALORES_DA_RESERVA = {
      ip: "192.0.2.99",
      navegador: "NavegadorDaRESERVA/9.9",
      fbc: "fb.1.1700000000000.fbclid-RESERVA",
      fbp: "fb.1.1700000000000.9999999999",
      fbclid: "fbclid-RESERVA",
      utm: "campanha-RESERVA",
      criadoEm: "2026-10-26T12:00:30Z",
    } as const;

    const reserva = (id = "reservado", extra: Row = {}) =>
      clique(id, ORG, CONTACT, {
        matched_at: null,
        created_at: VALORES_DA_RESERVA.criadoEm,
        utm: {
          utm_source: "meta",
          utm_campaign: VALORES_DA_RESERVA.utm,
          fbclid: VALORES_DA_RESERVA.fbclid,
        },
        query_raw: {
          utm_source: "meta",
          utm_campaign: VALORES_DA_RESERVA.utm,
          fbclid: VALORES_DA_RESERVA.fbclid,
          fbc: VALORES_DA_RESERVA.fbc,
          fbp: VALORES_DA_RESERVA.fbp,
        },
        client_ip_address: VALORES_DA_RESERVA.ip,
        client_user_agent: VALORES_DA_RESERVA.navegador,
        ...extra,
      });

    it("uma reserva e um clique casado do mesmo contato: só o casado sai, e nenhum valor da reserva chega ao data.json", async () => {
      rows[TABELA] = [clique("casado"), reserva()];
      const payload = await collectExportData(pedido);
      const dataJson = JSON.stringify(copiaDoTitular(payload, "BR"));
      // controle positivo: o casado saiu inteiro, então "a reserva não aparece" não é ausência de dado
      expect(payload.meta_ads_click_refs).toEqual([esperado("casado")]);
      expect(copiaDoTitular(payload, "BR").meta_ads_click_refs).toEqual([esperado("casado")]);
      // nenhum valor da reserva em lugar nenhum do arquivo, não só na seção dos cliques
      for (const [nome, marcador] of Object.entries(VALORES_DA_RESERVA)) {
        expect(JSON.stringify(payload), `${nome} da reserva no payload`).not.toContain(marcador);
        expect(dataJson, `${nome} da reserva no data.json`).not.toContain(marcador);
      }
    });

    it("um titular que só tem reservas não recebe a seção: a chave some, como se não houvesse clique", async () => {
      rows[TABELA] = [reserva("r1"), reserva("r2")];
      const payload = await collectExportData(pedido);
      expect(payload).not.toHaveProperty("meta_ads_click_refs");
      expect(copiaDoTitular(payload, "BR")).not.toHaveProperty("meta_ads_click_refs");
    });

    it("o filtro vale em TODA página: 501 casados e reservas que, sem ele, cairiam na segunda", async () => {
      // As reservas têm `created_at` mais tardio, então sem o filtro ocupariam as posições 501 em diante
      const casados = Array.from({ length: 501 }, (_, i) =>
        clique(`c${String(i).padStart(4, "0")}`),
      );
      const reservas = Array.from({ length: 3 }, (_, i) =>
        reserva(`r${i}`, { created_at: "2026-10-27T00:00:00Z" }),
      );
      rows[TABELA] = [...reservas, ...casados.reverse()];
      const payload = await collectExportData(pedido);
      expect(payload.meta_ads_click_refs).toHaveLength(501);
      expect(JSON.stringify(payload.meta_ads_click_refs)).not.toContain(VALORES_DA_RESERVA.ip);
      const lidas = leituras.filter((l) => l.tabela === TABELA);
      expect(lidas.map((l) => l.faixa)).toEqual([
        [0, 499],
        [500, 999],
      ]);
      // cada página saiu da consulta já filtrada, não de um filtro depois da leitura
      for (const l of lidas) expect(l.negacoes).toEqual([["matched_at", "is", null]]);
    });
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
