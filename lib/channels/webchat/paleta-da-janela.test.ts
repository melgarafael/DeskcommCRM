import { describe, expect, it, vi } from "vitest";

import { razaoDeContraste } from "@/lib/branding/contraste";

vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.com" } }));

import { folhaDaJanela } from "./css-da-janela";
import { montarJanela } from "./janela-html";
import { PALETA_PADRAO, paletaDaJanela } from "./paleta-da-janela";

const janela = (config: Record<string, unknown>, folha: string | null = null) =>
  montarJanela({
    chave: "wck_teste",
    marca: { nome: "Loja", logoUrl: null, accent: "#506d48", accentFg: "#ffffff", origens: { nome: "padrao", cor: "padrao" } },
    config: config as never,
    controlador: { razaoSocial: null, politicaUrl: null },
    origens: [],
    folha,
  }).html;

describe("paletaDaJanela", () => {
  // Uma grade do espaço de cor inteiro, com os tons médios, onde o contraste é mais apertado.
  const niveis = ["00", "33", "66", "80", "99", "cc", "ff"];
  const fundos = niveis.flatMap((r) => niveis.flatMap((g) => niveis.map((b) => `#${r}${g}${b}`)));

  it("todo fundo deixa todo texto acima de 4,5:1", () => {
    const ruins = fundos.filter((fundo) => {
      const p = paletaDaJanela(fundo, "#506d48");
      return [
        [p.texto, p.fundo],
        [p.suave, p.fundo],
        [p.erro, p.fundo],
        [p.balaoTexto, p.balao],
        [p.balaoSuave, p.balao],
      ].some(([frente, atras]) => razaoDeContraste(frente!, atras!) < 4.5);
    });
    expect(ruins).toEqual([]);
  });

  it("anel de foco troca de cor quando o destaque some no fundo", () => {
    expect(paletaDaJanela("#506d48", "#506d48").foco).not.toBeNull();
    expect(paletaDaJanela("#ffffff", "#506d48").foco).toBeNull();
  });

  it.each([undefined, "", "red", "#12"])("fundo %j mantém a janela de sempre", (fundo) => {
    expect(paletaDaJanela(fundo, "#506d48")).toBe(PALETA_PADRAO);
  });
});

describe("montarJanela com fundo e CSS", () => {
  it("fundo escuro sai com letra clara", () => {
    const html = janela({ cor_de_fundo: "#0f172a" });
    expect(html).toContain("--fundo: #0f172a; --texto: #ffffff");
    expect(html).toContain("color-scheme: dark");
  });

  it("o CSS cru da configuração nunca entra sozinho: só a folha validada", () => {
    expect(janela({ css: ".msg-atendente { color: #123123 }" })).not.toContain("#123123");
  });

  it("a folha validada entra depois da folha da janela", async () => {
    const folha = await folhaDaJanela(".msg-atendente { background-color: #e0f2fe }");
    const html = janela({}, folha);
    expect(html.indexOf("#e0f2fe")).toBeGreaterThan(html.indexOf(".msg-atendente { background: var(--balao)"));
  });

  it.each([
    ".aviso { display: none }",
    ".msg-atendente { background-image: url(https://x.test/a.png) }",
    "@import 'https://x.test/a.css';",
    ".a { color: red } </style><script>",
    "#webchat-form { color: red }",
  ])("recusa %s", async (css) => {
    expect(await folhaDaJanela(css)).toBeNull();
  });
});
