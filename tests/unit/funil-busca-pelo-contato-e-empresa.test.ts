/**
 * A busca do funil acha o card também pelo NOME do contato e pelo da empresa (o card os mostra sob o título).
 * Sem acento e sem diferença de maiúscula, como o resto da busca.
 */
import { describe, expect, it } from "vitest";

import { applyFilters } from "@/lib/kanban/filters";
import type { Lead } from "@/lib/types/leads";

const card = (id: string, extra: Partial<Lead>): Lead =>
  ({ id, title: "CA2316 visita", description: null, status: "open", tags: [], ...extra }) as Lead;

const leads = [
  card("da-ana", { contact_label: "Ana Souza", contact_company_name: "ACME Ltda" }),
  card("do-joao", { contact_label: "João Pereira" }),
];
const buscar = (search: string) => applyFilters(leads, { search }).map((l) => l.id);

describe("applyFilters — busca pelo contato e pela empresa", () => {
  it("⭐ 'ana' acha o card pelo nome do contato, mesmo com outro título", () => {
    expect(buscar("ana")).toEqual(["da-ana"]);
  });

  it("'acme' acha o card pela empresa", () => {
    expect(buscar("acme")).toEqual(["da-ana"]);
  });

  it("não depende de acento nem de maiúscula", () => {
    expect(buscar("JOAO")).toEqual(["do-joao"]);
  });

  it("o título continua sendo buscado", () => {
    expect(buscar("ca2316")).toEqual(["da-ana", "do-joao"]);
  });
});
