import { describe, expect, it } from "vitest";

import { EVENTO_DE_COMENTARIO, parseZernioComment } from "./comentario";

/**
 * O leitor do comentário, sozinho — sem banco, sem rota (#4075).
 *
 * O caso que importa aqui é o DESCARTE: um payload que não é comentário (de
 * mensagem, de outra rede, sem id) tem que devolver `null` em vez de virar uma
 * linha torta. E o casamento tem que ser ESTRITO no nome do evento: aceitar
 * "qualquer coisa com `comment` dentro" gravaria o comentário de um evento que
 * o provedor ainda não documentou como comentário.
 */

/** A forma do SDK do provedor (`@zernio/node` 0.3.143, `WebhookPayloadComment`). */
const doComentario = (over: Record<string, unknown> = {}, comment: Record<string, unknown> = {}) => ({
  id: "evt-1",
  event: EVENTO_DE_COMENTARIO,
  account: { id: "conta-1", platform: "instagram", username: "loja" },
  comment: {
    id: "comentario-1",
    postId: "interno-1",
    platformPostId: "post-1",
    platform: "instagram",
    text: "QUERO o link",
    author: { id: "autor-1", username: "cliente", name: "Cliente" },
    createdAt: "2026-11-05T12:00:00.000Z",
    ...comment,
  },
  post: { id: "interno-1", platformPostId: "post-1", permalink: "https://www.instagram.com/p/ABC123/" },
  ...over,
});

describe("parseZernioComment", () => {
  it("o nome do evento é o do SDK do provedor", () => {
    expect(EVENTO_DE_COMENTARIO).toBe("comment.received");
  });

  it("lê o comentário do Instagram na forma do provedor", () => {
    expect(parseZernioComment(doComentario())).toEqual({
      externalId: "comentario-1",
      postId: "post-1",
      postUrl: "https://www.instagram.com/p/ABC123/",
      platform: "instagram",
      text: "QUERO o link",
      authorId: "autor-1",
      authorUsername: "cliente",
      authorName: "Cliente",
      accountId: "conta-1",
      createdAt: "2026-11-05T12:00:00.000Z",
      fromSelf: false,
    });
  });

  it("post feito fora do provedor (postId nulo) entra pelo id da rede", () => {
    const lido = parseZernioComment(
      doComentario({ post: { id: null, platformPostId: "post-1", permalink: null } }, { postId: null }),
    );

    expect(lido).toMatchObject({ postId: "post-1", postUrl: null });
  });

  it("aceita as grafias da Meta para post, texto e autor", () => {
    const lido = parseZernioComment(
      doComentario({ post: undefined }, {
        postId: undefined,
        platformPostId: undefined,
        post_id: "post-da-meta",
        text: undefined,
        content: "achado",
        author: undefined,
        from: { id: "autor-meta", username: "meta_user" },
      }),
    );

    expect(lido).toMatchObject({
      postId: "post-da-meta",
      text: "achado",
      authorId: "autor-meta",
      authorUsername: "meta_user",
    });
  });

  it("marca como do PRÓPRIO perfil quando o autor é a conta conectada", () => {
    const lido = parseZernioComment(
      doComentario(
        { account: { id: "conta-1", platform: "instagram", selfId: "perfil-1" } },
        { author: { id: "perfil-1", username: "outro" } },
      ),
    );

    expect(lido?.fromSelf).toBe(true);
  });

  it("respeita o `isOwnAccount` que o provedor mandar", () => {
    const lido = parseZernioComment(
      doComentario({}, { author: { id: "outro", username: "outro", isOwnAccount: true } }),
    );

    expect(lido?.fromSelf).toBe(true);
  });

  it("marca como do próprio perfil pelo usuário da conta", () => {
    const lido = parseZernioComment(doComentario({}, { author: { id: "x", username: "loja" } }));

    expect(lido?.fromSelf).toBe(true);
  });

  it("texto vazio continua sendo comentário — só não casa palavra nenhuma", () => {
    const lido = parseZernioComment(doComentario({}, { text: "   " }));

    expect(lido?.text).toBe("");
  });

  it("devolve null para evento que NÃO é comentário", () => {
    expect(parseZernioComment(doComentario({ event: "message.received" }))).toBeNull();
    expect(parseZernioComment(doComentario({ event: "comment" }))).toBeNull();
    expect(parseZernioComment(doComentario({ event: "comment.created" }))).toBeNull();
    expect(parseZernioComment(doComentario({ event: undefined }))).toBeNull();
  });

  it("devolve null para comentário de outra rede", () => {
    expect(
      parseZernioComment(
        doComentario({ account: { id: "conta-1", platform: "facebook" } }, { platform: "facebook" }),
      ),
    ).toBeNull();
  });

  it("devolve null sem o que identifica o comentário", () => {
    expect(parseZernioComment(doComentario({}, { id: undefined }))).toBeNull();
    expect(
      parseZernioComment(doComentario({ post: undefined }, { postId: undefined, platformPostId: undefined })),
    ).toBeNull();
    expect(parseZernioComment(doComentario({}, { author: undefined }))).toBeNull();
    expect(parseZernioComment(doComentario({ comment: undefined }))).toBeNull();
  });

  it("devolve null para payload que nem objeto é", () => {
    expect(parseZernioComment(null)).toBeNull();
    expect(parseZernioComment("comment.received")).toBeNull();
    expect(parseZernioComment([])).toBeNull();
  });
});
