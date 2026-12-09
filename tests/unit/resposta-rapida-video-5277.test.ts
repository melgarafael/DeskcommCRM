// @vitest-environment node
/**
 * #5277 (ponto 3) — O VÍDEO MP4 NAS RESPOSTAS RÁPIDAS, E O TIPO CERTO NO PASSO.
 *
 * ## O defeito
 *
 * As Respostas rápidas aceitavam imagem (JPG/PNG, #2526) e áudio (#2833), mas
 * não vídeo: o farejador de bytes (`farejarTipoDeMidia`) não conhecia a caixa
 * `ftyp` do MP4, e a rota de upload respondia 415. A régua da resposta rápida
 * (`lib/inbox/resposta-rapida.ts`) também só sabia contar imagens e áudios — um
 * `.mp4` gravado apareceria como imagem. E o passo do follow-up que resolve a
 * mídia da Resposta rápida (#5277, ponto 2) mapeava TODO arquivo que não é
 * áudio para `image`; um vídeo escolhido no passo sairia como imagem.
 *
 * ## O que este arquivo prende
 *
 * - O farejador reconhece MP4 pela caixa `ftyp` + marca de VÍDEO, e recusa o
 *   M4A (mesma caixa, marca de áudio) — que continua fora da lista;
 * - o teto do vídeo é o do WhatsApp oficial (16 MB), não o de 5 MB da imagem;
 * - a régua conta VÍDEO e o tipo canônico inclui `video` (inclusive `texto+video`);
 * - a leitura da linha gravada tira `video` do CAMINHO, nunca do `media_mime`;
 * - a rota de upload aceita os bytes de MP4 e grava `video/mp4` + extensão
 *   `.mp4`, e recusa M4A com 415;
 * - a mídia da Resposta rápida preparada para o passo sai com `type: "video"`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  guard: vi.fn(),
  apoio: vi.fn(),
  audit: vi.fn(),
  from: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.guard }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.apoio }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: h.from }) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ upload: h.upload, remove: h.remove }) } }),
}));

import { pedidoComTamanho } from "@/tests/helpers/pedido-com-tamanho";
import { POST } from "@/app/api/v1/message-templates/[id]/midias/route";
import {
  MOTIVO_RESPOSTA_RAPIDA_VIDEOS_DEMAIS,
  conteudoDaRespostaRapida,
  lerRespostaRapida,
  lerRespostaRapidaGravada,
} from "@/lib/inbox/resposta-rapida";
import { prepararMidiasDaRespostaRapida } from "@/lib/followup/midia-da-resposta-rapida";
import {
  TAMANHO_MAXIMO_DA_MIDIA,
  TAMANHO_MAXIMO_DO_VIDEO,
  ehMidiaDeVideo,
  extensaoDaMidia,
  farejarTipoDeMidia,
  mimeDaMidia,
  tetoDaMidia,
} from "@/lib/templates/midias";

const ORG = "11111111-1111-4111-8111-111111111111";
const TPL = "22222222-2222-4222-8222-222222222222";
const USER = "55555555-5555-4555-8555-555555555555";
const caminho = (arquivo: string) => `${ORG}/templates/${TPL}/${arquivo}`;

/**
 * Os bytes de um MP4 de verdade: a PRIMEIRA caixa é `ftyp`, com o tamanho no
 * byte 0, o literal em 4..8 e a marca principal em 8..12. `marca` é o que
 * separa o vídeo (`isom`, `mp42`, `avc1`…) do M4A (`M4A `).
 */
function mp4(marca = "isom"): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(24);
  new DataView(bytes.buffer).setUint32(0, 24);
  bytes.set([0x66, 0x74, 0x79, 0x70], 4); // "ftyp"
  for (let i = 0; i < 4; i += 1) bytes[8 + i] = marca.charCodeAt(i);
  bytes.set([0x69, 0x73, 0x6f, 0x6d], 12); // marca compatível "isom"
  return bytes;
}

const ARQUIVO_VIDEO = "cccc3333-3333-4333-8333-333333333333.mp4";
const VIDEO = {
  storage_path: caminho(ARQUIVO_VIDEO),
  media_mime: "video/mp4",
  media_size_bytes: 4096,
};

describe("farejador de MP4 (#5277): a caixa `ftyp` + a marca decidem", () => {
  it.each(["isom", "iso2", "mp41", "mp42", "avc1", "dash", "M4V "])(
    "marca de vídeo %s: video/mp4",
    (marca) => {
      expect(farejarTipoDeMidia(mp4(marca))).toBe("video/mp4");
    },
  );

  it("M4A é a MESMA caixa ftyp, mas marca de ÁUDIO: continua recusado", () => {
    // Aceitar `M4A ` como vídeo mandaria uma faixa de áudio ao cliente como
    // vídeo — o erro que a #2833 já evita ao deixar M4A fora da lista.
    expect(farejarTipoDeMidia(mp4("M4A "))).toBeNull();
    expect(farejarTipoDeMidia(mp4("M4B "))).toBeNull();
  });

  it("marca desconhecida e bytes que não são MP4: recusados, nunca adivinhados", () => {
    expect(farejarTipoDeMidia(mp4("zzzz"))).toBeNull();
    expect(farejarTipoDeMidia(new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x6d, 0x70, 0x34, 0x32]))).toBeNull();
  });

  it("o teto do vídeo é o do WhatsApp (16 MB), não o de 5 MB da imagem", () => {
    expect(TAMANHO_MAXIMO_DO_VIDEO).toBe(16 * 1024 * 1024);
    expect(tetoDaMidia("video/mp4")).toBe(TAMANHO_MAXIMO_DO_VIDEO);
    expect(tetoDaMidia("video/mp4")).toBeGreaterThan(TAMANHO_MAXIMO_DA_MIDIA);
  });

  it("a extensão gerada e o mime lido de volta são os do vídeo", () => {
    expect(extensaoDaMidia("video/mp4")).toBe("mp4");
    expect(mimeDaMidia(VIDEO.storage_path)).toBe("video/mp4");
    expect(ehMidiaDeVideo(VIDEO)).toBe(true);
    expect(ehMidiaDeVideo({ storage_path: caminho(ARQUIVO_VIDEO.replace(".mp4", ".jpg")) })).toBe(false);
  });
});

describe("a régua da Resposta rápida conta VÍDEO (#5277)", () => {
  it("só vídeo: tipo `video`, não `imagem`", () => {
    const leitura = lerRespostaRapida({ texto: "", imagens: 0, videos: 1, audios: 0 });
    expect(leitura).toMatchObject({ ok: true, tipo: "video", conteudos: ["video"], videos: 1 });
  });

  it("texto + vídeo: o nome canônico é `texto+video` (texto antes)", () => {
    const leitura = lerRespostaRapida({ texto: "Olha o vídeo", imagens: 0, videos: 1, audios: 0 });
    expect(leitura.ok && leitura.tipo).toBe("texto+video");
  });

  it("vídeo + áudio: `video+audio`; com imagem também, a ordem é imagem, vídeo, áudio", () => {
    expect(lerRespostaRapida({ texto: "", imagens: 0, videos: 1, audios: 1 })).toMatchObject({
      ok: true,
      tipo: "video+audio",
    });
    expect(lerRespostaRapida({ texto: "Oi", imagens: 1, videos: 1, audios: 1 })).toMatchObject({
      ok: true,
      tipo: "texto+imagem+video+audio",
      conteudos: ["texto", "imagem", "video", "audio"],
    });
  });

  it("mais de um vídeo: recusado com o motivo próprio", () => {
    expect(lerRespostaRapida({ texto: "", imagens: 0, videos: 2, audios: 0 })).toEqual({
      ok: false,
      motivo: MOTIVO_RESPOSTA_RAPIDA_VIDEOS_DEMAIS,
    });
  });

  it("a LINHA gravada tira `video` do CAMINHO, não do `media_mime`", () => {
    expect(conteudoDaRespostaRapida({ body: "", midias: [VIDEO] })).toEqual({
      texto: "",
      imagens: 0,
      videos: 1,
      audios: 0,
    });
    // Um `.mp4` com mime mentiroso de imagem continua sendo vídeo.
    expect(
      conteudoDaRespostaRapida({ body: "", midias: [{ ...VIDEO, media_mime: "image/jpeg" }] }),
    ).toMatchObject({ videos: 1, imagens: 0 });
    expect(lerRespostaRapidaGravada({ body: "Olha", midias: [VIDEO] })).toMatchObject({
      ok: true,
      tipo: "texto+video",
    });
  });
});

describe("a mídia da Resposta rápida no passo sai como VÍDEO (#5277)", () => {
  it("o preparo usa `video` para o caminho .mp4, com o mime do arquivo", async () => {
    const assinar = vi.fn(async () => "https://storage.exemplo/video.mp4?assinado=1");
    const preparo = await prepararMidiasDaRespostaRapida(assinar, {
      body: "Olha o vídeo",
      midias: [VIDEO],
    });
    expect(preparo.ok && preparo.midias).toEqual([
      { url: "https://storage.exemplo/video.mp4?assinado=1", type: "video", mime: "video/mp4" },
    ]);
  });
});

/* ─── ROTA: os bytes de MP4 sobem; o M4A continua 415 ─────────────────────── */

const params = { params: Promise.resolve({ id: TPL }) };

function linha(midias: unknown[] = []) {
  const estado = {
    linha: { owner_user_id: USER, midias } as Record<string, unknown>,
    updates: [] as Record<string, unknown>[],
  };
  h.from.mockImplementation(() => {
    let op: "select" | "update" = "select";
    let patch: Record<string, unknown> = {};
    const b = {
      select: () => b,
      eq: () => b,
      update: (valor: Record<string, unknown>) => {
        op = "update";
        patch = valor;
        return b;
      },
      maybeSingle: async () => {
        if (op === "update") {
          estado.updates.push(patch);
          Object.assign(estado.linha, patch);
          return { data: { ...estado.linha }, error: null, count: 1 };
        }
        return { data: { ...estado.linha }, error: null, count: null };
      },
    };
    return b;
  });
  return estado;
}

async function subir(bytes: Uint8Array<ArrayBuffer>) {
  const form = new FormData();
  form.append("file", new File([bytes], "video.mp4", { type: "video/mp4" }));
  return pedidoComTamanho(`http://localhost/api/v1/message-templates/${TPL}/midias`, {
    method: "POST",
    body: form,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.guard.mockResolvedValue({
    ok: true,
    user: { id: USER, idioma: "pt" },
    org: { orgId: ORG, role: "manager" },
  });
  h.apoio.mockResolvedValue(null);
  h.upload.mockResolvedValue({ error: null });
  h.remove.mockResolvedValue({ error: null });
});

describe("POST /message-templates/:id/midias aceita MP4 (#5277)", () => {
  it("MP4 válido: 200, grava `video/mp4` no caminho do template com extensão .mp4", async () => {
    const db = linha();
    const resposta = await POST(await subir(mp4("isom")), params);

    expect(resposta.status).toBe(200);
    const [caminhoGravado, , opcoes] = h.upload.mock.calls[0] as [string, Uint8Array, { contentType: string }];
    expect(caminhoGravado.startsWith(`${ORG}/templates/${TPL}/`)).toBe(true);
    expect(caminhoGravado.endsWith(".mp4")).toBe(true);
    expect(opcoes.contentType).toBe("video/mp4");
    expect((db.updates[0]!.midias as { media_mime: string }[])[0]!.media_mime).toBe("video/mp4");
  });

  it("M4A (marca de áudio): 415, nada sobe", async () => {
    const db = linha();
    const resposta = await POST(await subir(mp4("M4A ")), params);

    expect(resposta.status).toBe(415);
    expect(h.upload).not.toHaveBeenCalled();
    expect(db.updates).toHaveLength(0);
  });
});
