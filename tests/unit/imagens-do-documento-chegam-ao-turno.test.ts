/**
 * FRENTE E VERSO DO DOCUMENTO CHEGAM OS DOIS AO TURNO (#6163).
 *
 * O motor anexava ao turno só a última mensagem recebida, e só se ELA MESMA
 * tivesse mídia (`media-parts.ts`, `latestInbound`): o cliente manda a frente e
 * o verso da CNH em sequência e só o verso — que não tem CPF nem filiação —
 * viajava nativo para o modelo. O derivado textual de cada foto continua no
 * contexto; o que este arquivo mede é a ESCOLHA das mídias do lote.
 *
 * As três regras, e por que cada uma existe:
 *
 *   1. as mídias recebidas em sequência no fim do histórico vão TODAS, até o
 *      teto — frente e verso no mesmo turno (o caso da issue);
 *   2. o teto é declarado e pequeno (`TETO_DE_MIDIAS_NO_TURNO`): cada imagem
 *      anexada é byte e token pagos, então "três fotos" não pode virar três
 *      partes sem limite;
 *   3. um texto — ou a resposta anterior do agente — encerra o lote. Sem isso a
 *      foto de três mensagens atrás voltaria a ser anexada (e re-cobrada) em
 *      todo turno de texto seguinte, que é a cerca que já existia.
 *
 * A acurácia de OCR/visão de um provedor real NÃO se prova aqui: o teste cobre
 * a seleção das imagens, não o que o modelo lê delas.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  TETO_DE_MIDIAS_NO_TURNO,
  midiasDoTurnoNativo,
} from "@/lib/agent-engine/agent/midias-do-turno";

const RAIZ = join(__dirname, "..", "..");
const PARTES = readFileSync(
  join(RAIZ, "lib", "agent-engine", "agent", "media-parts.ts"),
  "utf8",
);

function recebida(
  caminho: string | null,
  mime: string | null,
  type: string = mime?.startsWith("image/")
    ? "image"
    : mime?.startsWith("audio/")
      ? "audio"
      : "text",
) {
  return {
    direction: "inbound" as const,
    type,
    body: "",
    sent_at: "2026-12-14T10:00:00.000Z",
    media_storage_path: caminho,
    media_mime: mime,
  };
}

const frente = recebida("org/conv/frente.jpg", "image/jpeg");
const verso = recebida("org/conv/verso.jpg", "image/jpeg");
const terceira = recebida("org/conv/terceira.jpg", "image/jpeg");
const texto = recebida(null, null);
const audio = recebida("org/conv/nota.ogg", "audio/ogg; codecs=opus");
const figurinha = recebida("org/conv/figurinha.webp", "image/webp", "sticker");
const respostaDoAgente = {
  direction: "outbound" as const,
  type: "text",
  body: "Recebi",
  sent_at: "2026-12-14T10:00:01.000Z",
  media_storage_path: null,
  media_mime: null,
};

describe("imagens-do-documento-chegam-ao-turno", () => {
  it("frente e verso vao as duas para o turno", () => {
    const lote = midiasDoTurnoNativo([frente, verso]);
    expect(lote.map((m) => m.media_storage_path)).toEqual([
      "org/conv/frente.jpg",
      "org/conv/verso.jpg",
    ]);
  });

  it("tres fotos respeitam o teto, e as duas mais recentes sao as que ficam", () => {
    expect(TETO_DE_MIDIAS_NO_TURNO).toBe(2);
    const lote = midiasDoTurnoNativo([frente, verso, terceira]);
    expect(lote.map((m) => m.media_storage_path)).toEqual([
      "org/conv/verso.jpg",
      "org/conv/terceira.jpg",
    ]);
    // teto é teto: pedir mais que o declarado não anexa mais que o declarado.
    expect(midiasDoTurnoNativo([frente, verso, terceira], 5)).toHaveLength(
      TETO_DE_MIDIAS_NO_TURNO,
    );
  });

  it("texto depois da foto nao re-anexa a foto no turno seguinte", () => {
    expect(midiasDoTurnoNativo([frente, texto])).toEqual([]);
  });

  it("audio no meio da sequencia nao ocupa vaga do teto", () => {
    expect(
      midiasDoTurnoNativo([frente, audio, verso]).map((m) => m.media_storage_path),
    ).toEqual(["org/conv/frente.jpg", "org/conv/verso.jpg"]);
  });

  it("figurinha depois de frente e verso nao toma a vaga do teto", () => {
    // o laço de download de media-parts.ts descarta type 'sticker'; se ela
    // ocupasse a vaga, só o verso chegaria ao modelo.
    expect(
      midiasDoTurnoNativo([frente, verso, figurinha]).map(
        (m) => m.media_storage_path,
      ),
    ).toEqual(["org/conv/frente.jpg", "org/conv/verso.jpg"]);
  });

  it("a resposta do agente encerra o lote: o que veio antes dela nao volta", () => {
    expect(
      midiasDoTurnoNativo([frente, respostaDoAgente, verso]).map(
        (m) => m.media_storage_path,
      ),
    ).toEqual(["org/conv/verso.jpg"]);
  });

  it("cerca de fonte: o turno escolhe o lote pelo modulo, nao pelo padrao 1", () => {
    expect(PARTES).toContain("@/lib/agent-engine/agent/midias-do-turno");
    expect(PARTES).toMatch(
      /midiasDoTurnoNativo\(\s*args\.messages\s*,\s*args\.maxItems\s*,?\s*\)/,
    );
    expect(PARTES).not.toContain("args.maxItems ?? 1");
  });
});