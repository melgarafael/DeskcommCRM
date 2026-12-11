import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * ÁUDIO POR URL NUM CANAL `opus-only` (#3266).
 *
 * `meta_cloud`, `zernio` e `datafy` declaram `voiceNote: "opus-only"`: aceitam
 * a flag de nota de voz e NÃO convertem. Um `.mp3` colado na URL de uma ação
 * de automação, de um passo de follow-up ou da API chegava ao destinatário
 * como ANEXO DE MÚSICA — o defeito que a issue descreve.
 *
 * O que se prova aqui, na função que o `sendMessageHandler` chama:
 *
 *   - converte ANTES do envelope quando o canal é `opus-only` e o arquivo não
 *     é ogg/opus, gravando pelo MESMO caminho do upload do Inbox;
 *   - NÃO baixa nem reescreve o que já é ogg/opus (o caminho curto devolve os
 *     bytes originais — o teste espião do download é o que prova isso);
 *   - `server-convert` (QR), `wav-only` e `none` seguem intocados;
 *   - URL que falha, arquivo acima do teto e gravação que falha LANÇAM com
 *     código legível, e nada é gravado — o envio morre antes do `adapter.send`;
 *   - conversão que falha devolve o ORIGINAL (regra de `voice-transcode.ts`).
 *
 * ffmpeg não roda no job de unidade (o CI de unidade não o instala): o
 * conversor entra por injeção, como em `transcodificarNotaDeVoz`.
 */
/**
 * O download de URL externa conecta por `fetchDeSiteComDnsFixado` (DNS preso
 * aos endereços validados). Dublado aqui; a guarda de destino é a REAL — as
 * URLs dos casos são IP literal, que ela confere sem tocar DNS.
 */
const buscar = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>());
vi.mock("@/lib/prospecting/site-fetch", () => ({ fetchDeSiteComDnsFixado: buscar }));

import {
  FalhaAoPrepararAudioPorUrl,
  baixarMidiaExterna,
  mimeDeAudioDaUrl,
  prepararAudioPorUrl,
} from "@/lib/messaging/media/nota-de-voz-por-url";
import { MAX_VOICE_BYTES, VOICE_MIME } from "@/lib/messaging/media/voice-constants";

const URL_MP3 = "https://cdn.exemplo.com/nota.mp3";
const MP3 = Buffer.from("bytes-de-um-mp3");

/** O conversor real devolveria ogg/opus com o mime canônico do WhatsApp. */
const converte = vi.fn(async (entrada: { buffer: Buffer; mime: string }) => ({
  buffer: Buffer.from("bytes-de-ogg-convertido"),
  mime: VOICE_MIME,
  convertido: entrada.mime !== "audio/ogg;codecs=opus",
}));

function dependencias(over: Partial<Parameters<typeof prepararAudioPorUrl>[1]> = {}) {
  const baixar = vi.fn(async (_url: string) => MP3);
  const gravar = vi.fn(async (_bytes: Buffer, _mime: string) => ({
    storagePath: "org/conv/out-abc.ogg",
    mime: VOICE_MIME,
  }));
  return { baixar, gravar, transcodificar: converte, ...over };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("quando o áudio por URL é convertido", () => {
  it("canal opus-only + mp3: baixa, converte e GRAVA pelo caminho do Inbox", async () => {
    const deps = dependencias();

    const resultado = await prepararAudioPorUrl(
      { url: URL_MP3, mime: "audio/mpeg", notaDeVoz: "opus-only" },
      deps,
    );

    expect(deps.baixar).toHaveBeenCalledWith(URL_MP3);
    expect(deps.transcodificar).toHaveBeenCalledWith({
      buffer: MP3,
      mime: "audio/mpeg",
      notaDeVoz: true,
    });
    expect(deps.gravar).toHaveBeenCalledWith(Buffer.from("bytes-de-ogg-convertido"), VOICE_MIME);
    expect(resultado).toEqual({
      convertido: true,
      storagePath: "org/conv/out-abc.ogg",
      mime: VOICE_MIME,
    });
  });

  it("sem `media_mime`, a extensão da URL decide — um .mp3 colado não escapa", async () => {
    const deps = dependencias();

    await prepararAudioPorUrl(
      { url: URL_MP3, mime: "application/octet-stream", notaDeVoz: "opus-only" },
      deps,
    );

    expect(deps.transcodificar).toHaveBeenCalledWith(
      expect.objectContaining({ mime: "audio/mpeg", notaDeVoz: true }),
    );
  });

  it("o mime DEVOLVIDO é o do arquivo GRAVADO — não o de entrada", async () => {
    const deps = dependencias({
      gravar: vi.fn(async () => ({ storagePath: "org/conv/out-x.ogg", mime: "audio/ogg" })),
    });

    const resultado = await prepararAudioPorUrl(
      { url: URL_MP3, mime: "audio/mpeg", notaDeVoz: "opus-only" },
      deps,
    );

    expect(resultado.convertido && resultado.mime).toBe("audio/ogg");
  });
});

describe("quando NÃO há o que converter", () => {
  it("ogg/opus já está no formato: NÃO baixa, NÃO converte, NÃO regrava", async () => {
    const deps = dependencias();

    const resultado = await prepararAudioPorUrl(
      { url: "https://cdn.exemplo.com/nota.ogg", mime: VOICE_MIME, notaDeVoz: "opus-only" },
      deps,
    );

    expect(deps.baixar).not.toHaveBeenCalled();
    expect(deps.transcodificar).not.toHaveBeenCalled();
    expect(deps.gravar).not.toHaveBeenCalled();
    // A URL e o mime ORIGINAIS seguem no envelope: bytes e duração intactos.
    expect(resultado).toEqual({
      convertido: false,
      url: "https://cdn.exemplo.com/nota.ogg",
      mime: VOICE_MIME,
    });
  });

  it("canal que converte no transporte (QR, server-convert) não passa por aqui", async () => {
    const deps = dependencias();

    const resultado = await prepararAudioPorUrl(
      { url: URL_MP3, mime: "audio/mpeg", notaDeVoz: "server-convert" },
      deps,
    );

    expect(deps.baixar).not.toHaveBeenCalled();
    expect(resultado).toEqual({ convertido: false, url: URL_MP3, mime: "audio/mpeg" });
  });

  it("wav-only e none também ficam de fora — o defeito é do opus-only", async () => {
    for (const notaDeVoz of ["wav-only", "none"] as const) {
      const deps = dependencias();
      const resultado = await prepararAudioPorUrl({ url: URL_MP3, mime: "audio/mpeg", notaDeVoz }, deps);
      expect(deps.baixar, notaDeVoz).not.toHaveBeenCalled();
      expect(resultado.convertido, notaDeVoz).toBe(false);
    }
  });

  it("imagem e documento não são assunto daqui", async () => {
    for (const mime of ["image/jpeg", "application/pdf", "video/mp4"]) {
      const deps = dependencias();
      const resultado = await prepararAudioPorUrl(
        { url: "https://cdn.exemplo.com/x.bin", mime, notaDeVoz: "opus-only" },
        deps,
      );
      expect(deps.baixar, mime).not.toHaveBeenCalled();
      expect(resultado.convertido, mime).toBe(false);
    }
  });

  it("mimeDeAudioDaUrl: áudio declarado vence a extensão; genérico cai na URL", () => {
    expect(mimeDeAudioDaUrl("https://x/a.ogg", "audio/mpeg")).toBe("audio/mpeg");
    expect(mimeDeAudioDaUrl("https://x/a.ogg", "AUDIO/MP4; codecs=mp4a")).toBe(
      "AUDIO/MP4; codecs=mp4a",
    );
    expect(mimeDeAudioDaUrl("https://x/a.m4a?token=1", "application/octet-stream")).toBe(
      "audio/mp4",
    );
    expect(mimeDeAudioDaUrl("https://x/sem-extensao", "")).toBe("application/octet-stream");
  });
});

describe("falha fecha o envio, com código legível", () => {
  it("download lançou: `audio_url_indisponivel` e nada gravado", async () => {
    const deps = dependencias({
      baixar: vi.fn(async () => {
        throw new Error("ENOTFOUND");
      }),
    });

    await expect(
      prepararAudioPorUrl({ url: URL_MP3, mime: "audio/mpeg", notaDeVoz: "opus-only" }, deps),
    ).rejects.toMatchObject({ codigo: "audio_url_indisponivel" });
    expect(deps.gravar).not.toHaveBeenCalled();
  });

  it("conversão não produziu ogg/opus: o ORIGINAL segue, sem gravar nada", async () => {
    const deps = dependencias({
      transcodificar: vi.fn(async (entrada: { buffer: Buffer; mime: string }) => ({
        ...entrada,
        convertido: false,
      })),
    });

    // Sem ffmpeg (a imagem do worker) a conversão falha: recusar calaria o
    // follow-up que antes saía como anexo. A regra é a de `voice-transcode.ts`.
    await expect(
      prepararAudioPorUrl({ url: URL_MP3, mime: "audio/mpeg", notaDeVoz: "opus-only" }, deps),
    ).resolves.toEqual({ convertido: false, url: URL_MP3, mime: "audio/mpeg" });
    expect(deps.gravar).not.toHaveBeenCalled();
  });

  it("gravação recusou: `audio_nao_guardado` com o motivo do gravador", async () => {
    const deps = dependencias({
      gravar: vi.fn(async () => {
        throw new Error("Arquivo acima de 50MB.");
      }),
    });

    await expect(
      prepararAudioPorUrl({ url: URL_MP3, mime: "audio/mpeg", notaDeVoz: "opus-only" }, deps),
    ).rejects.toMatchObject({ codigo: "audio_nao_guardado", message: expect.stringContaining("50MB") });
  });
});

describe("baixarMidiaExterna — o download antes do envelope", () => {
  const URL_EXTERNA = "https://93.184.216.34/nota.mp3";

  it("lê os bytes com prazo e teto", async () => {
    buscar.mockImplementation(async () => new Response(MP3, { status: 200 }));

    await expect(baixarMidiaExterna(URL_EXTERNA)).resolves.toEqual(MP3);
    expect(buscar.mock.calls[0]?.[0]).toBe(URL_EXTERNA);
    expect(buscar.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("404: `audio_url_indisponivel` com o status", async () => {
    buscar.mockImplementation(async () => new Response("", { status: 404 }));
    await expect(baixarMidiaExterna(URL_EXTERNA)).rejects.toMatchObject({
      codigo: "audio_url_indisponivel",
      message: expect.stringContaining("404"),
    });
  });

  it("resposta vazia: `audio_url_indisponivel`", async () => {
    buscar.mockImplementation(async () => new Response(Buffer.alloc(0), { status: 200 }));
    await expect(baixarMidiaExterna(URL_EXTERNA)).rejects.toMatchObject({
      codigo: "audio_url_indisponivel",
    });
  });

  it("Content-Length acima do teto recusa SEM materializar os bytes", async () => {
    buscar.mockImplementation(
      async () =>
        new Response(MP3, { status: 200, headers: { "content-length": String(MAX_VOICE_BYTES + 1) } }),
    );
    await expect(baixarMidiaExterna(URL_EXTERNA)).rejects.toMatchObject({ codigo: "audio_url_grande" });
  });

  it("sem Content-Length, a leitura PARA no teto — não lê o corpo inteiro", async () => {
    const PEDACO = 1024 * 1024;
    const TOTAL = 40;
    let lidos = 0;
    const corpo = new ReadableStream<Uint8Array>({
      pull(controle) {
        if (lidos >= TOTAL) return controle.close();
        lidos += 1;
        controle.enqueue(new Uint8Array(PEDACO));
      },
    });
    buscar.mockImplementation(async () => new Response(corpo, { status: 200 }));

    // Sem `rejects`: se o teto falhar, o vitest tentaria imprimir 40 MB no diff.
    const desfecho = await baixarMidiaExterna(URL_EXTERNA).then(
      () => "leu tudo",
      (erro: FalhaAoPrepararAudioPorUrl) => erro.codigo,
    );
    expect(desfecho).toBe("audio_url_grande");
    expect(lidos).toBeLessThanOrEqual(Math.ceil(MAX_VOICE_BYTES / PEDACO) + 2);
  });

  it("desvio para um destino que a guarda recusa: para ANTES de conectar nele", async () => {
    buscar.mockImplementation(
      async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/x.mp3" } }),
    );

    await expect(baixarMidiaExterna(URL_EXTERNA)).rejects.toMatchObject({
      codigo: "audio_url_indisponivel",
      message: expect.stringContaining("destino recusado"),
    });
    expect(buscar).toHaveBeenCalledTimes(1);
  });

  it("desvio para destino aceito é seguido, um salto por vez", async () => {
    const DESTINO = "https://93.184.216.35/final.mp3";
    buscar.mockImplementation(async (url) =>
      url === URL_EXTERNA
        ? new Response(null, { status: 301, headers: { location: DESTINO } })
        : new Response(MP3, { status: 200 }),
    );

    await expect(baixarMidiaExterna(URL_EXTERNA)).resolves.toEqual(MP3);
    expect(buscar.mock.calls.map((c) => c[0])).toEqual([URL_EXTERNA, DESTINO]);
  });

  it("rede caiu: `audio_url_indisponivel`, nunca um envio pela metade", async () => {
    buscar.mockImplementation(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(baixarMidiaExterna(URL_EXTERNA)).rejects.toMatchObject({
      codigo: "audio_url_indisponivel",
    });
  });
});
