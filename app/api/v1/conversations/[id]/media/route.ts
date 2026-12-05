import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/conversations/[id]/media — upload outbound (multipart).
 * Storage-first: sobe pro bucket whatsapp-media; o envio da mensagem
 * referencia o storage_path (o WAHA recebe signed URL, nunca base64).
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { extFromMime, MAX_MEDIA_BYTES, MENSAGEM_ACIMA_DO_TETO } from "@/lib/messaging/media/types";
import { nomeDeArquivoLimpo } from "@/lib/messaging/media/nome-de-arquivo";
import { validateOutboundMedia } from "@/lib/messaging/media/upload-validation";
import {
  MENSAGEM_DE_LIMITE_DO_CANAL,
  recusaDoEnvioPeloWhatsApp,
  TETO_DO_WHATSAPP_POR_TIPO,
} from "@/lib/waha/limites-de-envio";
import { transcodificarNotaDeVoz } from "@/lib/messaging/media/voice-transcode";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id: conversationId } = await ctx.params;

  // spec 13 §4: escrita é agent+ (viewer é read-only). Esta rota era a ÚNICA de
  // escrita em conversations/[id]/* sem o gate — e como a policy de SELECT deixa
  // o viewer enxergar toda conversa da org, o papel mais fraco do tenant tinha
  // escrita irrestrita no bucket (50 MB por arquivo, com service_role). A irmã
  // claim/route.ts:35 é o modelo literal.
  // Sessão de navegador OU token de servidor: é o primeiro passo do envio de
  // mídia, e quem envia por token precisa subir o arquivo antes de mandar.
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "conversation_media",
    role: "agent",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;
  // Rota que aceita Bearer (PUBLIC_PATHS): o que não for contado aqui não é
  // contado em lugar nenhum — mesmo teto das irmãs que já aplicam sobre
  // resolveAuthDual. Upstream de mídia é exatamente o tipo de escrita em laço
  // que o teto existe para conter (cada upload sobe arquivo de até 50 MB).
  const teto = await tetoDeEscritaDoToken(authz, "conversation_media", requestId);
  if (teto) return teto;
  // O ramo do token não carrega idioma de usuário: cai no padrão do produto.
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);
  const activeOrg = { orgId: authz.organizationId };
  // O client vem de `authz`, não de `createClient()`: no ramo do token NÃO HÁ
  // cookie de sessão, então um client de sessão seria anônimo e a RLS devolveria
  // zero linha — a conversa existente viraria 404 e o upload por token, que é a
  // capacidade que este PR entrega, nunca funcionaria. Quem protege aqui é o
  // filtro explícito de `organization_id` logo abaixo, que vale nos dois ramos.
  const supabase = authz.supabase;

  // RLS (no ramo da sessão) + filtro explícito: a conversa precisa ser da org ativa.
  const { data: conv, error: convErr } = await supabase
    .from("conversations")
    .select("id")
    .eq("id", conversationId)
    .eq("organization_id", activeOrg.orgId)
    .maybeSingle();
  if (convErr) return fail("internal_error", t("Erro ao validar conversa."), 500, { requestId });
  if (!conv) return fail("not_found", t("Conversa não encontrada."), 404, { requestId });

  // Guard de DoS: o corpo nunca passa do teto, nem sem Content-Length. 1MB de
  // slack pro overhead de multipart; o check autoritativo continua o file.size.
  const corpo = await lerCorpoComTeto(req, MAX_MEDIA_BYTES + 1_048_576, {
    requestId,
    idioma: authz.idioma ?? IDIOMA_PADRAO,
    acimaDoTeto: t(MENSAGEM_ACIMA_DO_TETO),
  });
  if (!corpo.ok) return corpo.response;
  const form = await corpo.corpo.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return fail("validation_failed", t("Campo 'file' (multipart) obrigatório."), 422, { requestId });
  }

  const mime = file.type || "application/octet-stream";
  const verdict = validateOutboundMedia(mime, file.size);
  if (!verdict.ok) {
    const status = verdict.code === "payload_too_large" ? 413 : verdict.code === "unsupported_media_type" ? 415 : 422;
    return fail(verdict.code, verdict.message, status, { requestId });
  }

  // O teto do CANAL (#5305): o arquivo cabe no CRM, mas o WhatsApp não envia
  // este tipo neste tamanho. Recusar AGORA — antes do upload no bucket — é o que
  // impede a bolha com ✓ numa mensagem que o WAHA recusaria depois de baixar o
  // arquivo inteiro. `document` passa: o teto do canal para documento é o mesmo
  // do CRM.
  const recusaDoCanal = recusaDoEnvioPeloWhatsApp(verdict.kind, file.size);
  if (recusaDoCanal) {
    return fail("payload_too_large", t(MENSAGEM_DE_LIMITE_DO_CANAL), 413, {
      requestId,
      details: { canal: "whatsapp", teto_bytes: TETO_DO_WHATSAPP_POR_TIPO[verdict.kind] },
    });
  }

  // A marca do gravador do composer (F2): "isto é nota de voz". Só com ela o
  // AAC do iPhone vira opus — sem ela, um m4a enviado por token segue intacto.
  const marca = z.literal("1").nullable().safeParse(form?.get("nota_de_voz") ?? null);
  if (!marca.success) {
    return fail("validation_failed", t("Campo 'nota_de_voz' inválido."), 422, { requestId });
  }
  const notaDeVoz = marca.data === "1";

  const bruto = Buffer.from(await file.arrayBuffer());

  // Nota de voz gravada no browser sai em `webm` (o Chrome não grava ogg), e o
  // canal oficial recusa depois de aceitar — `131053 Media upload error`, que
  // culpa a URL quando o problema é o container. Converter AQUI faz todo canal
  // receber um arquivo válido, e o mesmo áudio poder ser reenviado depois sem
  // repetir o trabalho. Falha devolve o original: o canal que converte sozinho
  // continua funcionando como sempre.
  const audio = await transcodificarNotaDeVoz({ buffer: bruto, mime, notaDeVoz });
  const mimeFinal = audio.mime;
  const buffer = audio.buffer;

  const storagePath = `${activeOrg.orgId}/${conversationId}/out-${randomUUID()}.${extFromMime(mimeFinal)}`;
  const admin = createAdminClient();
  const { error: upErr } = await admin.storage
    .from("whatsapp-media")
    .upload(storagePath, buffer, { contentType: mimeFinal, upsert: false });
  if (upErr) {
    console.error("[conversations.media] upload failed", upErr.message);
    return fail("internal_error", t("Erro ao subir o arquivo."), 500, { requestId });
  }

  return ok(
    {
      storage_path: storagePath,
      // O nome como a pessoa o escolheu (#4457). O caminho acima é aleatório de
      // propósito; sem devolver o original aqui, o envio só tinha o basename
      // para mandar ao WhatsApp — e o cliente recebia `out-3f9a2b.pdf`. Lido do
      // `File`, que é a última ponta que ainda o conhece, e passado pela mesma
      // guarda da ingestão (`nomeDeArquivoLimpo`: sem invisíveis, com teto).
      media_filename: nomeDeArquivoLimpo(file.name),
      // O mime e o tamanho do arquivo QUE FOI GUARDADO, não os que chegaram.
      // Devolver o original seria mandar o canal buscar um `webm` que já não
      // existe — o mesmo defeito, um passo adiante.
      media_mime: mimeFinal,
      media_size_bytes: buffer.length,
      kind: verdict.kind,
    },
    { requestId },
  );
}
