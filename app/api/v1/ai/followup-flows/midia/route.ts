import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/ai/followup-flows/midia — sobe o arquivo anexado ao PASSO do
 * follow-up (#5277, item 1), multipart `file`. GET assina o arquivo já anexado,
 * para a tela mostrar a prévia do passo salvo.
 *
 * ── O que já existia, e o que esta rota acrescenta ──────────────────────────
 *
 * O passo de mensagem manda imagem, vídeo, áudio ou documento com o texto como
 * legenda desde a #2734/#2972 — mas o campo da tela era uma URL, e o próprio
 * código dizia que o upload não existia nesta fatia (`ActionForm.tsx`). Quem não
 * tinha o arquivo publicado em algum lugar não configurava o passo.
 *
 * ── A régua é UMA, e é a do ENVIO ───────────────────────────────────────────
 *
 * Esta rota não tem tabela de MIME nem número de 16 MB próprio: ela chama
 * `tipoDaMidiaDoPasso` e `tamanhoDaMidiaDoPassoAceito`
 * (`lib/followup/midia-do-passo.ts`), que chamam `classificarMidiaComLegenda` —
 * a mesma função que `followup-turn.ts` e `enviar-texto-fixo.ts` usam para
 * decidir o que sai. Uma segunda cópia da regra aqui divergiria do envio na
 * primeira mudança, e a tela prometeria um arquivo que o canal recusa.
 *
 * ── O caminho é gerado AQUI, e o passo guarda o CAMINHO ─────────────────────
 *
 * `{org}/followups/<uuid>.<ext>` no bucket privado `whatsapp-media` — o mesmo da
 * mídia das Respostas rápidas (#5764) e do atendimento. O `{org}` é o da
 * AUTORIZAÇÃO, nunca do corpo. A resposta traz o caminho (o que o grafo guarda)
 * e uma URL assinada curta só para a PRÉVIA: gravar a URL assinada no passo
 * deixaria a mídia morta no primeiro dia de espera do follow-up.
 *
 * ── Por que `manager` ──────────────────────────────────────────────────────
 *
 * Quem monta o fluxo já precisa de `manager` para publicá-lo
 * (`followup-flows/:id/publish`). O upload não é mais permissivo que a tela que
 * ele serve.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import {
  BUCKET_DA_MIDIA_DO_PASSO,
  VALIDADE_DA_URL_DA_MIDIA_DO_PASSO_S,
  caminhoDaMidiaDoPasso,
  extensaoDoNome,
  midiaDoPassoPertenceAOrganizacao,
  tamanhoDaMidiaDoPassoAceito,
  tamanhoMaximoDaMidiaDoPasso,
  tipoDaMidiaDoPasso,
} from "@/lib/followup/midia-do-passo";
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Folga do envelope multipart sobre o teto do arquivo. */
const FOLGA_DO_ENVELOPE = 1_048_576;

const headers = { "Cache-Control": "no-store" };

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "followup_flows" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const corpo = await lerCorpoComTeto(req, MAX_MEDIA_BYTES + FOLGA_DO_ENVELOPE, {
    requestId,
    idioma: authz.user.idioma,
    headers,
    acimaDoTeto: t(
      "O arquivo passa do limite de 50 MB do passo do follow-up.",
    ),
  });
  if (!corpo.ok) return corpo.response;

  const form = await corpo.corpo.formData().catch(() => null);
  if (!form) {
    return fail("validation_failed", t("Requisição multipart inválida."), 400, { requestId, headers });
  }

  const file = form.get("file");
  // POR FORMA, e não `instanceof File`: há três construtores de File em jogo
  // (undici no runtime do Next, jsdom na suíte, o navegador), e `instanceof`
  // compara contra o realm. O que a rota usa é `arrayBuffer()` e `size`.
  const pareceArquivo =
    typeof file === "object" &&
    file !== null &&
    typeof (file as { arrayBuffer?: unknown }).arrayBuffer === "function" &&
    typeof (file as { size?: unknown }).size === "number";
  if (!pareceArquivo) {
    return fail("validation_failed", t("Escolha o arquivo que vai junto deste passo."), 422, {
      requestId,
      headers,
    });
  }
  const escolhido = file as unknown as File;

  const extensao = extensaoDoNome(escolhido.name);
  if (!extensao) {
    // Sem extensão o caminho no bucket não teria a forma que a leitura confere
    // (`FORMA_DO_ARQUIVO`), e o passo nasceria com um anexo que o envio não
    // consegue assinar.
    return fail(
      "validation_failed",
      t("O arquivo precisa ter uma extensão (por exemplo .png, .mp4 ou .pdf)."),
      422,
      { requestId, headers },
    );
  }

  const caminho = caminhoDaMidiaDoPasso(orgId, randomUUID(), extensao);
  if (!caminho) {
    return fail("validation_failed", t("O arquivo precisa ter uma extensão conhecida."), 422, {
      requestId,
      headers,
    });
  }

  const tipo = tipoDaMidiaDoPasso(caminho, escolhido.type);
  if (!tipo.ok) {
    return fail("unsupported_media_type", tipo.motivo, 415, {
      requestId,
      headers,
      details: { content_type_declarado: escolhido.type || null, extensao },
    });
  }

  const tamanho = tamanhoDaMidiaDoPassoAceito(tipo.type, escolhido.size);
  if (!tamanho.ok) {
    return fail("payload_too_large", tamanho.motivo, 413, {
      requestId,
      headers,
      details: {
        tamanho: escolhido.size,
        maximo: tamanhoMaximoDaMidiaDoPasso(tipo.type),
      },
    });
  }

  const bytes = new Uint8Array(await escolhido.arrayBuffer());
  const admin = createAdminClient();
  const { error: erroUpload } = await admin.storage
    .from(BUCKET_DA_MIDIA_DO_PASSO)
    .upload(caminho, bytes, { contentType: tipo.mime, upsert: false });
  if (erroUpload) {
    logger.error("[followup/midia] upload falhou", { detalhe: erroUpload.message, requestId });
    return fail("internal_error", t("Não foi possível guardar o arquivo do passo."), 500, {
      requestId,
      headers,
    });
  }

  // URL assinada CURTA, só para a prévia da tela. O grafo guarda o `storage_path`;
  // a URL do envio é assinada de novo na hora do disparo.
  const { data: assinada } = await admin.storage
    .from(BUCKET_DA_MIDIA_DO_PASSO)
    .createSignedUrl(caminho, VALIDADE_DA_URL_DA_MIDIA_DO_PASSO_S);

  return ok(
    {
      midia: {
        storage_path: caminho,
        media_mime: tipo.mime,
        media_size_bytes: escolhido.size,
      },
      nome: escolhido.name,
      url: assinada?.signedUrl?.trim() || null,
    },
    { status: 201, requestId, headers },
  );
}

/**
 * GET /api/v1/ai/followup-flows/midia?caminho=<caminho> — a prévia do anexo já
 * gravado.
 *
 * O bucket é privado e o navegador não tem como assinar nada: a tela pede a URL
 * curta aqui. A posse é conferida ANTES de assinar — caminho de outra empresa
 * não vira URL nesta sessão.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "followup_flows" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const caminho = (req.nextUrl.searchParams.get("caminho") ?? "").trim();
  if (!midiaDoPassoPertenceAOrganizacao(caminho, authz.org.orgId)) {
    return fail("not_found", t("Arquivo não encontrado."), 404, { requestId, headers });
  }

  const { data, error } = await createAdminClient()
    .storage.from(BUCKET_DA_MIDIA_DO_PASSO)
    .createSignedUrl(caminho, VALIDADE_DA_URL_DA_MIDIA_DO_PASSO_S);
  if (error || !data?.signedUrl) {
    return fail("not_found", t("Arquivo não encontrado."), 404, { requestId, headers });
  }

  return ok({ url: data.signedUrl.trim() }, { requestId, headers });
}
