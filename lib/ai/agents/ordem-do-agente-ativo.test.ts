/**
 * `getActiveVoiceAgent` (#6777): a queda para o agente ativo da organização
 * tem ordem explícita — `is_default` primeiro (desc), depois o mais antigo
 * (`created_at` asc) — em vez de devolver uma linha qualquer quando há mais
 * de um agente de voz ativo. Também loga o id escolhido.
 *
 * SABOTAGEM: tirar os `.order("is_default", ...)` e
 * `.order("created_at", ...)` de `getActiveVoiceAgent` deixa os dois casos de
 * escolha vermelhos (o dublê devolve as linhas na ordem de inserção).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type LinhaAgente = {
  id: string;
  organization_id: string;
  channel: string;
  is_active: boolean;
  is_default: boolean;
  priority: number | null;
  created_at: string;
  archived_at: string | null;
  paused_at: string | null;
  system_prompt: string;
  config: Record<string, unknown>;
};

type Ordem = [string, { ascending: boolean }];

const fakes = vi.hoisted(() => ({
  linhas: [] as Array<LinhaAgente>,
  filtros: [] as Array<[string, unknown]>,
  nulos: [] as Array<[string, unknown]>,
  ordens: [] as Ordem[],
}));

function compararValores(a: unknown, b: unknown): number {
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      if (tabela === "ai_agents") {
        const filtros: Array<[string, unknown]> = [];
        const ordens: Ordem[] = [];
        const consulta: Record<string, unknown> = {
          select: () => consulta,
          eq: (coluna: string, valor: unknown) => {
            filtros.push([coluna, valor]);
            fakes.filtros.push([coluna, valor]);
            return consulta;
          },
          is: (coluna: string, valor: unknown) => {
            filtros.push([coluna, valor]);
            fakes.nulos.push([coluna, valor]);
            return consulta;
          },
          order: (coluna: string, opcoes: { ascending: boolean }) => {
            ordens.push([coluna, opcoes]);
            fakes.ordens.push([coluna, opcoes]);
            return consulta;
          },
          limit: () => consulta,
          maybeSingle: async () => {
            const filtradas = fakes.linhas.filter((linha) =>
              filtros.every(([coluna, valor]) => {
                const atual = linha[coluna as keyof LinhaAgente];
                return valor === null ? atual == null : atual === valor;
              }),
            );
            const ordenadas = [...filtradas];
            // Sort estável para aplicar as ordens na sequência da consulta,
            // como o Postgres: do último critério para o primeiro.
            for (let i = ordens.length - 1; i >= 0; i--) {
              const [coluna, { ascending }] = ordens[i]!;
              ordenadas.sort((a, b) => {
                const cmp = compararValores(
                  a[coluna as keyof LinhaAgente],
                  b[coluna as keyof LinhaAgente],
                );
                return ascending ? cmp : -cmp;
              });
            }
            return { data: ordenadas[0] ?? null, error: null };
          },
        };
        return consulta;
      }

      // Credenciais OpenAI da org: sem linha, cai no env (não é o alvo aqui).
      const credenciais: Record<string, unknown> = {
        select: () => credenciais,
        eq: () => credenciais,
        not: () => credenciais,
        order: () => credenciais,
        limit: () => credenciais,
        maybeSingle: async () => ({ data: null, error: null }),
      };
      return credenciais;
    },
  }),
}));

import { getActiveVoiceAgent } from "@/lib/ai/agents";

function linha(id: string, extras: Partial<LinhaAgente> = {}): LinhaAgente {
  return {
    id,
    organization_id: "org-1",
    channel: "voice",
    is_active: true,
    is_default: false,
    priority: null,
    created_at: "2026-01-01T00:00:00.000Z",
    archived_at: null,
    paused_at: null,
    system_prompt: `Você é ${id}.`,
    config: { voice: "marin", voice_speed: 1, voice_model: "gpt-realtime" },
    ...extras,
  };
}

beforeEach(() => {
  fakes.linhas = [];
  fakes.filtros = [];
  fakes.nulos = [];
  fakes.ordens = [];
  vi.restoreAllMocks();
});

describe("getActiveVoiceAgent: ordem determinística da queda (#6777)", () => {
  it("com dois ativos, o is_default ganha mesmo sendo mais novo", async () => {
    fakes.linhas = [
      linha("antigo-sem-default", { created_at: "2026-01-01T00:00:00.000Z" }),
      linha("novo-default", {
        is_default: true,
        created_at: "2026-06-01T00:00:00.000Z",
      }),
    ];

    const agente = await getActiveVoiceAgent("org-1");

    expect(agente?.id).toBe("novo-default");
    expect(fakes.filtros).toEqual([
      ["organization_id", "org-1"],
      ["channel", "voice"],
      ["is_active", true],
    ]);
    expect(fakes.ordens).toEqual([
      ["is_default", { ascending: false }],
      ["created_at", { ascending: true }],
    ]);
    expect(fakes.nulos).toEqual([
      ["paused_at", null],
      ["archived_at", null],
    ]);
  });

  it("sem default, o created_at mais antigo ganha", async () => {
    fakes.linhas = [
      linha("mais-novo", { created_at: "2026-06-01T00:00:00.000Z" }),
      linha("mais-antigo", { created_at: "2026-01-01T00:00:00.000Z" }),
    ];

    const agente = await getActiveVoiceAgent("org-1");

    expect(agente?.id).toBe("mais-antigo");
  });

  it("loga uma linha info com o id do agente ativo escolhido", async () => {
    fakes.linhas = [linha("agente-escolhido", { is_default: true })];
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await getActiveVoiceAgent("org-1");

    expect(
      log.mock.calls.some(
        (chamada) =>
          typeof chamada[0] === "string" &&
          chamada[0].includes('"level":"info"') &&
          chamada[0].includes("agente-escolhido"),
      ),
    ).toBe(true);
  });
});

describe("getActiveVoiceAgent: pausa e arquivo calam o agente de voz (#6776)", () => {
  it("agente pausado não é escolhido, mesmo sendo o mais antigo", async () => {
    fakes.linhas = [
      linha("pausado", { paused_at: "2026-12-21T13:00:00.000Z" }),
      linha("ligado", { created_at: "2026-06-01T00:00:00.000Z" }),
    ];

    const agente = await getActiveVoiceAgent("org-1");

    expect(agente?.id).toBe("ligado");
    expect(fakes.nulos).toEqual([
      ["paused_at", null],
      ["archived_at", null],
    ]);
  });

  it("agente arquivado não é escolhido, mesmo sendo o mais antigo", async () => {
    fakes.linhas = [
      linha("arquivado", { archived_at: "2026-12-21T13:00:00.000Z" }),
      linha("ligado", { created_at: "2026-06-01T00:00:00.000Z" }),
    ];

    const agente = await getActiveVoiceAgent("org-1");

    expect(agente?.id).toBe("ligado");
  });

  it("só o pausado sobrando não atende: devolve null", async () => {
    fakes.linhas = [linha("pausado", { paused_at: "2026-12-21T13:00:00.000Z" })];

    await expect(getActiveVoiceAgent("org-1")).resolves.toBeNull();
  });

  it("controle positivo: com paused_at e archived_at nulos continua escolhido", async () => {
    fakes.linhas = [linha("atende", { paused_at: null, archived_at: null })];

    const agente = await getActiveVoiceAgent("org-1");

    expect(agente?.id).toBe("atende");
  });
});
