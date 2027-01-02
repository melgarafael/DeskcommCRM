/**
 * Fato que não é defeito não pode virar argumento de venda: link de metadado do
 * WordPress, construtor em domínio próprio e ano antigo no rodapé marcavam
 * `site-ruim` em site bom, e a primeira mensagem podia citar isso.
 */
import { describe, expect, it } from "vitest";

import {
  estrategiaDoCandidato,
  montarDadosDeAbordagem,
  pontuarCandidato,
} from "@/lib/prospecting/estrategia-site";
import { siteEnrichmentSchema } from "@/lib/prospecting/schema";
import type { SiteEnrichment } from "@/lib/prospecting/site-classify";
import { normalizarVeredito } from "@/lib/prospecting/site-efetivo";
import { auditarSite } from "@/lib/prospecting/site-fetch";

const AGORA = "2027-01-02T12:00:00.000Z";
const ANO_VELHO = new Date().getFullYear() - 3;
const WIX = '<script src="https://static.parastorage.com/x.js"></script>';

function pagina(head = "", rodape = "", viewport = true): string {
  return `<!doctype html><html><head><title>Clínica Vitta</title>${
    viewport ? '<meta name="viewport" content="width=device-width">' : ""
  }${head}</head><body><p>${"Atendemos com hora marcada na região. ".repeat(60)}</p>${rodape}</body></html>`;
}

const auditar = (html: string, url = "https://vitta.test/") =>
  auditarSite(
    url,
    AGORA,
    (async () => new Response(html, { status: 200 })) as unknown as typeof fetch,
    async () => {},
  );

const DADOS = {
  name: "Clínica Vitta",
  category: "Clínica",
  address: "Rua das Flores, 123",
  website: "https://vitta.test/",
  rating: 4.9,
  reviews: 120,
  socials: [] as string[],
};

describe("conteúdo misto: só o que o navegador baixa", () => {
  it.each(["profile", "canonical", "alternate", "pingback", "shortlink"])(
    'link rel="%s" em http:// não é defeito',
    async (rel) => {
      const v = await auditar(pagina(`<link rel="${rel}" href="http://gmpg.org/xfn/11">`));
      expect(v.classe).toBe("site-ok");
      expect(v.problemas).toEqual([]);
    },
  );

  it.each([
    '<link rel="stylesheet" href="http://cdn.test/a.css">',
    "<link href='http://cdn.test/a.css' rel='stylesheet'>",
    '<link rel="shortcut icon" href="http://cdn.test/f.ico">',
    "<link rel=preload href=\"http://cdn.test/a.js\">",
    '<link rel="profile" href="http://gmpg.org/xfn/11"><link rel="stylesheet" href="http://cdn.test/a.css">',
    '<script src="http://cdn.test/a.js"></script>',
  ])("recurso carregado por http:// continua defeito: %s", async (tag) => {
    const v = await auditar(pagina(tag));
    expect(v.classe).toBe("site-ruim");
    expect(v.problemas).toEqual(["conteudo-misto"]);
  });
});

describe("construtor e ano do rodapé são observação", () => {
  it("construtor em domínio próprio não classifica", async () => {
    const v = await auditar(pagina(WIX));
    expect(v.classe).toBe("site-ok");
    expect(v.problemas).toEqual([]);
    expect(v.observacoes).toEqual(["construtor-Wix"]);
  });

  it("site no endereço do construtor continua defeito", async () => {
    const v = await auditar(pagina(WIX), "https://vitta.wixsite.com/clinica");
    expect(v.classe).toBe("site-ruim");
    expect(v.problemas).toEqual(["construtor-Wix"]);
    expect(v.observacoes).toBeUndefined();
  });

  it("ano antigo no rodapé não classifica", async () => {
    const v = await auditar(pagina("", `<footer>© ${ANO_VELHO} Vitta</footer>`));
    expect(v.classe).toBe("site-ok");
    expect(v.observacoes).toEqual([`sem-atualizacao-desde-${ANO_VELHO}`]);
  });

  it("defeito de verdade continua valendo ao lado da observação", async () => {
    const v = await auditar(pagina(WIX, "", false));
    expect(v.classe).toBe("site-ruim");
    expect(v.problemas).toEqual(["nao-mobile"]);
    expect(v.observacoes).toEqual(["construtor-Wix"]);
  });

  it("a observação não chega à mensagem e não soma prioridade", async () => {
    const v = await auditar(pagina(WIX, `<footer>© ${ANO_VELHO} Vitta</footer>`));
    const estrategia = estrategiaDoCandidato(DADOS, v, { ofertas: ["site"], nicho: "clínica", status: "new" });
    const enviado = JSON.stringify([montarDadosDeAbordagem(DADOS, v)["Auditoria"], estrategia]);
    expect(enviado).not.toMatch(/Wix|construtor|modelo pronto|parado desde/i);
    expect(pontuarCandidato(4.9, 120, v.classe).valor).toBe(pontuarCandidato(4.9, 120, "site-ok").valor);
  });

  it("o veredito com observação passa pelo schema que a tela valida", async () => {
    const v = await auditar(pagina(WIX));
    expect(siteEnrichmentSchema.parse(v).observacoes).toEqual(["construtor-Wix"]);
  });
});

describe("veredito já gravado é corrigido na leitura", () => {
  const gravado = async (mudancas: Partial<SiteEnrichment>): Promise<SiteEnrichment> => ({
    ...(await auditar(pagina())),
    classe: "site-ruim",
    ...mudancas,
  });

  it("só construtor em domínio próprio e ano: volta a site-ok", async () => {
    const lido = normalizarVeredito(
      await gravado({ problemas: ["construtor-Wix", "sem-atualizacao-desde-2023"] }),
    );
    expect(lido.classe).toBe("site-ok");
    expect(lido.problemas).toEqual([]);
    expect(lido.observacoes).toEqual(["construtor-Wix", "sem-atualizacao-desde-2023"]);
    expect(normalizarVeredito(lido)).toBe(lido);
  });

  it("construtor no endereço dele fica como estava", async () => {
    const original = await gravado({
      problemas: ["construtor-Wix"],
      final_url: "https://vitta.wixsite.com/clinica",
    });
    expect(normalizarVeredito(original)).toBe(original);
  });
});
