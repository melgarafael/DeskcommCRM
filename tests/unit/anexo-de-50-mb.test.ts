// @vitest-environment node
/**
 * A RÉGUA ÚNICA DO ANEXO (#5305) — teto de 50 MB, na TELA e no SERVIDOR.
 *
 * O que este arquivo mede, e por que cada caso existe:
 *
 *   (a) 49 MB passa e 51 MB recusa — a fronteira é a do produto, não a do teste;
 *   (b) a frase que a pessoa lê é a CHAVE LITERAL do dicionário, com "50 MB" nos
 *       dois idiomas — a regra da casa é `t("…")` com chave literal, e frase
 *       montada em runtime não tem tradução;
 *   (c) a tela recusa ANTES de subir (o caso de componente mora em
 *       `composer-anexo-grande.test.tsx`);
 *   (d) o servidor recusa mesmo quando a tela é burlada — API, token, curl;
 *   (e) 16–50 MB NÃO é bloqueado: o teto de 16 MB do WhatsApp é do ENVIO, e um
 *       vídeo de 20 MB precisa continuar subindo e ficando no CRM (o #4422
 *       registrou 86 MB saindo de verdade pelo WAHA).
 *
 * A régua é `recusaDeAnexoGrande` (`lib/messaging/media/types.ts`), a mesma
 * função que a tela chama antes de enfileirar e que `validateOutboundMedia`
 * chama antes de gravar. Um teste que só olhasse um dos lados deixaria passar o
 * defeito que a issue descreve: a tela aceita e o envio falha depois.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { DICIONARIO, traduzir } from "@/lib/i18n/dicionario";
import {
  MAX_MEDIA_BYTES,
  MAX_MEDIA_MB,
  MENSAGEM_ACIMA_DO_ANEXO,
  recusaDeAnexoGrande,
} from "@/lib/messaging/media/types";
import { validateOutboundMedia } from "@/lib/messaging/media/upload-validation";

const MB = 1024 * 1024;
const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({
    ok: true,
    organizationId: ORG,
    idioma: "pt-BR",
    actor: { userId: "99999999-9999-4999-8999-999999999999" },
    supabase: { from: () => ({}) },
  }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/audit", () => ({ audit: async () => {} }));

import { POST as enviarAnexo } from "@/app/api/v1/leads/[id]/attachments/route";

describe("recusaDeAnexoGrande: a fronteira do teto", () => {
  it("(a) 49 MB passa, o teto exato passa e 51 MB recusa", () => {
    expect(recusaDeAnexoGrande(49 * MB)).toBeNull();
    expect(recusaDeAnexoGrande(MAX_MEDIA_BYTES)).toBeNull();
    expect(recusaDeAnexoGrande(51 * MB)).toBe(MENSAGEM_ACIMA_DO_ANEXO);
    // Um byte além do teto já é recusa: a régua é `>`, não `>=`, e é esse byte
    // que prova que o limite NÃO é o do corpo com folga de multipart.
    expect(recusaDeAnexoGrande(MAX_MEDIA_BYTES + 1)).toBe(MENSAGEM_ACIMA_DO_ANEXO);
  });

  it("o teto do produto continua 50 MB, e o número da frase é o mesmo da constante", () => {
    expect(MAX_MEDIA_MB).toBe(50);
    // A amarração que impede as duas de divergirem em silêncio: subir
    // `MAX_MEDIA_BYTES` sem mexer na frase reprova AQUI.
    expect(MENSAGEM_ACIMA_DO_ANEXO).toBe(`O arquivo excede o limite de ${MAX_MEDIA_MB} MB.`);
    expect(MENSAGEM_ACIMA_DO_ANEXO).toContain("50 MB");
  });
});

describe("(b) a frase literal, nos dois idiomas", () => {
  it("a chave existe no dicionário com espanhol, e o espanhol também diz 50 MB", () => {
    const entrada = DICIONARIO[MENSAGEM_ACIMA_DO_ANEXO];
    expect(entrada?.es).toBeTruthy();
    expect(entrada?.es).toContain("50 MB");
    expect(traduzir(MENSAGEM_ACIMA_DO_ANEXO, "es")).not.toBe(MENSAGEM_ACIMA_DO_ANEXO);
    expect(traduzir(MENSAGEM_ACIMA_DO_ANEXO, "es")).toContain("50 MB");
    // Português: a chave É a frase — `traduzir` devolve a própria chave.
    expect(traduzir(MENSAGEM_ACIMA_DO_ANEXO, "pt-BR")).toBe(MENSAGEM_ACIMA_DO_ANEXO);
  });
});

describe("(d) o servidor recusa mesmo com a tela burlada", () => {
  it("`validateOutboundMedia` (rota de mídia e MCP) recusa 51 MB com a frase", () => {
    const veredito = validateOutboundMedia("video/mp4", 51 * MB);
    expect(veredito.ok).toBe(false);
    if (!veredito.ok) {
      expect(veredito.code).toBe("payload_too_large");
      expect(veredito.message).toBe(MENSAGEM_ACIMA_DO_ANEXO);
    }
  });

  it("a rota de anexo do negócio responde 413 para um upload acima do teto", async () => {
    // Corpo REAL de 50 MiB + 1 byte: é o único jeito de o `file.size` chegar
    // acima da régua depois do multipart (o parser recria o `File` a partir dos
    // bytes, então um `size` falsificado no objeto original não sobrevive).
    const acima = new Uint8Array(MAX_MEDIA_BYTES + 1);
    const form = new FormData();
    form.append("field_key", "comprovante");
    form.append("file", new File([acima], "video.mp4", { type: "video/mp4" }));
    const serializado = new Request(`http://localhost/api/v1/leads/${LEAD}/attachments`, {
      method: "POST",
      body: form,
    });
    const bytes = new Uint8Array(await serializado.arrayBuffer());
    const headers = new Headers(serializado.headers);
    headers.set("content-length", String(bytes.byteLength));
    const req = new NextRequest(`http://localhost/api/v1/leads/${LEAD}/attachments`, {
      method: "POST",
      headers,
      body: bytes,
    });

    const res = await enviarAnexo(req, { params: Promise.resolve({ id: LEAD }) });
    expect(res.status).toBe(413);
    const corpo = (await res.json()) as { error?: { message?: string } };
    expect(corpo.error?.message).toBe(MENSAGEM_ACIMA_DO_ANEXO);
  }, 30_000);
});

describe("(e) regressão: 16–50 MB não é bloqueado no upload", () => {
  // O defeito que o mantenedor apontou: o PR de 100 MB trazia um bloqueio de
  // 16 MB por TIPO, e um vídeo entre 16 e 50 MB que sai hoje passaria a levar
  // 413 antes do upload. O teto de 16 MB é do ENVIO (`MAX_VIDEO_BYTES`,
  // #5326/#4422), não do upload.
  const MIMES = ["image/jpeg", "video/mp4", "audio/ogg", "application/pdf"] as const;
  const TAMANHOS = [16 * MB, 17 * MB, 25 * MB, 40 * MB, MAX_MEDIA_BYTES] as const;

  it("todo tipo aceito sobe em qualquer tamanho entre 16 e 50 MB", () => {
    for (const mime of MIMES) {
      for (const tamanho of TAMANHOS) {
        expect(recusaDeAnexoGrande(tamanho), `${mime} @ ${tamanho}`).toBeNull();
        const veredito = validateOutboundMedia(mime, tamanho);
        expect(veredito.ok, `${mime} @ ${tamanho}`).toBe(true);
      }
    }
  });

  it("nenhum bloqueio por tipo voltou para o caminho do upload", () => {
    const raiz = join(__dirname, "..", "..");
    // O arquivo do teto por tipo do canal saiu do PR de propósito: ele recusava
    // ANTES do upload o que o WAHA envia (86 MB medidos no #4422).
    expect(existsSync(join(raiz, "lib/waha/limites-de-envio.ts"))).toBe(false);
  });
});
