/**
 * GET /api/v1/ai/credentials/gemini/iniciar — começa o consentimento do Google.
 *
 * Por que rota e não server action: o navegador precisa SAIR da aplicação para
 * accounts.google.com, e um `redirect` de servidor preserva o que precisa
 * voltar — o `state` assinado e os dois cookies de ida — antes de a pessoa
 * consentir.
 *
 * `state` e `code_verifier` ficam em cookie httpOnly de 10 minutos. Guardar o
 * verifier fora do navegador exigiria uma tabela de sessões para uma janela de
 * minutos; o cookie é o mesmo mecanismo que a Agenda usa e não sobrevive ao uso.
 *
 * ─── Por que o `state` é ASSINADO, e não um nonce solto ─────────────────────
 *
 * A volta do consentimento é navegação vinda de outro site, e o cookie de
 * sessão do produto é `sameSite: "strict"` (`lib/supabase/server.ts`): ele NÃO
 * viaja nessa volta. Um callback que releia a sessão responde 401 SEMPRE — foi
 * a classe medida em produção na v1.8.0 com o callback da agenda. Quem diz de
 * quem é a conta que acabou de ser autorizada é o `state` assinado
 * (`emitirEstado`, `lib/agenda/google/estado.ts`), que carrega organização e
 * pessoa com HMAC do `INTERNAL_SECRET` e prazo de dez minutos.
 *
 * E o `state` sozinho não basta: ele viaja na barra de endereços, no histórico
 * e no log do Google. O cookie de vínculo (`assinarVinculo`, cookie `Lax`)
 * prova que quem voltou é o MESMO navegador que saiu — quem planta um `state`
 * alheio não tem a assinatura dele.
 *
 * Sem `GOOGLE_CODE_ASSIST_CLIENT_ID` não há app OAuth do operador (o client do
 * Gemini CLI é de app instalado, com redirect de loopback) — a rota devolve a
 * tela com o erro nomeado, em vez de mandar a pessoa a um
 * `redirect_uri_mismatch`.
 */
import { createHash, randomBytes } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";

import { emitirEstado } from "@/lib/agenda/google/estado";
import { assinarVinculo, NOME_DO_VINCULO, VALIDADE_DO_VINCULO_S } from "@/lib/agenda/google/vinculo";
import {
  CAMINHO_DO_CALLBACK,
  lerConfigDoGeminiCodeAssist,
  urlDeAutorizacao,
  variaveisFaltando,
} from "@/lib/ai/pontos/gemini-code-assist";
import { comIdDaRequisicao } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { env } from "@/lib/env";
import { cookieSecure } from "@/lib/supabase/cookie-secure";

export const dynamic = "force-dynamic";

/** O verifier de PKCE — o único segredo que precisa voltar intacto do Google. */
const COOKIE_DO_VERIFIER = "gcm_verifier";

function voltar(req: NextRequest, consulta: string): NextResponse {
  return comIdDaRequisicao(
    NextResponse.redirect(new URL(`/app/ai/credentials?${consulta}`, req.url)),
    req,
  );
}

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function GET(req: NextRequest): Promise<Response> {
  const authz = await requireRole("admin", {
    requestId: req.headers.get("x-request-id") ?? crypto.randomUUID(),
    resource: "ai_credentials",
  });
  if (!authz.ok) return authz.response;

  const config = lerConfigDoGeminiCodeAssist(process.env, req.nextUrl.origin);
  if (config === null) {
    const faltando = variaveisFaltando(process.env, req.nextUrl.origin).join(",");
    return voltar(req, `erro=gemini_sem_configuracao&faltando=${faltando}`);
  }

  const verifier = base64url(randomBytes(32));
  const desafio = base64url(createHash("sha256").update(verifier).digest());
  const nonce = base64url(randomBytes(16));

  // O `state` é a identidade de quem volta. Sem segredo de servidor ele não é
  // emitido — recusar aqui é melhor que sair e voltar para um 401 sem nome.
  let estado: string;
  try {
    estado = emitirEstado(
      { organizationId: authz.org.orgId, userId: authz.user.id },
      { segredo: env.INTERNAL_SECRET, agora: new Date(), nonce },
    );
  } catch {
    return voltar(req, "erro=gemini_sem_segredo");
  }

  const destino = urlDeAutorizacao({
    config,
    state: estado,
    codeChallenge: desafio,
    loginHint: authz.user.email ?? null,
  });

  const resposta = comIdDaRequisicao(NextResponse.redirect(destino), req);
  resposta.cookies.set(COOKIE_DO_VERIFIER, verifier, {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: "lax",
    path: CAMINHO_DO_CALLBACK,
    maxAge: VALIDADE_DO_VINCULO_S,
  });
  // `lax` de propósito: é o que viaja na volta do consentimento (ver `vinculo.ts`).
  resposta.cookies.set(NOME_DO_VINCULO, assinarVinculo(nonce, env.INTERNAL_SECRET), {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: "lax",
    path: CAMINHO_DO_CALLBACK,
    maxAge: VALIDADE_DO_VINCULO_S,
  });
  return resposta;
}
