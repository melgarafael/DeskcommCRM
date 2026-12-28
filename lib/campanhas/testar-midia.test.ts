/**
 * Regressão: o envio de teste da campanha (`testarAcao`) precisa mandar a mídia
 * anexada (imagem, vídeo ou PDF) com o texto como legenda — igual à rodada real
 * (`rodada.ts`) — e recusar quando o arquivo não pode ser assinado no Storage.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sendMessageMock = vi.fn();
const beginServiceAtOriginMock = vi.fn();

vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: (...args: unknown[]) => sendMessageMock(...args),
}));

vi.mock("@/lib/atendimento/origem", () => ({
  beginServiceAtOrigin: (...args: unknown[]) => beginServiceAtOriginMock(...args),
}));

vi.mock("./consulta-de-audiencia", () => ({
  camposDoDestinatario: vi.fn().mockResolvedValue({}),
}));

import { testarAcao, type CampanhaCarregada } from "./acoes";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTACT = "22222222-2222-4222-8222-222222222222";
const SESSION = "33333333-3333-4333-8333-333333333333";
const CAMINHO_MIDIA = `${ORG}/campaigns/44444444-4444-4444-8444-444444444444.png`;
const AGORA = new Date("2026-12-22T18:00:00.000Z");

function campanhaBase(overrides: Partial<CampanhaCarregada> = {}): CampanhaCarregada {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    organization_id: ORG,
    name: "Natal 2026",
    status: "ready",
    channel_session_id: SESSION,
    message_body: "{{saudacao}}, {{primeiro_nome}}!\n\nBoas festas!",
    base_legal: "consent",
    lia_ref: null,
    audience_filter: { com_alguma_tag: ["natal-2026"] },
    audience_version: 1,
    content_version: 1,
    scheduled_at: null,
    intervalo_segundos: 420,
    intervalo_max_segundos: 600,
    janela_inicio_hora: 9,
    janela_fim_hora: 16,
    teto_diario: 29,
    teto_horario: 7,
    description: null,
    pipeline_id: null,
    stage_id: null,
    agent_id: null,
    message_mode: "text",
    provider_template_name: null,
    provider_template_language: null,
    provider_template_variables: {},
    velocidade: "gradual",
    provider_broadcast_id: null,
    split_messages: true,
    email_subject: null,
    midia_storage_path: null,
    midia_media_mime: null,
    midia_media_size_bytes: null,
    ...overrides,
  };
}

function adminFalso(signedUrl: { data: { signedUrl: string } | null; error: unknown }): SupabaseClient {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: CONTACT,
                name: "Ana Paula",
                display_name: null,
                phone_number: "+5511999999999",
                is_blocked: false,
                is_personal: false,
                is_anonymized: false,
                consent: null,
              },
            }),
          }),
        }),
      }),
    }),
    storage: {
      from: () => ({
        createSignedUrl: vi.fn().mockResolvedValue(signedUrl),
      }),
    },
  } as unknown as SupabaseClient;
}

describe("testarAcao — mídia da campanha por QR", () => {
  beforeEach(() => {
    sendMessageMock.mockReset();
    sendMessageMock.mockResolvedValue({ status: "sent" });
    beginServiceAtOriginMock.mockReset();
    beginServiceAtOriginMock.mockResolvedValue({ conversation_id: "conv-1" });
  });

  it("envia a imagem com o texto como legenda em um único envio", async () => {
    const admin = adminFalso({
      data: { signedUrl: "https://storage.local/signed/natal.png" },
      error: null,
    });
    const r = await testarAcao(
      admin,
      campanhaBase({
        midia_storage_path: CAMINHO_MIDIA,
        midia_media_mime: "image/png",
        midia_media_size_bytes: 2_153_190,
      }),
      CONTACT,
      AGORA,
      "America/Sao_Paulo",
    );

    expect(r).toEqual({ ok: true, status: "sent" });
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    const payload = sendMessageMock.mock.calls[0]![2] as Record<string, unknown>;
    expect(payload.type).toBe("image");
    expect(payload.media_url).toBe("https://storage.local/signed/natal.png");
    expect(payload.media_mime).toBe("image/png");
    expect(payload.body).toBe("Boa tarde, Ana!\n\nBoas festas!");
  });

  it("recusa o teste quando a mídia configurada não pode ser assinada no Storage", async () => {
    const admin = adminFalso({
      data: null,
      error: { message: "not found" },
    });
    const r = await testarAcao(
      admin,
      campanhaBase({
        midia_storage_path: CAMINHO_MIDIA,
        midia_media_mime: "image/png",
        midia_media_size_bytes: 2_153_190,
      }),
      CONTACT,
      AGORA,
      "America/Sao_Paulo",
    );

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.codigo).toBe("campanha_conteudo_invalido");
      expect(r.status).toBe(422);
    }
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("mantém o envio em texto (e dividido em balões) quando não há mídia", async () => {
    const admin = adminFalso({ data: null, error: null });
    const r = await testarAcao(
      admin,
      campanhaBase({ split_messages: true }),
      CONTACT,
      AGORA,
      "America/Sao_Paulo",
    );

    expect(r).toEqual({ ok: true, status: "sent" });
    expect(sendMessageMock).toHaveBeenCalledTimes(2);
    expect((sendMessageMock.mock.calls[0]![2] as Record<string, unknown>).type).toBe("text");
  });
});
