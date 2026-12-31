import { describe, expect, it } from "vitest";

import fixture from "@/tests/fixtures/convites-2649-html-main.json";
import type { MarcaDeSaida } from "@/lib/branding/saida";
import { montarTemplateDeAcesso, type ModeloDeAcesso } from "@/lib/email/templates/acesso-gotrue";
import { buildInviteEmail } from "@/lib/email/templates/invite";

// O fixture anterior ao redesign continua prendendo conteúdo, URLs, assunto e
// texto puro. A moldura pode evoluir sem mudar o contrato de acesso ou convite.
const opcoes = {
  inviterName: "Ana",
  orgName: "Equipe sintética",
  role: "agent",
  acceptUrl: "https://crm.example.test/team/accept-invite/token",
  expiresAt: new Date("2026-11-01T12:00:00Z"),
};

describe("novo layout preserva o conteúdo dos e-mails distribuídos", () => {
  it.each(fixture.casos)("$tipo, logo $marca.logoUrl: texto e destinos preservados", (caso) => {
    const marca = caso.marca as MarcaDeSaida;
    const atual =
      caso.tipo === "convite"
        ? buildInviteEmail({ ...opcoes, marca })
        : montarTemplateDeAcesso(caso.tipo as ModeloDeAcesso, marca);
    const esperado = caso.esperado;
    const htmlAtual = typeof atual === "string" ? atual : atual.html;
    const htmlAnterior = typeof esperado === "string" ? esperado : esperado.html;
    const docAtual = new DOMParser().parseFromString(htmlAtual, "text/html");
    const docAnterior = new DOMParser().parseFromString(htmlAnterior, "text/html");
    const texto = (elemento: Element | null) => elemento?.textContent?.replace(/\s+/g, " ").trim();
    expect(texto(docAtual.querySelector("[data-email-conteudo]"))).toBe(texto(docAnterior.body));
    const links = (doc: Document) =>
      [...doc.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links(docAtual)).toEqual(links(docAnterior));
    expect(docAtual.documentElement.lang).toBe(docAnterior.documentElement.lang);
    if (typeof atual !== "string" && typeof esperado !== "string") {
      expect(atual.subject).toBe(esperado.subject);
      expect(atual.text).toBe(esperado.text);
    }
  });

  it("a URL do convite não vira atributo nem elemento HTML, e continua copiável", () => {
    const acceptUrl = 'https://crm.example.test/aceitar?a=1&b="><img src=x onerror=alert(1)>';
    const caso = fixture.casos[0];
    if (!caso) throw new Error("Falta o caso sintético de convite no fixture da main.");
    const marca = caso.marca as MarcaDeSaida;
    const { html, text } = buildInviteEmail({ ...opcoes, marca, acceptUrl });
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelector("a")?.getAttribute("href")).toBe(acceptUrl);
    expect(doc.querySelector("img[onerror]")).toBeNull();
    expect(doc.querySelector("span")?.textContent).toBe(acceptUrl);
    expect(text).toContain(acceptUrl);
    expect(html).toContain("&amp;b=&quot;&gt;&lt;img");
  });
});
