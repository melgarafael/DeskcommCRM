/**
 * `getVoiceAgentById` (#6029): o agente de voz da ligação só vale quando é
 * da MESMA organização, do canal `voice` e está ativo. A consulta precisa
 * filtrar as três coisas — a régua é a mesma de `getActiveVoiceAgent`, com o
 * `id` escolhido pela linha de `voice_calls`.
 *
 * #6776: a mesma régua inclui `paused_at` nulo e `archived_at` nulo — agente
 * pausado pela API (ou arquivado) não atende pela ligação e devolve `null`,
 * para o worker cair no ativo da organização.
 *
 * SABOTAGEM: tirar `.eq("organization_id", ...)` ou `.eq("is_active", true)`
 * (ou `.eq("channel", "voice")`) deixa o caso correspondente vermelho; tirar
 * `.is("paused_at", null)` deixa o caso do pausado vermelho.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Filtro = [string, unknown];

type LinhaAgente = {
  id: string;
  organization_id: string;
  channel: string;
  is_active: boolean;
  paused_at: string | null;
  archived_at: string | null;
  system_prompt: string;
  config: unknown;
};

const fakes = vi.hoisted(() => ({
  filtros: [] as Filtro[],
  nulos: [] as Filtro[],
  linhas: [] as LinhaAgente[],
  erro: null as { message: string } | null,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      if (tabela === "ai_agents") {
        const filtros: Filtro[] = [];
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
          maybeSingle: async () => {
            if (fakes.erro) return { data: null, error: fakes.erro };
            const achou = fakes.linhas.find((linha) =>
              filtros.every(([coluna, valor]) => {
                const atual = linha[coluna as keyof LinhaAgente];
                return valor === null ? atual == null : atual === valor;
              }),
            );
            return { data: achou ?? null, error: null };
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

import { getVoiceAgentById } from "@/lib/ai/agents";

function linha(id: string, extras: Partial<LinhaAgente> = {}): LinhaAgente {
  return {
    id,
    organization_id: "org-1",
    channel: "voice",
    is_active: true,
    paused_at: null,
    archived_at: null,
    system_prompt: `Você é ${id}.`,
    config: null,
    ...extras,
  };
}

beforeEach(() => {
  fakes.filtros = [];
  fakes.nulos = [];
  fakes.erro = null;
  fakes.linhas = [
    linha("agente-2", {
      system_prompt: "Você é o Bruno.",
      config: {
        voice: "cedar",
        voice_speed: 1.1,
        voice_model: "gpt-realtime",
        agenda_na_ligacao: true,
        rag_top_k: 7,
      },
    }),
  ];
});

describe("getVoiceAgentById: o agente da ligação respeita org, canal e ativo (#6029)", () => {
  it("consulta por id + organization_id + channel voice + is_active e monta o config", async () => {
    const agente = await getVoiceAgentById("org-1", "agente-2");

    expect(fakes.filtros).toEqual([
      ["id", "agente-2"],
      ["organization_id", "org-1"],
      ["channel", "voice"],
      ["is_active", true],
    ]);
    expect(fakes.nulos).toEqual([
      ["paused_at", null],
      ["archived_at", null],
    ]);
    expect(agente).toMatchObject({
      id: "agente-2",
      systemPrompt: "Você é o Bruno.",
      voice: "cedar",
      voiceSpeed: 1.1,
      voiceModel: "gpt-realtime",
      agendaNaLigacao: true,
      ragTopK: 7,
    });
    expect(typeof agente?.apiKey).toBe("string");
  });

  it("agente de outra org/inativo/de outro canal (consulta sem linha) devolve null", async () => {
    fakes.linhas = [
      linha("agente-de-outra-org", { organization_id: "org-2" }),
      linha("agente-desligado", { is_active: false }),
      linha("agente-de-texto", { channel: "whatsapp" }),
    ];

    await expect(getVoiceAgentById("org-1", "agente-de-outra-org")).resolves.toBeNull();
    await expect(getVoiceAgentById("org-1", "agente-desligado")).resolves.toBeNull();
    await expect(getVoiceAgentById("org-1", "agente-de-texto")).resolves.toBeNull();
    expect(fakes.filtros).toContainEqual(["organization_id", "org-1"]);
    expect(fakes.filtros).toContainEqual(["channel", "voice"]);
    expect(fakes.filtros).toContainEqual(["is_active", true]);
    expect(fakes.nulos).toContainEqual(["paused_at", null]);
    expect(fakes.nulos).toContainEqual(["archived_at", null]);
  });

  it("erro na consulta devolve null (não derruba a ligação)", async () => {
    fakes.erro = { message: "banco fora do ar" };

    await expect(getVoiceAgentById("org-1", "agente-2")).resolves.toBeNull();
  });

  it("config ausente cai nos defaults, como no agente ativo", async () => {
    fakes.linhas = [linha("agente-2", { system_prompt: "Você é o Bruno." })];

    const agente = await getVoiceAgentById("org-1", "agente-2");

    expect(agente).not.toBeNull();
    expect(agente!.systemPrompt).toBe("Você é o Bruno.");
    expect(typeof agente!.voice).toBe("string");
    expect(typeof agente!.voiceSpeed).toBe("number");
    expect(typeof agente!.agendaNaLigacao).toBe("boolean");
  });
});

describe("getVoiceAgentById: pausa e arquivo calam o agente de voz (#6776)", () => {
  it("agente pausado pela API devolve null (o worker cai no ativo)", async () => {
    fakes.linhas = [linha("pausado", { paused_at: "2026-12-21T13:00:00.000Z" }), linha("ligado")];

    await expect(getVoiceAgentById("org-1", "pausado")).resolves.toBeNull();
    expect(fakes.nulos).toEqual([
      ["paused_at", null],
      ["archived_at", null],
    ]);
  });

  it("agente arquivado devolve null", async () => {
    fakes.linhas = [
      linha("arquivado", { archived_at: "2026-12-21T13:00:00.000Z" }),
      linha("ligado"),
    ];

    await expect(getVoiceAgentById("org-1", "arquivado")).resolves.toBeNull();
  });

  it("controle positivo: com paused_at e archived_at nulos continua escolhido", async () => {
    fakes.linhas = [linha("agente-2", { paused_at: null, archived_at: null })];

    const agente = await getVoiceAgentById("org-1", "agente-2");

    expect(agente?.id).toBe("agente-2");
  });
});
