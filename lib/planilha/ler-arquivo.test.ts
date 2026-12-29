import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { IMPORT_MAX_DATA_ROWS, parseImportFile } from "@/lib/planilha/ler-arquivo";

function csv(texto: string): ArrayBuffer {
  const b = new TextEncoder().encode(texto);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** O Excel em português grava Latin-1 quando a pessoa escolhe "CSV (separado por ponto e vírgula)". */
function csvLatin1(texto: string): ArrayBuffer {
  const bytes = Uint8Array.from(texto, (ch) => ch.charCodeAt(0) & 0xff);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * Um .xlsx de verdade é um zip de XMLs. Este monta o mínimo que o leitor abre: o `workbook.xml`
 * (a ordem das abas), o `workbook.xml.rels` (a que arquivo cada aba aponta) e a aba com as
 * células. `compartilhados` vira o `sharedStrings.xml`, que é como o Excel grava texto.
 */
function xlsx(opcoes: {
  abas: { nome: string; arquivo: string }[];
  celulas: (compartilhados: string[]) => string;
  compartilhados?: string[];
}): ArrayBuffer {
  const compartilhados = opcoes.compartilhados ?? [];
  const arquivos: Record<string, Uint8Array> = {
    "xl/workbook.xml": strToU8(
      `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${opcoes.abas
        .map((a, i) => `<sheet name="${a.nome}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join("")}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<Relationships>${opcoes.abas
        .map((a, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/${a.arquivo}"/>`)
        .join("")}</Relationships>`,
    ),
  };
  for (const aba of opcoes.abas) {
    arquivos[`xl/worksheets/${aba.arquivo}`] = strToU8(opcoes.celulas(compartilhados));
  }
  if (compartilhados.length > 0) {
    arquivos["xl/sharedStrings.xml"] = strToU8(
      `<sst>${compartilhados.map((t) => `<si><t>${t}</t></si>`).join("")}</sst>`,
    );
  }
  const zipado = zipSync(arquivos);
  return zipado.buffer.slice(
    zipado.byteOffset,
    zipado.byteOffset + zipado.byteLength,
  ) as ArrayBuffer;
}

describe("parseImportFile — teto de linhas", () => {
  it("respeita maxLinhas e diz o teto efetivo na mensagem", async () => {
    const r = await parseImportFile(csv("empresa;telefone\nA;1\nB;2\nC;3\n"), "lista.csv", {
      maxLinhas: 2,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("2");
  });

  it("aceita exatamente maxLinhas linhas de dados", async () => {
    const r = await parseImportFile(csv("empresa;telefone\nA;1\nB;2\n"), "lista.csv", {
      maxLinhas: 2,
    });
    expect(r.ok).toBe(true);
  });

  it("sem opções o teto continua sendo o de 2.000 linhas", async () => {
    const corpo = (n: number) =>
      "empresa;telefone\n" + Array.from({ length: n }, (_, i) => `E${i};${i}`).join("\n") + "\n";
    expect(IMPORT_MAX_DATA_ROWS).toBe(2_000);
    expect((await parseImportFile(csv(corpo(2_000)), "lista.csv")).ok).toBe(true);
    const r = await parseImportFile(csv(corpo(2_001)), "lista.csv");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("2000");
  });
});

describe("parseImportFile — formato", () => {
  it("recusa .txt", async () => {
    const r = await parseImportFile(csv("empresa;telefone\nA;1\n"), "lista.txt");
    expect(r).toEqual({ ok: false, error: "Formato não suportado — envie .csv ou .xlsx." });
  });
});

/**
 * OS DOIS SEPARADORES. A lista do operador vem do Excel em português (`;`) ou de uma exportação
 * de fora (`,`), com o mesmo cabeçalho — e é o mesmo arquivo depois. Um separador só na mesa
 * (o `;`) faz metade das listas chegarem como uma coluna única e o operador culpar a planilha.
 */
describe("parseImportFile — CSV com os dois separadores", () => {
  it("ponto e vírgula (Excel em português), com acento em UTF-8", async () => {
    const r = await parseImportFile(
      csv(
        "empresa;telefone;cidade\n" +
          "Padaria São João;(11) 99999-0000;São Paulo\n" +
          "Açougue Bom Preço;(11) 98888-0000;Campinas\n",
      ),
      "lista.csv",
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.sheet.headers).toEqual(["empresa", "telefone", "cidade"]);
    expect(r.sheet.rows).toEqual([
      ["Padaria São João", "(11) 99999-0000", "São Paulo"],
      ["Açougue Bom Preço", "(11) 98888-0000", "Campinas"],
    ]);
  });

  it("vírgula, com vírgula DENTRO de aspas sem partir a linha", async () => {
    const r = await parseImportFile(
      csv(
        'empresa,telefone,endereco\n' +
          '"Padaria Um, Ltda",(11) 99999-0000,"Rua A, 10 - São Paulo"\n',
      ),
      "lista.csv",
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.sheet.rows).toEqual([["Padaria Um, Ltda", "(11) 99999-0000", "Rua A, 10 - São Paulo"]]);
  });

  it("rejects an unclosed field instead of swallowing later records", async () => {
    const r = await parseImportFile(
      csv('empresa;telefone;endereco\nA;1;Street A\nB;2;"Street B\nC;3;Street C\n'),
      "lista.csv",
    );
    expect(r).toEqual({
      ok: false,
      error: "O CSV terminou com aspas abertas. Feche as aspas do campo e tente novamente.",
    });
  });

  it("preserves valid multiline quoted fields and following records", async () => {
    const r = await parseImportFile(
      csv('empresa;telefone;endereco\nA;1;"Street A\nSuite 2"\nB;2;Street B\n'),
      "lista.csv",
    );
    expect(r).toEqual({
      ok: true,
      sheet: {
        headers: ["empresa", "telefone", "endereco"],
        rows: [["A", "1", "Street A\nSuite 2"], ["B", "2", "Street B"]],
        rowNumbers: [2, 3],
      },
    });
  });

  it("CSV em Latin-1 (o que o Excel grava ao escolher o separador) mantém o acento", async () => {
    const r = await parseImportFile(
      csvLatin1("empresa;telefone\nPadaria São João;(11) 99999-0000\n"),
      "lista.csv",
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.sheet.rows[0]).toEqual(["Padaria São João", "(11) 99999-0000"]);
  });

  it("CSV com BOM (o que o Excel grava em UTF-8) não deixa BOM no nome da primeira coluna", async () => {
    const r = await parseImportFile(csv("\uFEFFempresa;telefone\nPadaria Um;(11) 99999-0000\n"), "lista.csv");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.sheet.headers[0]).toBe("empresa");
  });
});

/**
 * O XLSX. O caminho real do operador é "salvei do Excel": nenhuma exportação entrega CSV, e o
 * leitor aqui é um zip de XML — o que se prova é que a PRIMEIRA aba (na ordem das abas, que não
 * é o nome do arquivo) vira cabeçalho + linhas, com texto compartilhado, célula vazia no meio e
 * telefone gravado como NÚMERO (o Excel converte 11999990000 em número sem avisar).
 */
describe("parseImportFile — XLSX", () => {
  it("keeps missing numeric formula results blank and reads saved values literally", async () => {
    const cachedValues = ["<v/>", "<v></v>", "<v>  </v>", "<v>0</v>", "<v>40</v>"];
    const result = await parseImportFile(
      xlsx({
        abas: [{ nome: "Prices", arquivo: "sheet1.xml" }],
        celulas: () =>
          '<sheetData><row><c t="inlineStr"><is><t>Price</t></is></c>' +
          '<c t="inlineStr"><is><t>Description</t></is></c></row>' +
          cachedValues.map((cache) =>
            `<row><c><f>30+10</f>${cache}</c><c t="str"><f>"Follow-up"</f><v>Follow-up</v></c></row>`,
          ).join("") + "</sheetData>",
      }),
      "prices.xlsx",
    );
    expect(result).toMatchObject({
      ok: true,
      sheet: {
        rows: [
          ["", "Follow-up"],
          ["", "Follow-up"],
          ["", "Follow-up"],
          ["0", "Follow-up"],
          ["40", "Follow-up"],
        ],
      },
    });
  });

  it("preserva a posição de linhas esparsas sem contar as lacunas no teto", async () => {
    const r = await parseImportFile(
      xlsx({
        abas: [{ nome: "Lista", arquivo: "sheet1.xml" }],
        compartilhados: ["Empresa", "Padaria Um", "Padaria Dois"],
        celulas: () =>
          "<sheetData>" +
          '<row r="1"><c r="A1" t="s"><v>0</v></c></row>' +
          '<row r="3"/>' +
          '<row r="5"><c r="A5" t="s"><v>1</v></c></row>' +
          '<row r="12"><c r="A12" t="s"><v>2</v></c></row>' +
          "</sheetData>",
      }),
      "lista.xlsx",
      { maxLinhas: 2 },
    );
    expect(r).toEqual({
      ok: true,
      sheet: {
        headers: ["Empresa"],
        rows: [["Padaria Um"], ["Padaria Dois"]],
        rowNumbers: [5, 12],
      },
    });
  });

  it("lê a primeira aba na ordem das abas, com texto compartilhado e número", async () => {
    const r = await parseImportFile(
      xlsx({
        abas: [
          { nome: "Lista", arquivo: "sheet2.xml" },
          { nome: "Ignorada", arquivo: "sheet1.xml" },
        ],
        compartilhados: ["Empresa", "Telefone", "Site", "Padaria Um"],
        celulas: () =>
          "<sheetData>" +
          '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
          '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><v>11999990000</v></c><c r="C2"/></row>' +
          "</sheetData>",
      }),
      "lista.xlsx",
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.sheet.headers).toEqual(["Empresa", "Telefone", "Site"]);
    // A célula vazia no fim e o número do telefone chegam como texto, do jeito que o parser
    // de prospecção espera (ele normaliza para E.164 depois).
    expect(r.sheet.rows).toEqual([["Padaria Um", "11999990000", ""]]);
  });

  it("um xlsx sem abas legíveis não vira planilha vazia silenciosa", async () => {
    const r = await parseImportFile(
      xlsx({ abas: [{ nome: "Lista", arquivo: "sheet1.xml" }], celulas: () => "<sheetData/>" }),
      "lista.xlsx",
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("cabeçalho");
  });
});

describe("parseImportFile — largura da planilha", () => {
  const planilha = (linhas: string) =>
    xlsx({
      abas: [{ nome: "A", arquivo: "sheet1.xml" }],
      celulas: () => `<worksheet><sheetData>${linhas}</sheetData></worksheet>`,
    });
  const t = (ref: string, v: string) => `<c${ref ? ` r="${ref}"` : ""} t="str"><v>${v}</v></c>`;

  it("lê até a coluna XFD, a última do formato, e recusa a que não existe", async () => {
    const com = (coluna: string) =>
      parseImportFile(planilha(`<row r="1">${t("A1", "nome")}${t(`${coluna}1`, "fim")}</row><row r="2">${t("A2", "Ana")}</row>`), "l.xlsx");
    const ultima = await com("XFD");
    expect(ultima.ok && ultima.sheet.headers.length).toBe(16_384);
    expect(await com("XFE")).toEqual({ ok: false, error: "Não consegui ler o arquivo XLSX." });
  });

  it("a linha tem a largura do cabeçalho, e a que só tem texto fora dela continua contada", async () => {
    const r = await parseImportFile(
      planilha(
        `<row r="1">${t("A1", "nome")}${t("B1", "fone")}</row>` +
          `<row r="2">${t("D2", "fora")}${t("", "depois")}</row>` +
          `<row r="3">${t("", "Ana")}${t("", "119")}</row>`,
      ),
      "l.xlsx",
    );
    expect(r.ok && r.sheet).toEqual({ headers: ["nome", "fone"], rows: [["", ""], ["Ana", "119"]], rowNumbers: [2, 3] });
  });

  it("recusa a planilha em que as linhas vezes a largura passam do limite", async () => {
    const linhas = (n: number) => csv(`a${";".repeat(1_999)}\n${"b\n".repeat(n)}`);
    expect((await parseImportFile(linhas(1_000), "l.csv")).ok).toBe(true);
    expect(await parseImportFile(linhas(1_001), "l.csv")).toEqual({
      ok: false,
      error: "Planilha grande demais para importar de uma vez.",
    });
  });

  it("o XLSX tem o mesmo limite de células", async () => {
    const linhas = Array.from({ length: 123 }, (_, n) => `<row r="${n + 2}">${t(`A${n + 2}`, "b")}</row>`);
    const cabecalho = `<row r="1">${t("A1", "a")}${t("XFD1", "z")}</row>`;
    expect((await parseImportFile(planilha(cabecalho + linhas.slice(1).join("")), "l.xlsx")).ok).toBe(true);
    expect(await parseImportFile(planilha(cabecalho + linhas.join("")), "l.xlsx")).toEqual({
      ok: false,
      error: "Planilha grande demais para importar de uma vez.",
    });
  });

  it("linha em branco não ocupa a largura dela", async () => {
    const vazias = `<row><c r="XFD1"/></row>`.repeat(50_000);
    const inicio = performance.now();
    const r = await parseImportFile(
      planilha(`${vazias}<row>${t("", "nome")}</row>${vazias}<row>${t("", "Ana")}</row>`),
      "l.xlsx",
    );
    expect(r.ok && r.sheet.rows).toEqual([["Ana"]]);
    // A linha em branco não é montada.
    expect(performance.now() - inicio).toBeLessThan(5_000);
  });

  it("o texto das células somado tem limite, contando cada uso do texto compartilhado", async () => {
    const com = (vezes: number, texto: string) =>
      parseImportFile(
        xlsx({
          abas: [{ nome: "A", arquivo: "sheet1.xml" }],
          compartilhados: ["nome", texto],
          celulas: () =>
            `<worksheet><sheetData><row><c t="s"><v>0</v></c></row>${`<row><c t="s"><v>1</v></c></row>`.repeat(vezes)}</sheetData></worksheet>`,
        }),
        "l.xlsx",
      );
    const grande = { ok: false, error: "Planilha grande demais para importar de uma vez." };
    expect(await com(41, "x".repeat(1024 * 1024))).toEqual(grande);
    expect(await com(41, " ".repeat(1024 * 1024))).toEqual(grande);
    expect((await com(39, "x".repeat(1024 * 1024))).ok).toBe(true);
  });

  it("um texto do arquivo tem limite antes de decodificar", async () => {
    const grande = { ok: false, error: "Planilha grande demais para importar de uma vez." };
    const com = (texto: string) =>
      parseImportFile(planilha(`<row>${t("", "nome")}</row><row>${t("", texto)}</row>`), "l.xlsx");
    expect((await com("&amp;".repeat(32_767))).ok).toBe(true);
    expect(await com("&amp;".repeat(250_000))).toEqual(grande);
    const compartilhado = xlsx({
      abas: [{ nome: "A", arquivo: "sheet1.xml" }],
      compartilhados: ["nome", "&amp;".repeat(250_000)],
      celulas: () => `<worksheet><sheetData><row><c t="s"><v>0</v></c></row></sheetData></worksheet>`,
    });
    expect(await parseImportFile(compartilhado, "l.xlsx")).toEqual(grande);
  });

  it("a aba e os textos compartilhados dividem o mesmo limite de tamanho", async () => {
    const com = (mb: number) =>
      parseImportFile(
        xlsx({
          abas: [{ nome: "A", arquivo: "sheet1.xml" }],
          compartilhados: Array.from({ length: mb }, () => "x".repeat(1024 * 1024)),
          celulas: () =>
            `<worksheet><sheetData><row>${t("", "nome")}</row><row>${t("", "Ana")}</row></sheetData>${" ".repeat(mb * 1024 * 1024)}</worksheet>`,
        }),
        "l.xlsx",
      );
    expect((await com(19)).ok).toBe(true);
    expect(await com(21)).toEqual({ ok: false, error: "Planilha grande demais para importar de uma vez." });
  });

  it("a lista de abas tem limite de tamanho", async () => {
    const com = (mb: number) => {
      const zip = zipSync({
        "xl/workbook.xml": strToU8(`<workbook>${" ".repeat(mb * 1024 * 1024)}</workbook>`),
        "xl/worksheets/sheet1.xml": strToU8(
          `<worksheet><sheetData><row>${t("", "nome")}</row><row>${t("", "Ana")}</row></sheetData></worksheet>`,
        ),
      });
      return parseImportFile(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer, "l.xlsx");
    };
    expect((await com(7)).ok).toBe(true);
    expect(await com(9)).toEqual({ ok: false, error: "Planilha grande demais para importar de uma vez." });
  });

  it("abre só a aba lida e recusa o zip que repete o nome dela", async () => {
    const partes = (abas: string[]) => {
      const zip = zipSync({
        "xl/workbook.xml": strToU8(`<workbook><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>`),
        "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`),
        ...Object.fromEntries(
          abas.map((nome, n) => [
            nome,
            n === 0
              ? strToU8(`<worksheet><sheetData><row>${t("", "nome")}</row><row>${t("", "Ana")}</row></sheetData></worksheet>`)
              : new Uint8Array(41 * 1024 * 1024),
          ]),
        ),
      });
      return zip;
    };
    const ler = (zip: Uint8Array) =>
      parseImportFile(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer, "l.xlsx");
    expect((await ler(partes(["xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]))).ok).toBe(true);

    // Mesmo comprimento de nome: troca-se o nome da segunda aba pelo da primeira, sem mexer no resto do zip.
    const zip = Buffer.from(partes(["xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]));
    for (let em = zip.indexOf("sheet2.xml"); em >= 0; em = zip.indexOf("sheet2.xml")) zip.write("sheet1.xml", em);
    expect(await ler(zip)).toEqual({ ok: false, error: "Não consegui ler o arquivo XLSX." });
  });

  it("um código de caractere que não existe fica como está escrito", async () => {
    const r = await parseImportFile(
      planilha(`<row r="1">${t("A1", "nome")}</row><row r="2">${t("A2", "&#65;&#x110000;")}</row>`),
      "l.xlsx",
    );
    expect(r.ok && r.sheet.rows).toEqual([["A&#x110000;"]]);
  });
});
