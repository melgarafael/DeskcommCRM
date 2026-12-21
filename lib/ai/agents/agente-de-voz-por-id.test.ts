/**
 * `getVoiceAgentById` (#6029): o agente de voz da ligação só vale quando é
 * da MESMA organização, do canal `voice` e está ativo. A consulta precisa
 * filtrar as três coisas — a régua é a mesma de `getActiveVoiceAgent`, com o
 * `id` escolhido pela linha de `voice_calls`.
 *
 * SABOTAGEM: tirar `.eq("organization_id", ...)` ou `.eq("is_active", true)`
 * (ou `.eq("channel", "voice")`) deixa o primeiro caso vermelho.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Filtro = [string, unknown];

const fakes = vi.hoisted(() => ({
  filtros: [] as Filtro[],
  linhaAgente: null as { id: string; system_prompt: string; config: unknown } | null,
  erro: null as { message: string } | null,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      if (tabela === "ai_agents") {
        const consulta: Record<string, unknown> = {
          select: () => consulta,
          eq: (coluna: string, valor: unknown) => {
            fakes.filtros.push([coluna, valor]);
            return consulta;
          },
          maybeSingle: async () => ({ data: fakes.linhaAgente, error: fakes.erro }),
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

beforeEach(() => {
  fakes.filtros = [];
  fakes.erro = null;
  fakes.linhaAgente = {
    id: "agente-2",
    system_prompt: "Você é o Bruno.",
    config: {
      voice: "cedar",
      voice_speed: 1.1,
      voice_model: "gpt-realtime",
      agenda_na_ligacao: true,
      rag_top_k: 7,
    },
  };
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
    fakes.linhaAgente = null;

    await expect(getVoiceAgentById("org-1", "agente-de-outra-org")).resolves.toBeNull();
    expect(fakes.filtros).toContainEqual(["organization_id", "org-1"]);
    expect(fakes.filtros).toContainEqual(["channel", "voice"]);
    expect(fakes.filtros).toContainEqual(["is_active", true]);
  });

  it("erro na consulta devolve null (não derruba a ligação)", async () => {
    fakes.erro = { message: "banco fora do ar" };

    await expect(getVoiceAgentById("org-1", "agente-2")).resolves.toBeNull();
  });

  it("config ausente cai nos defaults, como no agente ativo", async () => {
    fakes.linhaAgente = { id: "agente-2", system_prompt: "Você é o Bruno.", config: null };

    const agente = await getVoiceAgentById("org-1", "agente-2");

    expect(agente).not.toBeNull();
    expect(agente!.systemPrompt).toBe("Você é o Bruno.");
    expect(typeof agente!.voice).toBe("string");
    expect(typeof agente!.voiceSpeed).toBe("number");
    expect(typeof agente!.agendaNaLigacao).toBe("boolean");
  });
});
