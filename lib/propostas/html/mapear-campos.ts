import { parse, serialize, defaultTreeAdapter, type DefaultTreeAdapterMap } from "parse5";
import { extrairVariaveis } from "../documento/variaveis";

type No = DefaultTreeAdapterMap["node"];
export interface CampoDoHtml {
  chave: string;
  tipo: "marcador" | "variavel";
  variavel: string | null;
}

function elementos(raiz: No): No[] {
  const resultado: No[] = [];
  const fila: Array<[No, number]> = [[raiz, 0]];
  while (fila.length) {
    const [no, profundidade] = fila.pop()!;
    // O editor não deve serializar uma árvore que o servidor recusaria.
    if (profundidade > 128) throw new Error("O HTML ultrapassa o limite de aninhamento.");
    resultado.push(no);
    if ("childNodes" in no) for (let i = no.childNodes.length - 1; i >= 0; i--) fila.push([no.childNodes[i]!, profundidade + 1]);
  }
  return resultado;
}

const marcador = (no: No) => "attrs" in no ? no.attrs.find((a) => a.name === "data-field")?.value : undefined;
const texto = (no: No) => elementos(no).filter((n) => n.nodeName === "#text").map((n) => "value" in n ? n.value : "").join("");

/** Parser puro: o HTML não é inserido no DOM, não executa JS nem busca imagens. */
export function camposMapeaveisDoHtml(html: string): CampoDoHtml[] {
  const campos = new Map<string, CampoDoHtml>();
  const nasMarcacoes = new Set<string>();
  for (const no of elementos(parse(html))) {
    const chave = marcador(no);
    if (!chave || chave.length > 100) continue;
    const variaveis = extrairVariaveis(texto(no));
    for (const variavel of variaveis) nasMarcacoes.add(variavel);
    campos.set(`marcador:${chave}`, { chave, tipo: "marcador", variavel: variaveis.length === 1 ? variaveis[0]! : null });
  }
  for (const variavel of extrairVariaveis(html)) {
    if (!nasMarcacoes.has(variavel)) campos.set(`variavel:${variavel}`, { chave: variavel, tipo: "variavel", variavel });
  }
  return [...campos.values()];
}

/** O vínculo fica no HTML como {{variável}}: prévia e envio usam a mesma fonte. */
export function mapearCampoDoHtml(html: string, campo: CampoDoHtml, variavel: string): string {
  if (!/^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*$/.test(variavel) || variavel.split(".").some((p) => ["__proto__", "constructor", "prototype"].includes(p))) {
    throw new Error("Há uma variável inválida no HTML.");
  }
  const preenchimento = `{{${variavel}}}`;
  if (campo.tipo === "variavel") return html.split(`{{${campo.chave}}}`).join(preenchimento);
  const documento = parse(html);
  for (const no of elementos(documento)) {
    if (marcador(no) !== campo.chave || !("tagName" in no)) continue;
    if (!no.attrs.some((a) => a.name === "data-fit-text")) no.attrs.push({ name: "data-fit-text", value: "true" });
    const antiga = extrairVariaveis(texto(no));
    if (antiga.length === 1) {
      for (const filho of elementos(no)) if ("value" in filho && filho.nodeName === "#text") {
        filho.value = filho.value.split(`{{${antiga[0]}}}`).join(preenchimento);
      }
    } else {
      const filho = defaultTreeAdapter.createTextNode(preenchimento);
      filho.parentNode = no;
      no.childNodes = [filho];
    }
  }
  return serialize(documento);
}
