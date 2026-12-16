import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CanalDoYoutubeAusente,
  ComentariosForaDoEscopo,
  carregarCanalDoYoutube,
  extrairIdDoVideoDoYoutube,
  lerComentariosDoVideo,
  type CanalDoYoutube,
} from "./comentarios";
import { ingerirComentariosDoVideo } from "../ingest";
import { podePublicarEmPublico } from "../publicacao-publica";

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
    // A chave vai no cabeçalho: na URL ela vazaria em log de proxy e de erro.
    expect(alvo.searchParams.has("key")).toBe(false);
    expect(String(url)).not.toContain("chave-de-teste");
    expect(new Headers(init.headers).get("x-goog-api-key")).toBe("chave-de-teste");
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

  it("ignora o comentário feito pelo próprio canal: a empresa não vira contato de si mesma", async () => {
    const threadDoProprioCanal = {
      ...threadDoVideo,
      id: "UgxThreadDoDono",
      snippet: {
        ...threadDoVideo.snippet,
        topLevelComment: {
          id: "UgxDoDono",
          snippet: {
            ...threadDoVideo.snippet.topLevelComment.snippet,
            authorDisplayName: "O próprio canal",
            authorChannelId: { value: CANAL.canalId },
          },
        },
      },
    };
    const buscar = vi
      .fn()
      .mockResolvedValue(resposta(listaCom(threadDoVideo, threadDoProprioCanal)));

    const lidos = await lerComentariosDoVideo({
      organizationId: "org-a",
      canal: CANAL,
      videoId: "dQw4w9WgXcQ",
      chaveDaApi: "chave-de-teste",
      buscar,
    });

    expect(lidos.comentarios.map((c) => c.autor.id)).toEqual(["UCautor1"]);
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

describe("extrairIdDoVideoDoYoutube", () => {
  it("aceita o id puro e os links que a pessoa copia do YouTube", () => {
    expect(extrairIdDoVideoDoYoutube("dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(extrairIdDoVideoDoYoutube("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
      "dQw4w9WgXcQ",
    );
    expect(extrairIdDoVideoDoYoutube("https://youtu.be/dQw4w9WgXcQ?t=42")).toBe("dQw4w9WgXcQ");
    expect(extrairIdDoVideoDoYoutube("https://youtube.com/shorts/dQw4w9WgXcQ")).toBe(
      "dQw4w9WgXcQ",
    );
    expect(extrairIdDoVideoDoYoutube("https://www.youtube.com/embed/dQw4w9WgXcQ")).toBe(
      "dQw4w9WgXcQ",
    );
  });

  it("recusa link de outro site e id com tamanho errado antes de gastar cota", () => {
    expect(extrairIdDoVideoDoYoutube("https://example.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(extrairIdDoVideoDoYoutube("curto")).toBeNull();
    expect(extrairIdDoVideoDoYoutube("https://www.youtube.com/watch?v=curto")).toBeNull();
  });
});

type Linha = Record<string, unknown>;

/**
 * Banco de mentira que APLICA as escritas do consumidor numa lista em memória.
 *
 * O caminho provado é o de produção: `ingerirComentariosDoVideo` lê a sessão do
 * canal, chama o provedor dublado, cria contato, conversa e mensagem, e o teste
 * lê as MESMAS linhas que ficaram gravadas — inclusive a unicidade de
 * `(organization_id, external_id)` que transforma a segunda leitura em
 * duplicada.
 */
function bancoDaInbox() {
  const estado = {
    channel_sessions: [
      {
        id: "sess-1",
        organization_id: "org-a",
        provider: "zernio_social",
        archived_at: null,
        metadata: { social_platform: "youtube", youtube_channel_id: "UCcanal" },
      },
    ] as Linha[],
    contacts: [] as Linha[],
    conversations: [] as Linha[],
    messages: [] as Linha[],
  };
  let sequencia = 0;
  let conversaSequencia = 0;
  let contatoSequencia = 0;
  type Filtro = { chave: string; valor: unknown };

  class Consulta {
    filtros: Filtro[] = [];
    inserir: Linha | null = null;
    constructor(private tabela: keyof typeof estado) {}
    select() {
      return this;
    }
    insert(linha: Linha) {
      this.inserir = linha;
      return this;
    }
    eq(chave: string, valor: unknown) {
      this.filtros.push({ chave, valor });
      return this;
    }
    is(chave: string, valor: unknown) {
      this.filtros.push({ chave, valor });
      return this;
    }
    private casa(linha: Linha) {
      return this.filtros.every((f) => (linha[f.chave] ?? null) === (f.valor ?? null));
    }
    private grava(): { data: Linha | null; error: { code?: string; message: string } | null } {
      const linha = this.inserir;
      if (!linha) return { data: null, error: null };
      if (
        this.tabela === "messages" &&
        estado.messages.some(
          (m) =>
            m.organization_id === linha.organization_id && m.external_id === linha.external_id,
        )
      ) {
        return { data: null, error: { code: "23505", message: "duplicate key" } };
      }
      sequencia += 1;
      if (this.tabela === "contacts") contatoSequencia += 1;
      const nova: Linha = {
        id:
          this.tabela === "contacts"
            ? `contato-${contatoSequencia}`
            : `${this.tabela}-${sequencia}`,
        ...linha,
      };
      estado[this.tabela].push(nova);
      return { data: nova, error: null };
    }
    async maybeSingle() {
      if (this.inserir) {
        const r = this.grava();
        return { data: r.error ? null : { id: r.data?.id }, error: r.error };
      }
      const achada = estado[this.tabela].find((linha) => this.casa(linha));
      return { data: achada ? { ...achada } : null, error: null };
    }
    async single() {
      if (this.inserir) {
        const r = this.grava();
        return { data: r.error ? null : { id: r.data?.id }, error: r.error };
      }
      const achada = estado[this.tabela].find((linha) => this.casa(linha));
      return {
        data: achada ? { ...achada } : null,
        error: achada ? null : { message: "not found" },
      };
    }
    then(resolve: (r: unknown) => void) {
      if (this.inserir) {
        const r = this.grava();
        resolve({ data: r.data, error: r.error });
        return;
      }
      resolve({
        data: estado[this.tabela].filter((linha) => this.casa(linha)).map((linha) => ({ ...linha })),
        error: null,
      });
    }
  }

  const rpc = async (nome: string, args: Linha) => {
    if (nome === "fn_upsert_wa_conversation") {
      const existente = estado.conversations.find(
        (c) =>
          c.organization_id === args.p_org &&
          c.contact_id === args.p_contact &&
          c.channel_session_id === args.p_session &&
          c.is_group === false,
      );
      if (existente) return { data: existente.id, error: null };
      conversaSequencia += 1;
      const nova: Linha = {
        id: `conversa-${conversaSequencia}`,
        organization_id: args.p_org,
        contact_id: args.p_contact,
        channel_session_id: args.p_session,
        channel: "whatsapp",
        status: "open",
        is_group: false,
        provider_conversation_id: null,
        bot_silenced_until: null,
        metadata: {},
        last_inbound_at: null,
        last_message_at: null,
        last_message_preview: null,
        unread_count_for_assignee: 0,
      };
      estado.conversations.push(nova);
      return { data: nova.id, error: null };
    }
    if (nome === "fn_conversation_patch") {
      const conv = estado.conversations.find(
        (c) => c.organization_id === args.p_organization_id && c.id === args.p_conversation_id,
      );
      if (!conv) return { data: null, error: { message: "conversa ausente" } };
      Object.assign(conv, (args.p_columns as Linha) ?? {});
      const atual = (conv.metadata as Linha) ?? {};
      conv.metadata = {
        ...atual,
        ...((args.p_metadata_set as Linha) ?? {}),
      };
      for (const chave of (args.p_metadata_remove as string[]) ?? []) delete (conv.metadata as Linha)[chave];
      return { data: conv, error: null };
    }
    if (nome === "fn_mark_conversation_message") {
      const conv = estado.conversations.find((c) => c.id === args.p_conv);
      if (!conv) return { data: null, error: { message: "conversa ausente" } };
      conv.last_message_at = args.p_at;
      conv.last_message_preview = args.p_preview;
      if (args.p_direction === "inbound") {
        conv.last_inbound_at = args.p_at;
        conv.unread_count_for_assignee = Number(conv.unread_count_for_assignee ?? 0) + 1;
      }
      return { data: null, error: null };
    }
    return { data: null, error: null };
  };

  const db = {
    from: (tabela: keyof typeof estado) => new Consulta(tabela),
    rpc,
  } as unknown as SupabaseClient;

  return { db, estado };
}

describe("ingerirComentariosDoVideo", () => {
  const agora = "2026-12-16T09:00:00Z";
  const buscar = () =>
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [threadDoVideo], nextPageToken: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

  it("comentário lido vira conversa na Inbox, com IA desligada e marca de publicação pública", async () => {
    const { db, estado } = bancoDaInbox();

    const lido = await ingerirComentariosDoVideo(db, {
      organizationId: "org-a",
      sessaoId: "sess-1",
      videoId: "dQw4w9WgXcQ",
      chaveDaApi: "chave-de-teste",
      buscar: buscar(),
      agora,
    });

    expect(lido).toMatchObject({
      status: "lido",
      videoId: "dQw4w9WgXcQ",
      total: 1,
      novas: 1,
      duplicadas: 0,
    });
    expect(lido.comentarios[0]).toMatchObject({
      comentarioId: "UgxTopLevel1",
      conversaId: "conversa-1",
      novo: true,
    });

    // O autor do comentário vira contato pela identidade da rede social.
    expect(estado.contacts).toHaveLength(1);
    expect(estado.contacts[0]).toMatchObject({
      organization_id: "org-a",
      social_identity: "youtube:UCcanal:UCautor1",
      name: "Ana",
    });

    // A conversa é do canal youtube, da sessão certa, e a IA nasce DESLIGADA.
    expect(estado.conversations).toHaveLength(1);
    const conversa = estado.conversations[0]!;
    expect(conversa).toMatchObject({
      organization_id: "org-a",
      contact_id: "contato-1",
      channel_session_id: "sess-1",
      channel: "youtube",
      provider_conversation_id: "youtube:dQw4w9WgXcQ:UgxThread1",
      bot_silenced_until: "infinity",
      last_message_preview: "Adorei o vídeo!",
      last_message_at: "2026-12-01T10:00:00Z",
      unread_count_for_assignee: 1,
    });
    expect(conversa.metadata).toMatchObject({
      origem_da_conversa: "comentario_do_youtube",
      publicacao_publica_minima: "manager",
      comentarios_do_youtube: {
        video_id: "dQw4w9WgXcQ",
        comentario_id: "UgxTopLevel1",
        thread_id: "youtube:dQw4w9WgXcQ:UgxThread1",
        autor_id: "UCautor1",
        publicado_em: "2026-12-01T10:00:00Z",
      },
    });

    // A mensagem guarda o texto e o id externo da mesma família das redes.
    expect(estado.messages).toHaveLength(1);
    expect(estado.messages[0]).toMatchObject({
      organization_id: "org-a",
      conversation_id: "conversa-1",
      contact_id: "contato-1",
      channel_session_id: "sess-1",
      external_id: "social:UCcanal:UgxTopLevel1",
      direction: "inbound",
      sent_via: "external_device",
      status: "delivered",
      type: "text",
      body: "Adorei o vídeo!",
      sent_at: "2026-12-01T10:00:00Z",
    });
    expect(estado.messages[0]!.metadata).toMatchObject({
      comentario_do_youtube: {
        video_id: "dQw4w9WgXcQ",
        comentario_id: "UgxTopLevel1",
        autor_id: "UCautor1",
        autor_nome: "Ana",
      },
    });
  });

  it("reler o mesmo vídeo não duplica conversa nem mensagem", async () => {
    const { db, estado } = bancoDaInbox();
    const pedido = {
      organizationId: "org-a",
      sessaoId: "sess-1",
      videoId: "dQw4w9WgXcQ",
      chaveDaApi: "chave-de-teste",
      agora,
    };

    await ingerirComentariosDoVideo(db, { ...pedido, buscar: buscar() });
    const segunda = await ingerirComentariosDoVideo(db, { ...pedido, buscar: buscar() });

    expect(segunda).toMatchObject({
      total: 1,
      novas: 0,
      duplicadas: 1,
    });
    expect(segunda.comentarios[0]).toMatchObject({
      comentarioId: "UgxTopLevel1",
      conversaId: "conversa-1",
      mensagemId: null,
      novo: false,
    });
    expect(estado.contacts).toHaveLength(1);
    expect(estado.conversations).toHaveLength(1);
    expect(estado.messages).toHaveLength(1);
    expect(estado.conversations[0]!.bot_silenced_until).toBe("infinity");
    expect(estado.conversations[0]!.unread_count_for_assignee).toBe(1);
  });
});

describe("publicação pública de comentário", () => {
  it("fica com gerente para cima; atendente, observador e operador de IA não publicam", () => {
    expect(podePublicarEmPublico("manager")).toBe(true);
    expect(podePublicarEmPublico("admin")).toBe(true);
    expect(podePublicarEmPublico("agent")).toBe(false);
    expect(podePublicarEmPublico("viewer")).toBe(false);
    expect(podePublicarEmPublico("ai_operator")).toBe(false);
    expect(podePublicarEmPublico(null)).toBe(false);
    expect(podePublicarEmPublico(undefined)).toBe(false);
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
