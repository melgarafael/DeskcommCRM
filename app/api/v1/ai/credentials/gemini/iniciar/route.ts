/**
 * GET /api/v1/ai/credentials/gemini/iniciar — começa o consentimento do Google.
 *
 * Por que rota e não server action: o navegador precisa SAIR da aplicação para
 * accounts.google.com, e um `redirect` de servidor preserva o `state` em cookie
 * httpOnly no caminho de ida e volta — a server action devolveria para a tela
 * antes de a pessoa consentir.
 *
 * O `state` e o `code_verifier` vão em cookie httpOnly de 10 minutos. Guardar o
 * verifier fora do navegador exigiria uma tabela de sessões para uma janela de
 * minutos; o cookie é o mesmo mecanismo que a Agenda usa e não sobrevive ao uso.
 *
 * Sem `GOOGLE_CODE_ASSIST_CLIENT_ID` não há app OAuth do operador (o client do
 * Gemini CLI é de app instalado, com redirect de loopback) — a rota devolve a
 * tela com o erro nomeado, em vez de mandar a pessoa a um
 * `redirect_uri_mismatch`.
 */
import { createHash, randomBytes } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import {
  lerConfigDoGeminiCodeAssist,
  urlDeAutorizacao,
  variaveisFaltando,
} from "@/lib/ai/pontos/gemini-code-assist";

export const dynamic = "force-dynamic";

const COOKIE_DO_ESTADO = "gcm_estado";
const COOKIE_DO_VERIFIER = "gcm_verifier";
const VALIDADE_EM_SEGUNDOS = 600;

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function GET(req: NextRequest): Promise<Response> {
  const authz = await requireRole("admin", {
    requestId: crypto.randomUUID(),
    resource: "ai_credentials",
  });
  if (!authz.ok) return authz.response;

  const config = lerConfigDoGeminiCodeAssist(process.env, req.nextUrl.origin);
  if (config === null) {
    const faltando = variaveisFaltando(process.env, req.nextUrl.origin).join(",");
    return NextResponse.redirect(
      new URL(`/app/ai/credentials?erro=gemini_sem_configuracao&faltando=${faltando}`, req.url),
    );
  }

  const verifier = base64url(randomBytes(32));
  const desafio = base64url(createHash("sha256").update(verifier).digest());
  const estado = base64url(randomBytes(16));

  const destino = urlDeAutorizacao({
    config,
    state: estado,
    codeChallenge: desafio,
    loginHint: authz.user.email ?? null,
  });

  const resposta = NextResponse.redirect(destino);
  for (const [nome, valor] of [
    [COOKIE_DO_ESTADO, estado],
    [COOKIE_DO_VERIFIER, verifier],
  ] as const) {
    resposta.cookies.set(nome, valor, {
      httpOnly: true,
      secure: req.nextUrl.protocol === "https:",
      sameSite: "lax",
      path: "/api/v1/ai/credentials/gemini",
      maxAge: VALIDADE_EM_SEGUNDOS,
    });
  }
  return resposta;
}
