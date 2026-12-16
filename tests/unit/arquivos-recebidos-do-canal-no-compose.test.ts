import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * PASTA E VIDA DOS ARQUIVOS RECEBIDOS pelo serviço do canal, nos três compose (#5614).
 *
 * ─── O defeito ───────────────────────────────────────────────────────────────
 *
 * O serviço do canal guarda o arquivo recebido numa pasta e o apaga depois de um
 * tempo. Ele só lê esses dois ajustes pelos nomes `WHATSAPP_FILES_FOLDER` e
 * `WHATSAPP_FILES_LIFETIME` (padrão: pasta temporária do contêiner e 180 s). Os
 * compose não os declaravam, e a spec de deploy os escrevia com outro prefixo,
 * que o serviço ignora. Resultado medido em produção (03/12/2026):
 *
 *   - o volume montado para a mídia ficava vazio e o arquivo ia para a pasta
 *     temporária do contêiner;
 *   - o arquivo sumia em 180 s, e o `media-persist`, que tenta de novo pelo
 *     backoff do drain (2 + 4 + 8 + 16 min), recebia 404 da segunda tentativa
 *     em diante: mídia de um lote terminava "download failed permanently".
 *
 * ─── O que este teste vigia ──────────────────────────────────────────────────
 *
 *   1. a pasta declarada é a do volume que o serviço monta;
 *   2. a vida declarada é 0 (nunca apaga) ou cobre as tentativas do
 *      `media-persist` (≥ 30 min);
 *   3. nenhum compose escreve esses ajustes com outro prefixo — o serviço não
 *      os lê, e o erro passa calado.
 *
 * O serviço é achado por fingerprint (`WHATSAPP_HOOK_URL`), no molde de
 * `tests/unit/plataforma-do-canal-no-compose-local.test.ts`: a doutrina de
 * restrição de canal não deixa nomear o provider fora de `lib/channels/`.
 */

const RAIZ = process.cwd();
const COMPOSES = ["docker-compose.yml", "docker-compose.prod.yml", "docker-compose.local.yml"];

/** As tentativas do media-persist somam 2 + 4 + 8 + 16 min (backoff do drain). */
const TENTATIVAS_DO_MEDIA_PERSIST_S = (2 + 4 + 8 + 16) * 60;

/** Blocos de serviço — mesmo varredor de `plataforma-do-canal-no-compose-local.test.ts`. */
function lerServicos(yaml: string): Map<string, string> {
  const linhas = yaml.split("\n");
  const servicos = new Map<string, string>();
  let dentroDeServices = false;
  let atual: string | null = null;
  let buffer: string[] = [];

  const fechar = () => {
    if (atual) servicos.set(atual, buffer.join("\n"));
    atual = null;
    buffer = [];
  };

  for (const linha of linhas) {
    if (/^services:\s*$/.test(linha)) {
      dentroDeServices = true;
      continue;
    }
    if (!dentroDeServices) continue;
    if (/^\S/.test(linha) && linha.trim() !== "") {
      fechar();
      dentroDeServices = false;
      continue;
    }
    const cabecalho = linha.match(/^ {2}([a-z0-9_-]+):\s*$/i);
    if (cabecalho) {
      fechar();
      atual = cabecalho[1] ?? null;
      continue;
    }
    if (atual) buffer.push(linha);
  }
  fechar();
  return servicos;
}

function blocoDoCanal(arquivo: string): string {
  const servicos = lerServicos(fs.readFileSync(path.join(RAIZ, arquivo), "utf8"));
  const doCanal = [...servicos].filter(([, bloco]) => /^\s+WHATSAPP_HOOK_URL:/m.test(bloco));
  expect(doCanal.length, `${arquivo}: o achador do serviço do canal casou zero ou mais de um`).toBe(1);
  return doCanal[0]?.[1] ?? "";
}

function valor(bloco: string, chave: string): string | undefined {
  const m = bloco.match(new RegExp(`^\\s+${chave}:\\s*"?([^"\\s#]+)"?`, "m"));
  return m?.[1];
}

describe.each(COMPOSES)("arquivos recebidos pelo serviço do canal em %s", (arquivo) => {
  it("a pasta declarada é a do volume que o serviço monta", () => {
    const bloco = blocoDoCanal(arquivo);
    const pasta = valor(bloco, "WHATSAPP_FILES_FOLDER");
    expect(pasta, "sem WHATSAPP_FILES_FOLDER o arquivo vai para a pasta temporária do contêiner").toBeTruthy();
    const montagens = [...bloco.matchAll(/^\s+-\s+[^:\s]+:([^\s:#]+)/gm)].map((m) => m[1]);
    expect(montagens, "a pasta declarada não é um volume montado: o arquivo some no reinício").toContain(pasta);
  });

  it("a vida declarada é 0 ou cobre as tentativas do media-persist", () => {
    const bloco = blocoDoCanal(arquivo);
    const vida = Number(valor(bloco, "WHATSAPP_FILES_LIFETIME"));
    expect(Number.isInteger(vida), "sem WHATSAPP_FILES_LIFETIME o arquivo é apagado em 180 s").toBe(true);
    expect(
      vida === 0 || vida >= TENTATIVAS_DO_MEDIA_PERSIST_S,
      `vida de ${vida} s: as tentativas do media-persist vão até ${TENTATIVAS_DO_MEDIA_PERSIST_S} s`,
    ).toBe(true);
  });

  it("nenhum ajuste de arquivo com prefixo que o serviço não lê", () => {
    const bloco = blocoDoCanal(arquivo);
    const prefixos = [...bloco.matchAll(/^\s+([A-Z]+)_FILES_(?:FOLDER|LIFETIME):/gm)].map((m) => m[1]);
    expect(prefixos.filter((p) => p !== "WHATSAPP"), "o serviço só lê WHATSAPP_FILES_*").toEqual([]);
  });
});
