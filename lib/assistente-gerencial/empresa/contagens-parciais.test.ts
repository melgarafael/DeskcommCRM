import { randomUUID } from "node:crypto";
import { describe, it, vi, expect } from "vitest";
import { contagensParciais } from "./contagens-parciais";
const db = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
const c = { org: randomUUID(), usuario: randomUUID(), requestId: randomUUID() };
describe("Diagnóstico parcial sem segredos", () => {
  it.each(["importacoes", "origens", "extensoes"] as const)(
    "limita as contagens à empresa e preserva a falha de %s",
    async (area) => {
      const termos: string[] = [];
      db.from.mockImplementation(() => ({
        select: (k: string, opts: unknown) => {
          expect(["status", "is_active", "enabled"]).toContain(k);
          expect(opts).toEqual({ count: "exact", head: true });
          return {
            eq: (campo: string, id: string) => {
              expect(campo).toBe("organization_id");
              expect(id).toBe(c.org);
              const filtro = (campo: string) => {
                termos.push(campo);
                return { error: { code: "erro" }, count: 0 };
              };
              return { eq: filtro, gt: filtro, error: null, count: 3 };
            },
          };
        },
      }));
      const r = await contagensParciais(c, area);
      expect(r).toMatchObject({
        estado: "parcial",
        consulta_nativa: "indisponivel",
        registros_visiveis_na_empresa: 3,
      });
      expect(termos.length).toBe(area === "importacoes" ? 3 : 1);
      expect(Object.values(r!).filter((x) => x === null)).toHaveLength(termos.length);
    },
  );
});
