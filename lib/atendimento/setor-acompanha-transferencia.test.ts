import { describe, expect, it } from "vitest";

import { setorDoDestinoDaTransferencia } from "./setor-acompanha-transferencia";

const ORG = "11111111-1111-4111-8111-111111111111";

function cliente(linhas: Array<{ sector_id: string; nome: string }>) {
  const filtros: Record<string, unknown> = {};
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => {
      filtros[c] = v;
      return c === "user_id"
        ? Promise.resolve({
            data: linhas.map((l) => ({ sector_id: l.sector_id, attendant_sectors: { name: l.nome } })),
            error: null,
          })
        : q;
    },
  };
  return { c: { from: () => q } as never, filtros };
}

describe("setorDoDestinoDaTransferencia", () => {
  it("conversa sem setor: fica onde está", async () => {
    const { c } = cliente([{ sector_id: "b", nome: "B" }]);
    await expect(setorDoDestinoDaTransferencia(c, { organizationId: ORG, setorAtual: null, toUserId: "u" })).resolves.toBeNull();
  });

  it("destino já no setor da conversa: fica", async () => {
    const { c } = cliente([{ sector_id: "a", nome: "A" }, { sector_id: "b", nome: "B" }]);
    await expect(setorDoDestinoDaTransferencia(c, { organizationId: ORG, setorAtual: "a", toUserId: "u" })).resolves.toBeNull();
  });

  it("destino sem setor: fica", async () => {
    const { c } = cliente([]);
    await expect(setorDoDestinoDaTransferencia(c, { organizationId: ORG, setorAtual: "a", toUserId: "u" })).resolves.toBeNull();
  });

  it("destino em outros setores: o primeiro pelo nome, filtrando a organização", async () => {
    const { c, filtros } = cliente([{ sector_id: "z", nome: "Pedagogia" }, { sector_id: "y", nome: "Financeiro" }]);
    await expect(setorDoDestinoDaTransferencia(c, { organizationId: ORG, setorAtual: "a", toUserId: "u" })).resolves.toBe("y");
    expect(filtros.organization_id).toBe(ORG);
  });
});
