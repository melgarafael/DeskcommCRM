import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CanalDoYoutubeAusente,
  ComentariosForaDoEscopo,
  carregarCanalDoYoutube,
  lerComentariosDoVideo,
  type CanalDoYoutube,
} from "./comentarios";

/**
 * A leitura de comentários é o que faltava para o canal `youtube` do catálogo
 * social (issue #5756). O teste NÃO toca a rede: a resposta da API do YouTube é
 * um dublê que devolve o MESMO JSON documentado, incluindo a thread de outro
 * vídeo — sem ela, "filtrar por vídeo" não seria uma asserção, seria uma frase.
 */

const CANAL: CanalDoYoutube = {
  organizationId: "org-a",
  sessaoId: "sess-1",
  canalId: "UCcanal",
};

const threadDoVideo = {
  id: "UgxThread1",
  snippet: {
    videoId: "dQw4w9WgXcQ",
    channelId: "UCcanal",
    topLevelComment: {
      id: "UgxTopLevel1",
      snippet: {
        authorDisplayName: "Ana",
        authorProfileImageUrl: "https://yt3.ggpht.com/ana.jpg",
        authorChannelId: { value: "UCautor1" },
        textDisplay: "Adorei o vídeo!",
        textOriginal: "Adorei o vídeo!",
        likeCount: 3,
        publishedAt: "2026-12-01T10:00:00Z",
        updatedAt: "2026-12-01T10:00:00Z",
      },
    },
    canReply: true,
    totalReplyCount: 0,
    isPublic: true,
  },
};

const threadDeOutroVideo = {
  ...threadDoVideo,
  id: "UgxThreadDeOutro",
  snippet: {
    ...threadDoVideo.snippet,
    videoId: "zzzzzzzzzzz",
    topLevelComment: {
      id: "UgxDeOutro",
      snippet: {
        ...threadDoVideo.snippet.topLevelComment.snippet,
        authorDisplayName: "Outra pessoa",
        authorChannelId: { value: "UCautor2" },
        textOriginal: "comentário de outro vídeo",
        textDisplay: "comentário de outro vídeo",
      },
    },
  },
};

const resposta = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json" },
  });

const listaCom = (...items: unknown[]) => ({
  kind: "youtube#commentThreadListResponse",
  nextPageToken: "CAUQAA",
  pageInfo: { totalResults: items.length, resultsPerPage: 100 },
  items,
});

describe("lerComentariosDoVideo", () => {
  it("pede os comentários do vídeo e devolve cada um no formato interno de mensagem", async () => {
    const buscar = vi.fn().mockResolvedValue(resposta(listaCom(threadDoVideo, threadDeOutroVideo)));

    const lidos = await lerComentariosDoVideo({
      organizationId: "org-a",
      canal: CANAL,
      videoId: "dQw4w9WgXcQ",
      chaveDaApi: "chave-de-teste",
      buscar,
    });

    expect(buscar).toHaveBeenCalledTimes(1);
    const [url, init] = buscar.mock.calls[0] as [string, RequestInit];
    const alvo = new URL(String(url));
    expect(`${alvo.origin}${alvo.pathname}`).toBe(
      "https://www.googleapis.com/youtube/v3/commentThreads",
    );
    expect(alvo.searchParams.get("part")).toBe("snippet");
    expect(alvo.searchParams.get("videoId")).toBe("dQw4w9WgXcQ");
    expect(alvo.searchParams.get("textFormat")).toBe("plainText");
    expect(alvo.searchParams.get("key")).toBe("chave-de-teste");
    expect(init.redirect).toBe("error");

    // A thread do OUTRO vídeo é descartada: o pedido é de UM vídeo.
    expect(lidos.comentarios).toHaveLength(1);
    expect(lidos.videoId).toBe("dQw4w9WgXcQ");
    expect(lidos.canalId).toBe("UCcanal");
    expect(lidos.proximoToken).toBe("CAUQAA");

    const primeiro = lidos.comentarios.at(0);
    expect(primeiro).toMatchObject({
      platform: "youtube",
      direction: "inbound",
      kind: "message",
      accountId: "UCcanal",
      participantId: "UCautor1",
      videoId: "dQw4w9WgXcQ",
      comentarioId: "UgxTopLevel1",
      conversationId: "youtube:dQw4w9WgXcQ:UgxThread1",
      text: "Adorei o vídeo!",
      sentAt: "2026-12-01T10:00:00Z",
      attachments: [],
      identity: {
        phone: null,
        bsuid: null,
        anchor: null,
        username: null,
        displayName: "Ana",
      },
      autor: { id: "UCautor1", nome: "Ana" },
      // A chave de idempotência é a mesma família das outras redes sociais.
      externalId: "social:UCcanal:UgxTopLevel1",
    });
  });

  it("recusa uma sessão de outra organização antes de qualquer chamada à API", async () => {
    const buscar = vi.fn();

    await expect(
      lerComentariosDoVideo({
        organizationId: "org-a",
        canal: { ...CANAL, organizationId: "org-b" },
        videoId: "dQw4w9WgXcQ",
        chaveDaApi: "chave-de-teste",
        buscar,
      }),
    ).rejects.toThrow(ComentariosForaDoEscopo);

    expect(buscar).not.toHaveBeenCalled();
  });

  it("recusa um videoId que não é id do YouTube em vez de montar a URL", async () => {
    const buscar = vi.fn();

    await expect(
      lerComentariosDoVideo({
        organizationId: "org-a",
        canal: CANAL,
        videoId: "curto",
        chaveDaApi: "chave-de-teste",
        buscar,
      }),
    ).rejects.toThrow(/id válido/i);

    expect(buscar).not.toHaveBeenCalled();
  });

  it("diz que os comentários estão desativados quando a API responde commentsDisabled", async () => {
    const buscar = vi.fn().mockResolvedValue(
      resposta(
        {
          error: {
            code: 403,
            message: "The video identified by the videoId parameter has disabled comments.",
            errors: [{ reason: "commentsDisabled", message: "commentsDisabled" }],
          },
        },
        403,
      ),
    );

    await expect(
      lerComentariosDoVideo({
        organizationId: "org-a",
        canal: CANAL,
        videoId: "dQw4w9WgXcQ",
        chaveDaApi: "chave-de-teste",
        buscar,
      }),
    ).rejects.toThrow(/desativad/i);
  });

  it("nomeia a cota esgotada em vez de dizer que o vídeo não existe", async () => {
    const buscar = vi.fn().mockResolvedValue(
      resposta(
        {
          error: {
            code: 403,
            message: "The request cannot be completed because you have exceeded your quota.",
            errors: [{ reason: "quotaExceeded", message: "quota" }],
          },
        },
        403,
      ),
    );

    await expect(
      lerComentariosDoVideo({
        organizationId: "org-a",
        canal: CANAL,
        videoId: "dQw4w9WgXcQ",
        chaveDaApi: "chave-de-teste",
        buscar,
      }),
    ).rejects.toThrow(/cota/i);
  });

  it("recusa uma resposta fora do formato documentado em vez de devolver lista vazia", async () => {
    const buscar = vi.fn().mockResolvedValue(resposta({ items: "não é lista" }));

    await expect(
      lerComentariosDoVideo({
        organizationId: "org-a",
        canal: CANAL,
        videoId: "dQw4w9WgXcQ",
        chaveDaApi: "chave-de-teste",
        buscar,
      }),
    ).rejects.toThrow(/formato esperado/i);
  });

  it("sem chave da API não inventa credencial", async () => {
    const buscar = vi.fn();
    const antes = process.env.YOUTUBE_API_KEY;
    delete process.env.YOUTUBE_API_KEY;

    try {
      await expect(
        lerComentariosDoVideo({
          organizationId: "org-a",
          canal: CANAL,
          videoId: "dQw4w9WgXcQ",
          buscar,
        }),
      ).rejects.toThrow(/YOUTUBE_API_KEY/);
      expect(buscar).not.toHaveBeenCalled();
    } finally {
      if (antes !== undefined) process.env.YOUTUBE_API_KEY = antes;
    }
  });
});

describe("carregarCanalDoYoutube", () => {
  const bancoCom = (linha: unknown) => {
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: linha, error: null }),
    };
    return { db: { from: () => query } as unknown as SupabaseClient, query };
  };

  it("busca a sessão pela organização, pelo id e pelo provider social", async () => {
    const { db, query } = bancoCom({
      id: "sess-1",
      metadata: { social_platform: "youtube", youtube_channel_id: "UCcanal" },
    });

    const canal = await carregarCanalDoYoutube(db, {
      organizationId: "org-a",
      sessaoId: "sess-1",
    });

    expect(canal).toEqual({
      organizationId: "org-a",
      sessaoId: "sess-1",
      canalId: "UCcanal",
    });
    expect(query.eq.mock.calls).toEqual([
      ["organization_id", "org-a"],
      ["id", "sess-1"],
      ["provider", "zernio_social"],
    ]);
    expect(query.is).toHaveBeenCalledWith("archived_at", null);
  });

  it("recusa sessão de outra rede social", async () => {
    const { db } = bancoCom({
      id: "sess-1",
      metadata: { social_platform: "instagram", youtube_channel_id: "UCcanal" },
    });

    await expect(
      carregarCanalDoYoutube(db, { organizationId: "org-a", sessaoId: "sess-1" }),
    ).rejects.toThrow(CanalDoYoutubeAusente);
  });

  it("recusa sessão de YouTube sem o id do canal gravado", async () => {
    const { db } = bancoCom({ id: "sess-1", metadata: { social_platform: "youtube" } });

    await expect(
      carregarCanalDoYoutube(db, { organizationId: "org-a", sessaoId: "sess-1" }),
    ).rejects.toThrow(CanalDoYoutubeAusente);
  });

  it("recusa sessão inexistente sem cair para outra organização", async () => {
    const { db } = bancoCom(null);

    await expect(
      carregarCanalDoYoutube(db, { organizationId: "org-a", sessaoId: "sess-1" }),
    ).rejects.toThrow(CanalDoYoutubeAusente);
  });
});
