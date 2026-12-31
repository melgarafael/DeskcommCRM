/**
 * O pedaço de YAML que os composes opcionais usam: mapa, lista de texto e lista entre colchetes.
 * `js-yaml` só existe aqui como transitiva do eslint. Forma que ele não conhece é erro, nunca silêncio.
 */
export function lerYaml(texto: string): unknown {
  const linhas = texto.split("\n").map((l) => l.replace(/(^|\s)#.*$/, "").trimEnd()).filter(Boolean);
  const recuo = (l = "") => l.length - l.trimStart().length;
  const valor = (v: string): unknown => {
    if (v.startsWith("[")) return v.slice(1, -1).split(/,\s*(?=")/).filter(Boolean).map(valor);
    if (v.startsWith('"')) return JSON.parse(v);
    return v === "true" ? true : v === "false" ? false : /^\d+$/.test(v) ? Number(v) : v;
  };
  const bloco = (nivel: number): unknown => {
    if (linhas[0]?.trimStart().startsWith("- ")) {
      const lista: unknown[] = [];
      while (linhas[0]?.trimStart().startsWith("- ") && recuo(linhas[0]) === nivel)
        lista.push(valor((linhas.shift() ?? "").trimStart().slice(2)));
      return lista;
    }
    const mapa: Record<string, unknown> = {};
    while (linhas.length && recuo(linhas[0]) === nivel) {
      const [, chave = "", resto = ""] = /^\s*([\w.-]+):(?: (.*))?$/.exec(linhas.shift() ?? "") ?? [];
      if (!chave || chave in mapa) throw new Error(`linha fora do que este leitor conhece, perto de "${linhas[0]}"`);
      mapa[chave] = resto ? valor(resto) : recuo(linhas[0]) > nivel ? bloco(recuo(linhas[0])) : null;
    }
    return mapa;
  };
  const tudo = bloco(0);
  if (linhas.length) throw new Error(`sobrou texto sem ler: ${linhas[0]}`);
  return tudo;
}
