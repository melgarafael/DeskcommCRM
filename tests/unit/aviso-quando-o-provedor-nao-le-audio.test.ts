/**
 * A ASSINATURA DO CHATGPT NÃO TRANSCREVE ÁUDIO — E A TELA PRECISA DIZER ISSO (#6324).
 *
 * Medição do mantenedor na árvore do PR: o transcritor que o degrau 4 monta
 * para `openai-assinatura` fala a Responses API, cujo conversor só aceita
 * imagem e PDF como arquivo; a nota de voz é recusada antes de sair da máquina
 * (`AI_UnsupportedFunctionalityError: 'file part media type audio/ogg'`).
 *
 * Por isso a assinatura NÃO entra no registro de capacidades e NÃO é anunciada
 * como quem transcreve: sem chave OpenAI/ElevenLabs nem o serviço de
 * transcrição da instalação, a escada fecha em `nada` — e o ponto
 * `transcricao_de_audio` diz que as notas de voz não serão transcritas.
 * O teste prende os dois lados: o motor não anuncia a assinatura como
 * transcritora, e o resolvedor mostra o aviso quando a escada fecha em `nada`.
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

describe("a assinatura não é anunciada como transcritora de áudio (#6324)", () => {
  it("transcreveAudio mantém openai-assinatura fora do registro de áudio", () => {
    expect(transcreveAudio("openai-assinatura", "gpt-5.6-sol")).toBe(false);
  });

  it("sem chave de transcrição, a conversa pela assinatura fecha a escada em nada", async () => {
    const escada = await decidirTranscricao({
      conversa: CONVERSA_DA_ASSINATURA,
      chaveOpenai: async () => null,
    });

    expect(escada.origem).toBe("nada");
    expect(escada.transcriber).toBeNull();
    expect(escada.anuncio).toEqual({ provider: "openai-assinatura", modelId: null });
  });

  it("o ponto de transcrição mostra o aviso quando a escada fecha em nada", async () => {
    const escada = await decidirTranscricao({
      conversa: CONVERSA_DA_ASSINATURA,
      chaveOpenai: async () => null,
    });
    const d = tela(escada);

    expect(d.modelId).toBeNull();
    expect(d.avisos.join(" ")).toContain("não tem leitura de áudio");
  });

  it("controle: quando a escada transcreve, o ponto não recebe aviso", async () => {
    const escada = await decidirTranscricao({
      conversa: {
        provider: "google",
        apiKey: "chave-google-de-controle",
        modelId: "gemini-2.5-flash",
        baseUrl: null,
      },
      chaveOpenai: async () => null,
    });
    expect(escada.origem).toBe("modelo_da_organizacao");

    const d = tela(escada, "google");
    expect(d.modelId).toBe("gemini-2.5-flash");
    expect(d.avisos).toEqual([]);
  });
});
