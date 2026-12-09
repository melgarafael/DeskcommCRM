import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  MAX_MEDIA_BYTES,
  MAX_MEDIA_MB,
  MENSAGEM_ACIMA_DO_ANEXO,
  MENSAGEM_ACIMA_DO_TETO,
  recusaDeAnexoGrande,
} from "@/lib/messaging/media/types";
import { validateOutboundMedia } from "@/lib/messaging/media/upload-validation";
import {
  MENSAGEM_DE_LIMITE_DO_CANAL,
  recusaDoEnvioPeloWhatsApp,
  TETO_DO_WHATSAPP_POR_TIPO,
} from "@/lib/waha/limites-de-envio";

/**
 * O caminho INTEIRO da #5305: teto do CRM (front e servidor), teto do bucket e
 * teto do canal.
 *
 * A cerca que este arquivo compra: hoje o número mora em quatro lugares que não
 * se enxergam — a constante do app, as duas cópias do anexo do negócio, o
 * `file_size_limit` dos buckets e o CHECK de `crm_materiais`. Subir um só faz o
 * upload passar na tela e morrer no Storage, ou pior: subir os três do CRM e
 * deixar o WhatsApp recusar depois do ✓. Cada bloco abaixo reprova um desses
 * desencontros sozinho.
 *
 * 1 MB aqui é 1024², a definição do projeto — a mesma que a issue manda fixar
 * ("100 MB aceito, 101 MB recusado").
 */
const RAIZ = path.resolve(__dirname, "../..");
const MB = 1024 * 1024;

function ler(relativo: string): string {
  return fs.readFileSync(path.join(RAIZ, relativo), "utf8");
}

describe("#5305 — teto único de 100 MB", () => {
  it("a constante do app é 100 MiB, e o MB derivado é 100", () => {
    expect(MAX_MEDIA_BYTES).toBe(100 * MB);
    expect(MAX_MEDIA_MB).toBe(100);
  });

  it("o anexo do negócio e o material usam a MESMA constante, sem número próprio", () => {
    const anexos = ler("lib/leads/anexos-do-negocio.ts");
    expect(anexos).toContain("export const TETO_DE_BYTES_DO_ANEXO = MAX_MEDIA_BYTES;");
    expect(anexos).not.toMatch(/TETO_DE_BYTES_DO_ANEXO\s*=\s*\d/);

    const materiais = ler("lib/materiais/materiais.ts");
    expect(materiais).toContain("export const TAMANHO_MAXIMO_DO_MATERIAL = MAX_MEDIA_BYTES;");

    // A rota do anexo do negócio tinha `50 * 1024 * 1024` local; com ele de
    // volta, os dois tetos divergiriam em silêncio — o teste do servidor é o
    // que reprova quando só o front sobe.
    const rota = ler("app/api/v1/leads/[id]/attachments/route.ts");
    expect(rota).not.toMatch(/(\d+)\s*\*\s*1024\s*\*\s*1024/);
    expect(rota).toContain("MAX_MEDIA_BYTES + 1_048_576");
  });
});

describe("#5305 — servidor recusa acima do teto, aceita até ele", () => {
  const cenarios: Array<[string, number, boolean]> = [
    ["5 MB", 5 * MB, true],
    ["10 MB", 10 * MB, true],
    ["25 MB", 25 * MB, true],
    ["50 MB", 50 * MB, true],
    ["75 MB", 75 * MB, true],
    ["99 MB", 99 * MB, true],
    ["100 MB", 100 * MB, true],
    ["101 MB", 101 * MB, false],
  ];

  it.each(cenarios)("PDF de %s — aceito? %s", (_rotulo, bytes, aceito) => {
    const veredito = validateOutboundMedia("application/pdf", bytes);
    expect(veredito.ok).toBe(aceito);
    if (!veredito.ok) {
      expect(veredito.code).toBe("payload_too_large");
      expect(veredito.message).toContain("100 MB");
    }
  });

  it("a régua do front é a do servidor, com a mesma frase", () => {
    expect(recusaDeAnexoGrande(100 * MB)).toBeNull();
    expect(recusaDeAnexoGrande(100 * MB + 1)).toBe("O arquivo excede o limite de 100 MB.");
    expect(MENSAGEM_ACIMA_DO_TETO).toBe("Arquivo acima de 100MB.");
    expect(MENSAGEM_ACIMA_DO_ANEXO).toBe("O arquivo excede o limite de 100 MB.");
  });

  it("as frases que vão ao dicionário são LITERAIS e acompanham o teto", () => {
    // `traduzir()` usa a frase em português como chave: template com
    // interpolação não está em dicionário nenhum e quem escolheu espanhol
    // receberia português (tests/unit/i18n-espanhol-cobre-a-tela.test.ts).
    // Este par reprova quem subir o teto sem atualizar as duas frases.
    expect(MENSAGEM_ACIMA_DO_TETO).toBe(`Arquivo acima de ${MAX_MEDIA_MB}MB.`);
    expect(MENSAGEM_ACIMA_DO_ANEXO).toBe(`O arquivo excede o limite de ${MAX_MEDIA_MB} MB.`);
    expect(recusaDeAnexoGrande(MAX_MEDIA_BYTES + 1)).toBe(MENSAGEM_ACIMA_DO_ANEXO);
  });
});

describe("#5305 — o Storage aceita o que o app aceita", () => {
  const BUCKETS = ["whatsapp-media", "internal-media", "propostas", "crm-materiais"];

  it("os buckets do baseline têm file_size_limit >= MAX_MEDIA_BYTES", () => {
    const baseline = ler("supabase/baseline.sql");
    // Cada bucket é um `insert into storage.buckets`; o mesmo nome aparece em
    // policies (`'whatsapp-media', path from …`), então a busca é pelo INSERT.
    const inserts = [...baseline.matchAll(/insert into storage\.buckets[\s\S]{0,1500}?on conflict/g)].map((m) => m[0]);
    for (const bucket of BUCKETS) {
      const bloco = inserts.find((b) => b.includes(`'${bucket}'`));
      expect(bloco, `bucket ${bucket} não está no baseline`).toBeTruthy();
      const numeros = (bloco!.match(/\d{6,}/g) ?? []).map(Number);
      expect(
        numeros.some((v) => v >= MAX_MEDIA_BYTES),
        `${bucket} segue abaixo do teto: ${bloco}`,
      ).toBe(true);
    }
    // O CHECK de `crm_materiais.tamanho` nasceu com o número antigo.
    expect(baseline).toContain("check (tamanho > 0 and tamanho <= 104857600)");
  });

  it("a migration nova sobe os mesmos quatro buckets e o CHECK", () => {
    const arquivo = fs
      .readdirSync(path.join(RAIZ, "supabase/migrations"))
      .find((nome) => nome.endsWith("_anexo_de_100_mb_nos_buckets.sql"));
    expect(arquivo, "migration do teto de 100 MB não existe").toBeTruthy();
    const sql = ler(`supabase/migrations/${arquivo}`);
    expect(sql).toContain("set file_size_limit = 104857600");
    for (const bucket of BUCKETS) expect(sql).toContain(`'${bucket}'`);
    expect(sql).toContain("tamanho <= 104857600");
  });
});

describe("#5305 — o WhatsApp tem teto MENOR, e a rota recusa antes do upload", () => {
  it("vídeo, imagem e áudio param em 16 MB; documento vai ao teto do CRM", () => {
    expect(TETO_DO_WHATSAPP_POR_TIPO.video).toBe(16 * MB);
    expect(TETO_DO_WHATSAPP_POR_TIPO.image).toBe(16 * MB);
    expect(TETO_DO_WHATSAPP_POR_TIPO.audio).toBe(16 * MB);
    expect(TETO_DO_WHATSAPP_POR_TIPO.document).toBe(MAX_MEDIA_BYTES);

    expect(recusaDoEnvioPeloWhatsApp("video", 16 * MB)).toBeNull();
    expect(recusaDoEnvioPeloWhatsApp("video", 16 * MB + 1)).toBe(MENSAGEM_DE_LIMITE_DO_CANAL);
    expect(recusaDoEnvioPeloWhatsApp("document", 99 * MB)).toBeNull();
  });

  it("a rota de mídia do inbox aplica a régua do canal e responde 413", () => {
    const rota = ler("app/api/v1/conversations/[id]/media/route.ts");
    expect(rota).toContain("recusaDoEnvioPeloWhatsApp(verdict.kind, file.size)");
    expect(rota).toContain('fail("payload_too_large", t(MENSAGEM_DE_LIMITE_DO_CANAL), 413');
  });

  it("a tela recusa antes de enfileirar — não sobe para falhar no envio", () => {
    const composer = ler("components/inbox/Composer.tsx");
    expect(composer).toContain("recusaDeAnexoGrande(file.size)");
    expect(composer.indexOf("recusaDeAnexoGrande(file.size)")).toBeLessThan(
      composer.indexOf("setPendingFiles(files);", composer.indexOf("function escolherArquivos")),
    );
  });
});
