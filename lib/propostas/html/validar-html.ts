import { parse, serialize, type DefaultTreeAdapterMap } from "parse5";

type No = DefaultTreeAdapterMap["node"];
const MAXIMO_HTML = 2 * 1024 * 1024;
const ELEMENTOS_PROIBIDOS = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "base", "form", "link", "portal"]);
const ATRIBUTOS_URL = new Set(["src", "href", "xlink:href", "poster", "background", "action", "formaction", "data", "cite"]);

function urlPermitida(valor: string): boolean {
  const v = valor.trim();
  return v.startsWith("#") || /^data:(?:image\/(?:png|jpeg|gif|webp|svg\+xml)|font\/(?:woff2?|ttf|otf));base64,[a-z0-9+/=\s]+$/i.test(v);
}

function cssSeguro(css: string): boolean {
  // Escapes podem esconder o nome `url` ou `@import`; recusá-los evita que o
  // parser do navegador interprete outra coisa que a validação examinou.
  if (css.includes("\\") || /@import\b/i.test(css) || /\{\{/.test(css) || /(?:https?|ftp|file):|["']\s*\/\//i.test(css)) return false;
  const urls = css.matchAll(/url\s*\(\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^)]*))\s*\)/gi);
  let encontrados = 0;
  for (const match of urls) {
    encontrados++;
    if (!urlPermitida(match[1] ?? match[2] ?? match[3] ?? "")) return false;
  }
  return encontrados === (css.match(/url\s*\(/gi) ?? []).length;
}

/** Valida antes de gravar; a renderização ainda deve bloquear rede e JavaScript. */
export function validarHtmlDoModelo(html: string): { ok: true; html: string } | { ok: false; motivo: string } {
  if (Buffer.byteLength(html, "utf8") > MAXIMO_HTML) return { ok: false, motivo: "O HTML ultrapassa 2 MB." };
  const variaveis = [...html.matchAll(/\{\{([a-zA-Z0-9_.]+)\}\}/g)];
  if ((html.match(/\{\{/g) ?? []).length !== variaveis.length || variaveis.some((v) => v[1]!.split(".").some((parte) => !parte || ["__proto__", "prototype", "constructor"].includes(parte)))) {
    return { ok: false, motivo: "Há uma variável inválida no HTML." };
  }
  const documento = parse(html);
  const visitar = (no: No): string | null => {
    if ("tagName" in no) {
      if (ELEMENTOS_PROIBIDOS.has(no.tagName)) return `Elemento não permitido: ${no.tagName}.`;
      for (const atributo of no.attrs) {
        const nome = atributo.prefix ? `${atributo.prefix}:${atributo.name}` : atributo.name;
        if (/^on/i.test(nome) || nome === "srcdoc" || nome === "srcset" || (no.tagName === "meta" && nome === "http-equiv")) {
          return `Atributo não permitido: ${nome}.`;
        }
        if (nome === "style" && !cssSeguro(atributo.value)) return "O CSS contém referência ou sintaxe não permitida.";
        if (ATRIBUTOS_URL.has(nome) && !urlPermitida(atributo.value)) return `Endereço não permitido em ${nome}.`;
      }
      if (no.tagName === "style") {
        const css = no.childNodes.filter((filho) => filho.nodeName === "#text").map((filho) => "value" in filho ? filho.value : "").join("");
        if (!cssSeguro(css)) return "O CSS contém referência ou sintaxe não permitida.";
      }
      if (no.tagName === "template") return "Elemento não permitido: template.";
    }
    if ("childNodes" in no) for (const filho of no.childNodes) {
      const erro = visitar(filho);
      if (erro) return erro;
    }
    return null;
  };
  const erro = visitar(documento);
  return erro ? { ok: false, motivo: erro } : { ok: true, html: serialize(documento) };
}
