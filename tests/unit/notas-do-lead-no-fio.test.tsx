/**
 * AS NOTAS DO LEAD NO FIO (fork, 12/12) — regressão das telas de nota.
 *
 * 1. A nota DESTA conversa continua igual: mesmo cartão, sem rótulo de
 *    procedência, com o excluir quando quem vê pode excluir.
 * 2. A nota de OUTRA conversa do lead (ou do negócio) entra no fio pelo tempo,
 *    com o rótulo "De outra conversa · <canal/número>" / "Nota do negócio", e
 *    SÓ PARA LEITURA: o fio não passa `onDelete` (a rota de apagar é a da
 *    conversa da nota, e a RLS de escrita é do dono/gestor de LÁ).
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { mergeThreadItems } from "@/components/inbox/ChatThread";
import { NoteCard } from "@/components/inbox/NoteCard";
import { procedenciaDaNota, type NotaDoLead } from "@/lib/conversas/notas-do-lead";
import type { Note } from "@/lib/types/messaging";

const t = (s: string) => s;

function notaDaConversa(over: Partial<Note> = {}): Note {
  return {
    id: "n1",
    conversation_id: "c1",
    body: "nota desta conversa",
    created_by_user_id: "u1",
    created_by_name: "Ana",
    created_at: "2026-12-01T12:00:00.000Z",
    media_storage_path: null,
    media_mime: null,
    media_size_bytes: null,
    media_expired_at: null,
    media_retention_days: null,
    ...over,
  } as Note;
}

function notaDeFora(over: Partial<NotaDoLead> = {}): NotaDoLead {
  return {
    id: "n9",
    origem: "outra_conversa",
    conversation_id: "c2",
    body: "nota da conversa do número antigo",
    created_by_user_id: "u2",
    created_by_name: "Bia",
    created_at: "2026-12-01T12:30:00.000Z",
    media_storage_path: null,
    media_mime: null,
    media_size_bytes: null,
    media_expired_at: null,
    media_retention_days: null,
    conversa_rotulo: "whatsapp · Loja 2",
    negocio_titulo: null,
    contato_relacionado: false,
    contato_rotulo: null,
    ...over,
  };
}

describe("mergeThreadItems — notas do lead de fora", () => {
  it("entram pelo tempo, como quarto tipo de item, sem mexer nos outros", () => {
    const msgs = [
      { id: "m1", sent_at: "2026-12-01T12:10:00Z" },
      { id: "m2", sent_at: "2026-12-01T12:40:00Z" },
    ] as never;
    const out = mergeThreadItems(msgs, [notaDaConversa()], [], [notaDeFora()]);
    expect(out.map((i) => [i.kind, i.data.id])).toEqual([
      ["note", "n1"],
      ["message", "m1"],
      ["nota_de_fora", "n9"],
      ["message", "m2"],
    ]);
  });

  it("o quarto argumento é opcional: os chamadores antigos continuam iguais", () => {
    expect(mergeThreadItems([], [notaDaConversa()]).map((i) => i.kind)).toEqual(["note"]);
  });

  it("conversa nova sem mensagem, com notas do lead de fora, não abre vazia", () => {
    expect(mergeThreadItems([], [], [], [notaDeFora()])).toHaveLength(1);
  });
});

describe("NoteCard — procedência e só leitura", () => {
  it("nota desta conversa: igual a antes (sem rótulo de procedência, excluir quando permitido)", () => {
    const apagar = vi.fn();
    const { container } = render(<NoteCard note={notaDaConversa()} onDelete={apagar} />);
    expect(container.querySelector("[data-procedencia-da-nota]")).toBeNull();
    expect(screen.getByRole("button", { name: "Excluir nota" })).toBeTruthy();
    expect(screen.getByText("nota desta conversa")).toBeTruthy();
  });

  it("nota de outra conversa: rótulo com canal/número e nenhum botão de excluir", () => {
    const { container } = render(<NoteCard note={notaDeFora()} />);
    expect(container.querySelector("[data-procedencia-da-nota]")?.textContent).toBe(
      "De outra conversa · whatsapp · Loja 2",
    );
    expect(screen.queryByRole("button", { name: "Excluir nota" })).toBeNull();
  });

  it("nota do negócio (resumo do 3C): rótulo do negócio e nenhum anexo servido", () => {
    const { container } = render(
      <NoteCard
        note={notaDeFora({ id: "atividade:a1", origem: "negocio", conversation_id: null, conversa_rotulo: null, negocio_titulo: "Apto 302" })}
      />,
    );
    expect(container.querySelector("[data-procedencia-da-nota]")?.textContent).toBe("Nota do negócio · Apto 302");
    expect(container.querySelector("img, video, audio")).toBeNull();
  });

  it("procedenciaDaNota: nota comum e nota desta conversa não têm rótulo", () => {
    expect(procedenciaDaNota(notaDaConversa(), t)).toBeNull();
    expect(procedenciaDaNota(notaDeFora({ origem: "esta_conversa" }), t)).toBeNull();
    expect(procedenciaDaNota(notaDeFora({ conversa_rotulo: null }), t)).toBe("De outra conversa");
    expect(procedenciaDaNota(notaDeFora({ origem: "negocio", negocio_titulo: null }), t)).toBe("Nota do negócio");
    expect(procedenciaDaNota(notaDeFora({ contato_relacionado: true, contato_rotulo: "Maria (sócia)" }), t)).toBe(
      "De outra conversa · Maria (sócia) · whatsapp · Loja 2",
    );
  });
});
