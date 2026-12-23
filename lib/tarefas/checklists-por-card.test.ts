import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { agruparChecklistsPorCard, lerChecklistsPorCard } from "./checklists-por-card";

/**
 * #4717 item 3 — a aba Tarefas agrupada POR CARD.
 *
 * O que se prova aqui é o agrupamento, não a conta: quando o checklist tem 1 de
 * 2, quem diz isso é `montarChecklistDoNegocio` (a régua do painel do Inbox), e
 * o teste confere que a visão da aba repete a MESMA resposta — nunca uma soma
 * entre cards.
 */

const CARD_A = "11111111-1111-4111-8111-111111111111";
const CARD_B = "22222222-2222-4222-8222-222222222222";
const CARD_C = "33333333-3333-4333-8333-333333333333";

const TAREFA_A1 = "aaaaaaaa-0000-4000-8000-000000000001";
const TAREFA_A2 = "aaaaaaaa-0000-4000-8000-000000000002";
const TAREFA_B1 = "bbbbbbbb-0000-4000-8000-000000000001";

function aplicacao(leadId: string, tarefaIds: string[], quando: string) {
  return { lead_id: leadId, payload: { tarefa_ids: tarefaIds }, created_at: quando };
}

function tarefa(id: string, leadId: string, status = "pending") {
  return { id, lead_id: leadId, title: `Etapa ${id.slice(-1)}`, status, due_date: null };
}

describe("agruparChecklistsPorCard", () => {
  it("dá a cada card o SEU progresso — nunca a soma da organização", () => {
    const cards = agruparChecklistsPorCard({
      aplicacoes: [
        aplicacao(CARD_A, [TAREFA_A1, TAREFA_A2], "2026-12-01T10:00:00Z"),
        aplicacao(CARD_B, [TAREFA_B1], "2026-12-02T10:00:00Z"),
      ],
      tarefas: [
        tarefa(TAREFA_A1, CARD_A, "done"),
        tarefa(TAREFA_A2, CARD_A),
        tarefa(TAREFA_B1, CARD_B),
      ],
      marcas: [],
      titulos: new Map([
        [CARD_A, "Dom Travel — pré-viagem"],
        [CARD_B, "Visto americano"],
      ]),
    });

    expect(cards).toHaveLength(2);
    const a = cards.find((card) => card.lead_id === CARD_A);
    const b = cards.find((card) => card.lead_id === CARD_B);
    expect(a?.checklist.concluidos).toBe(1);
    expect(a?.checklist.total).toBe(2);
    expect(a?.negocio_titulo).toBe("Dom Travel — pré-viagem");
    expect(b?.checklist.concluidos).toBe(0);
    expect(b?.checklist.total).toBe(1);
  });

  it("ordena os cards pela aplicação MAIS RECENTE (a operação de agora primeiro)", () => {
    const cards = agruparChecklistsPorCard({
      aplicacoes: [
        aplicacao(CARD_A, [TAREFA_A1], "2026-12-01T10:00:00Z"),
        aplicacao(CARD_B, [TAREFA_B1], "2026-12-03T10:00:00Z"),
        aplicacao(CARD_A, [TAREFA_A1], "2026-12-02T10:00:00Z"),
      ],
      tarefas: [tarefa(TAREFA_A1, CARD_A), tarefa(TAREFA_B1, CARD_B)],
      marcas: [],
    });

    expect(cards.map((card) => card.lead_id)).toEqual([CARD_B, CARD_A]);
  });

  it("não mostra card cujo checklist ficou vazio (tarefas apagadas)", () => {
    const cards = agruparChecklistsPorCard({
      aplicacoes: [
        aplicacao(CARD_A, [TAREFA_A1], "2026-12-01T10:00:00Z"),
        aplicacao(CARD_C, ["cccccccc-0000-4000-8000-000000000009"], "2026-11-30T10:00:00Z"),
      ],
      tarefas: [tarefa(TAREFA_A1, CARD_A, "done")],
      marcas: [],
    });

    expect(cards.map((card) => card.lead_id)).toEqual([CARD_A]);
  });

  it("marcação de um card não conclui item de outro", () => {
    const cards = agruparChecklistsPorCard({
      aplicacoes: [
        aplicacao(CARD_A, [TAREFA_A1], "2026-12-01T10:00:00Z"),
        aplicacao(CARD_B, [TAREFA_B1], "2026-11-01T10:00:00Z"),
      ],
      // A tarefa de B está `done` e a marca está no lead de B; o item de A
      // continua pendente mesmo com o mesmo tipo de linha no mesmo lote.
      tarefas: [tarefa(TAREFA_A1, CARD_A), tarefa(TAREFA_B1, CARD_B, "done")],
      marcas: [
        {
          lead_id: CARD_B,
          source_id: TAREFA_B1,
          performed_by_user_id: "usuario-b",
          created_at: "2026-11-02T10:00:00Z",
        },
      ],
    });

    const a = cards.find((card) => card.lead_id === CARD_A);
    const b = cards.find((card) => card.lead_id === CARD_B);
    expect(a?.checklist.itens[0]?.concluido).toBe(false);
    expect(b?.checklist.itens[0]?.concluido).toBe(true);
  });

  it("conta o item AVULSO do card — a mesma régua do painel do Inbox", () => {
    const AVULSO = "aaaaaaaa-0000-4000-8000-0000000000ff";
    const cards = agruparChecklistsPorCard({
      aplicacoes: [aplicacao(CARD_A, [TAREFA_A1], "2026-12-01T10:00:00Z")],
      tarefas: [tarefa(TAREFA_A1, CARD_A, "done"), tarefa(AVULSO, CARD_A), tarefa(TAREFA_B1, CARD_B)],
      marcas: [],
      avulsos: [
        { lead_id: CARD_A, source_id: AVULSO },
        // Avulso de OUTRO card não entra no A.
        { lead_id: CARD_B, source_id: TAREFA_B1 },
      ],
    });

    expect(cards).toHaveLength(1);
    expect(cards[0]?.checklist.total).toBe(2);
    expect(cards[0]?.checklist.concluidos).toBe(1);
    expect(cards[0]?.checklist.itens.at(-1)?.tarefa_id).toBe(AVULSO);
  });
});

describe("checklist progress across PostgREST pages", () => {
  function read(mode: "ok" | "timeout" | "truncated") {
    const session = createClient("http://database.test", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input) => {
          const { pathname, searchParams } = new URL(String(input));
          const type = searchParams.get("type");
          const offset = Number(searchParams.get("offset"));
          if (type === "eq.task_plan_applied") {
            return Response.json([aplicacao(CARD_A, [TAREFA_A1], "2026-12-01T10:00:00Z")]);
          }
          if (pathname.endsWith("/crm_leads")) return Response.json([{ id: CARD_A, title: "Trip" }]);

          // One row per page even when the client asks for more.
          const page = (rows: unknown[]) => Response.json(rows.slice(offset, offset + 1), {
            headers: { "Content-Range": `${offset}-${offset}/${rows.length}` },
          });
          if (type === "eq.task_completed") {
            return page(["first", "last"].map((author, i) => ({
              lead_id: CARD_A, source_id: TAREFA_A1, performed_by_user_id: author,
              created_at: `2026-12-0${i + 1}T14:00:00Z`,
            })));
          }
          if (type === "eq.task_checklist_item_added") {
            return page([TAREFA_B1, TAREFA_A2].map((id) => ({ lead_id: CARD_A, source_id: id })));
          }
          if (mode === "timeout" && offset > 0) {
            return Response.json({ message: "timeout" }, { status: 500 });
          }
          const rows = [tarefa(TAREFA_A1, CARD_A, "done"), tarefa(TAREFA_A2, CARD_A)];
          return page(mode === "truncated" ? [...rows, ...rows, ...rows] : rows);
        },
      },
    });
    return lerChecklistsPorCard(session, "org");
  }

  it("includes the pending standalone item and the latest completion on later pages", async () => {
    const result = await read("ok");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const checklist = result.cards[0]!.checklist;
    expect(checklist).toMatchObject({ concluidos: 1, total: 2 });
    expect(checklist.itens[0]?.marcado_por).toBe("last");
    expect(checklist.itens[1]?.tarefa_id).toBe(TAREFA_A2);
  });

  it.each(["timeout", "truncated"] as const)("does not report partial progress on %s", async (mode) => {
    expect(await read(mode)).toMatchObject({ ok: false });
  });
});
