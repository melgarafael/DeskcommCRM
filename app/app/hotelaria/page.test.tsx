/**
 * /app/hotelaria — a hotelaria DESLIGADA responde 404 e não lê o painel
 * (observação 1 do veredito da T7 do plano da hotelaria).
 *
 * Sem esta guarda a tela abriria numa empresa sem hotelaria. Não vazaria dado de
 * outra empresa (o painel lê só a própria), mas uma tela do módulo apareceria
 * com o módulo desligado — o contrário de "desligado por padrão".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-0000000000a1";

const estado = vi.hoisted(() => ({
  ligada: false,
  papel: "agent" as string,
  painelLido: 0,
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (para: string) => {
    throw new Error(`NEXT_REDIRECT ${para}`);
  },
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "u1" }),
  resolveActiveOrg: async () => ({ orgId: ORG, role: estado.papel }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/hotelaria/modulo", () => ({
  hotelariaLigada: async (_admin: unknown, orgId: string) => orgId === ORG && estado.ligada,
}));
vi.mock("@/lib/hotelaria/painel", () => ({
  painelDoDia: async () => {
    estado.painelLido += 1;
    return { hoteis: [] };
  },
}));
vi.mock("./_components/PainelDoDiaNaTela", () => ({ PainelDoDiaNaTela: () => null }));

import PainelDaHotelariaPage from "./page";

beforeEach(() => {
  estado.ligada = false;
  estado.papel = "agent";
  estado.painelLido = 0;
});

describe("/app/hotelaria", () => {
  it("hotelaria desligada → 404, sem ler o painel", async () => {
    await expect(PainelDaHotelariaPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(estado.painelLido).toBe(0);
  });

  it("controle: ligada → a tela monta e lê o painel", async () => {
    estado.ligada = true;
    await expect(PainelDaHotelariaPage()).resolves.toBeTruthy();
    expect(estado.painelLido).toBe(1);
  });

  it("papel abaixo de quem atende → /403, antes de consultar o módulo", async () => {
    estado.ligada = true;
    estado.papel = "viewer";
    await expect(PainelDaHotelariaPage()).rejects.toThrow("NEXT_REDIRECT /403");
    expect(estado.painelLido).toBe(0);
  });
});
