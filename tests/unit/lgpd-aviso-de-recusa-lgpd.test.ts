/**
 * O aviso de recusa ao titular BRASILEIRO (#6739, doc 569 B) diz o que a LGPD manda dizer.
 *
 * Art. 18, § 4º: quando não pode atender, o controlador responde ao titular indicando as
 * razões. O texto leva o motivo, cita esse dispositivo (e não o art. 18, II do acesso, nem o
 * art. 19 que o doc 154 achou citado errado), e NÃO promete prazo: o prazo de um mês e a
 * prorrogação são do RGPD (art. 12.º), e a decisão os deixou fora do Brasil.
 */
import { describe, expect, it } from "vitest";

import type { MarcaDeSaida } from "@/lib/branding/saida";
import { montarAvisoDeRecusaLgpd } from "@/lib/lgpd/aviso-de-recusa-lgpd";
import { MotivoObrigatorio } from "@/lib/lgpd/avisos-do-artigo-12";

const MARCA: MarcaDeSaida = {
  nome: "Silva & Filhos",
  logoUrl: null,
  accent: "#2f6f4e",
  accentFg: "#ffffff",
  origens: { nome: "banco", cor: "banco" },
};

const aviso = (motivo = "Não encontramos cadastro seu nesta empresa.") => ({
  requestId: "abcd1234-ef00-4000-8000-000000000000",
  marca: MARCA,
  motivo,
  // 02h UTC de 11/09 ainda é 10/09 em São Paulo: a data é a do titular brasileiro.
  recebidoEm: new Date("2026-09-11T02:00:00Z"),
});

describe("o aviso de recusa brasileiro", () => {
  it("é pt-BR, diz que não foi atendida, leva o motivo e a data de recebimento", () => {
    const t = montarAvisoDeRecusaLgpd(aviso());
    expect(t.html).toContain('<html lang="pt-BR">');
    expect(t.subject).toBe("Sua solicitação sobre dados pessoais não foi atendida #abcd1234");
    for (const corpo of [t.html, t.text]) {
      expect(corpo).toContain("Não encontramos cadastro seu nesta empresa.");
      expect(corpo).toContain("recebida em 10/09/2026");
    }
    expect(t.html).toContain("PEDIDO:abcd1234");
  });

  it("cita o art. 18, § 4º da LGPD — e nenhum outro dispositivo", () => {
    const t = montarAvisoDeRecusaLgpd(aviso());
    for (const corpo of [t.html, t.text]) {
      expect(corpo).toContain("LGPD, art. 18, § 4º (Lei nº 13.709/2018)");
      expect(corpo).not.toMatch(/art\. 19|18, II|RGPD|12\.º/i);
    }
  });

  it("não promete prazo nem prorrogação, que a LGPD não prevê", () => {
    const t = montarAvisoDeRecusaLgpd(aviso());
    expect(`${t.subject}${t.html}${t.text}`).not.toMatch(/prazo|prorrog|um mês|dias/i);
  });

  it("recusa sem motivo LANÇA", () => {
    expect(() => montarAvisoDeRecusaLgpd(aviso("   "))).toThrow(MotivoObrigatorio);
  });

  it("o motivo entra ESCAPADO no HTML e cru no texto puro", () => {
    const t = montarAvisoDeRecusaLgpd(aviso("<b>duplicado</b> & repetido"));
    expect(t.html).toContain("&lt;b&gt;duplicado&lt;/b&gt; &amp; repetido");
    expect(t.html).not.toContain("<b>duplicado</b>");
    expect(t.text).toContain("<b>duplicado</b> & repetido");
  });

  it("o remetente é a marca de quem operou, não o produto", () => {
    const t = montarAvisoDeRecusaLgpd(aviso());
    expect(t.html).toContain("Silva &amp; Filhos");
    expect(t.text).toContain("Silva & Filhos");
    expect(`${t.subject}${t.html}${t.text}`).not.toContain("Deskcomm");
  });
});
