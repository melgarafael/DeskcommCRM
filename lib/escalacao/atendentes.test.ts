import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { carregarRosterDeAtendimento, podeAssumirAgora } from "./atendentes";

type Linha = Record<string, unknown>;
function banco(
  tabelas: Record<string, Linha[]>,
  falhar?: { tabela: string; inicio: number },
  limite = 1000,
) {
  const filtrosDeOrg: string[] = [];
  return {
    filtrosDeOrg,
    client: {
      from(tabela: string) {
        const filtros: Array<(linha: Linha) => boolean> = [];
        const q = {
          select: () => q,
          eq: (coluna: string, valor: unknown) => {
            if (coluna === "organization_id") filtrosDeOrg.push(String(valor));
            filtros.push((linha) => linha[coluna] === valor);
            return q;
          },
          is: (coluna: string, valor: unknown) => {
            filtros.push((linha) => (linha[coluna] ?? null) === valor);
            return q;
          },
          in: (coluna: string, valores: unknown[]) => {
            filtros.push((linha) => valores.includes(linha[coluna]));
            return q;
          },
          order: () => q,
          range: async (inicio: number, fim: number) => ({
            data:
              falhar?.tabela === tabela && falhar.inicio === inicio
                ? null
                : (tabelas[tabela] ?? [])
                    .filter((linha) => filtros.every((f) => f(linha)))
                    .slice(inicio, Math.min(fim + 1, inicio + limite)),
            error:
              falhar?.tabela === tabela && falhar.inicio === inicio
                ? { message: "falha na segunda fatia" }
                : null,
          }),
        };
        return q;
      },
    } as unknown as SupabaseClient,
  };
}

const agora = new Date("2026-12-08T12:00:00Z");
const membro = { user_id: "a", role: "agent", organization_id: "org-a", revoked_at: null };
const disponibilidade = {
  user_id: "a",
  organization_id: "org-a",
  is_available: true,
  capacity: 2,
  schedule: { timezone: "America/Sao_Paulo", windows: [] },
  updated_at: null,
  last_heartbeat_at: null,
};
const conversa = { id: "c", organization_id: "org-a", assigned_to_user_id: "a", status: "open" };

describe("roster de atendimento completo e isolado", () => {
  it("filtra todas as fontes pela organização e usa a carga inteira na elegibilidade", async () => {
    const db = banco({
      user_organizations: [membro, { ...membro, user_id: "b", organization_id: "org-b" }],
      attendant_availability: [
        disponibilidade,
        { ...disponibilidade, capacity: 99, organization_id: "org-b" },
      ],
      conversations: [
        conversa,
        { ...conversa, id: "d" },
        { ...conversa, id: "e", organization_id: "org-b" },
      ],
    });
    const roster = await carregarRosterDeAtendimento(db.client, "org-a", agora);
    expect(roster).toHaveLength(1);
    expect(roster[0]).toMatchObject({ userId: "a", capacidade: 2, cargaAtual: 2 });
    expect(podeAssumirAgora(roster[0]!, agora)).toBe(false);
    expect(db.filtrosDeOrg).toHaveLength(6);
    expect(db.filtrosDeOrg.every((org) => org === "org-a")).toBe(true);
  });

  it("percorre todas as fatias quando o banco impõe limite menor", async () => {
    const db = banco(
      {
        user_organizations: [membro],
        attendant_availability: [disponibilidade],
        conversations: Array.from({ length: 5 }, (_, i) => ({ ...conversa, id: `c-${i}` })),
      },
      undefined,
      2,
    );
    const roster = await carregarRosterDeAtendimento(db.client, "org-a", agora);
    expect(roster[0]?.cargaAtual).toBe(5);
  });

  it.each(["user_organizations", "conversations"])(
    "não entrega roster parcial se %s falhar numa fatia posterior",
    async (tabela) => {
      const muitosMembros = Array.from({ length: 1001 }, (_, i) => ({
        ...membro,
        user_id: `u-${i}`,
      }));
      const muitasConversas = Array.from({ length: 1001 }, (_, i) => ({
        ...conversa,
        id: `c-${i}`,
      }));
      const db = banco(
        {
          user_organizations: tabela === "user_organizations" ? muitosMembros : [membro],
          attendant_availability: [disponibilidade],
          conversations: muitasConversas,
        },
        { tabela, inicio: 1000 },
      );
      await expect(carregarRosterDeAtendimento(db.client, "org-a", agora)).rejects.toThrow(
        "falha na segunda fatia",
      );
    },
  );
});
