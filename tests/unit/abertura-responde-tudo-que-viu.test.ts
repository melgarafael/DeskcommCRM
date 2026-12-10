import { describe, expect, it } from "vitest";

import { buildOpeningMessage } from "@/lib/agent-engine/agent/abertura/ritual";

/**
 * #5876 — a abertura manda responder a TODAS as mensagens que o turno viu.
 *
 * A leitura e a guarda são provadas contra o banco em
 * `tests/invariants/abertura-responde-tudo-que-viu.test.ts`. Aqui fica o texto:
 * com uma mensagem só nada muda, e com várias o bloco é um só, em ordem.
 */

const contexto = { contact: { name: "Cliente", email: null }, messages: [] } as never;

const abrir = (
  texto: string | undefined,
  depois: { body: string; sender: { name: string | null; phone: string | null } | null }[] = [],
  remetente?: { name: string | null; phone: string | null },
): string =>
  buildOpeningMessage(
    null,
    null,
    contexto,
    "sem notas",
    false,
    [],
    "",
    texto,
    remetente,
    "",
    "json",
    "",
    depois,
  );

describe("abertura com o que o turno viu depois da mensagem do job", () => {
  it("sem mensagens depois, a abertura é exatamente a de antes", () => {
    const antes = buildOpeningMessage(null, null, contexto, "sem notas", false, [], "", "Bom dia");
    expect(abrir("Bom dia")).toBe(antes);
    expect(abrir("Bom dia")).toContain("## Mensagem atual do cliente — fonte prioritária");
  });

  it("com a 2ª mensagem, manda responder às duas, na ordem", () => {
    const abertura = abrir("Bom dia", [{ body: "Teria esses horários ainda ??", sender: null }]);
    expect(abertura).toContain("## Mensagens atuais do cliente — fonte prioritária");
    expect(abertura).toContain("O cliente mandou 2 mensagens seguidas");
    expect(abertura).toContain("Responda a TODAS agora");
    expect(abertura).toContain(
      JSON.stringify([{ texto: "Bom dia" }, { texto: "Teria esses horários ainda ??" }]),
    );
    expect(abertura).not.toContain("Responda a ESTA mensagem");
    expect(abertura).not.toContain("a última inbound do histórico abaixo");
  });

  it("mensagem posterior sem texto não conta: volta ao bloco singular", () => {
    const abertura = abrir("Bom dia", [{ body: "  ", sender: null }]);
    expect(abertura).toContain("## Mensagem atual do cliente — fonte prioritária");
    expect(abertura).not.toContain("Mensagens atuais do cliente");
  });

  it("mensagem do job sem texto: o ramo de sempre, que manda consultar o histórico", () => {
    const abertura = abrir("", [{ body: "Teria esses horários ainda ??", sender: null }]);
    expect(abertura).toContain("Não há texto utilizável");
    expect(abertura).not.toContain("Mensagens atuais do cliente");
  });

  it("num grupo, cada mensagem leva quem a escreveu", () => {
    const abertura = abrir(
      "Bom dia",
      [{ body: "e os horários?", sender: { name: "Bia", phone: "+5511900000001" } }],
      { name: "Ana", phone: "+5511900000002" },
    );
    expect(abertura).toContain("O `remetente` de cada item");
    expect(abertura).toMatch(/"texto":"Bom dia","remetente":"[^"]*Ana/);
    expect(abertura).toMatch(/"texto":"e os horários\?","remetente":"[^"]*Bia/);
  });
});
