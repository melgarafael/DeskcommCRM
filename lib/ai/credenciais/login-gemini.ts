/**
 * A CONTA GOOGLE DE UMA EMPRESA — onde o par de tokenos do Code Assist mora,
 * quem lê e quem renova (#6056).
 *
 * Mesmo desenho do `login-codex.ts`, com duas diferenças que importam:
 *
 *  1. **O interruptor é a variável de ambiente, não um módulo.** O app OAuth do
 *     Google é de CADA instalação (o `client_id` do Gemini CLI é de app
 *     instalado, com redirect de loopback), então "ligado" é
 *     `GOOGLE_CODE_ASSIST_CLIENT_ID` presente. Sem ela, gravar e renovar falham
 *     fechado e a tela nem oferece o botão.
 *  2. **O projeto viaja junto com o token.** O envelope do Code Assist exige
 *     `project`; ele vem do `loadCodeAssist` no callback e é gravado no mesmo
 *     JSON cifrado. Por isso nenhum leitor genérico toca esta linha:
 *     `loadCredential` recusa `google-assinatura` por vocabulário
 *     (`ehProvedorDeAssinatura`).
 *
 * O que este arquivo NÃO faz: validar o token contra o Google a cada leitura
 * (seria uma ida de rede por turno). A prova é a troca/renovação, que grava
 * `validated_at` — igual ao login do ChatGPT.
 */
import { byteaToBuffer, decryptKey } from "@/lib/crypto/aes_gcm";
import { guardarCredencialDoLogin, rotacionarCredencial } from "@/lib/ai/credenciais/guardar";
import {
  corpoDaRenovacao,
  ENDPOINT_DE_TOKEN,
  instanteDeExpiracao,
  lerConfigDoGeminiCodeAssist,
  lerProjetoDeLoadCodeAssist,
  PROVEDOR_GEMINI_ASSINATURA,
  ROTULO_DO_LOGIN_GEMINI,
  type TokensDoGemini,
} from "@/lib/ai/pontos/gemini-code-assist";
import type { ResultadoDeGuardar } from "@/lib/ai/credenciais/guardar";

type Admin = Parameters<typeof guardarCredencialDoLogin>[0]["admin"];

/** O par de tokenos é vocabulário de `gemini-code-assist`; reexportado para quem lê a credencial. */
export type { TokensDoGemini };

/** A antecedência da renovação: access token dura 1 h; 2 min cobrem o turno. */
const MARGEM_DE_RENOVACAO_EM_SEGUNDOS = 120;

export type ResultadoDoLoginGemini =
  | { ok: true; id: string }
  | { ok: false; motivo: "sem_configuracao" | "cifragem" | "label_em_uso" | "banco" };

async function linhaDoLogin(admin: Admin, orgId: string) {
  const { data } = await admin
    .from("ai_provider_credentials")
    .select("id")
    .eq("organization_id", orgId)
    .eq("provider", PROVEDOR_GEMINI_ASSINATURA)
    .eq("is_active", true)
    .maybeSingle();
  return (data as { id: string } | null) ?? null;
}

/**
 * GRAVA o par de tokenos depois do consentimento. Renova a linha se já existir
 * (reconectar não pode criar uma segunda credencial da mesma conta: a primeira
 * ficaria órfã, ativa e invisível).
 */
export async function guardarLoginGemini(p: {
  admin: Admin;
  orgId: string;
  userId: string;
  tokens: TokensDoGemini;
  requestId?: string;
}): Promise<ResultadoDoLoginGemini> {
  if (lerConfigDoGeminiCodeAssist() === null) return { ok: false, motivo: "sem_configuracao" };

  const comum = {
    admin: p.admin,
    orgId: p.orgId,
    userId: p.userId,
    label: ROTULO_DO_LOGIN_GEMINI,
    ["apiKey"]: JSON.stringify(p.tokens),
    ...(p.requestId ? { requestId: p.requestId } : {}),
  };

  const existente = await linhaDoLogin(p.admin, p.orgId);
  let r: ResultadoDeGuardar;
  if (existente) {
    // `manterModelos` não se aplica: este provedor não tem catálogo por chave.
    const rotacionado = await rotacionarCredencial({
      ...comum,
      provider: PROVEDOR_GEMINI_ASSINATURA,
      credentialId: existente.id,
    });
    if (rotacionado.ok) {
      r = { ok: true, id: rotacionado.id, last4: rotacionado.last4 ?? "…" };
    } else if (rotacionado.motivo === "cifragem" || rotacionado.motivo === "label_em_uso") {
      r = { ok: false, motivo: rotacionado.motivo };
    } else {
      // `nao_encontrada` não existe em `ResultadoDeGuardar`: para quem chama,
      // a linha sumiu no meio da reconexão e isso é falha de banco.
      r = { ok: false, motivo: "banco" };
    }
  } else {
    r = await guardarCredencialDoLogin({ ...comum, provider: PROVEDOR_GEMINI_ASSINATURA });
  }

  if (r.ok) return { ok: true, id: r.id };
  if (r.motivo === "cifragem" || r.motivo === "label_em_uso") return { ok: false, motivo: r.motivo };
  return { ok: false, motivo: "banco" };
}

/**
 * LÊ o par de tokenos decifrado. `null` em qualquer desarranjo — nunca lança:
 * quem chama é caminho de turno, e falha aqui tem de virar queda, não 500.
 */
export async function lerLoginGemini(p: { admin: Admin; orgId: string }): Promise<TokensDoGemini | null> {
  try {
    const { data } = await p.admin
      .from("ai_provider_credentials")
      .select("api_key_encrypted, api_key_iv, api_key_tag, validated_at, is_active")
      .eq("organization_id", p.orgId)
      .eq("provider", PROVEDOR_GEMINI_ASSINATURA)
      .eq("is_active", true)
      .maybeSingle();
    if (!data?.validated_at) return null;

    const bruto = decryptKey({
      ciphertext: byteaToBuffer(data.api_key_encrypted),
      iv: byteaToBuffer(data.api_key_iv),
      tag: byteaToBuffer(data.api_key_tag),
    });
    const json = JSON.parse(bruto) as Partial<TokensDoGemini>;
    if (typeof json.access_token !== "string" || typeof json.refresh_token !== "string") return null;
    return {
      access_token: json.access_token,
      refresh_token: json.refresh_token,
      expires_at: typeof json.expires_at === "number" ? json.expires_at : null,
      projeto: typeof json.projeto === "string" ? json.projeto : null,
      ...(typeof json.email === "string" ? { email: json.email } : {}),
      scopes: Array.isArray(json.scopes) ? json.scopes.filter((s) => typeof s === "string") : [],
    };
  } catch {
    return null;
  }
}

/**
 * RENOVA o access token e regrava o par. O Google NÃO rotaciona o
 * `refresh_token`, então ele é preservado quando a resposta não traz outro.
 *
 * Falha aqui devolve `null` e deixa a linha como está: uma renovação recusada
 * (`invalid_grant`) significa conta revogada, e apagar a credencial sozinho
 * esconderia do operador o que aconteceu.
 */
export async function renovarLoginGemini(p: {
  admin: Admin;
  orgId: string;
  credentialId: string;
  tokens: TokensDoGemini;
  /** `null` na renovação do turno: ninguém pediu, e a auditoria diz isso. */
  userId: string | null;
  buscar?: typeof fetch;
  agora?: number;
}): Promise<TokensDoGemini | null> {
  const config = lerConfigDoGeminiCodeAssist();
  if (config === null) return null;
  const buscar = p.buscar ?? fetch;

  try {
    const resposta = await buscar(ENDPOINT_DE_TOKEN, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(corpoDaRenovacao({ config, refreshToken: p.tokens.refresh_token })),
    });
    if (!resposta.ok) return null;
    const corpo = (await resposta.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number | string;
    };
    if (typeof corpo.access_token !== "string") return null;

    const novos: TokensDoGemini = {
      ...p.tokens,
      access_token: corpo.access_token,
      refresh_token:
        typeof corpo.refresh_token === "string" ? corpo.refresh_token : p.tokens.refresh_token,
      expires_at: instanteDeExpiracao(corpo.expires_in, p.agora),
    };

    const r = await rotacionarCredencial({
      admin: p.admin,
      orgId: p.orgId,
      userId: p.userId,
      provider: PROVEDOR_GEMINI_ASSINATURA,
      credentialId: p.credentialId,
      ["apiKey"]: JSON.stringify(novos),
    });
    return r.ok ? novos : null;
  } catch {
    return null;
  }
}

/**
 * O LEITOR DO TURNO: devolve token válido, renovando quando falta pouco.
 *
 * `MARGEM_DE_RENOVACAO_EM_SEGUNDOS` existe para o token não expirar no MEIO do
 * stream — a resposta começa com 401 a meio caminho e o operador vê um turno
 * cortado sem motivo aparente.
 */
export async function lerLoginGeminiRenovandoSeProxima(p: {
  admin: Admin;
  orgId: string;
  userId: string | null;
  buscar?: typeof fetch;
  agora?: number;
}): Promise<TokensDoGemini | null> {
  const tokens = await lerLoginGemini({ admin: p.admin, orgId: p.orgId });
  if (!tokens) return null;
  const agora = Math.floor((p.agora ?? Date.now()) / 1000);
  if (tokens.expires_at === null || tokens.expires_at - MARGEM_DE_RENOVACAO_EM_SEGUNDOS > agora) {
    return tokens;
  }
  const linha = await linhaDoLogin(p.admin, p.orgId);
  if (!linha) return null;
  return renovarLoginGemini({
    admin: p.admin,
    orgId: p.orgId,
    credentialId: linha.id,
    tokens,
    userId: p.userId,
    ...(p.buscar ? { buscar: p.buscar } : {}),
    ...(p.agora ? { agora: p.agora } : {}),
  });
}

/** O projeto que o callback descobriu, para o envelope não sair sem ele. */
export function projetoDoLogin(tokens: TokensDoGemini | null): string | null {
  return tokens?.projeto ?? null;
}

export { lerProjetoDeLoadCodeAssist };
