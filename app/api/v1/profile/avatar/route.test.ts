/**
 * @vitest-environment node
 *
 * Ambiente `node` e não o `jsdom` do projeto: a rota é de SERVIDOR, e o
 * `lerCorpoComTeto` devolve um `Response` para `.formData()`. No jsdom esse
 * `Response` é o do DOM, que não parseia multipart — o teste mediria o ambiente
 * errado e reprovaria a rota por um motivo que não existe em produção.
 *
 * GET/POST/DELETE /api/v1/profile/avatar — a foto do PERFIL (#6002).
 *
 * ─── O QUE ESTA SUÍTE PROVA, E POR QUÊ ──────────────────────────────────────
 *
 * 1. Sem sessão é 401 — não há de quem seria o arquivo.
 * 2. O caminho gravado fica em `<org>/avatars/perfil/<uuid>.<ext>`: a segunda
 *    parte (`avatars`) é o que a varredura de órfãos alcança.
 * 3. O tipo sai dos BYTES, nunca do `file.type` do cliente: JPEG declarado como
 *    `image/png` continua gravando `.jpg` e `content-type: image/jpeg`.
 * 4. SVG e WebP são 415 — o produto não aceita nenhum dos dois como foto.
 * 5. Acima de 2 MB é 413, sem chegar ao Storage.
 * 6. GET devolve 307 com URL assinada (TTL 300) e `Cache-Control private`.
 * 7. GET sem foto é 404 — o estado normal de quem nunca enviou.
 * 8. DELETE apaga o objeto e zera `avatar_storage_path` e `avatar_url`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const ARQUIVO_ID = "44444444-4444-4444-8444-444444444444";
const URL_ROTA = "http://localhost/api/v1/profile/avatar";
const URL_DO_AVATAR = "/api/v1/profile/avatar";

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(),
  metadadosDaSessao: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ orgAtivaDaApi: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/cache-curto", () => ({ invalidarUsuario: vi.fn() }));

const { loadAuthUser, metadadosDaSessao } = await import("@/lib/auth/server");
const { orgAtivaDaApi } = await import("@/lib/auth/require-role");
const { createAdminClient } = await import("@/lib/supabase/admin");
const { createClient } = await import("@/lib/supabase/server");
const { requireSupportWrite } = await import("@/lib/impersonate/support");
const { audit } = await import("@/lib/audit");
const { GET, POST, DELETE } = await import("./route");

/** `89 50 4E 47 0D 0A 1A 0A` + recheio: um PNG pela assinatura. */
const BYTES_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
/** `FF D8 FF E0` + recheio: um JPEG pela assinatura. */
const BYTES_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
/** `RIFF....WEBP`: nenhum dos dois formatos aceitos. */
const BYTES_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0, 0, 0,
]);
const BYTES_SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

const UPLOADS: Array<{ bucket: string; path: string; contentType?: string }> = [];
const REMOCOES: string[] = [];
const ASSINATURAS: Array<{ path: string; ttl: number }> = [];
const METADATA_ESCRITA: Array<Record<string, unknown>> = [];

let META: Record<string, unknown> = {};

function adminFake() {
  return {
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, _bytes: Uint8Array, opts?: { contentType?: string }) => {
          UPLOADS.push({ bucket, path, contentType: opts?.contentType });
          return { data: { path }, error: null };
        },
        remove: async (paths: string[]) => {
          REMOCOES.push(...paths);
          return { data: null, error: null };
        },
        createSignedUrl: async (path: string, ttl: number) => {
          ASSINATURAS.push({ path, ttl });
          return { data: { signedUrl: `https://storage.test/signed/${path}` }, error: null };
        },
      }),
    },
  } as never;
}

function serverFake() {
  return {
    auth: {
      updateUser: async ({ data }: { data: Record<string, unknown> }) => {
        METADATA_ESCRITA.push(data);
        return { data: { user: { id: USER_ID } }, error: null };
      },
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

const reqGet = () => new NextRequest(URL_ROTA);
const reqDelete = () => new NextRequest(URL_ROTA, { method: "DELETE" });

beforeEach(() => {
  vi.clearAllMocks();
  UPLOADS.length = 0;
  REMOCOES.length = 0;
  ASSINATURAS.length = 0;
  METADATA_ESCRITA.length = 0;
  META = {};

  vi.mocked(loadAuthUser).mockResolvedValue({
    id: USER_ID,
    email: "pessoa@exemplo.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR",
    organizations: [],
  } as never);
  vi.mocked(metadadosDaSessao).mockImplementation(async () => META);
  vi.mocked(orgAtivaDaApi).mockResolvedValue({
    ok: true,
    org: { orgId: ORG_ID, name: "Empresa", role: "admin" },
  } as never);
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(createAdminClient).mockReturnValue(adminFake());
  vi.mocked(createClient).mockReturnValue(serverFake());
});

describe("GET — a foto servida same-origin", () => {
  it("sem sessão é 401", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(null);

    const res = await GET(reqGet());

    expect(res.status).toBe(401);
    expect(ASSINATURAS).toHaveLength(0);
  });

  it("sem foto é 404, e não toca no Storage", async () => {
    const res = await GET(reqGet());

    expect(res.status).toBe(404);
    expect(ASSINATURAS).toHaveLength(0);
  });

  it("com foto devolve 307 para a URL assinada, com cache privado e TTL curto", async () => {
    const caminho = `${ORG_ID}/avatars/perfil/${ARQUIVO_ID}.png`;
    META = { avatar_storage_path: caminho, avatar_url: URL_DO_AVATAR };

    const res = await GET(reqGet());

    expect(res.status).toBe(307);
    expect(res.headers.get("Location")).toBe(`https://storage.test/signed/${caminho}`);
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=240");
    expect(ASSINATURAS[0]).toEqual({ path: caminho, ttl: 300 });
  });

  it("caminho de OUTRA organização é 404 — não assina arquivo alheio", async () => {
    META = { avatar_storage_path: `${OUTRA_ORG}/avatars/perfil/${ARQUIVO_ID}.png` };

    const res = await GET(reqGet());

    expect(res.status).toBe(404);
    expect(ASSINATURAS).toHaveLength(0);
  });
});

describe("POST — a foto enviada por arquivo", () => {
  it("sem sessão é 401 e nada sobe", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(null);

    const res = await POST(requisicaoMultipart(BYTES_PNG));

    expect(res.status).toBe(401);
    expect(UPLOADS).toHaveLength(0);
  });

  it("sessão de suporte só-leitura é recusada antes de qualquer leitura", async () => {
    vi.mocked(requireSupportWrite).mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }) as never,
    );

    const res = await POST(requisicaoMultipart(BYTES_PNG));

    expect(res.status).toBe(403);
    expect(UPLOADS).toHaveLength(0);
    expect(loadAuthUser).not.toHaveBeenCalled();
  });

  it("grava o caminho em <org>/avatars/perfil/ e sobe com o tipo medido dos bytes", async () => {
    // Declara `image/gif` e manda um PNG: quem decide é o byte, não o cliente.
    const res = await POST(requisicaoMultipart(BYTES_PNG, "falsa.gif", "image/gif"));

    expect(res.status).toBe(200);
    expect(UPLOADS).toHaveLength(1);
    const { path, contentType, bucket } = UPLOADS[0]!;
    expect(bucket).toBe("whatsapp-media");
    expect(path.startsWith(`${ORG_ID}/avatars/perfil/`)).toBe(true);
    expect(path.slice(`${ORG_ID}/avatars/perfil/`.length)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/,
    );
    expect(contentType).toBe("image/png");
  });

  it("JPEG declarado como PNG continua JPEG de verdade — extensão e content-type do byte", async () => {
    const res = await POST(requisicaoMultipart(BYTES_JPEG, "foto.png", "image/png"));

    expect(res.status).toBe(200);
    const { path, contentType } = UPLOADS[0]!;
    expect(path.endsWith(".jpg")).toBe(true);
    expect(contentType).toBe("image/jpeg");
  });

  it("grava avatar_storage_path e a URL same-origin no metadata", async () => {
    await POST(requisicaoMultipart(BYTES_PNG));

    expect(METADATA_ESCRITA).toHaveLength(1);
    const gravado = METADATA_ESCRITA[0]!;
    expect(gravado.avatar_storage_path).toBe(UPLOADS[0]?.path);
    expect(gravado.avatar_url).toBe(URL_DO_AVATAR);
  });

  it("SVG é 415, com motivo próprio, e não chega ao Storage", async () => {
    const res = await POST(requisicaoMultipart(BYTES_SVG, "logo.svg", "image/svg+xml"));
    const corpo = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(415);
    expect(corpo.error.code).toBe("avatar_svg_recusado");
    expect(UPLOADS).toHaveLength(0);
  });

  it("WEBP é 415 — o produto não aceita como foto de perfil", async () => {
    const res = await POST(requisicaoMultipart(BYTES_WEBP, "foto.webp", "image/webp"));

    expect(res.status).toBe(415);
    expect(UPLOADS).toHaveLength(0);
  });

  it("acima de 2 MB é 413 antes do Storage", async () => {
    const grande = new Uint8Array(2 * 1024 * 1024 + 1);
    grande.set(BYTES_PNG);

    const res = await POST(requisicaoMultipart(grande, "grande.png"));

    expect(res.status).toBe(413);
    expect(UPLOADS).toHaveLength(0);
  });

  it("troca de foto apaga o arquivo ANTERIOR desta organização", async () => {
    const anterior = `${ORG_ID}/avatars/perfil/${ARQUIVO_ID}.png`;
    META = { avatar_storage_path: anterior, avatar_url: URL_DO_AVATAR };

    await POST(requisicaoMultipart(BYTES_PNG));

    expect(REMOCOES).toContain(anterior);
  });

  it("caminho anterior FORA desta organização NÃO é apagado", async () => {
    const alheio = `${OUTRA_ORG}/avatars/perfil/${ARQUIVO_ID}.png`;
    META = { avatar_storage_path: alheio };

    await POST(requisicaoMultipart(BYTES_PNG));

    expect(REMOCOES).not.toContain(alheio);
  });

  it("audita a escrita com o tipo medido", async () => {
    await POST(requisicaoMultipart(BYTES_PNG, "falsa.gif", "image/gif"));

    const chamada = vi.mocked(audit).mock.calls[0]?.[0];
    expect(chamada?.action).toBe("profile.updated");
    expect(chamada?.metadata?.tipo_medido).toBe("image/png");
    expect(chamada?.metadata?.tipo_declarado).toBe("image/gif");
  });
});

describe("DELETE — desfaz a foto", () => {
  it("apaga o objeto e zera avatar_storage_path e avatar_url", async () => {
    const caminho = `${ORG_ID}/avatars/perfil/${ARQUIVO_ID}.png`;
    META = { avatar_storage_path: caminho, avatar_url: URL_DO_AVATAR };

    const res = await DELETE(reqDelete());

    expect(res.status).toBe(200);
    expect(METADATA_ESCRITA[0]).toMatchObject({
      avatar_storage_path: null,
      avatar_url: null,
    });
    expect(REMOCOES).toContain(caminho);
  });

  it("sem foto só zera o metadata — o Storage não é tocado", async () => {
    const res = await DELETE(reqDelete());

    expect(res.status).toBe(200);
    expect(METADATA_ESCRITA[0]).toMatchObject({ avatar_storage_path: null, avatar_url: null });
    expect(REMOCOES).toHaveLength(0);
  });

  it("sem sessão é 401", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(null);

    const res = await DELETE(reqDelete());

    expect(res.status).toBe(401);
    expect(METADATA_ESCRITA).toHaveLength(0);
  });
});
