/**
 * OS CANDIDATOS DE `external_id` DA IMPORTAÇÃO (#5574), sem banco.
 *
 * O caminho ao vivo grava o id de entrada COMO O WEBHOOK RECEBEU: quando o chat
 * vem como `@lid`, a linha nasce `false_<lid>@lid_<mensagem>`; o acervo pode
 * entregar a MESMA mensagem como `false_<telefone>@c.us_<mensagem>`. A
 * importação só reconhece a duplicata se a lista de candidatos contiver a forma
 * `@lid` do contato — e só quando um lid do contato é conhecido.
 *
 * O que estes casos provam:
 *
 *  1. entrada com lid conhecido: a lista contém as variantes de hoje MAIS
 *     `false_<lid>@lid_<mensagem>`;
 *  2. entrada sem lid: a lista é EXATAMENTE a de hoje, sem nenhuma entrada
 *     `@lid` (não inventar sufixo);
 *  3. as duas formas do mesmo id (`@c.us` do acervo × `@lid` do ao vivo)
 *     compartilham o mesmo `bareWaMessageId`;
 *  4. id de GRUPO (4º segmento, o participante) não gera candidato `@lid`
 *     cortado no lugar errado;
 *  5. saída (eco do celular) não ganha variante `@lid`: o lid é do chat de
 *     entrada do contato.
 */
import { describe, expect, it } from "vitest";

import type { WahaPayload } from "@/lib/waha/ingest";
import { bareWaMessageId } from "@/lib/waha/message-id";

import { candidatosDeExternalId } from "./mapear";

const TEL = "5511900000001@s.whatsapp.net";
const LID = "123456789012345";
const MSG = "3EB0A1";

function entrada(id: string, extra: Partial<WahaPayload> = {}): WahaPayload {
  return { id, from: TEL, fromMe: false, ...extra } as WahaPayload;
}

describe("candidatosDeExternalId", () => {
  it("com o lid do contato, a entrada ganha a forma @lid que o ao vivo grava", () => {
    const lista = candidatosDeExternalId(entrada(`false_${TEL}_${MSG}`), { lidsDoContato: [LID] });

    expect(lista).toEqual([
      `false_${TEL}_${MSG}`,
      `false_5511900000001@c.us_${MSG}`,
      MSG,
      `false_${LID}@lid_${MSG}`,
    ]);
  });

  it("principal e extra com lids diferentes: um candidato @lid por lid, sem repetir", () => {
    const EXTRA = "999999999999999";
    const lista = candidatosDeExternalId(entrada(`false_${TEL}_${MSG}`), {
      lidsDoContato: [LID, `${EXTRA}@lid`, LID, " "],
    });

    expect(lista.filter((c) => c.includes("@lid"))).toEqual([`false_${LID}@lid_${MSG}`, `false_${EXTRA}@lid_${MSG}`]);
  });

  it("sem lid conhecido, a lista é exatamente a de hoje e não tem @lid", () => {
    const semOpcoes = candidatosDeExternalId(entrada(`false_${TEL}_${MSG}`));
    const comListaVazia = candidatosDeExternalId(entrada(`false_${TEL}_${MSG}`), {
      lidsDoContato: [],
    });

    expect(semOpcoes).toEqual([`false_${TEL}_${MSG}`, `false_5511900000001@c.us_${MSG}`, MSG]);
    expect(comListaVazia).toEqual(semOpcoes);
    expect(semOpcoes.some((c) => c.includes("@lid"))).toBe(false);
  });

  it("acervo (@c.us) e ao vivo (@lid) da mesma mensagem compartilham o mesmo bare", () => {
    const doAcervo = `false_511900000001@c.us_${MSG}`;
    const doAoVivo = `false_${LID}@lid_${MSG}`;
    const lista = candidatosDeExternalId(entrada(doAcervo), { lidsDoContato: [LID] });

    expect(bareWaMessageId(doAcervo)).toBe(MSG);
    expect(bareWaMessageId(doAoVivo)).toBe(MSG);
    expect(lista).toContain(MSG);
    expect(lista.filter((c) => c === MSG || c.endsWith(`_${MSG}`))).toEqual([
      doAcervo,
      `false_511900000001@s.whatsapp.net_${MSG}`,
      MSG,
      doAoVivo,
    ]);
  });

  it("id de grupo com 4º segmento não vira candidato @lid cortado no participante", () => {
    const doGrupo = `false_120363000000000001@g.us_${MSG}_5511900000009@s.whatsapp.net`;
    const lista = candidatosDeExternalId(entrada(doGrupo, { from: "120363000000000001@g.us" }), {
      lidsDoContato: [LID],
    });

    // A cauda do id de grupo é o participante, não a mensagem: por isso o
    // candidato `@lid` não é construído a partir dela.
    expect(bareWaMessageId(doGrupo)).toBe("5511900000009@s.whatsapp.net");
    expect(lista).toEqual([doGrupo, "5511900000009@s.whatsapp.net"]);
    expect(lista.some((c) => c.includes("@lid"))).toBe(false);
  });

  it("saída não ganha variante @lid (o lid é do chat de entrada do contato)", () => {
    const lista = candidatosDeExternalId(entrada(`true_${TEL}_${MSG}`, { fromMe: true }), {
      lidsDoContato: [LID],
    });

    expect(lista).toEqual([MSG, `true_${TEL}_${MSG}`]);
  });
});
