import { describe, expect, it } from "vitest";

import { criarAgendamentoSchema, editarAgendamentoSchema } from "@/lib/agendamento-mensagem/schema";
import { isMediaPathOwnedBy, kindFromMime } from "@/lib/messaging/media/upload-validation";

/**
 * O ANEXO NO CONTRATO DA MENSAGEM AGENDADA (#5980).
 *
 * Duas metades que se cobrem: o TEXTO deixa de ser obrigatório quando há anexo
 * (senão o PDF sem legenda — o caso normal de "segue o boleto" — seria recusado
 * antes de chegar ao banco), e o agendamento continua exigindo CONTEÚDO (senão
 * nasceria uma linha vazia que o check da tabela recusaria com um 500 em vez de
 * um 422 nomeado).
 *
 * O caminho do anexo é conferido pela MESMA régua do envio
 * (`isMediaPathOwnedBy`): é ela que impede um agendamento apontar para o arquivo
 * de outra conversa, e um teste que só olhasse o schema não a exercitaria.
 */
const base = { tz: "America/Sao_Paulo", inicio_local: "2030-01-11T09:00" };
const CONVERSA = "3f1c9b7e-0000-4000-8000-000000000001";
const ORG = "11111111-1111-4111-8111-111111111111";

describe("mensagem agendada com anexo", () => {
  it("aceita o anexo sem texto: a legenda é opcional", () => {
    const r = editarAgendamentoSchema.safeParse({
      ...base,
      media_storage_path: `${ORG}/${CONVERSA}/out-1.pdf`,
      media_mime: "application/pdf",
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.body).toBe("");
  });

  it("recusa o agendamento sem texto e sem anexo", () => {
    const semNada = editarAgendamentoSchema.safeParse({ ...base, body: "" });
    expect(semNada.success).toBe(false);
    if (!semNada.success) expect(semNada.error.issues[0]?.message).toBe("mensagem_vazia");

    const soEspaco = editarAgendamentoSchema.safeParse({ ...base, body: "   " });
    expect(soEspaco.success).toBe(false);
  });

  it("sem anexo, o texto continua sendo o conteúdo — e a criação exige conversa", () => {
    expect(editarAgendamentoSchema.safeParse({ ...base, body: "Oi" }).success).toBe(true);
    expect(criarAgendamentoSchema.safeParse({ ...base, body: "Oi" }).success).toBe(false);
    expect(
      criarAgendamentoSchema.safeParse({ ...base, body: "Oi", conversation_id: CONVERSA }).success,
    ).toBe(true);
    expect(
      criarAgendamentoSchema.safeParse({
        ...base,
        conversation_id: CONVERSA,
        media_storage_path: `${ORG}/${CONVERSA}/out-1.pdf`,
      }).success,
    ).toBe(true);
  });

  it("o caminho do anexo obedece à régua do envio: só arquivo desta conversa", () => {
    expect(isMediaPathOwnedBy(`${ORG}/${CONVERSA}/out-1.pdf`, ORG, CONVERSA)).toBe(true);
    // Outra conversa, outra organização e escape de caminho: todos recusados no
    // agendamento, como o handler recusaria no horário.
    expect(isMediaPathOwnedBy(`${ORG}/outra-conversa/out-1.pdf`, ORG, CONVERSA)).toBe(false);
    expect(isMediaPathOwnedBy(`outra-org/${CONVERSA}/out-1.pdf`, ORG, CONVERSA)).toBe(false);
    expect(isMediaPathOwnedBy(`${ORG}/${CONVERSA}/../../outra/out-1.pdf`, ORG, CONVERSA)).toBe(false);
  });

  it("o tipo da mensagem sai do mime gravado, com documento como recurso", () => {
    expect(kindFromMime("application/pdf")).toBe("document");
    expect(kindFromMime("image/png")).toBe("image");
    expect(kindFromMime("video/mp4")).toBe("video");
    expect(kindFromMime("application/x-inexistente")).toBeNull();
  });
});
