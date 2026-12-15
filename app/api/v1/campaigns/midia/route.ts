/**
 * POST /api/v1/campaigns/midia — sobe a mídia da campanha por QR (#5310),
 * multipart `file`.
 *
 * Mesma doutrina da rota da Prospecção, porque a régua é a mesma:
 *
 *   · o TIPO sai dos BYTES (`farejarArquivoDaAbordagem`), nunca do
 *     `content-type` declarado;
 *   · TAMANHO e tipo são decididos por `classificarMidiaDaAbordagem` — a função
 *     do schema, do worker e da tela, sem allowlist paralela;
 *   · o caminho é `{org}/campaigns/<uuid>.<ext>` no bucket `whatsapp-media`, e
 *     é `{org}` da AUTORIZAÇÃO, nunca do corpo;
 *   · o descritor devolvido é exatamente o que a campanha guarda e o que
 *     `prepararMidiaDaCampanha` assina no envio.
 *
 * O arquivo é gravado com service role; a checagem de posse do caminho roda de
 * novo na gravação e no despacho (`conferirMidiaDaCampanha`), então um caminho
 * forjado pelo cliente não passa mesmo que a tela seja burlada.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";
import { descreverArquivoDaAbordagem } from "@/lib/prospecting/arquivo-da-abordagem";
import { BUCKET_DA_MIDIA_DA_CAMPANHA } from "@/lib/prospecting/midia-da-abordagem";
import { PASTA_DA_MIDIA_DA_CAMPANHA } from "@/lib/campanhas/midia";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireSupportWrite } from "@/lib/impersonate/support";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "campaigns" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  const corpo = await lerCorpoComTeto(req, MAX_MEDIA_BYTES + 1_048_576, {
    requestId,
    idioma: authz.user.idioma,
    acimaDoTeto: t("O arquivo passa do tamanho máximo aceito."),
  });
  if (!corpo.ok) return corpo.response;
  let form: FormData;
  try {
    form = await corpo.corpo.formData();
  } catch {
    return fail("validation_failed", t("Envie o arquivo como multipart/form-data."), 422, {
      requestId,
      headers,
    });
  }
  const arquivo = form.get("file");
  // POR FORMA, e não `instanceof File`: há três construtores de File em jogo
  // (undici no runtime, jsdom no teste, browser) e `instanceof` compara realm.
  const pareceArquivo =
    typeof arquivo === "object" &&
    arquivo !== null &&
    typeof (arquivo as { arrayBuffer?: unknown }).arrayBuffer === "function" &&
    typeof (arquivo as { size?: unknown }).size === "number";
  if (!pareceArquivo)
    return fail("validation_failed", t("Campo 'file' (multipart) obrigatório."), 422, {
      requestId,
      headers,
    });
  const enviado = arquivo as unknown as File;

  const bytes = new Uint8Array(await enviado.arrayBuffer());
  const descrito = descreverArquivoDaAbordagem({
    organizationId: orgId,
    id: randomUUID(),
    bytes,
    pasta: PASTA_DA_MIDIA_DA_CAMPANHA,
  });
  if (!descrito.ok)
    return fail(
      descrito.codigo,
      t(descrito.motivo),
      descrito.codigo === "unsupported_media_type" ? 415 : 422,
      { requestId, headers, details: { content_type_declarado: enviado.type || null } },
    );

  const { midia } = descrito;
  const admin = createAdminClient();
  const { error } = await admin.storage
    .from(BUCKET_DA_MIDIA_DA_CAMPANHA)
    .upload(midia.storage_path, Buffer.from(bytes), {
      contentType: midia.media_mime,
      upsert: false,
    });
  if (error) {
    logger.error("[campaigns/midia] falha ao guardar o arquivo", { requestId });
    return fail("internal_error", t("Não foi possível guardar o arquivo. Tente novamente."), 500, {
      requestId,
      headers,
    });
  }

  return ok({ midia, nome: enviado.name }, { status: 201, requestId, headers });
}
