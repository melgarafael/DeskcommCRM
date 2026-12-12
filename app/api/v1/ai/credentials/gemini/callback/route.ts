/**
 * GET /api/v1/ai/credentials/gemini/callback — a volta do consentimento.
 *
 * A ordem é contrato, e cada passo tem motivo:
 *
 * 1. `error` ANTES de tudo: quem clicou "cancelar" no Google desistiu, e isso
 *    não é falha nossa.
 * 2. `state` do cookie ANTES do código: `code` do Google é de uso único, então
 *    gastá-lo antes de saber que o retorno é nosso queimaria a tentativa
 *    legítima e mandaria o diagnóstico para o Google em vez de para cá.
 * 3. Troca, depois `loadCodeAssist` (é ele que dá o `project` do envelope), e só
 *    então grava — a cifra acontece dentro de `guardarLoginGemini`.
 *
 * Retorno de NAVEGADOR: todo desfecho volta para a tela com `?ok=`/`?erro=`,
 * nunca JSON.
 */
import { NextResponse, type NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import { guardarLoginGemini } from "@/lib/ai/credenciais/login-gemini";
import {
  corpoDaTroca,
  ENDPOINT_CODE_ASSIST,
  ENDPOINT_DE_TOKEN,
  instanteDeExpiracao,
  lerConfigDoGeminiCodeAssist,
  lerProjetoDeLoadCodeAssist,
  type TokensDoGemini,
} from "@/lib/ai/pontos/gemini-code-assist";

export const dynamic = "force-dynamic";

const COOKIE_DO_ESTADO = "gcm_estado";
const COOKIE_DO_VERIFIER = "gcm_verifier";

function voltar(req: NextRequest, consulta: string): NextResponse {
  return NextResponse.redirect(new URL(`/app/ai/credentials?${consulta}`, req.url));
}

export async function GET(req: NextRequest): Promise<Response> {
  const authz = await requireRole("admin", {
    requestId: crypto.randomUUID(),
    resource: "ai_credentials",
  });
  if (!authz.ok) return authz.response;

  const params = req.nextUrl.searchParams;
  if (params.get("error")) return voltar(req, "erro=gemini_cancelado");

  const estadoDoCookie = req.cookies.get(COOKIE_DO_ESTADO)?.value ?? null;
  const verifier = req.cookies.get(COOKIE_DO_VERIFIER)?.value ?? null;
  const estado = params.get("state");
  if (!estadoDoCookie || !verifier || !estado || estado !== estadoDoCookie) {
    return voltar(req, "erro=gemini_estado_invalido");
  }

  const codigo = params.get("code");
  if (!codigo) return voltar(req, "erro=gemini_sem_codigo");

  const config = lerConfigDoGeminiCodeAssist(process.env, req.nextUrl.origin);
  if (config === null) return voltar(req, "erro=gemini_sem_configuracao");

  try {
    const troca = await fetch(ENDPOINT_DE_TOKEN, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(corpoDaTroca({ config, code: codigo, codeVerifier: verifier })),
    });
    if (!troca.ok) return voltar(req, `erro=gemini_troca_${troca.status}`);
    const corpo = (await troca.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };
    if (typeof corpo.access_token !== "string" || typeof corpo.refresh_token !== "string") {
      // Sem refresh_token a conta reconectaria em uma hora. A causa é o
      // consentimento ter vindo sem `prompt=consent` — defeito nosso, e a
      // mensagem diz isso em vez de "erro desconhecido".
      return voltar(req, "erro=gemini_sem_refresh");
    }

    const projeto = await descobrirProjeto(corpo.access_token);
    const tokens: TokensDoGemini = {
      access_token: corpo.access_token,
      refresh_token: corpo.refresh_token,
      expires_at: instanteDeExpiracao(corpo.expires_in),
      projeto,
      scopes: (corpo.scope ?? "").split(" ").filter((s) => s !== ""),
    };

    const r = await guardarLoginGemini({
      admin: (await import("@/lib/supabase/admin")).createAdminClient(),
      orgId: authz.org.orgId,
      userId: authz.user.id,
      tokens,
    });
    if (!r.ok) return voltar(req, `erro=gemini_gravacao_${r.motivo}`);

    const resposta = voltar(req, "ok=gemini");
    resposta.cookies.delete(COOKIE_DO_ESTADO);
    resposta.cookies.delete(COOKIE_DO_VERIFIER);
    return resposta;
  } catch {
    return voltar(req, "erro=gemini_falha");
  }
}

/** O projeto do Code Assist: sem ele o envelope é recusado pelo backend. */
async function descobrirProjeto(accessToken: string): Promise<string | null> {
  try {
    const resposta = await fetch(`${ENDPOINT_CODE_ASSIST}/v1internal:loadCodeAssist`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ metadata: { pluginType: "GEMINI_CLI" } }),
    });
    if (!resposta.ok) return null;
    return lerProjetoDeLoadCodeAssist(await resposta.json());
  } catch {
    return null;
  }
}
