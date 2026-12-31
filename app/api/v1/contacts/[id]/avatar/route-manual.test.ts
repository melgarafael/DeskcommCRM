/**
 * @vitest-environment node
 *
 * Ambiente `node` e não o `jsdom` do projeto: a rota é de SERVIDOR, e o
 * `lerCorpoComTeto` devolve um `Response` para `.formData()`. No jsdom esse
 * `Response` é o do DOM, que não parseia multipart — o teste mediria o ambiente
 * errado e reprovaria a rota por um motivo que não existe em produção.
 *
 * POST/DELETE /api/v1/contacts/{id}/avatar — a foto que a EQUIPE coloca
 * (migration 9663).
 *
 * ─── O QUE ESTA SUÍTE PROVA, E POR QUÊ ──────────────────────────────────────
 *
 * 1. A recusa de escrita em sessão de suporte só-leitura vem ANTES de tudo —
 *    `requireSupportWrite` é a primeira linha do handler, não a última.
 * 2. Contato de outra organização é 404: a rota não revela existência alheia.
 * 3. Contato anonimizado é 409. A anonimização é irreversível; aceitar imagem
 *    reintroduziria o rosto de quem pediu remoção.
 * 4. O tipo sai dos BYTES, nunca do `file.type` do cliente. Texto com
 *    `Content-Type: image/png` é recusado; PNG de verdade passa.
 * 5. Acima de 2 MB é 413, sem chegar ao Storage.
 * 6. O caminho gravado fica em `<org>/avatars/manual/…` — fora do caminho
 *    estável do cron. É o que impede o refresh de apagar a foto manual, junto
 *    com o filtro `avatar_source = 'whatsapp'` que o cron ganhou.
 * 7. A gravação marca `avatar_source = 'manual'` — sem isso o selo da ficha
 *    não teria de onde sair, e o cron voltaria a visitar o contato.
 * 8. DELETE devolve o contato ao refresh (`avatar_source = 'whatsapp'`, caminho
 *    e carimbo nulos) e apaga SÓ objeto cujo prefixo é desta organização.
 * 9. DELETE em contato com foto do WhatsApp (nunca foi manual) NÃO apaga
 *    arquivo: aquele objeto é do cron.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const CONTATO_ID = "44444444-4444-4444-8444-444444444444";
const URL_ROTA = `http://localhost/api/v1/contacts/${CONTATO_ID}/avatar`;
const PARAMS = { params: Promise.resolve({ id: CONTATO_ID }) };

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn(), orgAtivaDaApi: vi.fn() }));
vi.mock("@/lib/mcp/auth", () => ({ extractBearer: vi.fn(() => null), McpAuthError: class {} }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));

const { createAdminClient } = await import("@/lib/supabase/admin");
const { requireSupportWrite } = await import("@/lib/impersonate/support");
const { resolveAuthDual, tetoDeEscritaDoToken } = await import("@/lib/api/auth-dual");
const { audit } = await import("@/lib/audit");
const { POST, DELETE } = await import("./route");

/** `89 50 4E 47 0D 0A 1A 0A` + recheio: um PNG pela assinatura. */
const BYTES_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const BYTES_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const BYTES_TEXTO = new TextEncoder().encode("isto nao e imagem nenhuma");
const BYTES_SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

interface ContatoFake {
  id: string;
  organization_id: string;
  avatar_storage_path?: string | null;
  avatar_source?: string | null;
  is_anonymized?: boolean;
}

const UPLOADS: Array<{ bucket: string; path: string; contentType?: string }> = [];
const REMOCOES: string[] = [];
const UPDATES: Array<Record<string, unknown>> = [];
const FILTROS_DO_UPDATE: Array<[string, unknown]> = [];
/** Roda dentro do upload: é a janela entre a leitura do contato e o UPDATE. */
let durante_o_upload: (() => void) | null = null;

let CONTATO: ContatoFake | null = null;

function consultaFake() {
  const filtros: Array<[string, unknown]> = [];
  const q = {
    select: () => q,
    eq: (coluna: string, valor: unknown) => {
      filtros.push([coluna, valor]);
      return q;
    },
    maybeSingle: async () => {
      const bate = CONTATO && filtros.every(([c, v]) => (CONTATO as never)[c] === v);
      return { data: bate ? CONTATO : null, error: null };
    },
    update: (payload: Record<string, unknown>) => {
      // O UPDATE também filtra — e o que ele devolve depende do filtro, como no
      // PostgREST: `.select()` traz só as linhas que bateram. `is_anonymized`
      // ausente no fake vale `false`, que é o default da coluna.
      const filtrosDoUpdate: Array<[string, unknown]> = [];
      const chain = {
        eq: (coluna: string, valor: unknown) => {
          filtrosDoUpdate.push([coluna, valor]);
          return chain;
        },
        select: () => chain,
        then: (resolve: (v: { data: Array<{ id: string }>; error: null }) => unknown) => {
          UPDATES.push(payload);
          FILTROS_DO_UPDATE.push(...filtrosDoUpdate);
          const bate =
            CONTATO !== null &&
            filtrosDoUpdate.every(([c, v]) =>
              (c === "is_anonymized" ? Boolean(CONTATO?.is_anonymized) : (CONTATO as never)[c]) === v,
            );
          return Promise.resolve({ data: bate ? [{ id: CONTATO_ID }] : [], error: null }).then(resolve);
        },
      };
      return chain;
    },
  };
  return q;
}

function adminFake() {
  return {
    from: () => consultaFake(),
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, _bytes: Uint8Array, opts?: { contentType?: string }) => {
          UPLOADS.push({ bucket, path, contentType: opts?.contentType });
          durante_o_upload?.();
          return { data: { path }, error: null };
        },
        remove: async (paths: string[]) => {
          REMOCOES.push(...paths);
          return { data: null, error: null };
        },
        createSignedUrl: async (path: string) => ({
          data: { signedUrl: `https://storage.test/signed/${path}` },
          error: null,
        }),
      }),
    },
  } as never;
}

/**
 * Corpo multipart montado à mão, de propósito.
 *
 * `new FormData()` no ambiente jsdom é o FormData do jsdom, e `new Request`
 * itera nele com o `File` do jsdom — os dois realms não conversam e a suíte
 * morre com `_buffer` indefinido. Montar os bytes também é o único jeito de
 * CONTROLAR o `content-length`: é por ele que `lerCorpoComTeto` recusa com 413
 * antes de ler o corpo, exatamente como no navegador.
 */
function requisicaoMultipart(
  bytes: Uint8Array,
  nome = "foto.png",
  tipo = "image/png",
  metodo = "POST",
): NextRequest {
  const boundary = "----boundarydosteste";
  const enc = new TextEncoder();
  const cabecalho = enc.encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${nome}"\r\n` +
      `Content-Type: ${tipo}\r\n\r\n`,
  );
  const rodape = enc.encode(`\r\n--${boundary}--\r\n`);
  const corpo = new Uint8Array(cabecalho.length + bytes.length + rodape.length);
  corpo.set(cabecalho, 0);
  corpo.set(bytes, cabecalho.length);
  corpo.set(rodape, cabecalho.length + bytes.length);

  return new NextRequest(URL_ROTA, {
    method: metodo,
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "content-length": String(corpo.length),
    },
    body: corpo,
  });
}

function reqDeUpload(bytes: Uint8Array, nome = "foto.png", tipo = "image/png") {
  return requisicaoMultipart(bytes, nome, tipo);
}

function reqDelete() {
  return new NextRequest(URL_ROTA, { method: "DELETE" });
}

beforeEach(() => {
  vi.clearAllMocks();
  UPLOADS.length = 0;
  REMOCOES.length = 0;
  UPDATES.length = 0;
  FILTROS_DO_UPDATE.length = 0;
  durante_o_upload = null;
  CONTATO = { id: CONTATO_ID, organization_id: ORG_ID, avatar_source: "whatsapp" };

  vi.mocked(createAdminClient).mockReturnValue(adminFake());
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(resolveAuthDual).mockResolvedValue({
    ok: true,
    organizationId: ORG_ID,
    actor: { type: "user", id: "11111111-1111-4111-8111-111111111111" },
    apiTokenId: null,
  } as never);
  vi.mocked(tetoDeEscritaDoToken).mockResolvedValue(null);
});

describe("POST — escrita recusada antes de qualquer leitura", () => {
  it("sessão de suporte só-leitura recebe a recusa do requireSupportWrite, sem tocar o banco", async () => {
    const recusa = new Response(JSON.stringify({ error: { code: "support_readonly" } }), {
      status: 403,
    });
    vi.mocked(requireSupportWrite).mockResolvedValue(recusa as never);

    const res = await POST(reqDeUpload(BYTES_PNG), PARAMS);

    expect(res.status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(resolveAuthDual).not.toHaveBeenCalled();
  });

  it("token acima do teto de escrita devolve a recusa do teto e não sobe arquivo", async () => {
    const recusa = new Response(JSON.stringify({ error: { code: "token_write_cap" } }), {
      status: 429,
    });
    vi.mocked(tetoDeEscritaDoToken).mockResolvedValue(recusa as never);

    const res = await POST(reqDeUpload(BYTES_PNG), PARAMS);

    expect(res.status).toBe(429);
    expect(UPLOADS).toHaveLength(0);
  });
});

describe("POST — alvo", () => {
  it("contato de outra organização é 404, e nada é gravado", async () => {
    CONTATO = { id: CONTATO_ID, organization_id: OUTRA_ORG };

    const res = await POST(reqDeUpload(BYTES_PNG), PARAMS);

    expect(res.status).toBe(404);
    expect(UPLOADS).toHaveLength(0);
    expect(UPDATES).toHaveLength(0);
  });

  it("contato anonimizado é 409 — a anonimização é irreversível", async () => {
    CONTATO = { id: CONTATO_ID, organization_id: ORG_ID, is_anonymized: true };

    const res = await POST(reqDeUpload(BYTES_PNG), PARAMS);

    expect(res.status).toBe(409);
    expect(UPLOADS).toHaveLength(0);
  });
});

describe("POST — anonimização no meio do upload", () => {
  it("o UPDATE repete a condição: contato anonimizado durante o upload é 409 e o arquivo sai do bucket", async () => {
    // A leitura de cima viu o contato vivo; a anonimização roda enquanto o
    // arquivo sobe. Sem a condição no UPDATE, a foto entraria num contato que
    // já foi anonimizado.
    durante_o_upload = () => {
      if (CONTATO) CONTATO.is_anonymized = true;
    };

    const res = await POST(reqDeUpload(BYTES_PNG), PARAMS);

    expect(res.status).toBe(409);
    expect(FILTROS_DO_UPDATE).toContainEqual(["is_anonymized", false]);
    expect(UPLOADS).toHaveLength(1);
    expect(REMOCOES).toEqual([UPLOADS[0]?.path]);
    expect(audit).not.toHaveBeenCalled();
  });
});

describe("POST — o tipo sai dos bytes", () => {
  it("texto declarado como image/png é 415 e não chega ao Storage", async () => {
    const res = await POST(reqDeUpload(BYTES_TEXTO, "falsa.png", "image/png"), PARAMS);

    expect(res.status).toBe(415);
    expect(UPLOADS).toHaveLength(0);
  });

  it("PNG de verdade passa", async () => {
    const res = await POST(reqDeUpload(BYTES_PNG), PARAMS);

    expect(res.status).toBe(200);
    expect(UPLOADS).toHaveLength(1);
    expect(UPLOADS[0]?.contentType).toBe("image/png");
  });

  it("JPEG de verdade passa e grava extensão jpg", async () => {
    const res = await POST(reqDeUpload(BYTES_JPEG, "foto.jpg", "image/jpeg"), PARAMS);

    expect(res.status).toBe(200);
    expect(UPLOADS[0]?.path).toContain(".jpg");
  });

  it("SVG recebe recusa própria, com o motivo escrito para quem enviou", async () => {
    const res = await POST(reqDeUpload(BYTES_SVG, "logo.svg", "image/svg+xml"), PARAMS);
    const corpo = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(415);
    expect(corpo.error.code).toBe("avatar_svg_recusado");
  });

  it("acima de 2 MB é 413 antes do Storage", async () => {
    const grande = new Uint8Array(2 * 1024 * 1024 + 1);
    grande.set(BYTES_PNG);

    const res = await POST(requisicaoMultipart(grande, "grande.png"), PARAMS);

    expect(res.status).toBe(413);
    expect(UPLOADS).toHaveLength(0);
  });
});

describe("POST — o que fica gravado", () => {
  it("caminho no diretório manual, fora do caminho estável do cron", async () => {
    await POST(reqDeUpload(BYTES_PNG), PARAMS);

    const caminho = UPLOADS[0]?.path ?? "";
    expect(caminho.startsWith(`${ORG_ID}/avatars/manual/`)).toBe(true);
    // Nome UUID puro: é a forma que `podeApagar` aceita — sem id de contato nem
    // nenhum dado do cliente dentro do nome do arquivo.
    expect(caminho.slice(`${ORG_ID}/avatars/manual/`.length)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/,
    );
  });

  it("marca avatar_source = 'manual' — é o que o selo lê e o que o cron respeita", async () => {
    await POST(reqDeUpload(BYTES_PNG), PARAMS);

    expect(UPDATES).toHaveLength(1);
    expect(UPDATES[0]?.avatar_source).toBe("manual");
    expect(typeof UPDATES[0]?.avatar_storage_path).toBe("string");
  });

  it("audita o envio com o tipo medido, nunca com o conteúdo da imagem", async () => {
    await POST(reqDeUpload(BYTES_PNG, "falsa.png", "image/gif"), PARAMS);

    const chamada = vi.mocked(audit).mock.calls[0]?.[0];
    expect(chamada?.action).toBe("contacts.avatar_uploaded");
    expect(chamada?.metadata?.tipo_medido).toBe("image/png");
    expect(chamada?.metadata?.tipo_declarado).toBe("image/gif");
  });

  it("troca de foto manual apaga o arquivo anterior — que é desta organização", async () => {
    const anterior = `${ORG_ID}/avatars/manual/7f0c9f5e-1c2b-4a3d-9e8f-0a1b2c3d4e5f.png`;
    CONTATO = {
      id: CONTATO_ID,
      organization_id: ORG_ID,
      avatar_source: "manual",
      avatar_storage_path: anterior,
    };

    await POST(reqDeUpload(BYTES_PNG), PARAMS);

    expect(REMOCOES).toContain(anterior);
  });

  it("caminho anterior FORA do diretório da organização NÃO é apagado", async () => {
    const alheio = `${OUTRA_ORG}/avatars/manual/${CONTATO_ID}-x.png`;
    CONTATO = {
      id: CONTATO_ID,
      organization_id: ORG_ID,
      avatar_source: "manual",
      avatar_storage_path: alheio,
    };

    await POST(reqDeUpload(BYTES_PNG), PARAMS);

    expect(REMOCOES).not.toContain(alheio);
  });
});

describe("DELETE — desfaz só o que é nosso", () => {
  it("devolve o contato ao refresh do WhatsApp", async () => {
    const caminho = `${ORG_ID}/avatars/manual/7f0c9f5e-1c2b-4a3d-9e8f-0a1b2c3d4e5f.png`;
    CONTATO = {
      id: CONTATO_ID,
      organization_id: ORG_ID,
      avatar_source: "manual",
      avatar_storage_path: caminho,
    };

    const res = await DELETE(reqDelete(), PARAMS);

    expect(res.status).toBe(200);
    expect(UPDATES[0]).toMatchObject({
      avatar_storage_path: null,
      avatar_source: "whatsapp",
      avatar_updated_at: null,
    });
    expect(REMOCOES).toContain(caminho);
    expect(vi.mocked(audit).mock.calls[0]?.[0]).toMatchObject({ action: "contacts.avatar_removed" });
  });

  it("contato que nunca teve foto manual não perde o arquivo do cron", async () => {
    const doCron = `${ORG_ID}/avatars/${CONTATO_ID}.jpg`;
    CONTATO = {
      id: CONTATO_ID,
      organization_id: ORG_ID,
      avatar_source: "whatsapp",
      avatar_storage_path: doCron,
    };

    const res = await DELETE(reqDelete(), PARAMS);

    expect(REMOCOES).toHaveLength(0);
    // #6287 — "Atualizar foto do WhatsApp": o caminho FICA (a ficha segue com a
    // foto até o cron trocá-la) e o carimbo vira o mais
    // antigo possível, não nulo: a varredura pega o contato e a versão da ficha
    // muda sem cair nas iniciais.
    expect(UPDATES[0]).toMatchObject({
      avatar_storage_path: doCron,
      avatar_source: "whatsapp",
      avatar_updated_at: new Date(0).toISOString(),
    });
    const corpo = (await res.json()) as { data: { avatar_storage_path: string | null } };
    expect(corpo.data.avatar_storage_path).toBe(doCron);
  });

  it("contato de outra organização é 404", async () => {
    CONTATO = { id: CONTATO_ID, organization_id: OUTRA_ORG };

    const res = await DELETE(reqDelete(), PARAMS);

    expect(res.status).toBe(404);
    expect(UPDATES).toHaveLength(0);
  });
});
