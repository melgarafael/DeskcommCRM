// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInContext } from "node:vm";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { CHAVES_DE_CAPTURA_GOOGLE } from "@/lib/plataformas-de-anuncio/google/metadados-da-campanha";
import { fbcValido, fbpValido } from "@/lib/plataformas-de-anuncio/meta/fbc";

const source = readFileSync("public/rastreio/v1.js", "utf8");
const windows: JSDOM[] = [];
function site(
  query = "",
  stored?: string,
  extra = "",
  blocked = false,
  cookies: string[] = [],
) {
  const dom = new JSDOM(
    `<a id="target" href="https://wa.me/5511999999999?text=original">WhatsApp</a><a id="other" href="https://wa.me/5521888888888">Outro</a><a id="lookalike" href="https://wa.me.evil.test/5511999999999">Falso</a><script src="https://crm.example/rastreio/v1.js" data-org="loja" data-google-whatsapp="5511999999999" data-meta-whatsapp="5511999999999" ${extra}></script>`,
    { url: `https://site.example/${query}`, runScripts: "outside-only" },
  );
  windows.push(dom);
  const { window } = dom;
  for (const cookie of cookies) window.document.cookie = cookie;
  const key = "rastreio:v1:https://crm.example:loja";
  if (stored) window.sessionStorage.setItem(key, stored);
  if (blocked)
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new Error("blocked");
      },
    });
  Object.defineProperty(window.document, "currentScript", {
    value: window.document.querySelector("script"),
  });
  const run = () => runInContext(source, dom.getInternalVMContext());
  run();
  return {
    dom,
    window,
    key,
    run,
    link: window.document.querySelector<HTMLAnchorElement>("#target")!,
  };
}
afterEach(() => {
  windows.splice(0).forEach((dom) => dom.window.close());
});

describe("script público do site", () => {
  it("a lista da página acompanha as chaves de campanha que o servidor aceita", () => {
    for (const chave of CHAVES_DE_CAPTURA_GOOGLE) expect(source).toContain(`"${chave}"`);
  });
  it("preserva IDs decimais longos e rótulos, descarta macros e dados privados", () => {
    const { link, window, key } = site(`?${new URLSearchParams({
      gclid: "click-real",
      campaignid: "90071992547409930001",
      adgroupid: "456",
      ad_id: "789",
      google_customer_id: "1234567890",
      utm_campaign: "Pesquisa Rio",
      utm_adset: "Grupo Barra",
      utm_ad: "Anúncio A",
      creative: "{creative}",
      customerid: "gclid-nao-e-conta",
      utm_content: "https://site.example/privado",
      phone: "privado",
    })}`);
    expect(Object.fromEntries(new URL(link.href).searchParams)).toEqual({
      gclid: "click-real",
      campaignid: "90071992547409930001",
      adgroupid: "456",
      ad_id: "789",
      google_customer_id: "1234567890",
      utm_campaign: "Pesquisa Rio",
      utm_adset: "Grupo Barra",
      utm_ad: "Anúncio A",
    });
    expect(window.sessionStorage.getItem(key)).not.toContain("privado");
    expect(window.sessionStorage.getItem(key)).not.toContain("{creative}");
  });
  it.each(["gclid", "gbraid", "wbraid"])(
    "preserva %s, filtra parâmetros e só muda o número configurado",
    (name) => {
      const { window, link, key } = site(`?${name}=real-123&utm_campaign=oferta&email=privado`);
      const url = new URL(link.href);
      expect(url.origin + url.pathname).toBe("https://crm.example/api/v1/anuncios/google/loja");
      expect(Object.fromEntries(url.searchParams)).toEqual({
        [name]: "real-123",
        utm_campaign: "oferta",
      });
      expect(window.sessionStorage.getItem(key)).not.toContain("privado");
      expect(window.document.querySelector("#other")!.getAttribute("href")).toBe(
        "https://wa.me/5521888888888",
      );
      expect(window.document.querySelector("#lookalike")!.getAttribute("href")).toContain(
        "evil.test",
      );
    },
  );
  it("recupera a origem na próxima página e envia UTMs ao caminho do site", () => {
    const first = site("?utm_source=instagram&utm_campaign=oferta&utm_adset=grupo");
    const next = site("catalogo", first.window.sessionStorage.getItem(first.key)!);
    expect(next.link.href).toContain("/anuncios/meta/loja?");
    expect(new URL(next.link.href).searchParams.get("utm_adset")).toBe("grupo");
  });
  it("parâmetro genérico de conta numa página comum não troca a origem da sessão", () => {
    const { link } = site("?customer_id=1234567890", JSON.stringify({ gclid: "clique-anterior", utm_campaign: "Anterior" }));
    expect(Object.fromEntries(new URL(link.href).searchParams)).toEqual({ gclid: "clique-anterior", utm_campaign: "Anterior" });
  });
  it("UTM não Google mantém a truncagem anterior", () => {
    const { link } = site(`?utm_campaign=${"a".repeat(201)}`);
    expect(new URL(link.href).searchParams.get("utm_campaign")).toBe("a".repeat(200));
  });
  // #5190: o fbclid é identificador de clique. Cortado em 200 ele virava um
  // `fbc` que não casa com clique nenhum na Meta.
  it("fbclid passa inteiro quando tem mais de 200 caracteres", () => {
    const fbclid = `IwZXh0bgNhZW0_aem_${"A1b2".repeat(60)}xy`;
    const { link } = site(`?utm_source=an&fbclid=${fbclid}`);
    const enviado = new URL(link.href).searchParams;
    expect(link.href).toContain("/anuncios/meta/loja?");
    expect(enviado.get("fbclid")).toBe(fbclid);
    expect(enviado.get("fbclid")).toHaveLength(260);
  });
  it("fbclid vai até 512 inteiro; com 513 não vai (nunca cortado), e as UTMs seguem", () => {
    const noTeto = site(`?utm_source=ig&fbclid=${"a".repeat(512)}`);
    expect(new URL(noTeto.link.href).searchParams.get("fbclid")).toBe("a".repeat(512));
    const acima = site(`?utm_source=ig&fbclid=${"a".repeat(513)}`);
    expect(Object.fromEntries(new URL(acima.link.href).searchParams)).toEqual({ utm_source: "ig" });
  });
  it("fbclid com caractere que identificador não tem é descartado", () => {
    const { link } = site(`?utm_source=ig&fbclid=${encodeURIComponent("abc def")}`);
    expect(Object.fromEntries(new URL(link.href).searchParams)).toEqual({ utm_source: "ig" });
  });
  it("não mistura campanhas novas com um clique antigo", () => {
    const { link } = site(
      "?wbraid=novo",
      JSON.stringify({ gclid: "velho", utm_campaign: "antiga" }),
    );
    expect(new URL(link.href).searchParams.toString()).toBe("wbraid=novo");
  });
  it("sem origem, com macro ou storage corrompido mantém o WhatsApp", () => {
    for (const query of ["", "?gclid=%7Bgclid%7D", "?gclid=%3Cscript%3E"]) {
      expect(site(query, "bad-json").link.href).toBe("https://wa.me/5511999999999?text=original");
    }
  });
  it("uma origem explícita inválida limpa a anterior em vez de reaproveitar outro clique", () => {
    const { link, window, key } = site("?gclid=%7Bgclid%7D", JSON.stringify({ gclid: "antigo" }));
    expect(link.href).toBe("https://wa.me/5511999999999?text=original");
    expect(window.sessionStorage.getItem(key)).toBe("{}");
  });
  it("storage bloqueado ou desligado não impede capturar a página atual", () => {
    expect(site("?gclid=real", undefined, "", true).link.href).toContain("gclid=real");
    const disabled = site("?gclid=real", undefined, 'data-storage="none"');
    expect(disabled.link.href).toContain("gclid=real");
    expect(disabled.window.sessionStorage.getItem(disabled.key)).toBeNull();
  });
  it("links dinâmicos, exclusão e alteração pelo site não geram loop", async () => {
    const { window, link } = site("?gclid=real");
    const dynamic = window.document.createElement("a");
    dynamic.href = "https://api.whatsapp.com/send?phone=5511999999999";
    window.document.body.append(dynamic);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dynamic.href).toContain("/anuncios/google/");
    link.setAttribute("data-rastreio-ignorar", "");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(link.href).toBe("https://wa.me/5511999999999?text=original");
    dynamic.href = "https://example.org/";
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dynamic.href).toBe("https://example.org/");
  });
  it("duas inclusões e cliques com teclado preservam uma única captura", () => {
    const { window, link, run } = site("?gclid=primeiro");
    run();
    window.history.pushState({}, "", "/novo?wbraid=segundo");
    const event = new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
    });
    // Evita navegação apenas no teste; o script não pode cancelar o clique.
    link.addEventListener("click", (e) => {
      expect(e.defaultPrevented).toBe(false);
      e.preventDefault();
    });
    link.dispatchEvent(event);
    expect(new URL(link.href).searchParams.toString()).toBe("wbraid=segundo");
  });
});

describe("script com link nomeado", () => {
  const id = "11223344-1111-4111-8111-112233445566";
  const attrs = `data-link-id="${id}" data-whatsapp="5511999999999"`;
  it("captura clique orgânico sem alterar o outro número", () => {
    const { link, window } = site("", undefined, attrs);
    expect(link.href).toBe(`https://crm.example/api/v1/rastreio/${id}`);
    expect(window.document.querySelector<HTMLAnchorElement>("#other")!.href).toBe(
      "https://wa.me/5521888888888",
    );
  });
  it("preserva identificadores sem parâmetros privados", () => {
    const { link } = site("?gbraid=abc&utm_campaign=teste&email=privado", undefined, attrs);
    expect(new URL(link.href).searchParams.toString()).toBe("gbraid=abc&utm_campaign=teste");
  });
  it("UUID inválido desliga o script em vez de construir rota arbitrária", () => {
    expect(
      site("?gclid=real", undefined, 'data-link-id="../admin" data-whatsapp="5511999999999"').link
        .href,
    ).toContain("wa.me");
  });
});

describe("cookies _fbc e _fbp do Pixel da Meta no script do site (#5391)", () => {
  const FBC = "fb.1.1700000000123.IwZXh0bgNhZW0_aem_Sintetico123";
  const FBP = "fb.1.1700000000123.1098115397";
  const linkId = "11223344-1111-4111-8111-112233445566";
  const linkAttrs = `data-link-id="${linkId}" data-whatsapp="5511999999999"`;

  it("com _fbc e _fbp válidos e UTM da Meta, leva fbc e fbp na query sem gravar no sessionStorage", () => {
    const { link, window, key } = site(
      "?utm_source=meta&utm_campaign=verao",
      undefined,
      "",
      false,
      [`_fbc=${FBC}`, `_fbp=${FBP}`, "outro_cookie=privado"],
    );
    const url = new URL(link.href);
    expect(url.origin + url.pathname).toBe("https://crm.example/api/v1/anuncios/meta/loja");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      utm_source: "meta",
      utm_campaign: "verao",
      fbc: FBC,
      fbp: FBP,
    });
    expect(window.sessionStorage.getItem(key)).not.toContain("fbc");
    expect(window.sessionStorage.getItem(key)).not.toContain("fbp");
    expect(link.href).not.toContain("privado");
  });

  it("lê _fbc e _fbp na hora do clique quando o Pixel grava os cookies depois do script", async () => {
    const { window, link } = site("?utm_source=ig&fbclid=IwSintetico");
    expect(new URL(link.href).searchParams.get("fbc")).toBeNull();
    expect(new URL(link.href).searchParams.get("fbp")).toBeNull();

    window.document.cookie = `_fbc=${FBC}`;
    window.document.cookie = `_fbp=${FBP}`;
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true });
    link.addEventListener("click", (e) => {
      expect(e.defaultPrevented).toBe(false);
      e.preventDefault();
    });
    link.dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const params = new URL(link.href).searchParams;
    expect(params.get("fbc")).toBe(FBC);
    expect(params.get("fbp")).toBe(FBP);
    expect(params.get("fbclid")).toBe("IwSintetico");
  });

  it("sem cookie ou com cookie inválido, o link sai idêntico ao de hoje (nunca corta)", () => {
    const semCookie = site("?utm_source=meta&utm_campaign=oferta");
    expect(semCookie.link.href).toBe(
      "https://crm.example/api/v1/anuncios/meta/loja?utm_source=meta&utm_campaign=oferta",
    );

    const invalidos = site("?utm_source=meta&utm_campaign=oferta", undefined, "", false, [
      `_fbc=fb.1.1700000000123.${"a".repeat(513)}`,
      "_fbp=fb.1.1700000000123.nao-numerico",
    ]);
    expect(invalidos.link.href).toBe(semCookie.link.href);

    const prefixoErrado = site("?utm_source=meta&utm_campaign=oferta", undefined, "", false, [
      "_fbc=FB.1.1700000000123.IwSintetico",
      "_fbp=fb.1.170000000.1098115397",
    ]);
    expect(prefixoErrado.link.href).toBe(semCookie.link.href);
  });

  it("cookies válidos sozinhos sem origem na URL não fazem reescrever o link (não muda QUANDO reescreve)", () => {
    const { link } = site("", undefined, "", false, [`_fbc=${FBC}`, `_fbp=${FBP}`]);
    expect(link.href).toBe("https://wa.me/5511999999999?text=original");
  });

  it.each(["gclid", "gbraid", "wbraid"])(
    "destino do Google (%s) nunca recebe fbc nem fbp, nem com data-org nem com data-link-id",
    (idGoogle) => {
      const org = site(`?${idGoogle}=clique-real&utm_campaign=pesquisa`, undefined, "", false, [
        `_fbc=${FBC}`,
        `_fbp=${FBP}`,
      ]);
      const orgParams = new URL(org.link.href).searchParams;
      expect(org.link.href).toContain("/anuncios/google/loja?");
      expect(orgParams.get("fbc")).toBeNull();
      expect(orgParams.get("fbp")).toBeNull();

      const rastreavel = site(`?${idGoogle}=clique-real`, undefined, linkAttrs, false, [
        `_fbc=${FBC}`,
        `_fbp=${FBP}`,
      ]);
      const linkParams = new URL(rastreavel.link.href).searchParams;
      expect(linkParams.get("fbc")).toBeNull();
      expect(linkParams.get("fbp")).toBeNull();
    },
  );

  it("link rastreável (sem Google) leva fbc e fbp válidos e ignora inválidos", () => {
    const comValidos = site("?utm_source=ig", undefined, linkAttrs, false, [
      `_fbc=${FBC}`,
      `_fbp=${FBP}`,
    ]);
    expect(Object.fromEntries(new URL(comValidos.link.href).searchParams)).toEqual({
      utm_source: "ig",
      fbc: FBC,
      fbp: FBP,
    });

    const organicoComCookies = site("", undefined, linkAttrs, false, [
      `_fbc=${FBC}`,
      `_fbp=${FBP}`,
    ]);
    expect(Object.fromEntries(new URL(organicoComCookies.link.href).searchParams)).toEqual({
      fbc: FBC,
      fbp: FBP,
    });

    const comInvalidos = site("", undefined, linkAttrs, false, [
      "_fbc=lixo",
      "_fbp=fb.1.1700000000123.abc",
    ]);
    expect(comInvalidos.link.href).toBe(`https://crm.example/api/v1/rastreio/${linkId}`);
  });

  it('com data-storage="none", não lê nem envia _fbc nem _fbp (C1)', () => {
    let leiturasDeCookie = 0;
    const html = [
      '<a id="target" href="https://wa.me/5511999999999?text=original">WhatsApp</a>',
      '<script src="https://crm.example/rastreio/v1.js" data-org="loja" data-meta-whatsapp="5511999999999" data-storage="none"></script>',
    ].join("");
    const dom = new JSDOM(html, {
      url: "https://site.example/?utm_source=meta&utm_campaign=oferta",
      runScripts: "outside-only",
    });
    windows.push(dom);
    Object.defineProperty(dom.window.document, "cookie", {
      configurable: true,
      get() {
        leiturasDeCookie += 1;
        return `_fbc=${FBC}; _fbp=${FBP}`;
      },
    });
    Object.defineProperty(dom.window.document, "currentScript", {
      value: dom.window.document.querySelector("script"),
    });
    runInContext(source, dom.getInternalVMContext());

    const link = dom.window.document.querySelector<HTMLAnchorElement>("#target")!;
    expect(link.href).toBe(
      "https://crm.example/api/v1/anuncios/meta/loja?utm_source=meta&utm_campaign=oferta",
    );
    expect(leiturasDeCookie).toBe(0);
  });

  it("não lê document.cookie para links que não são de WhatsApp, de outro número ou ignorados (C2)", () => {
    let leiturasDeCookie = 0;
    const html = [
      '<a id="comum" href="https://site.example/sobre">Sobre</a>',
      '<a id="outro" href="https://wa.me/5521888888888">Outro</a>',
      '<a id="ignorado" data-rastreio-ignorar href="https://wa.me/5511999999999">Ignorado</a>',
      '<script src="https://crm.example/rastreio/v1.js" data-org="loja" data-meta-whatsapp="5511999999999"></script>',
    ].join("");
    const dom = new JSDOM(html, {
      url: "https://site.example/?utm_source=meta",
      runScripts: "outside-only",
    });
    windows.push(dom);
    Object.defineProperty(dom.window.document, "cookie", {
      configurable: true,
      get() {
        leiturasDeCookie += 1;
        return `_fbc=${FBC}; _fbp=${FBP}`;
      },
    });
    Object.defineProperty(dom.window.document, "currentScript", {
      value: dom.window.document.querySelector("script"),
    });
    runInContext(source, dom.getInternalVMContext());

    expect(leiturasDeCookie).toBe(0);

    // Só ao adicionar um link de WhatsApp do número configurado é que lê o cookie (uma vez).
    const alvo = dom.window.document.createElement("a");
    alvo.href = "https://wa.me/5511999999999";
    dom.window.document.body.append(alvo);
    alvo.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(leiturasDeCookie).toBe(1);
    expect(new URL(alvo.href).searchParams.get("fbc")).toBe(FBC);
    expect(new URL(alvo.href).searchParams.get("fbp")).toBe(FBP);
  });

  it("limites exatos: fbc com cauda de 512 entra; fbp com 30 dígitos entra e com 31 fica de fora (C3)", () => {
    const fbc512 = `fb.1.1700000000123.${"A".repeat(512)}`;
    const fbp30 = `fb.1.1700000000123.${"9".repeat(30)}`;
    const noTeto = site("?utm_source=meta", undefined, "", false, [
      `_fbc=${fbc512}`,
      `_fbp=${fbp30}`,
    ]);
    expect(Object.fromEntries(new URL(noTeto.link.href).searchParams)).toEqual({
      utm_source: "meta",
      fbc: fbc512,
      fbp: fbp30,
    });

    const fbp31 = `fb.1.1700000000123.${"9".repeat(31)}`;
    const acima = site("?utm_source=meta", undefined, "", false, [`_fbp=${fbp31}`]);
    expect(Object.fromEntries(new URL(acima.link.href).searchParams)).toEqual({
      utm_source: "meta",
    });
  });

  it("casos mistos: leva só o cookie válido e descarta o inválido (C4)", () => {
    const soFbc = site("?utm_source=meta", undefined, "", false, [
      `_fbc=${FBC}`,
      "_fbp=fb.1.1700000000123.nao-numerico",
    ]);
    expect(Object.fromEntries(new URL(soFbc.link.href).searchParams)).toEqual({
      utm_source: "meta",
      fbc: FBC,
    });

    const soFbp = site("?utm_source=meta", undefined, "", false, [
      "_fbc=FB.1.1700000000123.invalido",
      `_fbp=${FBP}`,
    ]);
    expect(Object.fromEntries(new URL(soFbp.link.href).searchParams)).toEqual({
      utm_source: "meta",
      fbp: FBP,
    });
  });

  it("cookies repetidos no document.cookie: escolhe o primeiro válido de cada nome (C11)", () => {
    const fbcValido = "fb.1.1760000000000.clique123";
    const fbpValido = "fb.1.1760000000000.1098115397";
    const html = [
      '<a id="target" href="https://wa.me/5511999999999?text=original">WhatsApp</a>',
      '<script src="https://crm.example/rastreio/v1.js" data-org="loja" data-meta-whatsapp="5511999999999"></script>',
    ].join("");
    const dom = new JSDOM(html, {
      url: "https://site.example/?utm_source=meta",
      runScripts: "outside-only",
    });
    windows.push(dom);
    Object.defineProperty(dom.window.document, "cookie", {
      configurable: true,
      get() {
        return [
          "_fbc=",
          `_fbc=${fbcValido}`,
          "_fbc=fb.1.1760000000000.segundo",
          "_fbp=invalido",
          `_fbp=${fbpValido}`,
          "_fbp=fb.1.1760000000000.9999999999",
        ].join("; ");
      },
    });
    Object.defineProperty(dom.window.document, "currentScript", {
      value: dom.window.document.querySelector("script"),
    });
    runInContext(source, dom.getInternalVMContext());

    const link = dom.window.document.querySelector<HTMLAnchorElement>("#target")!;
    expect(Object.fromEntries(new URL(link.href).searchParams)).toEqual({
      utm_source: "meta",
      fbc: fbcValido,
      fbp: fbpValido,
    });
  });

  it("sufixo da Parameter Builder Library da Meta em _fbp (8 e 2 legado) e _fbc de 512+8 (C13)", () => {
    const fbpSufixo8 = "fb.1.1700000000123.1098115397.ABcD_9-z";
    const fbpSufixo2 = "fb.1.1700000000123.1098115397.AB";
    const fbc512Sufixo8 = `fb.1.1700000000123.${"A".repeat(512)}.ABcD_9-z`;

    const comSufixo8 = site("?utm_source=meta", undefined, "", false, [
      `_fbc=${fbc512Sufixo8}`,
      `_fbp=${fbpSufixo8}`,
    ]);
    expect(Object.fromEntries(new URL(comSufixo8.link.href).searchParams)).toEqual({
      utm_source: "meta",
      fbc: fbc512Sufixo8,
      fbp: fbpSufixo8,
    });

    const comSufixo2 = site("?utm_source=meta", undefined, "", false, [`_fbp=${fbpSufixo2}`]);
    expect(Object.fromEntries(new URL(comSufixo2.link.href).searchParams)).toEqual({
      utm_source: "meta",
      fbp: fbpSufixo2,
    });
  });

  it.each([
    ["sufixo de 1 caractere", "fb.1.1700000000123.1098115397.A"],
    ["sufixo de 9 caracteres", "fb.1.1700000000123.1098115397.ABcDEFGh9"],
    ["sufixo com +", "fb.1.1700000000123.1098115397.ABc+EFGh"],
    ["sufixo com =", "fb.1.1700000000123.1098115397.ABcDEFG="],
  ])("script recusa _fbp com %s (C13)", (_caso, fbpInvalido) => {
    const { link } = site("?utm_source=meta", undefined, "", false, [`_fbp=${fbpInvalido}`]);
    expect(Object.fromEntries(new URL(link.href).searchParams)).toEqual({
      utm_source: "meta",
    });
  });

  it.each([
    ["fbclid de 512 com sufixo de 1", `fb.1.1700000000123.${"A".repeat(512)}.A`],
    ["fbclid de 512 com sufixo de 9", `fb.1.1700000000123.${"A".repeat(512)}.ABcDEFGh9`],
    ["fbclid de 513 com sufixo de 8", `fb.1.1700000000123.${"A".repeat(513)}.ABcDEFGh`],
  ])("script recusa _fbc com %s (C13)", (_caso, fbcInvalido) => {
    const { link } = site("?utm_source=meta", undefined, "", false, [`_fbc=${fbcInvalido}`]);
    expect(Object.fromEntries(new URL(link.href).searchParams)).toEqual({
      utm_source: "meta",
    });
  });

  it("quando document.cookie lança exceção, o link sai idêntico ao de hoje (C21)", () => {
    const html = [
      '<a id="target" href="https://wa.me/5511999999999?text=original">WhatsApp</a>',
      '<script src="https://crm.example/rastreio/v1.js" data-org="loja" data-meta-whatsapp="5511999999999"></script>',
    ].join("");
    const dom = new JSDOM(html, {
      url: "https://site.example/?utm_source=meta&utm_campaign=oferta",
      runScripts: "outside-only",
    });
    windows.push(dom);
    Object.defineProperty(dom.window.document, "cookie", {
      configurable: true,
      get() {
        throw new Error("SecurityError: cookie blocked");
      },
    });
    Object.defineProperty(dom.window.document, "currentScript", {
      value: dom.window.document.querySelector("script"),
    });

    expect(() => runInContext(source, dom.getInternalVMContext())).not.toThrow();
    const link = dom.window.document.querySelector<HTMLAnchorElement>("#target")!;
    expect(link.href).toBe(
      "https://crm.example/api/v1/anuncios/meta/loja?utm_source=meta&utm_campaign=oferta",
    );
  });

  it("paridade da régua: regex extraídas de public/rastreio/v1.js concordam com fbc.ts em todos os casos (C21)", () => {
    const matchFbc = /name === "_fbc"[\s\S]*?\/([^\n/]+)\/\.test\(value\)/.exec(source);
    const matchFbp = /name === "_fbp"[\s\S]*?\/([^\n/]+)\/\.test\(value\)/.exec(source);
    expect(matchFbc?.[1], "regex de _fbc ausente em public/rastreio/v1.js").toBeTruthy();
    expect(matchFbp?.[1], "regex de _fbp ausente em public/rastreio/v1.js").toBeTruthy();

    const reFbcScript = new RegExp(matchFbc![1]!);
    const reFbpScript = new RegExp(matchFbp![1]!);

    const casosFbc: Array<[string, string, boolean]> = [
      ["padrão", FBC, true],
      ["subdomínio 0 e 10 dígitos com ponto e til no fbclid", "fb.0.1700000000.IwAR-abc_123.xyz~", true],
      ["sufixo de 8", `${FBC}.ABcD_9-z`, true],
      ["sufixo legado de 2", `${FBC}.AB`, true],
      ["fbclid no teto de 512", `fb.1.1700000000123.${"A".repeat(512)}`, true],
      ["fbclid de 512 com sufixo de 8", `fb.1.1700000000123.${"A".repeat(512)}.ABcD_9-z`, true],
      ["fbclid de 512 com sufixo legado de 2", `fb.1.1700000000123.${"A".repeat(512)}.AB`, true],
      ["vazio", "", false],
      ["prefixo maiúsculo", `FB.1.1700000000123.${"A".repeat(12)}`, false],
      ["lixo antes do prefixo", "xfb.1.1700000000123.IwSintetico", false],
      ["subdomínio com 2 dígitos", "fb.10.1700000000123.IwSintetico", false],
      ["timestamp com 9 dígitos", "fb.1.170000000.IwSintetico", false],
      ["timestamp com 14 dígitos", "fb.1.17000000001234.IwSintetico", false],
      ["cauda vazia", "fb.1.1700000000123.", false],
      ["fbclid de 513 sem sufixo", `fb.1.1700000000123.${"A".repeat(513)}`, false],
      ["fbclid de 513 com sufixo de 8", `fb.1.1700000000123.${"A".repeat(513)}.ABcDEFGh`, false],
      ["fbclid de 512 com sufixo de 1", `fb.1.1700000000123.${"A".repeat(512)}.A`, false],
      ["fbclid de 512 com sufixo de 9", `fb.1.1700000000123.${"A".repeat(512)}.ABcDEFGh9`, false],
      ["sufixo do _fbc com ~ no teto", `fb.1.1700000000123.${"A".repeat(512)}.ABc~EFGh`, false],
      ["sufixo do _fbc com +", `${FBC}.ABc+EFGh`, false],
      ["sufixo do _fbc com =", `${FBC}.ABcDEFG=`, false],
      ["sufixo do _fbc com + no teto", `fb.1.1700000000123.${"A".repeat(512)}.ABc+EFGh`, false],
      ["sufixo do _fbc com = no teto", `fb.1.1700000000123.${"A".repeat(512)}.ABcDEFG=`, false],
      ["marcação HTML", "fb.1.1700000000123.<script>", false],
    ];

    for (const [descricao, valor, esperado] of casosFbc) {
      const noScript = reFbcScript.test(valor);
      const noServidor = fbcValido(valor) !== null;
      expect(noScript, `_fbc script (${descricao})`).toBe(esperado);
      expect(noServidor, `_fbc servidor (${descricao})`).toBe(esperado);
      expect(noScript, `_fbc paridade (${descricao})`).toBe(noServidor);
    }

    const casosFbp: Array<[string, string, boolean]> = [
      ["padrão", FBP, true],
      ["subdomínio 0 e 10 dígitos", "fb.0.1700000000.7788", true],
      ["30 dígitos no teto", `fb.2.1700000000123.${"9".repeat(30)}`, true],
      ["sufixo de 8", `${FBP}.ABcD_9-z`, true],
      ["sufixo legado de 2", `${FBP}.AB`, true],
      ["30 dígitos com sufixo de 8", `fb.2.1700000000123.${"9".repeat(30)}.ABcDEFGh`, true],
      ["vazio", "", false],
      ["prefixo maiúsculo", "FB.1.1700000000123.1098115397", false],
      ["lixo antes do prefixo", "xfb.1.1700000000123.1234567890", false],
      ["subdomínio com 2 dígitos", "fb.12.1700000000123.1098115397", false],
      ["timestamp com 9 dígitos", "fb.1.170000000.1098115397", false],
      ["timestamp com 14 dígitos", "fb.1.17000000001234.1098115397", false],
      ["cauda vazia", "fb.1.1700000000123.", false],
      ["cauda alfabética", "fb.1.1700000000123.abc", false],
      ["31 dígitos", `fb.1.1700000000123.${"9".repeat(31)}`, false],
      ["31 dígitos com sufixo de 8", `fb.1.1700000000123.${"9".repeat(31)}.ABcDEFGh`, false],
      ["ponto sem sufixo", `${FBP}.`, false],
      ["sufixo de 1", `${FBP}.A`, false],
      ["sufixo de 9", `${FBP}.ABcDEFGh9`, false],
      ["sufixo com ~", `${FBP}.ABc~EFGh`, false],
      ["sufixo com +", `${FBP}.ABc+EFGh`, false],
      ["sufixo com =", `${FBP}.ABcDEFG=`, false],
      ["dois pontos extras", "fb.1.1700000000123.1098.ABcDEFGh.xy", false],
    ];

    for (const [descricao, valor, esperado] of casosFbp) {
      const noScript = reFbpScript.test(valor);
      const noServidor = fbpValido(valor) !== null;
      expect(noScript, `_fbp script (${descricao})`).toBe(esperado);
      expect(noServidor, `_fbp servidor (${descricao})`).toBe(esperado);
      expect(noScript, `_fbp paridade (${descricao})`).toBe(noServidor);
    }
  });
});
