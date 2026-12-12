/**
 * GET /api/v1/profile/avatar/{id} — serve a foto de perfil.
 *
 * ─── Por que existe (issue #6002) ───────────────────────────────────────────
 *
 * O bucket `profile-avatars` é PRIVADO: a tela não pode apontar para o objeto
 * direto. E mesmo que pudesse, a URL do Storage é outro origin — o CSP da
 * instalação (`img-src 'self' data: blob:`, `next.config.ts`) bloquearia a
 * imagem. Esta rota devolve o binário do PRÓPRIO app, então o `<img>` do
 * `UserMenu` funciona sem afrouxar o CSP.
 *
 * ─── Binário, e não 307 para URL assinada ───────────────────────────────────
 *
 * A foto de contato (`app/api/v1/contacts/[id]/avatar`) redireciona porque o
 * browser baixa do Storage e o app não vira proxy de imagem em lista com 40
 * rostos. Aqui é o contrário: o bucket é privado e de um só dono, cada avatar é
 * buscado pelo `UserMenu`, e um `307` para `storage.../object/sign/...` seria
 * OUTRO origin — bloqueado pelo mesmo CSP que esta rota existe para respeitar.
 * Redirecionar não resolveria nada, então o binário sai daqui.
 *
 * ─── Autenticação ───────────────────────────────────────────────────────────
 *
 * Sessão obrigatória: o avatar só é mostrado dentro do app. O id é
 * `<usuário>.<arquivo>` e não é enumerável (dois uuid v4), mas quem lê NÃO é
 * restringido ao dono de propósito — a foto aparece para os colegas de equipe
 * nas listas, e uma checagem de organização por imagem custaria um SELECT por
 * `<img>` em toda tela. O arquivo não carrega dado do negócio: é a foto que a
 * própria pessoa escolheu mostrar.
 *
 * ─── Cache ──────────────────────────────────────────────────────────────────
 *
 * `private, max-age=300` — o cache é do NAVEGADOR, nunca de um proxy/CDN
 * compartilhado (a autorização é por sessão). 5 minutos porque o id muda a cada
 * troca (`<uuid>` novo no caminho): a foto nova tem URL nova, então um cache
 * curto não atrasa atualização nenhuma e poupa o Storage de refetch a cada
 * render do menu.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { comIdDaRequisicao, fail } from "@/lib/api/wrappers";
import { loadAuthUser } from "@/lib/auth/server";
import {
  BUCKET_DO_AVATAR_DO_PERFIL,
  caminhoDoAvatar,
  lerIdPublicoDoAvatar,
} from "@/lib/profile/avatar";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const CACHE_DO_NAVEGADOR_SEGUNDOS = 300;

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await ctx.params;

  // Formato ANTES do Storage: id malformado nunca vira caminho (`../` não passa
  // na regex), e o 404 não distingue "não existe" de "não é um id".
  const alvo = lerIdPublicoDoAvatar(id);
  if (!alvo) {
    return fail("not_found", "Foto não encontrada.", 404, { requestId });
  }

  const user = await loadAuthUser();
  if (!user) {
    return fail("unauthenticated", "Faça login para ver a foto.", 401, { requestId });
  }

  const caminho = caminhoDoAvatar(alvo.userId, alvo.arquivoId);
  const { data, error } = await createAdminClient()
    .storage.from(BUCKET_DO_AVATAR_DO_PERFIL)
    .download(caminho);

  if (error || !data) {
    // 404 e não erro: "sem foto" é o estado normal de quem nunca subiu uma, e o
    // `<AvatarFallback>` das iniciais assume sozinho.
    if (error && error.message && !/not found|object not found/i.test(error.message)) {
      logger.warn("[profile/avatar] leitura falhou", { requestId, detalhe: error.message });
    }
    return fail("not_found", "Foto não encontrada.", 404, { requestId });
  }

  const bytes = new Uint8Array(await data.arrayBuffer());
  const tipo = data.type && data.type.startsWith("image/") ? data.type : "application/octet-stream";

  return comIdDaRequisicao(
    new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": tipo,
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": `private, max-age=${CACHE_DO_NAVEGADOR_SEGUNDOS}`,
        // O arquivo é de quem subiu: nada de sniffing do navegador por cima do
        // `content-type` que o Storage gravou no upload.
        "X-Content-Type-Options": "nosniff",
      },
    }),
    requestId,
  );
}
