import { describe, expect, it } from "vitest";

import {
  FIO_MOSTRA_CONTATOS_RELACIONADOS,
  mesclarNotasDoLead,
  notasDeFora,
  type AtividadeDeNota,
  type EntradaDaMescla,
  type NotaDeConversaLida,
} from "@/lib/conversas/notas-do-lead";
import { idDaNotaDaLigacao } from "@/lib/webhooks/tres-c-nota-da-ligacao";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const ATUAL = "c0000000-0000-4000-8000-000000000001";
const IRMA = "c0000000-0000-4000-8000-000000000002";

function nota(id: string, conversa: string, quando: string, body = `corpo ${id}`): NotaDeConversaLida {
  return { id, conversation_id: conversa, body, created_by_user_id: "u1", created_by_name: "Ana", created_at: quando };
}

function atividade(id: string, quando: string, extra: Partial<AtividadeDeNota> = {}): AtividadeDeNota {
  return {
    id,
    lead_id: "lead-1",
    source_module: "webhook",
    type: "note",
    reason: `motivo ${id}`,
    payload: {},
    performed_at: quando,
    performed_by_user_id: null,
    ...extra,
  };
}

function entrada(e: Partial<EntradaDaMescla>): EntradaDaMescla {
  return {
    conversaAtualId: ATUAL,
    conversas: [
      { id: ATUAL, rotulo: "whatsapp · Loja 1" },
      { id: IRMA, rotulo: "whatsapp · Loja 2" },
    ],
    notas: [],
    negocios: [{ id: "lead-1", title: "Apto 302" }],
    atividades: [],
    idDaNotaDaChamada: (c) => idDaNotaDaLigacao(ORG, c),
    ...e,
  };
}

describe("mesclarNotasDoLead", () => {
  it("marca a origem: desta conversa, de outra conversa (com canal/número) e do negócio", () => {
    const out = mesclarNotasDoLead(
      entrada({
        notas: [nota("n1", ATUAL, "2026-12-01T10:00:00Z"), nota("n2", IRMA, "2026-12-02T10:00:00Z")],
        atividades: [atividade("a1", "2026-12-03T10:00:00Z")],
      }),
    );
    expect(out.map((n) => [n.id, n.origem, n.conversa_rotulo])).toEqual([
      ["n1", "esta_conversa", null],
      ["n2", "outra_conversa", "whatsapp · Loja 2"],
      ["atividade:a1", "negocio", null],
    ]);
    expect(out[2]!.body).toBe("motivo a1");
    expect(out[2]!.conversation_id).toBeNull();
  });

  it("ordena por instante, de qualquer origem", () => {
    const out = mesclarNotasDoLead(
      entrada({
        notas: [nota("n2", IRMA, "2026-12-05T10:00:00Z"), nota("n1", ATUAL, "2026-12-01T10:00:00Z")],
        atividades: [atividade("a1", "2026-12-03T10:00:00Z")],
      }),
    );
    expect(out.map((n) => n.id)).toEqual(["n1", "atividade:a1", "n2"]);
  });

  it("DEDUPLICA o resumo do 3C: com a nota da conversa visível, a atividade do card sai", () => {
    const chamada = "20261209143337abc";
    const out = mesclarNotasDoLead(
      entrada({
        notas: [nota(idDaNotaDaLigacao(ORG, chamada), IRMA, "2026-12-09T14:40:00Z", "📞 Resumo da ligação 3C ...")],
        atividades: [
          atividade("a3c", "2026-12-09T14:39:00Z", {
            source_module: "tres_c_transcricao",
            payload: { resumo_da_ligacao: "Interesse: visita.", chamada_id: chamada },
          }),
        ],
      }),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.origem).toBe("outra_conversa");
  });

  it("sem a nota da conversa visível (outro setor, lead sem conversa), o resumo do 3C vem da atividade, inteiro", () => {
    const out = mesclarNotasDoLead(
      entrada({
        atividades: [
          atividade("a3c", "2026-12-09T14:39:00Z", {
            source_module: "tres_c_transcricao",
            reason: "Resumo da ligação do 3C (Visita) [3C x]",
            payload: { resumo_da_ligacao: "Interesse: visita.\nPróximo passo: sábado.", chamada_id: "c-1" },
          }),
        ],
      }),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.body).toBe("Interesse: visita.\nPróximo passo: sábado.");
    expect(out[0]!.created_by_name).toBe("Resumo da ligação 3C");
  });

  it("a nota 3C de OUTRA chamada não derruba a atividade desta", () => {
    const out = mesclarNotasDoLead(
      entrada({
        notas: [nota(idDaNotaDaLigacao(ORG, "chamada-A"), ATUAL, "2026-12-09T14:40:00Z")],
        atividades: [
          atividade("a3c", "2026-12-10T14:39:00Z", {
            source_module: "tres_c_transcricao",
            payload: { resumo_da_ligacao: "outro resumo", chamada_id: "chamada-B" },
          }),
        ],
      }),
    );
    expect(out.map((n) => n.origem)).toEqual(["esta_conversa", "negocio"]);
  });

  it("o id da nota depende da ORGANIZAÇÃO: a mesma chamada noutra org não deduplica", () => {
    const out = mesclarNotasDoLead(
      entrada({
        notas: [nota(idDaNotaDaLigacao("00000000-0000-4000-8000-0000000000bb", "c-1"), ATUAL, "2026-12-09T14:40:00Z")],
        atividades: [
          atividade("a3c", "2026-12-10T14:39:00Z", {
            source_module: "tres_c_transcricao",
            payload: { resumo_da_ligacao: "r", chamada_id: "c-1" },
          }),
        ],
      }),
    );
    expect(out).toHaveLength(2);
  });

  it("ignora o que não é nota, linha repetida e nota de negócio sem texto (payload redigido pela LGPD e sem motivo)", () => {
    const out = mesclarNotasDoLead(
      entrada({
        notas: [nota("n1", ATUAL, "2026-12-01T10:00:00Z"), nota("n1", ATUAL, "2026-12-01T10:00:00Z")],
        atividades: [
          atividade("a1", "2026-12-02T10:00:00Z", { type: "stage_changed" }),
          atividade("a2", "2026-12-02T10:00:00Z"),
          atividade("a2", "2026-12-02T10:00:00Z"),
          atividade("a3", "2026-12-02T10:00:00Z", { reason: null, source_module: "tres_c_transcricao", payload: { redacted: true } }),
        ],
      }),
    );
    expect(out.map((n) => n.id)).toEqual(["n1", "atividade:a2"]);
  });

  it("com DOIS negócios, a nota do negócio diz de qual; com um só, não", () => {
    const doisNegocios = mesclarNotasDoLead(
      entrada({
        negocios: [
          { id: "lead-1", title: "Apto 302" },
          { id: "lead-2", title: "Casa praia" },
        ],
        atividades: [atividade("a1", "2026-12-02T10:00:00Z", { lead_id: "lead-2" })],
      }),
    );
    expect(doisNegocios[0]!.negocio_titulo).toBe("Casa praia");
    const umNegocio = mesclarNotasDoLead(entrada({ atividades: [atividade("a1", "2026-12-02T10:00:00Z")] }));
    expect(umNegocio[0]!.negocio_titulo).toBeNull();
  });

  it("notasDeFora tira as da conversa aberta (essas vêm do hook de sempre, editáveis)", () => {
    const out = mesclarNotasDoLead(
      entrada({
        notas: [nota("n1", ATUAL, "2026-12-01T10:00:00Z"), nota("n2", IRMA, "2026-12-02T10:00:00Z")],
        atividades: [atividade("a1", "2026-12-03T10:00:00Z")],
      }),
    );
    expect(notasDeFora(out).map((n) => n.id)).toEqual(["n2", "atividade:a1"]);
  });

  it("conversa de contato RELACIONADO do negócio: marcada, com o nome do contato; o fio não a mostra por padrão", () => {
    const SOCIA = "c0000000-0000-4000-8000-000000000003";
    const out = mesclarNotasDoLead(
      entrada({
        conversas: [
          { id: ATUAL, rotulo: "whatsapp · Loja 1" },
          { id: IRMA, rotulo: "whatsapp · Loja 2" },
          { id: SOCIA, rotulo: "whatsapp · Loja 1", contatoRelacionado: "Maria" },
        ],
        notas: [nota("n2", IRMA, "2026-12-02T10:00:00Z"), nota("n3", SOCIA, "2026-12-03T10:00:00Z")],
      }),
    );
    expect(out.map((n) => [n.id, n.contato_relacionado, n.contato_rotulo])).toEqual([
      ["n2", false, null],
      ["n3", true, "Maria"],
    ]);
    expect(FIO_MOSTRA_CONTATOS_RELACIONADOS).toBe(false);
    expect(notasDeFora(out).map((n) => n.id)).toEqual(["n2"]);
    // A constante liga sem mexer em mais nada.
    expect(notasDeFora(out, true).map((n) => n.id)).toEqual(["n2", "n3"]);
  });
});
