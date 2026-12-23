import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { campanhasQuePrendem, contatosJaEmCampanha } from "./consulta-de-audiencia";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  legendaDaCampanhaQuePrende,
  TEXTO_DA_EXCLUSAO,
  type CampanhaQuePrende,
} from "./tipos";

/**
 * "JÁ ESTÁ EM OUTRA CAMPANHA" TEM DE DIZER QUAL — e que pausada conta.
 *
 * Foi o segundo atrito da #5421: a pessoa duplicou a campanha, os 8 contatos
 * caíram em "Fora da lista" com a legenda "já está em outra campanha ainda não
 * concluída" e nenhuma pista de qual campanha era (a anterior, PAUSADA). A
 * consulta que decide o veto já lia as campanhas vivas — o nome e o estado
 * estavam lá, só não voltavam para a tela.
 */

interface Linha {
  [campo: string]: unknown;
}

/**
 * PostgREST falso: só o que a função usa (`select`, `eq`, `neq`, `in`, `order`).
 * O `then` é o que faz `await cliente.from(...)...` funcionar.
 */
function adminFalso(tabelas: { campaigns: Linha[]; campaign_recipients: Linha[] }): SupabaseClient {
  const montar = (nome: keyof typeof tabelas) => {
    const filtros: Array<(l: Linha) => boolean> = [];
    const fila = {
      select: () => fila,
      eq: (campo: string, valor: unknown) => {
        filtros.push((l) => l[campo] === valor);
        return fila;
      },
      neq: (campo: string, valor: unknown) => {
        filtros.push((l) => l[campo] !== valor);
        return fila;
      },
      in: (campo: string, valores: readonly unknown[]) => {
        filtros.push((l) => valores.includes(l[campo]));
        return fila;
      },
      order: () => fila,
      limit: () => fila,
      then: (resolver: (v: { data: Linha[]; count: number; error: null }) => unknown) => {
        const data = tabelas[nome].filter((l) => filtros.every((f) => f(l)));
        return Promise.resolve({ data, count: data.length, error: null }).then(resolver);
      },
    };
    return fila;
  };
  return { from: (nome: string) => montar(nome as keyof typeof tabelas) } as unknown as SupabaseClient;
}

const ORG = "org-1";

function cenario() {
  const org = { organization_id: ORG };
  return {
    campaigns: [
      { id: "c-antiga", name: "Promo de novembro", status: "paused", ...org },
      { id: "c-nova", name: "Promo de novembro (cópia)", status: "draft", ...org },
      { id: "c-feita", name: "Black Friday", status: "completed", ...org },
    ],
    campaign_recipients: [
      { contact_id: "ana", campaign_id: "c-antiga", created_at: "2026-11-20T10:00:00Z", ...org },
      { contact_id: "bruno", campaign_id: "c-feita", created_at: "2026-11-19T10:00:00Z", ...org },
    ],
  };
}

describe("active campaign recipients across pages", () => {
  const created = "2026-11-20T10:00:00Z";
  const recipients = Array.from({ length: 1001 }, (_, i) => ({
    id: String(i).padStart(6, "0"),
    contact_id: `contact-${i}`,
    campaign_id: "c-antiga",
    created_at: created,
  }));

  function pagedClient(failNextPage = false) {
    return createClient("http://127.0.0.1:54321", "x".repeat(200), {
      global: {
        fetch: async (input) => {
          const url = new URL(String(input));
          if (url.pathname.endsWith("/campaigns")) return Response.json(cenario().campaigns.slice(0, 1));
          const after = url.searchParams.get("or")?.match(/id\.gt\.(\d+)/)?.[1];
          if (after && failNextPage) return Response.json({ message: "page failed" }, { status: 400 });
          const matches = after ? recipients.filter((row) => row.id > after) : recipients;
          const page = matches.slice(0, 1000);
          return Response.json(page, {
            headers: { "content-range": `0-${page.length - 1}/${matches.length}` },
          });
        },
      },
    });
  }

  it("keeps the recipient after row 1000 when all timestamps match", async () => {
    const held = await contatosJaEmCampanha(pagedClient(), ORG);
    expect(held.size).toBe(1001);
    expect(held.has("contact-1000")).toBe(true);
  });

  it("fails the read if the next page is unavailable", async () => {
    await expect(contatosJaEmCampanha(pagedClient(true), ORG)).rejects.toThrow("page failed");
  });
});

describe("campanhasQuePrendem", () => {
  it("nomeia a campanha PAUSADA que prende o contato, com o estado dela", async () => {
    const presos = await campanhasQuePrendem(adminFalso(cenario()), ORG);
    expect(presos.get("ana")).toEqual<CampanhaQuePrende>({
      id: "c-antiga",
      nome: "Promo de novembro",
      status: "paused",
    });
  });

  it("campanha concluída não prende ninguém (o veto termina quando ela termina)", async () => {
    const presos = await campanhasQuePrendem(adminFalso(cenario()), ORG);
    expect(presos.has("bruno")).toBe(false);
  });

  it("ignora a campanha que está sendo preparada — ela não prende a si mesma", async () => {
    const presos = await campanhasQuePrendem(adminFalso(cenario()), ORG, { exceto: "c-antiga" });
    expect(presos.size).toBe(0);
  });

  it("limita a leitura aos contatos da página que a tela mostra", async () => {
    const presos = await campanhasQuePrendem(adminFalso(cenario()), ORG, { contactIds: ["bruno"] });
    expect(presos.size).toBe(0);
  });

  it("contatosJaEmCampanha continua com a MESMA conta de antes", async () => {
    const presos = await contatosJaEmCampanha(adminFalso(cenario()), ORG);
    expect([...presos]).toEqual(["ana"]);
  });
});

describe("a legenda de ja_em_campanha", () => {
  it("nomeia a campanha e diz o estado dela", () => {
    const texto = legendaDaCampanhaQuePrende({
      id: "c-antiga",
      nome: "Promo de novembro",
      status: "paused",
    });
    expect(texto).toContain("“Promo de novembro”");
    expect(texto).toContain("pausada");
    expect(texto).toContain("conclua ou cancele essa campanha para liberar o contato");
  });

  it("a frase genérica (quando o nome não vem) avisa que pausada também conta", () => {
    expect(TEXTO_DA_EXCLUSAO.ja_em_campanha).toContain("Já está em outra campanha");
    expect(TEXTO_DA_EXCLUSAO.ja_em_campanha).toContain("pausada também conta");
  });

  it("o tradutor recebe só os pedaços fixos, nunca o nome no meio", () => {
    const traduzidos: string[] = [];
    const texto = legendaDaCampanhaQuePrende(
      { id: "c", nome: "Promo", status: "paused" },
      (x) => {
        traduzidos.push(x);
        return x === "Pausada" ? "En pausa" : x;
      },
    );
    expect(texto).toContain("(en pausa)");
    expect(traduzidos).not.toContain("Promo");
  });

  it("a frase em espanhol existe INTEIRA: nome e estado entram como argumento", () => {
    const texto = legendaDaCampanhaQuePrende(
      { id: "c-antiga", nome: "Promo de novembro", status: "paused" },
      (x) => traduzir(x, "es"),
    );
    expect(texto).toBe(
      "Ya está en la campaña “Promo de novembro” (pausada) — concluya o cancele esa campaña para liberar el contacto",
    );
  });
});
