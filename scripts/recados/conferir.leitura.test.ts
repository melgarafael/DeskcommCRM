// @vitest-environment node
/**
 * O núcleo do conferidor de publicação (`scripts/recados/conferir.ts`).
 *
 * O que ele cobra: o veredito é o do leitor real (a contagem de descartados é
 * a de `verificarArquivo`, nunca uma segunda opinião), todo descartado sai com
 * a posição, o id e um motivo, e o código de saída só é 0 com o arquivo aceito
 * e nada descartado.
 */
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { verificarArquivo, type ContextoDaVerificacao } from "@/lib/recados/assinatura";
import type { ChaveDeRecados } from "@/lib/recados/chaves";

import { conferirArquivo, relatorio } from "./conferir.leitura";

const AGORA = Date.parse("2026-12-23T12:00:00Z");
const ctx = (chaves: readonly ChaveDeRecados[]): ContextoDaVerificacao => ({
  chaves,
  revogadas: new Set(),
  pisos: new Map(),
  agora: AGORA,
});

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const CHAVE: ChaveDeRecados = {
  id: "LOCAL",
  papel: "uso",
  spki: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
};

function assinado(recados: unknown[]) {
  const conteudo = JSON.stringify({ formato: 1, emitido_em: "2026-12-22T12:00:00Z", chaves_revogadas: [], recados });
  const assinatura = sign(null, Buffer.from(`recados-v1\n${conteudo}`, "utf8"), privateKey).toString("base64");
  return { assinaturas: [{ chave: "LOCAL", assinatura }], conteudo };
}

const aviso = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  tipo: "aviso",
  gravidade: "normal",
  titulo: `Título de ${id}`,
  resumo: "Resumo",
  corpo: "Corpo",
  publicado_em: "2026-12-22T12:00:00Z",
  expira_em: "2027-01-20T12:00:00Z",
  ...extra,
});

describe("conferidor de publicação", () => {
  it("o arquivo do assinador real, com a chave de teste dele: tudo aceito, código 0", () => {
    const pasta = path.join(process.cwd(), "lib/recados/__fixtures__");
    const arquivo: unknown = JSON.parse(readFileSync(path.join(pasta, "assinado-de-teste.json"), "utf8"));
    const spki = /spki: "([A-Za-z0-9+/=]+)"/.exec(readFileSync(path.join(pasta, "chave-publica-de-teste.txt"), "utf8"));
    const conferencia = conferirArquivo(arquivo, ctx([{ id: "LOCAL", papel: "uso", spki: spki?.[1] ?? "" }]));
    expect(conferencia).toEqual({ recusa: null, aceitos: 2, descartados: [] });
    expect(relatorio(conferencia)).toEqual({
      linhas: ["2 recado(s) aceito(s), 0 descartado(s).", "Tudo certo: as instalações mostram o arquivo inteiro."],
      codigo: 0,
    });
  });

  it("cada descartado sai com posição, id e motivo — e a contagem é a do leitor real", () => {
    const arquivo = assinado([
      aviso("aviso-bom"),
      aviso("link-fora-da-lista", { acao: { rotulo: "Ver", url: "https://github.com/outro/repositorio" } }),
      aviso("com-video", { video: "https://exemplo.invalid/v" }),
      aviso("validade-longa", { expira_em: "2027-06-01T12:00:00Z" }),
      aviso("aviso-bom"),
      { ...aviso("oportunidade-com-botao"), tipo: "oportunidade", gravidade: undefined, acao: { rotulo: "Ir", url: "https://exemplo.invalid/oferta" } },
      "nem é um objeto",
    ]);
    const conferencia = conferirArquivo(arquivo, ctx([CHAVE]));

    expect(conferencia.recusa).toBeNull();
    expect(conferencia.aceitos).toBe(1);
    expect(conferencia.descartados.map((d) => [d.posicao, d.id])).toEqual([
      [2, "link-fora-da-lista"],
      [3, "com-video"],
      [4, "validade-longa"],
      [5, "aviso-bom"],
      [6, "oportunidade-com-botao"],
      [7, "(sem id)"],
    ]);
    const motivos = conferencia.descartados.map((d) => d.motivo);
    expect(motivos[0]).toContain("fora da lista de destinos aceitos");
    expect(motivos[0]).toContain("https://github.com/outro/repositorio");
    expect(motivos[1]).toBe("fora do formato. Confira: video");
    expect(motivos[2]).toContain("no máximo 90 dias");
    expect(motivos[3]).toContain("repete");
    expect(motivos[4]).toContain("https://exemplo.invalid/oferta");
    expect(motivos[5]).toContain("o recado inteiro");

    // O veredito é o do produto: mesma contagem que `verificarArquivo`, o que a busca usa.
    const real = verificarArquivo(arquivo, ctx([CHAVE]));
    if (real.situacao !== "aceito") throw new Error(`esperava aceito, veio ${real.situacao}`);
    expect(conferencia.descartados).toHaveLength(real.arquivo.descartados);
    expect(conferencia.aceitos).toBe(real.arquivo.recados.length);

    const { linhas, codigo } = relatorio(conferencia);
    expect(codigo).toBe(1);
    expect(linhas[0]).toBe("1 recado(s) aceito(s), 6 descartado(s).");
    expect(linhas).toHaveLength(8);
  });

  it("arquivo adulterado → recusado, código 1, nenhum recado contado", () => {
    const original = assinado([aviso("aviso-bom")]);
    const conferencia = conferirArquivo({ ...original, conteudo: original.conteudo.replace("Corpo", "Korpo") }, ctx([CHAVE]));
    expect(conferencia).toMatchObject({ aceitos: 0, descartados: [] });
    expect(conferencia.recusa).toContain("A assinatura não confere");
    expect(relatorio(conferencia).codigo).toBe(1);
  });

  it("canal dormente (nenhuma chave) → diz que nada pode ser conferido, código 1", () => {
    const conferencia = conferirArquivo(assinado([aviso("aviso-bom")]), ctx([]));
    expect(conferencia.recusa).toContain("ainda não tem chave pública de recados");
    expect(relatorio(conferencia).codigo).toBe(1);
  });

  it("o que nem é um arquivo de recados → fora do formato, código 1", () => {
    const conferencia = conferirArquivo({ recados: [] }, ctx([CHAVE]));
    expect(conferencia.recusa).toContain("não tem o formato esperado");
    expect(relatorio(conferencia).codigo).toBe(1);
  });
});
