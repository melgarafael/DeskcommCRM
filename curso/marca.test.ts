// @vitest-environment node
/**
 * O CONTRATO DA MARCA DO CURSO — a versão white-label do site visual.
 *
 * O curso é montado como site estático e publicado fora do produto, então a
 * tela Administração › Marca nunca chega até ele: título, nome, cor e descrição
 * estavam fixos em `curso/site/pagina.html` e no script da página. Este teste
 * guarda as três promessas que fazem a variante ser publicável:
 *
 * 1. sem configuração, o documento sai byte a byte igual ao de hoje;
 * 2. com configuração, nenhuma ocorrência da marca padrão sobrevive no HTML e
 *    o pacote aponta para a logo local, nunca para um endereço externo;
 * 3. configuração inválida é recusada antes de qualquer arquivo ser escrito.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { CABECALHO, aplicarMarca, copiarLogo, documentoPublicado, lerMarca, type MarcaDoCurso } from "./marca";

const RAIZ = process.cwd();
const ler = (relativo: string) => fs.readFileSync(path.join(RAIZ, relativo), "utf8");

const MARCA: MarcaDoCurso = {
  nome: "Acme Academy",
  logo: "marca/logo.svg",
  cor: "#0a5c36",
  titulo: "Curso Acme Academy",
  descricao: "Curso em imagens da Acme Academy: cada tela com fotos reais.",
  base: "/curso/",
};

/** A casca com os scripts — o corpo que `curso/montar.ts` passa a `documentoPublicado`. */
function corpo(): string {
  return ler("curso/site/pagina.html")
    .replace("/*ESTILO*/", () => ler("curso/site/estilo.css") + "\n" + ler("curso/site/demonstracoes.css"))
    .replace("/*DADOS*/", () => "{}")
    .replace("/*APP*/", () => ler("curso/site/demonstracoes.js") + "\n" + ler("curso/site/app.js"));
}
const documento = () => CABECALHO + corpo();

describe("marca do curso: sem configuração nada muda", () => {
  it("devolve o documento idêntico quando não há marca configurada", () => {
    const doc = documento();
    expect(aplicarMarca(doc, undefined)).toBe(doc);
    expect(aplicarMarca(doc, null)).toBe(doc);
    expect(documentoPublicado(corpo(), { base: "", marca: null })).toBe(corpo());
    expect(documentoPublicado(corpo(), { base: "/curso/", marca: null })).toBe(doc);
  });
});

describe("marca do curso: a variante white-label", () => {
  it("tira a marca padrão do HTML, dos metadados e da navegação", () => {
    const saida = aplicarMarca(documento(), MARCA);

    expect(saida).not.toMatch(/DeskComm|Deskcomm/);
    expect(saida).toContain("<title>Curso Acme Academy</title>");
    expect(saida).toContain('<span class="marca-nome">Acme Academy</span>');
    expect(saida).toContain(
      '<meta name="description" content="Curso em imagens da Acme Academy: cada tela com fotos reais.">',
    );
    expect(saida).toContain('<img class="marca-logo" src="marca/logo.svg" alt="">');
    // O título dinâmico das páginas internas também deixa de citar o produto.
    expect(saida).toContain('t + " · Curso Acme Academy"');
  });

  it("o arquivo publicado leva a marca também no cabeçalho, que mora fora da casca", () => {
    const saida = documentoPublicado(corpo(), { base: "", marca: MARCA });
    expect(saida.startsWith("<!doctype html>")).toBe(true);
    expect(saida).not.toMatch(/DeskComm|Deskcomm/);
    expect(saida).toContain(`<meta name="description" content="${MARCA.descricao}">`);
  });

  it("aplica a cor principal depois do CSS do curso, para vencer a cascata", () => {
    const saida = aplicarMarca(documento(), MARCA);
    const estilo = /<style id="marca-white-label">([\s\S]*?)<\/style>/.exec(saida);
    expect(estilo, "bloco de cor da marca ausente").not.toBeNull();
    const regras = estilo![1]!;
    expect(regras).toContain(":root{--oliva: #0a5c36;");
    expect(regras).toContain("--marca: #0a5c36;");
    expect(regras).toContain("--marca-suave: rgba(10, 92, 54, 0.14);");
    // O bloco entra depois do CSS do curso (o `--menu-largura` é a última var da casca).
    expect(saida.indexOf('id="marca-white-label"')).toBeGreaterThan(saida.indexOf("--menu-largura"));
  });

  it("sem logo, a inicial do nome substitui o quadrado da marca", () => {
    const { logo: _ignorado, ...semLogo } = MARCA;
    const saida = aplicarMarca(documento(), semLogo);
    expect(saida).toContain('<span class="marca-d" aria-hidden="true">A</span>');
    expect(saida).not.toContain('<img class="marca-logo"');
  });

  it("recusa mexer num documento cujas âncoras da marca sumiram", () => {
    const doc = documento().replace('<span class="marca-nome">DeskComm</span>', "");
    expect(() => aplicarMarca(doc, MARCA)).toThrow(/marca-nome/);
  });
});

describe("marca do curso: a configuração é validada", () => {
  const base = { ...MARCA } as Record<string, unknown>;
  it.each([
    ["campo desconhecido", { ...base, slogan: "x" }, /slogan|inválid/],
    ["logo externa", { ...base, logo: "https://cdn.exemplo/logo.svg" }, /logo/],
    ["logo acima da raiz", { ...base, logo: "marca/../../fora.svg" }, /logo/],
    ["logo com extensão não suportada", { ...base, logo: "marca/logo.gif" }, /logo/],
    ["cor fora do formato", { ...base, cor: "verde" }, /cor/],
    ["nome com marcação", { ...base, nome: "<b>Acme</b>" }, /nome/],
    ["nome com barra invertida", { ...base, nome: "Acme\\" }, /nome/],
    ["título vazio", { ...base, titulo: "   " }, /titulo|título/],
    ["descrição longa demais", { ...base, descricao: "a".repeat(201) }, /descricao|descrição/],
    ["base sem barra final", { ...base, base: "/curso" }, /base/],
  ])("recusa %s", (_caso, entrada, causa) => {
    expect(() => lerMarca(JSON.stringify(entrada))).toThrow(causa as RegExp);
  });

  it("recusa JSON que não é configuração de marca", () => {
    expect(() => lerMarca("{")).toThrow(/JSON/);
    expect(() => lerMarca("[]")).toThrow(/inválid/);
  });

  it("aceita a configuração completa e a base vazia", () => {
    expect(lerMarca(JSON.stringify(MARCA)).nome).toBe("Acme Academy");
    expect(lerMarca(JSON.stringify({ ...MARCA, base: "" })).base).toBe("");
  });
});

describe("marca do curso: a logo é copiada, nunca buscada", () => {
  const temporaria = () => fs.mkdtempSync(path.join(os.tmpdir(), "curso-marca-"));

  it("copia a logo local para o pacote", () => {
    const pasta = temporaria();
    const curso = path.join(pasta, "curso");
    const saida = path.join(pasta, "saida");
    fs.mkdirSync(path.join(curso, "site/marca"), { recursive: true });
    fs.writeFileSync(path.join(curso, "site/marca/logo.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
    const destino = copiarLogo(curso, saida, MARCA);
    expect(destino).toBe(path.join(saida, "marca/logo.svg"));
    expect(fs.readFileSync(destino!, "utf8")).toContain("<svg");
  });

  it("recusa logo ausente e logo que é link", () => {
    const pasta = temporaria();
    const curso = path.join(pasta, "curso");
    const saida = path.join(pasta, "saida");
    expect(() => copiarLogo(curso, saida, MARCA)).toThrow(/logo/);
    fs.mkdirSync(path.join(curso, "site/marca"), { recursive: true });
    fs.writeFileSync(path.join(pasta, "fora.svg"), "<svg/>");
    fs.symlinkSync(path.join(pasta, "fora.svg"), path.join(curso, "site/marca/logo.svg"));
    expect(() => copiarLogo(curso, saida, MARCA)).toThrow(/logo/);
  });
});

describe("marca do curso: a montagem publica a variante", () => {
  it("curso/montar.ts aplica a marca e copia a logo do pacote", () => {
    const fonte = ler("curso/montar.ts");
    expect(fonte).toContain('from "./marca"');
    expect(fonte).toContain("lerMarca(");
    expect(fonte).toContain("documentoPublicado(");
    expect(fonte).toContain("copiarLogo(");
    expect(fonte).toContain("CURSO_MARCA");
  });
});
