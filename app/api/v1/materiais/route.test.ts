/**
 * POST /api/v1/materiais — o cadastro do material da empresa (#5326, fatia da tela).
 *
 * A metade de trás já está na `main`: `tipoDeMaterial` aceita vídeo e
 * `tamanhoDoMaterialAceito` corta o vídeo em 16 MB (`lib/materiais/materiais.ts`,
 * PR #5486). O que faltava era a PORTA — nenhuma rota gravava em
 * `crm-materiais`, então o material só entrava por inserção manual no banco.
 *
 * O que estes casos fixam, e por quê:
 *
 *  (a) vídeo de EXATAMENTE 16 MB passa e grava — é o teto do WhatsApp, e o teste
 *      do módulo já prova a régua; aqui se prova que a ROTA usa a régua;
 *  (b) 16 MB + 1 byte é recusado ANTES do upload, com o número na mensagem;
 *  (c) áudio (`.ogg`) é recusado com 415 — o tipo que o material nunca aceitou;
 *  (d) quem não tem `manager` não grava: a recusa do gate volta inteira e nada
 *      chega ao Storage.
 *
 * O corpo multipart é montado À MÃO, como em
 * `app/api/v1/prospecting/arquivo/route.test.ts`: `FormData` do jsdom passado
 * como `body` de um `NextRequest` é serializado como a string "undefined" pelo
 * undici, e o teste mediria o ambiente em vez da rota.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { pedidoComTamanho } from "@/tests/helpers/pedido-com-tamanho";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => null) }));

const { POST } = await import("@/app/api/v1/materiais/route");

const ORG = "0b110000-0000-4000-8000-000000000001";
const AGENTE = "0b110000-0000-4000-8000-0000000000a1";
const CAMINHO = "/api/v1/materiais";
const B = "----materiais5326";
const MB = 1024 * 1024;

interface Upload {
  bucket: string;
  path: string;
  contentType: string;
  upsert: boolean;
}

interface LinhaGravada {
  organization_id: string;
  nome: string;
  storage_path: string;
  mime: string;
  tamanho: number;
  quando_enviar: string;
}

let uploads: Upload[];
let linhas: LinhaGravada[];
let vinculos: { agent_id: string; material_id: string; organization_id: string }[];

/**
 * Um cliente administrativo de mentira com o MÍNIMO que a rota usa: upload,
 * insert em `crm_materiais`, consulta de agentes e insert em
 * `crm_materiais_do_agente`.
 *
 * As consultas devolvem uma cadeia "thenable": a rota faz
 * `await admin.from(...).select(...).eq(...).in(...)`, e um objeto simples não
 * pode ser aguardado.
 */
function cadeia(resultado: { data: unknown; error: unknown }) {
  const no: Record<string, unknown> = {};
  const devolve = () => no;
  Object.assign(no, {
    select: devolve,
    eq: devolve,
    in: devolve,
    order: devolve,
    maybeSingle: async () => resultado,
    single: async () => resultado,
    then: (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) =>
      Promise.resolve(resultado).then(ok, erro),
  });
  return no;
}

function adminFalso() {
  return {
    storage: {
      from(bucket: string) {
        return {
          upload: async (
            path: string,
            _corpo: unknown,
            opcoes: { contentType: string; upsert: boolean },
          ) => {
            uploads.push({ bucket, path, ...opcoes });
            return { data: { path }, error: null };
          },
        };
      },
    },
    from(tabela: string) {
      if (tabela === "ai_agents") {
        return cadeia({ data: [{ id: AGENTE }], error: null });
      }
      if (tabela === "crm_materiais_do_agente") {
        return {
          insert: (
            valores: { agent_id: string; material_id: string; organization_id: string }[],
          ) => {
            vinculos.push(...valores);
            return cadeia({ data: null, error: null });
          },
        };
      }
      return {
        insert: (valores: LinhaGravada) => {
          linhas.push(valores);
          return {
            select: () => ({
              single: async () => ({
                data: { id: "0b110000-0000-4000-8000-0000000000f1", ...valores },
                error: null,
              }),
            }),
          };
        },
      };
    },
  };
}

const TEXTO = new TextEncoder();

function concat(partes: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = partes.reduce((n, p) => n + p.length, 0);
  const bytes = new Uint8Array(total);
  let cursor = 0;
  for (const parte of partes) {
    bytes.set(parte, cursor);
    cursor += parte.length;
  }
  return bytes;
}

function campo(nome: string, valor: string): Uint8Array {
  return TEXTO.encode(
    `--${B}\r\nContent-Disposition: form-data; name="${nome}"\r\n\r\n${valor}\r\n`,
  );
}

function corpoMultipart(entrada: {
  arquivo: { nome: string; tipo: string; bytes: Uint8Array } | null;
  nome?: string;
  quando_enviar?: string;
  agentes?: string;
}): Uint8Array<ArrayBuffer> {
  const partes: Uint8Array[] = [];
  if (entrada.nome !== undefined) partes.push(campo("nome", entrada.nome));
  if (entrada.quando_enviar !== undefined)
    partes.push(campo("quando_enviar", entrada.quando_enviar));
  if (entrada.agentes !== undefined) partes.push(campo("agentes", entrada.agentes));
  const a = entrada.arquivo;
  if (a) {
    partes.push(
      TEXTO.encode(
        `--${B}\r\nContent-Disposition: form-data; name="file"; filename="${a.nome}"\r\n` +
          `Content-Type: ${a.tipo}\r\n\r\n`,
      ),
      a.bytes,
      TEXTO.encode("\r\n"),
    );
  }
  partes.push(TEXTO.encode(`--${B}--\r\n`));
  return concat(partes);
}

async function requisicao(entrada: Parameters<typeof corpoMultipart>[0]) {
  return pedidoComTamanho(`http://localhost${CAMINHO}`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${B}` },
    body: corpoMultipart(entrada),
  });
}

/** Um MP4 de `tamanho` bytes — o conteúdo não importa, o MIME e o tamanho sim. */
function mp4(tamanho: number): Uint8Array {
  const bytes = new Uint8Array(tamanho);
  bytes.set(TEXTO.encode("....ftypisom"), 0);
  return bytes;
}

beforeEach(() => {
  uploads = [];
  linhas = [];
  vinculos = [];
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "u1", idioma: "pt-BR" },
    org: { orgId: ORG, role: "manager" },
  } as never);
  vi.mocked(createAdminClient).mockReturnValue(adminFalso() as never);
});

describe("POST /api/v1/materiais", () => {
  it("grava o vídeo de 16 MB em crm-materiais e devolve 201 (a)", async () => {
    const res = await POST(
      await requisicao({
        nome: "Depoimento da academia",
        quando_enviar: "Quando a lead falar que tem medo de machucar o joelho",
        agentes: JSON.stringify([AGENTE]),
        arquivo: { nome: "depoimento.mp4", tipo: "video/mp4", bytes: mp4(16 * MB) },
      }),
    );

    expect(res.status).toBe(201);
    const corpo = (await res.json()) as {
      data: { id: string; nome: string; mime: string; tamanho: number; storage_path: string };
    };
    expect(corpo.data.nome).toBe("Depoimento da academia");
    expect(corpo.data.mime).toBe("video/mp4");
    expect(corpo.data.tamanho).toBe(16 * MB);
    expect(corpo.data.storage_path).toMatch(new RegExp(`^${ORG}/[0-9a-f-]{36}\\.mp4$`));

    // O caminho que a linha grava é o mesmo que foi para o bucket, e o bucket é
    // o dos materiais — não o das fotos nem o da conversa.
    expect(uploads).toEqual([
      {
        bucket: "crm-materiais",
        path: corpo.data.storage_path,
        contentType: "video/mp4",
        upsert: false,
      },
    ]);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      organization_id: ORG,
      nome: "Depoimento da academia",
      storage_path: corpo.data.storage_path,
      mime: "video/mp4",
      tamanho: 16 * MB,
      quando_enviar: "Quando a lead falar que tem medo de machucar o joelho",
    });
    // O material só chega ao modelo se estiver na lista de um agente.
    expect(vinculos).toEqual([
      {
        agent_id: AGENTE,
        material_id: "0b110000-0000-4000-8000-0000000000f1",
        organization_id: ORG,
      },
    ]);
  });

  it("recusa 16 MB + 1 byte ANTES do upload, com o teto no texto (b)", async () => {
    const res = await POST(
      await requisicao({
        nome: "Depoimento longo",
        arquivo: { nome: "depoimento.mp4", tipo: "video/mp4", bytes: mp4(16 * MB + 1) },
      }),
    );

    expect(res.status).toBe(413);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("payload_too_large");
    expect(corpo.error.message).toContain("16 MB");
    expect(uploads).toEqual([]);
    expect(linhas).toEqual([]);
  });

  it("recusa áudio com 415, sem gravar arquivo nem linha (c)", async () => {
    const res = await POST(
      await requisicao({
        nome: "Áudio do cliente",
        arquivo: {
          nome: "voz.ogg",
          tipo: "audio/ogg",
          bytes: TEXTO.encode("OggS0000000000000000"),
        },
      }),
    );

    expect(res.status).toBe(415);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("unsupported_media_type");
    expect(corpo.error.message).toContain("Áudio");
    expect(uploads).toEqual([]);
    expect(linhas).toEqual([]);
  });

  it("quem não é manager não cadastra: a recusa do gate volta e nada é gravado (d)", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: fail("forbidden_role", "Só quem gerencia a empresa pode cadastrar material.", 403),
    } as never);

    const res = await POST(
      await requisicao({
        nome: "Catálogo",
        arquivo: {
          nome: "catalogo.pdf",
          tipo: "application/pdf",
          bytes: TEXTO.encode("%PDF-1.7\n"),
        },
      }),
    );

    expect(res.status).toBe(403);
    const corpo = (await res.json()) as { error: { code: string } };
    expect(corpo.error.code).toBe("forbidden_role");
    // O gate pedido é o de quem gerencia a empresa — não `admin`, não `viewer`.
    expect(vi.mocked(requireRole).mock.calls[0]?.[0]).toBe("manager");
    expect(uploads).toEqual([]);
    expect(linhas).toEqual([]);
  });

  it("exige nome: sem ele, 422 e nada sobe", async () => {
    const res = await POST(
      await requisicao({
        arquivo: {
          nome: "catalogo.pdf",
          tipo: "application/pdf",
          bytes: TEXTO.encode("%PDF-1.7\n"),
        },
      }),
    );

    expect(res.status).toBe(422);
    expect(uploads).toEqual([]);
  });
});
