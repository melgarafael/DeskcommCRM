/** O tempo real do Inbox do admin relê só o topo; as páginas já carregadas ficam. */
import { describe, expect, it } from "vitest";

import { comTopoNovo, type AdminConversationRow, type ListResponse } from "@/hooks/useAdminInbox";

const linha = (id: string, previa = "") =>
  ({ id, last_message_preview: previa }) as AdminConversationRow;
const pagina = (ids: string[], cursor: string | null): ListResponse => ({
  data: ids.map((id) => linha(id)),
  meta: { cursor, has_more: cursor !== null },
});

describe("comTopoNovo", () => {
  const atual = {
    pages: [pagina(["a", "b"], "c1"), pagina(["c", "d"], null)],
    pageParams: [undefined, "c1"],
  };

  it("a conversa que subiu sai da página onde estava, e ninguém some nem se repete", () => {
    const r = comTopoNovo(atual, { data: [linha("d", "nova"), linha("a")], meta: { cursor: "x" } });
    const ids = r.pages.flatMap((p) => p.data.map((l) => l.id));
    expect(ids).toEqual(["d", "a", "b", "c"]);
    expect(r.pages[0]!.data[0]!.last_message_preview).toBe("nova");
  });

  it("o cursor da página 1 não muda: a página 2 foi buscada com ele", () => {
    const r = comTopoNovo(atual, { data: [linha("z")], meta: { cursor: "outro" } });
    expect(r.pages[0]!.meta?.cursor).toBe("c1");
  });
});
