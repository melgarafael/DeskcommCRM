import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { diaEMes, textoDoAviso } from "./avisos";

/**
 * As frases da régua (spec §7d). A data sai no FUSO da empresa: formatada em
 * UTC, "venceu em 05/10" viraria 06/10 para quem venceu às 23 h em São Paulo.
 */
const MEIA_NOITE_E_MEIA_UTC = new Date("2026-10-06T02:30:00Z");
const SP = "America/Sao_Paulo";

describe("diaEMes", () => {
  it("⭐ a data sai no fuso da empresa: 02:30 UTC de 06/10 é 05/10 em São Paulo", () => {
    expect(diaEMes(MEIA_NOITE_E_MEIA_UTC, "pt-BR", SP)).toBe("05/10");
    expect(diaEMes(MEIA_NOITE_E_MEIA_UTC, "pt-BR", "UTC")).toBe("06/10");
  });

  it("fuso inválido gravado na empresa (ou nenhum) cai no de São Paulo", () => {
    expect(diaEMes(MEIA_NOITE_E_MEIA_UTC, "pt-BR", "Marte/Olimpo")).toBe("05/10");
    expect(diaEMes(MEIA_NOITE_E_MEIA_UTC, "pt-BR", null)).toBe("05/10");
  });
});

describe("textoDoAviso", () => {
  const base = { data: MEIA_NOITE_E_MEIA_UTC, idioma: "pt-BR" as const, fuso: SP };

  it.each([
    ["trial_acabando", "teste", "info", "Seu teste grátis termina em 05/10"],
    ["venceu", "atraso", "warn", "Não identificamos o pagamento de 05/10"],
    ["venceu", "teste", "warn", "Seu teste grátis acabou em 05/10"],
    ["suspende_em_breve", "atraso", "critical", "Sua conta será suspensa em 05/10"],
    ["suspende_em_breve", "teste", "critical", "Sua conta será suspensa em 05/10"],
    ["suspensa", "atraso", "critical", "Conta suspensa por falta de pagamento"],
    ["suspensa", "teste", "critical", "Conta suspensa: o teste grátis terminou"],
    ["liberada", "atraso", "info", "Sua conta foi liberada"],
    ["primeiro_pagamento", "atraso", "info", "Pagamento confirmado: seu CRM está liberado"],
  ] as const)("%s (%s) → %s: %s", (assunto, origem, severidade, titulo) => {
    const texto = textoDoAviso(assunto, { ...base, origem });
    expect(texto.titulo).toBe(titulo);
    expect(texto.severidade).toBe(severidade);
    expect(texto.corpo.length).toBeGreaterThan(20);
  });

  it("quem cancelou lê que precisa assinar de novo, e não que o pagamento falhou", () => {
    expect(textoDoAviso("suspende_em_breve", { ...base, origem: "cancelamento" }).corpo).toBe(
      "Você cancelou a assinatura. Assine de novo em Plano e cobrança para continuar usando.",
    );
  });

  it("⭐ trial vencido sem pagamento lê 'teste grátis' + 'assine'; pagamento atrasado lê 'pagamento' + 'pague' (#2753)", () => {
    const doTrial = textoDoAviso("suspende_em_breve", { ...base, origem: "teste" }).corpo;
    const doAtraso = textoDoAviso("suspende_em_breve", { ...base, origem: "atraso" }).corpo;
    expect(doTrial).toContain("teste grátis");
    expect(doTrial).toContain("Assine em Plano e cobrança");
    expect(doTrial).not.toContain("Pague pelo link");
    expect(doAtraso).toContain("Pague pelo link");
    expect(doAtraso).not.toContain("teste grátis");

    // Na suspensão a diferença é ainda maior: não há pagamento pendente para
    // esperar, então a conta volta a funcionar quando ele ASSINA.
    expect(textoDoAviso("suspensa", { ...base, origem: "teste" }).corpo).toContain("Assine em Plano e cobrança para reativar");
    expect(textoDoAviso("suspensa", { ...base, origem: "atraso" }).corpo).toContain("assim que o pagamento for confirmado");
  });

  it("fala espanhol", () => {
    expect(textoDoAviso("venceu", { ...base, origem: "atraso", idioma: "es" }).titulo).toBe("No identificamos el pago del 05/10");
  });

  describe("a 1ª cobrança no cartão", () => {
    const cobranca = { precoCents: 7900, moeda: "USD" as const, impostoPorFora: false };
    const doCartao = (idioma: "pt-BR" | "es" | "en", c = cobranca) =>
      textoDoAviso("trial_acabando", { ...base, idioma, origem: "teste_com_cartao", cobranca: c });

    it("⭐ em espanhol diz o dia por extenso, quanto sai do cartão e como cancelar", () => {
      expect(doCartao("es")).toEqual({
        titulo: "Tu prueba gratis termina el 5 de octubre",
        corpo:
          "Ese día se cobran US$79 a tu tarjeta y tu cuenta sigue funcionando sin interrupción. Si quieres cancelar, hazlo antes de esa fecha en «Plan y facturación» y no se te cobra nada.",
        severidade: "info",
        caminhoDoBotao: { rotulo: "Ver mi plan", caminho: "/app/settings/billing" },
      });
    });

    it("onde o imposto é somado, o valor diz isso", () => {
      expect(doCartao("es", { ...cobranca, impostoPorFora: true }).corpo).toContain("se cobran US$79 más impuestos a tu tarjeta");
    });

    it("português e inglês não herdam o espanhol, e centavos quebrados aparecem", () => {
      expect(doCartao("pt-BR").titulo).toBe("Seu teste grátis termina em 5 de outubro");
      expect(doCartao("en", { ...cobranca, precoCents: 7950 }).corpo).toContain("US$79.50 will be charged");
    });
  });

  it("⭐ #5800: o primeiro pagamento tem texto próprio e botão para o app", () => {
    const texto = textoDoAviso("primeiro_pagamento", { ...base, origem: "atraso" });
    expect(texto).toEqual({
      titulo: "Pagamento confirmado: seu CRM está liberado",
      corpo: "Recebemos o seu pagamento. Entre no CRM para conectar o WhatsApp e configurar o seu assistente.",
      severidade: "info",
      caminhoDoBotao: { rotulo: "Entrar no CRM", caminho: "/app" },
    });
    // A reativação por atraso NÃO ganha botão próprio: ela continua levando a
    // Plano e cobrança, que é onde a fatura está.
    expect(textoDoAviso("liberada", { ...base, origem: "atraso" })).not.toHaveProperty("caminhoDoBotao");
  });

  it("#5800: as três frases novas existem nos idiomas que a frase de reativação já tem (es, en, e o catálogo tr)", () => {
    const pt = textoDoAviso("primeiro_pagamento", { ...base, origem: "atraso" });
    for (const idioma of ["es", "en"] as const) {
      const traduzido = textoDoAviso("primeiro_pagamento", { ...base, origem: "atraso", idioma });
      expect(traduzido.titulo, `${idioma}: título sem tradução`).not.toBe(pt.titulo);
      expect(traduzido.corpo, `${idioma}: corpo sem tradução`).not.toBe(pt.corpo);
      expect(traduzido.caminhoDoBotao?.rotulo, `${idioma}: botão sem tradução`).not.toBe(pt.caminhoDoBotao?.rotulo);
      // O caminho não se traduz: o botão aponta para o app em qualquer idioma.
      expect(traduzido.caminhoDoBotao?.caminho).toBe("/app");
    }
    // `tr` está em construção: `traduzir` ainda não o serve, mas o catálogo leva
    // a mesma frase do "liberada" para o dia em que o idioma entrar no ar.
    const tr = JSON.parse(readFileSync(join(__dirname, "..", "i18n", "traducoes", "tr.json"), "utf8")) as Record<string, string>;
    expect(tr[pt.titulo]).toBe("Ödeme onaylandı: CRM'iniz kullanıma hazır");
    expect(tr[pt.corpo]).toBe("Ödemenizi aldık. WhatsApp'ı bağlamak ve asistanınızı yapılandırmak için CRM'e girin.");
    expect(tr[pt.caminhoDoBotao!.rotulo]).toBe("CRM'e girin");
  });
});
