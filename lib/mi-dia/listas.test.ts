import { describe, expect, it } from "vitest";

import { porCair, quemRespondeu, tarefasDeHoje } from "./listas";

const agora = new Date("2026-12-17T15:00:00");

describe("Mi día — as três listas", () => {
  it("hoje: tarefas abertas até o fim de hoje, as atrasadas incluídas, por prazo", () => {
    const r = tarefasDeHoje(
      [
        { id: "a", title: "amanhã", due_date: "2026-12-18T09:00:00", status: "pending", contact_id: null },
        { id: "b", title: "hoje à noite", due_date: "2026-12-17T23:00:00", status: "pending", contact_id: null },
        { id: "c", title: "ontem", due_date: "2026-12-16T09:00:00", status: "in_progress", contact_id: null },
        { id: "d", title: "já feita", due_date: "2026-12-17T09:00:00", status: "done", contact_id: null },
        { id: "e", title: "sem prazo", due_date: null, status: "pending", contact_id: null },
      ],
      agora,
    );
    expect(r.map((t) => t.id)).toEqual(["c", "b"]);
  });

  it("responderam: só quem tem mensagem não lida, a mais recente primeiro", () => {
    const r = quemRespondeu([
      { id: "1", last_message_at: "2026-12-17T10:00:00Z", unread_count_for_assignee: 0 },
      { id: "2", last_message_at: "2026-12-17T11:00:00Z", unread_count_for_assignee: 2 },
      { id: "3", last_message_at: "2026-12-17T12:00:00Z", unread_count_for_assignee: 1 },
    ]);
    expect(r.map((c) => c.id)).toEqual(["3", "2"]);
  });

  it("por cair: 7 dias ou mais sem mensagem, e quem tem resposta pendente fica fora", () => {
    const r = porCair(
      [
        { id: "1", last_message_at: "2026-12-10T12:00:00", unread_count_for_assignee: 0 },
        { id: "2", last_message_at: "2026-12-12T12:00:00", unread_count_for_assignee: 0 },
        { id: "3", last_message_at: "2026-12-01T12:00:00", unread_count_for_assignee: 1 },
        { id: "4", last_message_at: "2026-11-30T12:00:00", unread_count_for_assignee: 0 },
        { id: "5", last_message_at: null },
      ],
      agora,
    );
    expect(r.map((c) => c.id)).toEqual(["4", "1"]);
  });
});
