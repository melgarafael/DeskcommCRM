/**
 * GET /api/v1/ai/credentials/gemini/callback — a volta do consentimento.
 *
 * A ordem é contrato, e cada passo tem motivo:
 *
 * 1. `error` ANTES de tudo: quem clicou "cancelar" no Google desistiu, e isso
 *    não é falha nossa.
 * 2. `state` assinado ANTES do código: `code` do Google é de uso único, então
 *    gastá-lo antes de saber que o retorno é nosso queimaria a tentativa
 *    legítima e mandaria o diagnóstico para o Google em vez de para cá.
 * 3. O VÍNCULO (cookie `Lax` com a assinatura do nonce) antes do código: prova
 *    que quem voltou é o mesmo navegador que saiu. Sem ele, um `state` copiado
 *    da barra de endereços de outra pessoa concluiria o fluxo no navegador de
 *    quem o copiou.
 * 4. Queima do nonce antes da troca: a chave primária de
 *    `calendar_oauth_nonces` é o próprio nonce, e a segunda apresentação viola
 *    a unicidade — é assim que o replay é recusado.
 * 5. Troca, depois `loadCodeAssist` (é ele que dá o `project` do envelope), e só
 *    então grava — a cifra acontece dentro de `guardarLoginGemini`.
 *
 * RETORNO DE NAVEGADOR: todo desfecho volta para a tela com `?ok=`/`?erro=`,
 * nunca JSON. É por isso que a rota está em `PUBLIC_PATHS`: o cookie de sessão
 * é `sameSite: "strict"` e não viaja numa navegação vinda de
 * `accounts.google.com` — a identidade que autoriza a gravação vem do `state`
 * assinado, não da sessão. Ver `lib/agenda/google/vinculo.ts` para a classe de
 * defeito que isso fecha (callback respondendo 401 em 100% das instalações).
 */
import { NextResponse, type NextRequest } from "next/server";

import { verificarEstado } from "@/lib/agenda/google/estado";
import { NOME_DO_VINCULO, vinculoConfere } from "@/lib/agenda/google/vinculo";
import { CAMINHO_DO_CALLBACK } from "@/lib/ai/pontos/gemini-code-assist";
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
import { comIdDaRequisicao } from "@/lib/api/wrappers";
import { env } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { cookieSecure } from "@/lib/supabase/cookie-secure";

export const dynamic = "force-dynamic";

const COOKIE_DO_VERIFIER = "gcm_verifier";

function voltar(req: NextRequest, consulta: string): NextResponse {
  return comIdDaRequisicao(
    NextResponse.redirect(new URL(`/app/ai/credentials?${consulta}`, req.url)),
    req,
  );
}

/** Apaga os dois cookies de ida — eles não servem para mais nada. */
function limparCookies(resposta: NextResponse): NextResponse {
  for (const nome of [COOKIE_DO_VERIFIER, NOME_DO_VINCULO]) {
    resposta.cookies.set(nome, "", {
      httpOnly: true,
      secure: cookieSecure(),
      sameSite: "lax",
      path: CAMINHO_DO_CALLBACK,
      maxAge: 0,
    });
  }
  return resposta;
}

export async function GET(req: NextRequest): Promise<Response> {
  const params = req.nextUrl.searchParams;
  if (params.get("error")) return voltar(req, "erro=gemini_cancelado");

  // O `state` é a única fonte de identidade desta rota: a sessão não viaja até
  // aqui. `verificarEstado` LANÇA quando o `INTERNAL_SECRET` é curto demais, e
  // um throw viraria 500 com stack no log, arrancável por qualquer anônimo em
  // laço — falha fechada com mensagem, nunca 500 anônimo.
  let estado: ReturnType<typeof verificarEstado> = null;
  try {
    estado = verificarEstado(params.get("state"), { segredo: env.INTERNAL_SECRET, agora: new Date() });
  } catch {
    return voltar(req, "erro=gemini_estado_invalido");
  }
  if (!estado) return voltar(req, "erro=gemini_estado_invalido");

  const vinculo = req.cookies.get(NOME_DO_VINCULO)?.value;
  if (!vinculoConfere(vinculo, estado.nonce, env.INTERNAL_SECRET)) {
    return voltar(req, "erro=gemini_estado_invalido");
  }

  const verifier = req.cookies.get(COOKIE_DO_VERIFIER)?.value ?? null;
  if (!verifier) return voltar(req, "erro=gemini_estado_invalido");

  const codigo = params.get("code");
  if (!codigo) return voltar(req, "erro=gemini_sem_codigo");

  const config = lerConfigDoGeminiCodeAssist(process.env, req.nextUrl.origin);
  if (config === null) return voltar(req, "erro=gemini_sem_configuracao");

  const { organizationId, userId } = estado;

  try {
    const admin = createAdminClient();

    // Quem voltou ainda é membro da organização? O `state` foi emitido quando
    // havia sessão de admin; entre a ida e a volta a pessoa pode ter sido
    // removida, e gravar a credencial da empresa em nome de quem saiu seria
    // efeito que sobrevive à remoção.
    const { data: membro } = await admin
      .from("user_organizations")
      .select("user_id")
      .eq("organization_id", organizationId)
      .eq("user_id", userId)
      .is("revoked_at", null)
      .maybeSingle();
    if (!membro) return voltar(req, "erro=gemini_estado_invalido");

    // QUEIMA DO NONCE — antes da troca, não depois. Depois gastaria o `code`
    // (de uso único) para só então descobrir o replay, e o erro apontaria para
    // o Google em vez de para a repetição.
    const { error: erroDoNonce } = await admin.from("calendar_oauth_nonces").insert({
      nonce: estado.nonce,
      organization_id: organizationId,
      user_id: userId,
      expira_em: new Date(estado.expiraEmMs).toISOString(),
    });
    // `23505` é unicidade: o nonce já foi usado. Qualquer outro erro também
    // recusa — sem conseguir gravar não há como garantir uso único.
    if (erroDoNonce) return voltar(req, "erro=gemini_estado_invalido");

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

    const r = await guardarLoginGemini({ admin, orgId: organizationId, userId, tokens });
    if (!r.ok) return voltar(req, `erro=gemini_gravacao_${r.motivo}`);

    return limparCookies(voltar(req, "ok=gemini"));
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
