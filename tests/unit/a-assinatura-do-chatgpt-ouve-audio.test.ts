/**
 * A ASSINATURA DO CHATGPT OUVE O ÁUDIO DO CLIENTE (#6324).
 *
 * O defeito medido: o provedor `openai-assinatura` não tinha degrau na escada
 * de transcrição. No degrau 4, `transcreveAudio("openai-assinatura", …)`
 * devolvia `false` — o provedor caía no default desconhecido do registro de
 * capacidades — e, sem chave OpenAI/ElevenLabs nem TRANSCRIPTION_API_KEY, o
 * áudio terminava em `nada`. A tela de Provedores aceitava a escolha e não
 * avisava que aquele provedor não lia áudio.
 *
 * O teste prende os dois lados do conserto: o motor reconhece o provedor no
 * degrau da organização (e a tela anuncia o mesmo degrau), e o resolvedor avisa
 * no ponto de transcrição quando o provedor escolhido não tem leitura de
 * áudio.
 */
import { describe, expect, it, vi } from "vitest";

import type * as ModuloDeEnv from "@/lib/env";

vi.mock("@/lib/env", async (importOriginal) => {
  const real = await importOriginal<typeof ModuloDeEnv>();
  return {
    env: {
      ...real.env,
      TRANSCRIPTION_API_KEY: "",
      TRANSCRIPTION_MODEL: "",
      TRANSCRIPTION_BASE_URL: "",
      TRANSCRIPTION_LANGUAGES: "",
    },
  };
});

import { transcreveAudio } from "@/lib/agent-engine/edge/llm/capabilities";
import { decidirBinding } from "@/lib/ai/pontos/resolver";
import {
  decidirTranscricao,
  type DecisaoDeTranscricao,
} from "@/lib/messaging/media/escada-de-transcricao";

const CONVERSA_DA_ASSINATURA = {
  provider: "openai-assinatura",
  apiKey: "token-da-assinatura-de-controle",
  modelId: "gpt-5.6-sol",
  baseUrl: null,
} as const;

function tela(escada: DecisaoDeTranscricao, provider = "openai-assinatura") {
  return decidirBinding({
    pontoId: "transcricao_de_audio",
    binding: null,
    agentePublicado: null,
    modeloDeAmbiente: undefined,
    padraoDaOrganizacao: { provider, defaultModel: "gpt-5.6-sol" },
    transcricao: escada,
  });
}

describe("o provedor da assinatura é reconhecido na escada de transcrição", () => {
  it("o degrau 4 não devolve mais false para openai-assinatura", () => {
    // Medição na main: transcreveAudio("openai-assinatura", "gpt-5.6-sol") === false.
    expect(transcreveAudio("openai-assinatura", "gpt-5.6-sol")).toBe(true);
  });

  it("sem chave OpenAI, a conversa pela assinatura transcreve no degrau da organização", async () => {
    const escada = await decidirTranscricao({
      conversa: CONVERSA_DA_ASSINATURA,
      chaveOpenai: async () => null,
    });

    expect(escada.origem).toBe("modelo_da_organizacao");
    expect(escada.transcriber).not.toBeNull();
    expect(escada.anuncio).toEqual({
      provider: "openai-assinatura",
      modelId: "gpt-5.6-sol",
    });
  });

  it("a tela anuncia o mesmo degrau que o motor escolheu, sem aviso de falha", async () => {
    const escada = await decidirTranscricao({
      conversa: CONVERSA_DA_ASSINATURA,
      chaveOpenai: async () => null,
    });
    const d = tela(escada);

    expect(d.provider).toBe(escada.anuncio.provider);
    expect(d.modelId).toBe(escada.anuncio.modelId);
    expect(d.modelId).toBe("gpt-5.6-sol");
    expect(d.avisos).toEqual([]);
  });
});

describe("a tela avisa quando o provedor escolhido não tem leitura de áudio", () => {
  it("escada em nada com provedor sem áudio deixa aviso claro no ponto", async () => {
    const escada = await decidirTranscricao({
      conversa: {
        provider: "anthropic",
        apiKey: "chave-anthropic-de-controle",
        modelId: "claude-sonnet-5",
        baseUrl: null,
      },
      chaveOpenai: async () => null,
    });
    expect(escada.origem).toBe("nada");

    const d = tela(escada, "anthropic");
    expect(d.modelId).toBeNull();
    expect(d.avisos.join(" ")).toContain("não tem leitura de áudio");
  });
});
