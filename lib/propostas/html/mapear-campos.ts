import { parse, serialize, defaultTreeAdapter, type DefaultTreeAdapterMap } from "parse5";
import { extrairVariaveis } from "../documento/variaveis";
import { MAXIMO_HTML_LAYOUT } from "./recursos-identidade";

type No = DefaultTreeAdapterMap["node"];
type NoDeTexto = DefaultTreeAdapterMap["textNode"];

export interface CampoDoHtml {
  chave: string;
  tipo: "marcador" | "variavel";
  variavel: string | null;
}

function lerHtml(html: string) {
  if (new TextEncoder().encode(html).byteLength > MAXIMO_HTML_LAYOUT) {
    throw new Error("O HTML ultrapassa 2 MB.");
  }
  const documento = parse(html);
  const nos: No[] = [];
  const fila: Array<[No, number]> = [[documento, 0]];
  while (fila.length) {
    const [no, profundidade] = fila.pop()!;
    // O editor não deve serializar uma árvore que o servidor recusaria.
    if (profundidade > 128) throw new Error("O HTML ultrapassa o limite de aninhamento.");
    nos.push(no);
    if ("childNodes" in no) {
      for (let i = no.childNodes.length - 1; i >= 0; i--) {
        fila.push([no.childNodes[i]!, profundidade + 1]);
      }
    }
  }
  return { documento, nos };
}

function marcador(no: No): string | undefined {
  const chave = "attrs" in no ? no.attrs.find((a) => a.name === "data-field")?.value : undefined;
  return chave && chave.length <= 100 ? chave : undefined;
}

function donoDoTexto(no: NoDeTexto): No | undefined {
  let pai = no.parentNode;
  while (pai) {
    if (marcador(pai)) return pai;
    pai = "parentNode" in pai ? pai.parentNode : null;
  }
  return undefined;
}

/** Parser puro: o HTML não é inserido no DOM, não executa JS nem busca imagens. */
export function camposMapeaveisDoHtml(html: string): CampoDoHtml[] {
  const { nos } = lerHtml(html);
  const campos = new Map<string, CampoDoHtml>();
  const textosPorMarcador = new Map<No, Set<string>>();
  const soltas = new Set<string>();
  for (const no of nos) {
    if (defaultTreeAdapter.isTextNode(no)) {
      const dono = donoDoTexto(no);
      const variaveis = dono ? (textosPorMarcador.get(dono) ?? new Set<string>()) : soltas;
      for (const caminho of extrairVariaveis(no.value)) variaveis.add(caminho);
      if (dono) textosPorMarcador.set(dono, variaveis);
    }
    if ("attrs" in no) {
      for (const atributo of no.attrs) {
        for (const caminho of extrairVariaveis(atributo.value)) soltas.add(caminho);
      }
    }
    if (defaultTreeAdapter.isCommentNode(no)) {
      for (const caminho of extrairVariaveis(no.data)) soltas.add(caminho);
    }
  }
  for (const no of nos) {
    const chave = marcador(no);
    if (!chave) continue;
    const caminhos = [...(textosPorMarcador.get(no) ?? [])];
    const variavel = caminhos.length === 1 ? caminhos[0]! : null;
    const id = `marcador:${chave}`;
    const anterior = campos.get(id);
    campos.set(id, {
      chave,
      tipo: "marcador",
      variavel: anterior && anterior.variavel !== variavel ? null : variavel,
    });
  }
  for (const variavel of soltas)
    campos.set(`variavel:${variavel}`, { chave: variavel, tipo: "variavel", variavel });
  return [...campos.values()];
}

/** O vínculo fica no HTML como {{variável}}: prévia e envio usam a mesma fonte. */
export function mapearCampoDoHtml(html: string, campo: CampoDoHtml, variavel: string): string {
  if (
    !/^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*$/.test(variavel) ||
    variavel.split(".").some((p) => ["__proto__", "constructor", "prototype"].includes(p))
  ) {
    throw new Error("Há uma variável inválida no HTML.");
  }
  const preenchimento = `{{${variavel}}}`;
  const { documento, nos } = lerHtml(html);
  if (campo.tipo === "variavel") {
    const trocar = (texto: string) => texto.replaceAll(`{{${campo.chave}}}`, preenchimento);
    // Sem marcadores, preserva o arquivo original, inclusive a formatação do HTML.
    if (!nos.some(marcador)) return trocar(html);
    for (const no of nos) {
      if (defaultTreeAdapter.isTextNode(no) && !donoDoTexto(no)) no.value = trocar(no.value);
      if (defaultTreeAdapter.isCommentNode(no)) no.data = trocar(no.data);
      if ("attrs" in no) for (const atributo of no.attrs) atributo.value = trocar(atributo.value);
    }
    return serialize(documento);
  }
  const textosPorMarcador = new Map<No, NoDeTexto[]>();
  for (const texto of nos.filter(defaultTreeAdapter.isTextNode)) {
    const dono = donoDoTexto(texto);
    if (!dono) continue;
    const filhos = textosPorMarcador.get(dono) ?? [];
    filhos.push(texto);
    textosPorMarcador.set(dono, filhos);
  }
  for (const no of nos) {
    if (marcador(no) !== campo.chave || !defaultTreeAdapter.isElementNode(no)) continue;
    const ajuste = no.attrs.find((a) => a.name === "data-fit-text");
    if (!ajuste) no.attrs.push({ name: "data-fit-text", value: "true" });
    const filhos = textosPorMarcador.get(no) ?? [];
    const antigas = [...new Set(filhos.flatMap((texto) => extrairVariaveis(texto.value)))];
    if (antigas.length === 1) {
      for (const filho of filhos)
        filho.value = filho.value.replaceAll(`{{${antigas[0]}}}`, preenchimento);
    } else if (filhos.length) {
      const alvo = filhos.find((filho) => filho.value.trim()) ?? filhos[0]!;
      alvo.value = preenchimento;
      for (const filho of filhos) {
        if (filho !== alvo && filho.value.trim()) filho.value = "";
      }
    } else {
      defaultTreeAdapter.insertText(no, preenchimento);
    }
  }
  return serialize(documento);
}
