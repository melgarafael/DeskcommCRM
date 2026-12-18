/**
 * A VERSÃO do WAHA é uma só, em todo lugar onde ela é declarada (#5524).
 *
 * ─── O defeito ───────────────────────────────────────────────────────────────
 *
 * Em 30/11/2026 o WhatsApp passou a recusar a versão do WhatsApp Web embutida
 * no WAHA 2026.7.2 (`2.3000.1043857760`): a sessão NOWEB conectava, tentava
 * registrar o dispositivo e caía em `Connection Failure` antes de chegar a
 * `SCAN_QR_CODE` — o diálogo de Conexões ficava em «Preparando o código…» para
 * sempre (issue #5524). A troca de imagem no mesmo host resolveu, e a doutrina
 * (`docs/doctrine/waha.md`) fixou o pin em 2026.11.1.
 *
 * O pin, porém, era declarado em vários arquivos, cada um por conta própria. Em
 * 14/12/2026 o `docker-compose.yml` (o de `docker compose up -d` do dia a dia)
 * ainda puxava `devlikeapro/waha:noweb`: uma tag MÓVEL, sem versão nenhuma. Quem
 * subia a stack local recebia a versão que o upstream tivesse publicado naquele
 * dia — a mesma classe de defeito, com um release de atraso e sem PR.
 *
 * ─── O que esta cerca vigia ──────────────────────────────────────────────────
 *
 *   1. todo ponto que declara a imagem do WAHA declara uma VERSÃO (nada de
 *      `:latest`, `:noweb`, `:arm` — tag móvel não é pin);
 *   2. a versão é a MESMA em todos eles (o sufixo da variante pode diferir: o
 *      ARM64 precisa da tag `noweb-arm-…`, publicada só para arm64);
 *   3. nenhum ponto declara as versões que já se provaram quebradas: a 2026.7.2
 *      (recusada pelo WhatsApp, #5524) e a 2026.10.1 (conecta e envia, mas o
 *      NOWEB para de receber, devlikeapro/waha#2346).
 *
 * Os valores ANTIGOS que o kit conhece de propósito (`waha_pin_antigo_do_kit`,
 * `waha_amd64_conhecido_em_arm`) NÃO são declarações da versão em uso: são a
 * lista de pins que o `update.sh` troca no `.env` de quem já instalou. Por isso
 * a leitura do kit é restrita ao corpo de `imagem_waha_padrao_para_arquitetura`,
 * e não ao arquivo inteiro.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = path.resolve(__dirname, "../..");

/** Versões que já se provaram quebradas — ver o cabeçalho. */
const RECUSADAS: Record<string, string> = {
  "2026.7.2": "o WhatsApp recusa o WhatsApp Web embutido (Connection Failure antes do QR, #5524)",
  "2026.10.1": "o NOWEB conecta e envia, mas para de receber (devlikeapro/waha#2346)",
};

type Declaracao = { origem: string; imagem: string; versao: string | null };

/** Uma referência à imagem do WAHA em uma linha de configuração. */
const REFERENCIA = /devlikeapro\/waha(?::[A-Za-z0-9_.-]+)?(?:@sha256:[a-f0-9]{12,})?/g;

/**
 * A versão é o que a tag termina: `latest-2026.11.1`, `noweb-arm-2026.11.1` e
 * `2026.11.1` dão a mesma versão; `noweb`, `latest` e `arm` não dão nenhuma.
 */
function versaoDaImagem(imagem: string): string | null {
  const tag = imagem.includes(":") ? imagem.slice(imagem.indexOf(":") + 1) : "";
  return tag.match(/(\d{4}\.\d+\.\d+)$/)?.[1] ?? null;
}

function declaracoesDaLinha(origem: string, linha: string): Declaracao[] {
  return (linha.match(REFERENCIA) ?? [])
    .filter((imagem) => !imagem.includes("${")) // `${WAHA_IMAGE…}` vazio é indireção
    .map((imagem) => ({ origem, imagem, versao: versaoDaImagem(imagem) }));
}

function ler(relativo: string): string {
  return readFileSync(path.join(RAIZ, relativo), "utf8");
}

/** Linhas de configuração — comentário não declara nada. */
function linhasAtivas(texto: string): string[] {
  return texto.split("\n").filter((linha) => !linha.trim().startsWith("#"));
}

/** Os compose da raiz que existem hoje; um compose novo entra sozinho. */
function composes(): string[] {
  return readdirSync(RAIZ)
    .filter((nome) => /^docker-compose[\w.-]*\.ya?ml$/.test(nome))
    .sort();
}

/** Só as linhas de `image:` — o comentário ao lado fala de versões antigas. */
function imagemDoCompose(arquivo: string): Declaracao[] {
  return linhasAtivas(ler(arquivo))
    .filter((linha) => /^\s*image:/.test(linha))
    .flatMap((linha) => declaracoesDaLinha(arquivo, linha));
}

/** `WAHA_IMAGE:` é como os workflows declaram a imagem que sobem. */
function imagemDoWorkflow(arquivo: string): Declaracao[] {
  return linhasAtivas(ler(arquivo))
    .filter((linha) => /^\s*WAHA_IMAGE:/.test(linha))
    .flatMap((linha) => declaracoesDaLinha(arquivo, linha));
}

/**
 * O corpo de `imagem_waha_padrao_para_arquitetura` — a única função do kit que
 * declara a versão padrão. As listas de pins antigos ficam de fora: elas citam
 * as versões recusadas de propósito, para trocá-las no `.env` de quem instalou.
 */
function imagemDoKit(): Declaracao[] {
  const arquivo = "hostgator-setup-kit/_common.sh";
  const texto = ler(arquivo);
  const inicio = texto.indexOf("imagem_waha_padrao_para_arquitetura() {");
  expect(inicio, `${arquivo}: a função que declara o pin padrão sumiu`).toBeGreaterThan(-1);
  const fim = texto.indexOf("\n}", inicio);
  const corpo = texto.slice(inicio, fim === -1 ? undefined : fim);
  return linhasAtivas(corpo).flatMap((linha) => declaracoesDaLinha(arquivo, linha));
}

function todasAsDeclaracoes(): Declaracao[] {
  return [
    ...composes().flatMap(imagemDoCompose),
    ...readdirSync(path.join(RAIZ, ".github/workflows"))
      .filter((nome) => /\.ya?ml$/.test(nome))
      .sort()
      .map((nome) => `.github/workflows/${nome}`)
      .flatMap(imagemDoWorkflow),
    ...imagemDoKit(),
  ];
}

const DECLARACOES = todasAsDeclaracoes();

describe("versão canônica do WAHA", () => {
  it("acha a declaração em cada ponto conhecido (cerca que não acha nada passa à toa)", () => {
    const origens = new Set(DECLARACOES.map((d) => d.origem));
    for (const esperado of [
      "docker-compose.yml",
      "docker-compose.prod.yml",
      "docker-compose.local.yml",
      ".github/workflows/e2e.yml",
      "hostgator-setup-kit/_common.sh",
    ]) {
      expect(origens, `${esperado} não declarou a imagem do WAHA`).toContain(esperado);
    }
  });

  it("todo ponto declara uma versão — tag móvel não é pin", () => {
    const moveis = DECLARACOES.filter((d) => d.versao === null);
    expect(
      moveis.map((d) => `${d.origem}: ${d.imagem}`),
      "tag sem versão: quem sobe recebe a versão que o upstream publicou no dia",
    ).toEqual([]);
  });

  it("a versão é a mesma em todos os pontos", () => {
    const porVersao = new Map<string, string[]>();
    for (const d of DECLARACOES) {
      if (d.versao === null) continue;
      porVersao.set(d.versao, [...(porVersao.get(d.versao) ?? []), `${d.origem}: ${d.imagem}`]);
    }
    expect([...porVersao.keys()]).toHaveLength(1);
  });

  it("nenhum ponto declara uma versão que já se provou quebrada", () => {
    const quebradas = DECLARACOES.filter((d) => d.versao !== null && d.versao in RECUSADAS).map(
      (d) => `${d.origem}: ${d.imagem} (${RECUSADAS[d.versao ?? ""]})`,
    );
    expect(quebradas).toEqual([]);
  });

  it("o compose de desenvolvimento não puxa a tag móvel `noweb`", () => {
    const dev = imagemDoCompose("docker-compose.yml").map((d) => d.imagem);
    expect(dev.length).toBeGreaterThan(0);
    expect(dev).not.toContain("devlikeapro/waha:noweb");
  });
});
