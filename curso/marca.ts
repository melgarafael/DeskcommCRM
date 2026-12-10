/**
 * A MARCA DO CURSO VISUAL — o contrato único da variante white-label.
 *
 * O curso é montado como site estático (`curso/montar.ts`) e publicado em outro
 * repositório, então a tela Administração › Marca não o alcança: título, nome,
 * cor e descrição nasceram fixos no HTML e nos scripts da página. Este módulo
 * recebe uma configuração explícita (JSON), valida antes de qualquer escrita e
 * troca as âncoras fixas pelas da marca contratada.
 *
 * Sem configuração, `aplicarMarca` devolve o documento intacto: a publicação
 * atual continua byte a byte igual. Com configuração, nenhuma ocorrência da
 * marca padrão sobrevive no HTML, e a logo é um arquivo LOCAL copiado para o
 * pacote — nunca um endereço buscado durante a montagem.
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

/** Caracteres que não podem entrar em texto que vira HTML, atributo ou string JS (o nome entra no app.js). */
const RESERVADOS = /[<>&"'`\\\r\n]/;
const Texto = (maximo: number, rotulo: string) =>
  z
    .string()
    .trim()
    .min(1, `${rotulo} vazio`)
    .max(maximo, `${rotulo} longo demais (máximo ${maximo})`)
    .refine((valor) => !RESERVADOS.test(valor), `${rotulo} com caractere reservado (<, >, &, aspas, barra invertida ou quebra de linha)`);

export const MarcaDoCurso = z.strictObject({
  nome: Texto(40, "nome"),
  // Caminho RELATIVO dentro do pacote gerado. Qualquer URL, caminho absoluto
  // ou `..` é recusado: montar o curso não pode virar busca de asset externo.
  logo: z
    .string()
    .regex(
      /^marca\/[a-z0-9][a-z0-9.-]*\.(?:svg|png|webp)$/,
      "logo precisa ser um caminho local em marca/ terminado em .svg, .png ou .webp",
    )
    .optional(),
  cor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "cor precisa ser hexadecimal no formato #rrggbb"),
  titulo: Texto(120, "título"),
  descricao: Texto(200, "descrição"),
  // Mesma regra de `CURSO_BASE`: vazio (raiz do domínio) ou caminho que começa
  // e termina com "/", para que foto relativa não caia na raiz do site.
  base: z
    .string()
    .regex(/^$|^\/(?:[A-Za-z0-9._~-]+\/)*$/, "base precisa ser vazio ou um caminho começando e terminando com /")
    .default(""),
});
export type MarcaDoCurso = z.infer<typeof MarcaDoCurso>;

/** Lê e valida a configuração de marca; nada é escrito antes disso. */
export function lerMarca(texto: string): MarcaDoCurso {
  let bruto: unknown;
  try {
    bruto = JSON.parse(texto);
  } catch {
    throw new Error("configuração de marca não é JSON válido");
  }
  const resultado = MarcaDoCurso.safeParse(bruto);
  if (!resultado.success) {
    const causas = resultado.error.issues
      .map((problema) => `${problema.path.join(".") || "raiz"}: ${problema.message}`)
      .join("; ");
    throw new Error(`configuração de marca inválida — ${causas}`);
  }
  return resultado.data;
}

const TITULO_PADRAO = "<title>Curso DeskComm</title>";
const QUADRADO_PADRAO = '<span class="marca-d" aria-hidden="true">D</span>';
const NOME_PADRAO = '<span class="marca-nome">DeskComm</span>';
const DESCRICAO_PADRAO =
  "Curso em imagens do DeskComm: cada tela do sistema com fotos reais, setas e um simulador para treinar.";

/** Cabeçalho do documento completo: publicação com base ou com marca. */
export const CABECALHO = `<!doctype html>
<html lang="pt-BR">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="description" content="${DESCRICAO_PADRAO}">
`;

function escapar(valor: string): string {
  return valor
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function canais(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

/**
 * Aplica a marca ao documento já montado. PURA: não lê disco e não busca
 * asset. Sem marca, devolve o mesmo texto — o curso padrão não muda.
 */
export function aplicarMarca(documento: string, marca?: MarcaDoCurso | null): string {
  if (!marca) return documento;
  const ancoras: Array<[string, string]> = [
    [TITULO_PADRAO, "<title>"],
    [QUADRADO_PADRAO, "marca-d"],
    [NOME_PADRAO, "marca-nome"],
  ];
  for (const [ancora, nomeDaAncora] of ancoras) {
    if (!documento.includes(ancora)) {
      throw new Error(
        `curso/site/pagina.html perdeu a âncora ${nomeDaAncora}; a marca não alcançaria o site`,
      );
    }
  }

  const [r, g, b] = canais(marca.cor);
  const blocoDaMarca = marca.logo
    ? `<img class="marca-logo" src="${marca.logo}" alt="">`
    : `<span class="marca-d" aria-hidden="true">${escapar(marca.nome.trim().slice(0, 1).toUpperCase())}</span>`;
  const estilo =
    `<style id="marca-white-label">:root{--oliva: ${marca.cor};--oliva-forte: ${marca.cor};` +
    `--marca: ${marca.cor};--marca-suave: rgba(${r}, ${g}, ${b}, 0.14);}` +
    `.marca-logo{width:30px;height:30px;object-fit:contain;border-radius:7px}</style>`;

  let saida = documento
    .replace(TITULO_PADRAO, `<title>${escapar(marca.titulo)}</title>`)
    .replace(QUADRADO_PADRAO, blocoDaMarca)
    .replace(NOME_PADRAO, `<span class="marca-nome">${escapar(marca.nome)}</span>`)
    // A descrição só existe no documento completo (com base de publicação).
    .replace(DESCRICAO_PADRAO, escapar(marca.descricao));

  // A cor entra DEPOIS do CSS do curso: mesma especificidade, última vence,
  // inclusive contra o bloco de modo escuro declarado no próprio estilo.
  const fimDoEstilo = saida.indexOf("</style>");
  if (fimDoEstilo < 0) throw new Error("documento do curso sem bloco de estilo; a cor da marca não seria aplicada");
  saida = `${saida.slice(0, fimDoEstilo + "</style>".length)}\n${estilo}${saida.slice(fimDoEstilo + "</style>".length)}`;

  // O que restou da marca padrão (título dinâmico, navegação, texto de apoio)
  // recebe o nome contratado. Nenhuma marca do produto sobrevive no pacote.
  return saida.replace(/DeskComm|Deskcomm/g, () => marca.nome);
}

/**
 * O `index.html` que `curso/montar.ts` escreve. Com base ou marca o arquivo é
 * documento completo: a variante white-label é publicada em domínio próprio e
 * precisa dos metadados. A marca se aplica ao arquivo INTEIRO, porque a
 * descrição pública mora no cabeçalho, não na casca.
 */
export function documentoPublicado(
  corpo: string,
  opcoes: { base: string; marca: MarcaDoCurso | null },
): string {
  return aplicarMarca(opcoes.base || opcoes.marca ? CABECALHO + corpo : corpo, opcoes.marca);
}

/**
 * Copia a logo local (`curso/site/marca/...`) para o pacote gerado. Recusa
 * link simbólico, arquivo vazio e ausência — o caminho não sai da árvore.
 */
export function copiarLogo(curso: string, saida: string, marca: MarcaDoCurso): string | null {
  if (!marca.logo) return null;
  const origem = path.join(curso, "site", marca.logo);
  let info: fs.Stats;
  try {
    info = fs.lstatSync(origem);
  } catch {
    throw new Error(`logo ausente: ${marca.logo} precisa existir no repositório; a marca não busca asset externo`);
  }
  if (!info.isFile() || info.size === 0) {
    throw new Error(`logo precisa ser arquivo regular não vazio (nem link): ${marca.logo}`);
  }
  const destino = path.join(saida, marca.logo);
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, fs.readFileSync(origem));
  return destino;
}
