import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O teto de tamanho da mídia recebida vale durante a leitura do corpo, com ou
 * sem `content-length`: ao passar dele, o download para e a conexão é encerrada.
 */
const baixado = vi.hoisted(() => ({ resposta: null as Response | null }));
vi.mock("@/lib/automation/outbound-fetch", () => ({
  fetchNoEnderecoConferido: async () => baixado.resposta,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/channels/zernio/credentials", () => ({
  resolveZernioCreds: async () => ({ accountId: "conta", apiKey: "sk_test", baseUrl: "https://zernio.com/api" }),
}));

import { zernioAdapter } from "@/lib/channels/adapters/zernio";
import { baixarMidiaDoSms } from "@/lib/channels/sms/twilio";
import { socialAdapter } from "@/lib/channels/social/adapter";
import { MAX_MEDIA_BYTES, MediaTooLargeError } from "@/lib/messaging/media/types";
import { fetchWahaMedia } from "@/lib/messaging/media/waha-source";

const MB = 1024 * 1024;
const TETO_EM_MB = MAX_MEDIA_BYTES / MB;
const PEDACO = new Uint8Array(MB);

/** Uma resposta sem `content-length`, que entrega 1 MB por vez. */
function emPedacos(totalEmMb: number) {
  const visto = { entregues: 0, encerrada: false };
  const corpo = new ReadableStream<Uint8Array>({
    pull(c) {
      if (visto.entregues === totalEmMb) return c.close();
      visto.entregues += 1;
      c.enqueue(PEDACO);
    },
    cancel() {
      visto.encerrada = true;
    },
  });
  return { visto, resposta: new Response(corpo, { headers: { "content-type": "video/mp4" } }) };
}

const LINK = { organizationId: "org-1", sessionRef: "conta", url: "https://1.1.1.1/video.mp4" };
const CANAIS = [
  ["WhatsApp por QR", () => fetchWahaMedia("http://localhost:3000/api/files/org_1/a.mp4", "org_1")],
  ["provedor parceiro", () => zernioAdapter.fetchInboundMedia!(LINK)],
  ["redes sociais", () => socialAdapter.fetchInboundMedia!(LINK)],
  [
    "SMS",
    () =>
      baixarMidiaDoSms(
        { accountSid: "AC" + "0".repeat(32), authToken: "t" },
        `sms-media:${"MM" + "a".repeat(32)}/${"ME" + "1".repeat(32)}`,
      ),
  ],
] as const;

describe("teto de tamanho da mídia recebida", () => {
  beforeEach(() => {
    vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
    vi.stubGlobal("fetch", async () => baixado.resposta);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(CANAIS)("%s: a leitura para no teto e a conexão é encerrada", async (_canal, baixar) => {
    const { visto, resposta } = emPedacos(TETO_EM_MB + 20);
    baixado.resposta = resposta;
    // Só o erro vai à asserção: imprimir o arquivo num vermelho derrubaria o processo.
    const erro = await baixar().then(
      () => null,
      (e: unknown) => e,
    );
    expect(erro).toBeInstanceOf(MediaTooLargeError);
    // Um pedaço passa do teto; o stream adianta no máximo mais um.
    expect(visto.entregues).toBeLessThanOrEqual(TETO_EM_MB + 2);
    expect(visto.encerrada).toBe(true);
  });

  it.each(CANAIS)("%s: arquivo do tamanho exato do teto chega inteiro", async (_canal, baixar) => {
    baixado.resposta = emPedacos(TETO_EM_MB).resposta;
    expect((await baixar()).buffer.byteLength).toBe(MAX_MEDIA_BYTES);
  });
});
