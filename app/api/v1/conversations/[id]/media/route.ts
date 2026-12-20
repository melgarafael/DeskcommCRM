import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/conversations/[id]/media — upload outbound (multipart).
 * Storage-first: sobe pro bucket whatsapp-media; o envio da mensagem
 * referencia o storage_path (o WAHA recebe signed URL, nunca base64).
 *
 * A REGRA do upload (posse da conversa, allowlist de mime, transcrição da nota
 * de voz, caminho no bucket) mora em `lib/messaging/media/upload-da-conversa.ts`
 * desde a #5836: a ferramenta `crm_upload_conversation_media` do MCP é a segunda
 * porta para o MESMO objeto, e duas cópias da regra divergiriam. Aqui fica só o
 * que é HTTP: auth, teto de corpo, multipart e o status de cada recusa.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";
import {
  conferirConversaDaOrganizacao,
  gravarMidiaDaConversa,
  statusHttpDaRecusaDeMidia,
} from "@/lib/messaging/media/upload-da-conversa";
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
  // O client vem de `authz`, não de `createClient()`: no ramo do token NÃO HÁ
  // cookie de sessão, então um client de sessão seria anônimo e a RLS devolveria
  // zero linha — a conversa existente viraria 404 e o upload por token, que é a
  // capacidade que este PR entrega, nunca funcionaria. Quem protege aqui é o
  // filtro explícito de `organization_id` da regra compartilhada, que vale nos
  // dois ramos.
  const supabase = authz.supabase;

  // A posse da conversa vem ANTES do corpo: um pedido sem conversa (ou com a
  // conversa de outra organização) não deve nem ler a multipart — e a ordem das
  // recusas é a de sempre (404 antes de 422). A regra é a mesma que a ferramenta
  // do MCP consome.
  const posse = await conferirConversaDaOrganizacao(supabase, {
    organizationId: authz.organizationId,
    conversationId,
    traduzir: t,
  });
  if (!posse.ok) {
    return fail(posse.code, posse.message, statusHttpDaRecusaDeMidia(posse.code), { requestId });
  }

  // Guard de DoS: o corpo nunca passa do teto, nem sem Content-Length. 1MB de
  // slack pro overhead de multipart; o check autoritativo continua o file.size.
  const corpo = await lerCorpoComTeto(req, MAX_MEDIA_BYTES + 1_048_576, {
    requestId,
    idioma: authz.idioma ?? IDIOMA_PADRAO,
    acimaDoTeto: t("Arquivo acima de 50MB."),
  });
  if (!corpo.ok) return corpo.response;
  const form = await corpo.corpo.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return fail("validation_failed", t("Campo 'file' (multipart) obrigatório."), 422, { requestId });
  }

  // A marca do gravador do composer (F2): "isto é nota de voz". Só com ela o
  // AAC do iPhone vira opus — sem ela, um m4a enviado por token segue intacto.
  const marca = z.literal("1").nullable().safeParse(form?.get("nota_de_voz") ?? null);
  if (!marca.success) {
    return fail("validation_failed", t("Campo 'nota_de_voz' inválido."), 422, { requestId });
  }
  const notaDeVoz = marca.data === "1";

  // A marca do menu "+ › Documento" (#6439): o molde é o `nota_de_voz` acima.
  // Só com ela o upload aceita tipo fora da allowlist (recusa curta); sem ela
  // — arrastar, colar, token, MCP — a regra é a da `main`.
  const marcaDocumento = z.literal("1").nullable().safeParse(form?.get("como_documento") ?? null);
  if (!marcaDocumento.success) {
    return fail("validation_failed", t("Campo 'como_documento' inválido."), 422, { requestId });
  }
  const comoDocumento = marcaDocumento.data === "1";

  const bruto = Buffer.from(await file.arrayBuffer());

  // Daqui para baixo é a MESMA função que a ferramenta do MCP chama. Nota de
  // voz gravada no browser sai em `webm` (o Chrome não grava ogg), e o canal
  // oficial recusa depois de aceitar — `131053 Media upload error`, que culpa a
  // URL quando o problema é o container. A conversão para um container que todo
  // canal aceita acontece na função compartilhada, e falha devolve o original.
  // A posse já foi conferida acima; gravar não consulta o banco de novo.
  const resultado = await gravarMidiaDaConversa({
    organizationId: authz.organizationId,
    conversationId,
    bytes: bruto,
    mime: file.type || "application/octet-stream",
    filename: file.name,
    notaDeVoz,
    comoDocumento,
    traduzir: t,
  });
  if (!resultado.ok) {
    return fail(resultado.code, resultado.message, statusHttpDaRecusaDeMidia(resultado.code), {
      requestId,
    });
  }

  const { midia } = resultado;
  return ok(
    {
      storage_path: midia.storagePath,
      // O nome como a pessoa o escolheu (#4457). O caminho acima é aleatório de
      // propósito; sem devolver o original aqui, o envio só tinha o basename
      // para mandar ao WhatsApp — e o cliente recebia `out-3f9a2b.pdf`. Lido do
      // `File`, que é a última ponta que ainda o conhece, e passado pela mesma
      // guarda da ingestão (`nomeDeArquivoLimpo`: sem invisíveis, com teto).
      media_filename: midia.filename,
      // O mime e o tamanho do arquivo QUE FOI GUARDADO, não os que chegaram.
      // Devolver o original seria mandar o canal buscar um `webm` que já não
      // existe — o mesmo defeito, um passo adiante.
      media_mime: midia.mime,
      media_size_bytes: midia.sizeBytes,
      kind: midia.kind,
    },
    { requestId },
  );
}
