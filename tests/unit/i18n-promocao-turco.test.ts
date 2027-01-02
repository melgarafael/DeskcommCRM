import { describe, expect, it } from "vitest";

import { conjuncaoDeFerramentas } from "@/lib/agent-engine/agent/idioma-do-turno";
import { perfilDaEmpresaNova } from "@/lib/auth/perfil-da-empresa-nova";
import { IDIOMAS_COM_CATALOGO } from "@/lib/i18n/catalogos";
import { localeDeData, tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMAS, normalizarIdioma, parseAcceptLanguage } from "@/lib/i18n/idiomas";
import { REGISTRO_DE_IDIOMAS } from "@/lib/i18n/registro";
import tr from "@/lib/i18n/traducoes/tr.json";
import { formatCents, moedaServidaOu, parseReaisToCents } from "@/lib/money";
import { FUSOS_DO_ONBOARDING, fusoOferecidoOuPadrao } from "@/lib/tempo/fusos";

describe("turco nas telas principais", () => {
  it("aparece no seletor e aceita o idioma do navegador", () => {
    expect(REGISTRO_DE_IDIOMAS.find((i) => i.codigo === "tr")?.nivel).toBe("telas_principais");
    expect(IDIOMAS).toContain("tr");
    expect(normalizarIdioma("tr")).toBe("tr");
    expect(parseAcceptLanguage("tr-TR,tr;q=0.9,es;q=0.5")).toBe("tr");
  });

  it("mantém fora da seleção e da carga os idiomas ainda em construção", () => {
    expect(IDIOMAS).not.toContain("zh-CN");
    expect(normalizarIdioma("zh-CN")).toBe("pt-BR");
    expect(parseAcceptLanguage("zh-CN,zh;q=0.9")).toBeNull();
    expect(parseAcceptLanguage("zh-CN,es;q=0.5")).toBe("es");
    expect(IDIOMAS_COM_CATALOGO).toEqual(["en", "fr", "pt-PT", "tr", "uk"]);
  });

  it("serve o catálogo turco e preserva a reserva em português e o espanhol", () => {
    expect(traduzir("Salvar", "tr")).toBe("Kaydet");
    expect(traduzir("Negócios", "tr")).toBe("Fırsatlar");
    expect(traduzir("Leads novos", "tr")).toBe("Yeni potansiyel müşteriler");
    expect(traduzir("frase ausente no catálogo turco", "tr")).toBe("frase ausente no catálogo turco");
    expect(traduzir("Plano atual", "es")).toBe("Plan actual");
    expect(conjuncaoDeFerramentas("tr")).toBe(" veya ");
  });

  it("mantém os comandos que a escalada e a importação de perguntas reconhecem", () => {
    for (const [chave, valor] of Object.entries(tr)) {
      for (const comando of ["RESPONDER", "PERGUNTAR", "## Pergunta:", "## Resposta:"]) {
        if (chave.includes(comando)) expect(valor, chave).toContain(comando);
      }
    }
  });

  it("explica que ligar a opção de não enviar interrompe o aviso", () => {
    const opcao = traduzir("Não enviar aviso de caso", "tr");
    expect(opcao).toBe("Vaka bildirimi gönderme");
    const avisos = Object.entries(tr).filter(([chave]) =>
      chave.includes('"Não enviar aviso de caso" ligado'),
    );
    expect(avisos.length).toBeGreaterThan(0);
    for (const [chave, valor] of avisos) {
      expect(valor, chave).toContain(`“${opcao}” seçeneği açık`);
    }
  });

  it("usa as datas em turco e lê a lira com vírgula decimal", () => {
    expect(localeDeData("tr").code).toBe("tr");
    expect(tagDeIdioma("tr")).toBe("tr");
    expect(moedaServidaOu("TRY")).toBe("TRY");
    expect(parseReaisToCents("1.234,56", "TRY")).toBe(123456);
    expect(formatCents(123456, "TRY")).toBe("₺1.234,56");
  });

  it("oferece Istambul e infere a moeda pela região, não só pelo idioma", () => {
    expect(traduzir("Istambul (Turquia)", "tr")).toBe("İstanbul (Türkiye)");
    expect(FUSOS_DO_ONBOARDING.map((f) => f.id)).toContain("Europe/Istanbul");
    expect(fusoOferecidoOuPadrao("Europe/Istanbul")).toBe("Europe/Istanbul");
    const esperado = { locale: "tr", timezone: "Europe/Istanbul", currency: "TRY" };
    expect(perfilDaEmpresaNova({ acceptLanguage: "tr-TR,tr;q=0.9" })).toMatchObject(esperado);
    expect(perfilDaEmpresaNova({ idioma: "tr", fuso: "Europe/Istanbul" })).toMatchObject(esperado);
    expect(perfilDaEmpresaNova({ idioma: "tr" })).toEqual({ locale: "tr" });
  });
});
