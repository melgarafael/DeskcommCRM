/**
 * O MAPA COM RAIO e os FILTROS DA LISTA da Prospecção.
 *
 * O que este arquivo mede:
 *
 * 1. A área (ponto + raio) é opcional: busca sem área continua válida e igual,
 *    e raio fora de 1–50 km ou coordenada impossível é recusado no schema.
 * 2. O zoom enquadra o raio (raio maior, zoom menor) e o `ll` sai no formato
 *    que a Serper lê.
 * 3. A Serper com área manda o `ll` da área desde a página 1; sem área, nada muda.
 * 4. A Apify com área manda `customGeolocation` NO LUGAR de `locationQuery`.
 * 5. Provedor que não busca por raio recusa a busca com área ANTES de criar a
 *    campanha, e a busca sem área segue para ele como antes.
 * 6. Os filtros: WhatsApp só confirmado, "sem site" e "só rede social" leem o
 *    `website` poluído como a ficha do contato lê, e vários filtros se somam.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: vi.fn(async () => "chave-em-claro"),
  encryptWebhookSecret: vi.fn(async () => "cifrado"),
}));

import {
  areaDaBuscaSchema,
  geolocalizacaoDaApify,
  llDaArea,
  zoomDoRaio,
} from "@/lib/prospecting/area-da-busca";
import {
  atendeAoFiltro,
  contagemPorFiltro,
  filtrarCandidatos,
  type DadosDoFiltro,
} from "@/lib/prospecting/filtros-da-lista";
import { provedorAceitaArea } from "@/lib/prospecting/provedor";
import { provedorSerper } from "@/lib/prospecting/provedor-serper";
import { ProspectingError, startSearch } from "@/lib/prospecting/provider";
import { searchSchema } from "@/lib/prospecting/schema";
import { createSearch } from "@/lib/prospecting/store";

const AREA = { lat: -25.441105, lon: -49.276855, raio_km: 3 };
const CHAVE_SERPER = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";

const BUSCA = searchSchema.parse({
  name: "dentistas do Batel",
  niche: "dentista",
  location: "Batel, Curitiba",
  limit: 20,
  budget_usd: 1,
  enrich: false,
});
const BUSCA_COM_AREA = searchSchema.parse({ ...BUSCA, area: AREA });

let fetch: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.clearAllMocks();
  fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
});

describe("área da busca (ponto + raio)", () => {
  it("é opcional: a busca sem área continua válida e sem a chave", () => {
    expect(BUSCA).not.toHaveProperty("area");
    expect(BUSCA_COM_AREA.area).toEqual(AREA);
  });

  it("recusa raio fora de 1–50 km, raio quebrado e coordenada impossível", () => {
    for (const area of [
      { ...AREA, raio_km: 0 },
      { ...AREA, raio_km: 51 },
      { ...AREA, raio_km: 2.5 },
      { ...AREA, lat: 91 },
      { ...AREA, lon: -181 },
      { ...AREA, extra: true },
    ])
      expect(areaDaBuscaSchema.safeParse(area).success).toBe(false);
  });

  it("raio maior pede zoom menor, e o ll sai no formato da Serper", () => {
    expect(zoomDoRaio(1)).toBe(15);
    expect(zoomDoRaio(1)).toBeGreaterThan(zoomDoRaio(5));
    expect(zoomDoRaio(5)).toBeGreaterThan(zoomDoRaio(50));
    expect(llDaArea(AREA)).toBe("@-25.441105,-49.276855,13z");
  });

  it("o GeoJSON da Apify é [lon, lat], com o raio em km", () => {
    expect(geolocalizacaoDaApify(AREA)).toEqual({
      type: "Point",
      coordinates: [-49.276855, -25.441105],
      radiusKm: 3,
    });
  });
});

describe("provedores com área", () => {
  const paginaSerper = (quantos: number) =>
    new Response(
      JSON.stringify({
        places: Array.from({ length: quantos }, (_, i) => ({
          title: `Clínica Exemplo ${i}`,
          placeId: `ChIJ-exemplo-${i}`,
        })),
        ll: "@-25.44,-49.29,14z",
      }),
    );
  const corposDaSerper = () =>
    fetch.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)));

  it("a Serper manda o ll da área desde a página 1", async () => {
    fetch.mockResolvedValueOnce(paginaSerper(20)).mockResolvedValueOnce(paginaSerper(3));
    const run = await provedorSerper.startSearch(CHAVE_SERPER, { ...BUSCA_COM_AREA, limit: 30 });
    await provedorSerper.readResults(CHAVE_SERPER, run.id, 30);
    const [p1, p2] = corposDaSerper();
    expect(p1).toMatchObject({ page: 1, ll: "@-25.441105,-49.276855,13z" });
    // A página 2 continua no centro da área, não no que a página 1 devolveu.
    expect(p2).toMatchObject({ page: 2, ll: "@-25.441105,-49.276855,13z" });
  });

  it("a Serper sem área segue como antes: página 1 sem ll", async () => {
    fetch.mockResolvedValueOnce(paginaSerper(3));
    const run = await provedorSerper.startSearch(CHAVE_SERPER, { ...BUSCA, limit: 3 });
    await provedorSerper.readResults(CHAVE_SERPER, run.id, 3);
    expect(corposDaSerper()[0]).not.toHaveProperty("ll");
  });

  it("a Apify com área manda customGeolocation no lugar de locationQuery", async () => {
    fetch.mockImplementation(
      async () => new Response(JSON.stringify({ data: { id: "run", status: "RUNNING" } })),
    );
    await startSearch("chave-apify", BUSCA_COM_AREA);
    await startSearch("chave-apify", BUSCA);
    const [comArea, semArea] = fetch.mock.calls.map((c) =>
      JSON.parse(String((c[1] as RequestInit).body)),
    );
    expect(comArea.customGeolocation).toEqual(geolocalizacaoDaApify(AREA));
    expect(comArea).not.toHaveProperty("locationQuery");
    expect(semArea.locationQuery).toBe("Batel, Curitiba");
    expect(semArea).not.toHaveProperty("customGeolocation");
  });
});

describe("quem aceita área", () => {
  const banco = (provider?: string) => ({
    query: async () => ({ rows: [{ settings: provider ? { prospecting: { provider } } : {} }] }),
  });

  it("Serper e Apify (o padrão) aceitam; Scavio e o engine local ainda não", async () => {
    expect(await provedorAceitaArea(banco("serper"), "org")).toBe(true);
    expect(await provedorAceitaArea(banco(), "org")).toBe(true);
    expect(await provedorAceitaArea(banco("scavio"), "org")).toBe(false);
    expect(await provedorAceitaArea(banco("local-http"), "org")).toBe(false);
  });

  /** Banco falso do `createSearch`, roteado pelo texto do SQL. */
  function fakeDb(provider: string) {
    const log: string[] = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      log.push(sql);
      if (sql.includes("pg_try_advisory_lock") || sql.includes("pg_advisory_unlock"))
        return { rows: [{ locked: true }] };
      if (sql.includes("select settings from organizations"))
        return { rows: [{ settings: { prospecting: { provider } } }] };
      if (sql.includes("credential_encrypted from prospecting_settings"))
        return { rows: [{ credential_encrypted: Buffer.from("ab", "hex") }] };
      if (sql.startsWith("insert into prospecting_campaigns"))
        return { rows: [{ id: "11111111-1111-4111-8111-111111111111", search: params[3] }] };
      return { rows: [] };
    });
    const client = { query, release: () => undefined };
    return { log, pool: { query, connect: async () => client } };
  }

  it("o provedor que não busca por raio recusa a busca com área antes de criar a campanha", async () => {
    const db = fakeDb("scavio");
    const falha = await createSearch(
      db.pool as never,
      {} as never,
      "org",
      "22222222-2222-4222-8222-222222222222",
      BUSCA_COM_AREA,
    ).catch((e: unknown) => e);
    expect(falha).toBeInstanceOf(ProspectingError);
    expect((falha as ProspectingError).status).toBe(422);
    expect(db.log.some((sql) => sql.startsWith("insert into prospecting_campaigns"))).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a mesma organização, sem área, cria a campanha como antes", async () => {
    const db = fakeDb("scavio");
    await createSearch(
      db.pool as never,
      {} as never,
      "org",
      "33333333-3333-4333-8333-333333333333",
      BUSCA,
    ).catch(() => undefined);
    expect(db.log.some((sql) => sql.startsWith("insert into prospecting_campaigns"))).toBe(true);
  });
});

describe("filtros da lista", () => {
  const empresa = (dados: DadosDoFiltro, nome: string) => ({ nome, data: dados });
  const LISTA = [
    empresa(
      { website: "https://clinica.example.com", emails: ["contato@clinica.example.com"], whatsapp: { existe: true, verificado_em: "2026-12-09" } },
      "site próprio, e-mail e WhatsApp",
    ),
    empresa(
      { website: "https://instagram.com/clinica.exemplo", socials: [], whatsapp: { existe: true, verificado_em: "2026-12-09" } },
      "Instagram no lugar do site",
    ),
    empresa({ website: null, socials: ["https://facebook.com/exemplo"], emails: [] }, "só Facebook"),
    empresa({ website: null, socials: [], whatsapp: { existe: false, verificado_em: "2026-12-09" } }, "nada"),
    empresa({ website: "https://example.com", whatsapp: null }, "WhatsApp não conferido"),
  ];
  const nomes = (lista: { nome: string }[]) => lista.map((e) => e.nome);

  it("WhatsApp só passa confirmado: não conferido e 'não tem' ficam de fora", () => {
    expect(nomes(filtrarCandidatos(LISTA, new Set(["whatsapp"])))).toEqual([
      "site próprio, e-mail e WhatsApp",
      "Instagram no lugar do site",
    ]);
  });

  it("Instagram no campo de site não é site próprio", () => {
    expect(nomes(filtrarCandidatos(LISTA, new Set(["sem_site"])))).toEqual([
      "Instagram no lugar do site",
      "só Facebook",
      "nada",
    ]);
    expect(nomes(filtrarCandidatos(LISTA, new Set(["so_rede_social"])))).toEqual([
      "Instagram no lugar do site",
      "só Facebook",
    ]);
  });

  it("vários filtros se somam, e nenhum filtro devolve a lista inteira", () => {
    expect(nomes(filtrarCandidatos(LISTA, new Set(["whatsapp", "sem_site"])))).toEqual([
      "Instagram no lugar do site",
    ]);
    expect(filtrarCandidatos(LISTA, new Set())).toHaveLength(LISTA.length);
  });

  it("e-mail vazio não conta, e dado ausente nunca lança", () => {
    expect(atendeAoFiltro({ emails: ["  "] }, "com_email")).toBe(false);
    expect(atendeAoFiltro(null, "com_email")).toBe(false);
    expect(atendeAoFiltro(undefined, "whatsapp")).toBe(false);
    expect(atendeAoFiltro(undefined, "sem_site")).toBe(true);
    expect(atendeAoFiltro(undefined, "so_rede_social")).toBe(false);
  });

  it("a contagem de cada botão é a do filtro sozinho", () => {
    expect(contagemPorFiltro(LISTA)).toEqual({
      whatsapp: 2,
      sem_site: 3,
      so_rede_social: 2,
      com_email: 1,
    });
  });
});
