import { describe, expect, it } from "vitest";

import { destinoAberto } from "./destino-aberto";

describe("destinoAberto", () => {
  it.each([
    ["/app/kanban", "/app/kanban"],
    ["/app/pipelines/funil-1", "/app/kanban"],
    ["/app/inbox/conversa-1", "/app/inbox"],
  ])("%s mantém %s aceso", (pathname, href) => {
    expect(destinoAberto(pathname, href)).toBe(true);
  });

  it.each([
    // O cadastro de funis é outra porta, em Configurações.
    ["/app/settings/tenant/pipelines", "/app/kanban"],
    ["/app/kanban-antigo", "/app/kanban"],
    ["/app/pipelines/funil-1", "/app/inbox"],
  ])("%s não acende %s", (pathname, href) => {
    expect(destinoAberto(pathname, href)).toBe(false);
  });
});
