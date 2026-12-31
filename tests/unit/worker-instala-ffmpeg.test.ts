// @vitest-environment node
/**
 * O follow-up roda no WORKER (#5990), e o envio de áudio por URL depende de um
 * binário de SISTEMA: `transcodificarNotaDeVoz` faz `spawn("ffmpeg")` — pelo
 * PATH, sem caminho configurável (`lib/messaging/media/voice-transcode.ts:191`).
 *
 * Num canal opus-only (`meta_cloud`, `zernio`, `datafy`), o `.mp3` publicado por
 * URL é convertido antes do envelope (#3266). Sem o `ffmpeg` na imagem, a
 * conversão devolve o original (o `catch` de `transcodificarNotaDeVoz`), o log
 * registra `messages.send.audio_por_url_sem_conversao`
 * (`lib/messaging/media/nota-de-voz-por-url.ts:262`) e a mensagem chega como
 * ANEXO DE MÚSICA em vez de nota de voz. O envio não morre — só o formato erra,
 * e é por isso que o defeito passou sem ninguém reclamar de erro.
 *
 * A imagem do app instala o binário desde a Onda 3.1 (estágio `runner` do
 * `Dockerfile`); a do worker não. Este caso lê os DOIS arquivos: apagar o
 * `apk add` da imagem do worker volta a deixar o follow-up sem nota de voz.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = path.resolve(__dirname, "../..");

/** As linhas de `apk add` que instalam o ffmpeg num Dockerfile, já normalizadas. */
function receitaDoFfmpeg(arquivo: string): string[] {
  return readFileSync(path.join(RAIZ, arquivo), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^RUN\s+apk\s+add\b/.test(l) && /\bffmpeg\b/.test(l));
}

/** Índice da primeira linha que casa, ou -1 — para comparar posição no arquivo. */
function posicao(linhas: string[], padrao: RegExp): number {
  return linhas.findIndex((l) => padrao.test(l));
}

describe("a imagem do worker traz o ffmpeg que o follow-up usa (#5990)", () => {
  it("instala o ffmpeg — o worker converte áudio por URL no próprio processo", () => {
    const receita = receitaDoFfmpeg("Dockerfile.worker");
    expect(
      receita,
      "Dockerfile.worker sem `apk add ffmpeg`: o follow-up em canal opus-only volta a mandar o áudio como anexo, com `messages.send.audio_por_url_sem_conversao` no log",
    ).toHaveLength(1);
    // `--no-cache` não é estilo: sem ele o índice do apk fica DENTRO da camada e
    // a imagem carrega um retrato do repositório Alpine sem precisar dele.
    expect(receita[0]).toContain("--no-cache");
  });

  it("a receita é a MESMA da imagem do app — duas receitas divergem na primeira mudança", () => {
    const doApp = receitaDoFfmpeg("Dockerfile");
    const doWorker = receitaDoFfmpeg("Dockerfile.worker");
    expect(doApp).toHaveLength(1);
    expect(doWorker).toEqual(doApp);
  });

  it("o `apk add` vem ACIMA das camadas caras — senão toda mudança de código o refaz", () => {
    const linhas = readFileSync(path.join(RAIZ, "Dockerfile.worker"), "utf8").split("\n");
    const ffmpeg = posicao(linhas, /^RUN\s+apk\s+add\b.*\bffmpeg\b/);
    const dependencias = posicao(linhas, /^RUN\s+pnpm\s+install\b/);
    const codigo = posicao(linhas, /^COPY\s+\.\s+\.\s*$/);
    expect(ffmpeg, "o ffmpeg sumiu do Dockerfile.worker").toBeGreaterThanOrEqual(0);
    expect(dependencias).toBeGreaterThanOrEqual(0);
    expect(codigo).toBeGreaterThanOrEqual(0);
    // Abaixo do `pnpm install`/`COPY . .` o `apk add` (dezenas de MB) seria
    // reexecutado a cada commit — o oposto do motivo de ele ser um `RUN` só.
    expect(ffmpeg, "o `apk add ffmpeg` tem de vir antes de `pnpm install`").toBeLessThan(dependencias);
    expect(ffmpeg, "o `apk add ffmpeg` tem de vir antes de `COPY . .`").toBeLessThan(codigo);
  });
});
