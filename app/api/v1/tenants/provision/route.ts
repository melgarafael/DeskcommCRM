/**
 * POST /api/v1/tenants/provision — um sistema externo cria (ou reencontra,
 * idempotente por integração + id externo) uma organização e recebe uma chave
 * de API `dsk_…` para operá-la.
 *
 * Decisão do dono (doc 38, opção b): a porta existe, mas a chave é do DONO DA
 * INSTALAÇÃO — `TENANT_PROVISIONING_SECRET` no `.env`, nunca uma chave de
 * organização — e nasce DESLIGADA. Sem o segredo (ou com um curto demais), a
 * rota responde 404: para quem não ligou, ela não existe. É uma segunda porta
 * de cadastro que não passa pela chave de cadastro da instalação, então só quem
 * já manda na instalação pode abri-la.
 *
 * O `organization_id` não vem do cliente em momento nenhum: ele nasce aqui, ou é
 * reencontrado pelo marcador que o próprio provisionamento gravou.
 *
 * A chave devolvida tem `mcp:read`/`mcp:write` e papel `agent` — abre as
 * ferramentas e rotas de atendente, não as de `ai_operator`/`manager` (ver
 * `lib/tenants/api-key.ts`). E não há teto de organizações por instalação:
 * quem tem o segredo cria quantas quiser, variando `external_id`. É por isso
 * que o segredo é do dono da instalação e a rota nasce desligada.
 *
 * Com `access_email`, quem vai operar é a PESSOA, pelas telas — é o
 * formulário "teste grátis" do site do revendedor. A resposta não leva chave, e a
 * pessoa recebe por e-mail o link de criar a senha. Repetir o pedido manda outro
 * link, sempre para o e-mail REGISTRADO do dono, nunca para o do corpo.
 *
 * Com `access_link`, o mesmo link volta na resposta para o botão da página de sucesso.
 * SÓ quando a conta nasceu nesta chamada: ela está vazia e quem a pediu está na
 * página. No replay a conta já é de alguém, e o e-mail do corpo foi só digitado —
 * devolver o link ali entregaria a conta a quem sabe o número da pessoa.
 */
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

import { checkRateLimit, peekRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { ApiError } from "@/lib/api/types";
import { fail, ok } from "@/lib/api/wrappers";
import { enviarLinkDeCriarSenha } from "@/lib/auth/link-de-criar-senha";
import { perfilDaEmpresaNova } from "@/lib/auth/perfil-da-empresa-nova";
import { linkDoPrimeiroAcesso } from "@/lib/auth/primeiro-acesso";
import {
  EmailJaTemContaError,
  ProvisionConflictError,
  provisionExternalTenant,
} from "@/lib/auth/provision";
import { env } from "@/lib/env";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { extractBearer } from "@/lib/mcp/auth";
import { provisionTenantSchema, type ProvisionTenantInput } from "@/lib/schemas/tenant-provisioning";
import { validateRequest } from "@/lib/schemas/_validate";
import { createAdminClient } from "@/lib/supabase/admin";
import { rotateIntegrationApiKey } from "@/lib/tenants/api-key";

export const dynamic = "force-dynamic";

/** Abaixo disto o segredo é adivinhável, e a rota fica desligada. */
const TAMANHO_MINIMO_DO_SEGREDO = 32;
/** FALHAS por IP por minuto — acima disto é varredura de segredo, não integração. */
const FALHAS_POR_MINUTO = 10;
/** Contas pedidas por quem preenche o formulário, por IP e hora. Folga para uma empresa atrás do mesmo IP. */
const PEDIDOS_POR_PESSOA_POR_HORA = 5;
/** Links de acesso por empresa e hora: repetir o formulário não vira enxurrada na caixa de alguém. */
const LINKS_POR_EMPRESA_POR_HORA = 3;

function segredoDaInstalacao(): string | null {
  const segredo = env.TENANT_PROVISIONING_SECRET.trim();
  return segredo.length >= TAMANHO_MINIMO_DO_SEGREDO ? segredo : null;
}

/**
 * Comparação em tempo constante; tamanhos diferentes nunca autenticam.
 *
 * O extrator é o canônico do repo (`/^Bearer\s+(.+)$/i`), e não um
 * `startsWith("Bearer ")` próprio: este é sensível a maiúscula e a exatamente
 * um espaço, e um parceiro que mandasse `bearer <segredo>` levaria 401 aqui e
 * 200 em qualquer outra rota com bearer.
 */
function bearerConfere(req: NextRequest, esperado: string): boolean {
  const recebido = extractBearer(req.headers.get("authorization")) ?? "";
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const esperado = segredoDaInstalacao();
  if (!esperado) return fail("not_found", "Not found.", 404, { requestId });

  // O limite existe para quem tenta ADIVINHAR o segredo, então ele conta
  // FALHAS, não chamadas: a integração legítima acerta e nunca esbarra nele.
  //
  // Sem IP não há balde por IP — e isto é decisão de segurança, a mesma de
  // `lib/auth/rate-limit.ts:88`. Um sentinela `"desconhecido"` jogaria todo
  // mundo num balde só, e o kit self-host expõe o app sem proxy, então
  // `x-forwarded-for` ausente é o caminho NORMAL: o atacante dividiria o balde
  // com a integração e derrubaria a rota da instalação inteira. O balde por IP
  // é isolamento, nunca prova de origem: forjar o header só troca de balde.
  const ip = ipDoCliente(req.headers);
  const balde = ip === null ? null : `tenants_provision:falha:ip:${ip}`;
  const falhas = balde === null ? 0 : await peekRateLimit(balde, 60);
  // Tipado como mapa de strings de propósito: o ternário devolveria a UNIÃO
  // `{} | {…}`, e sob `exactOptionalPropertyTypes` a união espalhada carrega as
  // chaves como `?: undefined` — que não é `HeadersInit`. O tipo explícito é o
  // que existe de menos invasivo aqui; alargar `HeadersInit` seria o contrário.
  const cabecalhosDoLimite: Record<string, string> =
    balde === null
      ? {}
      : {
          "X-RateLimit-Limit": String(FALHAS_POR_MINUTO),
          "X-RateLimit-Remaining": String(Math.max(0, FALHAS_POR_MINUTO - falhas)),
        };
  if (balde !== null && falhas >= FALHAS_POR_MINUTO) {
    return fail("rate_limited", "Too many requests.", 429, {
      requestId,
      headers: { ...cabecalhosDoLimite, "Retry-After": "60" },
    });
  }

  if (!bearerConfere(req, esperado)) {
    if (balde !== null) await checkRateLimit(balde, FALHAS_POR_MINUTO, 60);
    return fail("unauthenticated", "Credencial inválida.", 401, {
      requestId,
      headers: cabecalhosDoLimite,
    });
  }

  let input: ProvisionTenantInput;
  try {
    input = await validateRequest(provisionTenantSchema, req);
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }

  if (input.access_email && input.client_ip) {
    const pessoa = await checkRateLimit(
      `tenants_provision:pessoa:${input.integration}:${input.client_ip}`,
      PEDIDOS_POR_PESSOA_POR_HORA,
      3600,
    );
    if (!pessoa.allowed) {
      return fail("rate_limited", "Muitos pedidos deste endereço. Tente de novo mais tarde.", 429, {
        requestId,
        headers: { "Retry-After": "3600" },
      });
    }
  }

  try {
    const { organizationId, ownerId, replay } = await provisionExternalTenant({
      integration: input.integration,
      externalId: input.external_id,
      organizationName: input.organization_name,
      ownerEmail: input.owner_email,
      ownerName: input.owner_name,
      ...(input.locale || input.timezone || input.country
        ? {
            perfil: perfilDaEmpresaNova({
              idioma: input.locale ?? null,
              fuso: input.timezone ?? null,
              acceptLanguage: input.country ? `${normalizarIdioma(input.locale).split("-")[0]}-${input.country}` : null,
            }),
          }
        : {}),
      requestId,
    });

    if (input.access_email) {
      const acesso = await mandarAcesso(organizationId, ownerId);
      const link = input.access_link === true && !replay ? { access_link: linkDoPrimeiroAcesso(ownerId) } : {};
      return ok(
        { organization_id: organizationId, replay, ...acesso, ...link },
        { status: replay ? 200 : 201, requestId, headers: { ...cabecalhosDoLimite, "Cache-Control": "no-store" } },
      );
    }

    const apiKey = await rotateIntegrationApiKey({
      organizationId,
      createdBy: ownerId,
      integrationScope: `integration:${input.integration}`,
      name: `${input.integration} (integração)`,
      requestId,
    });

    return ok(
      { organization_id: organizationId, api_key: apiKey, replay },
      {
        status: replay ? 200 : 201,
        requestId,
        // A resposta carrega a chave em texto, uma vez só: nenhum cache guarda.
        headers: { ...cabecalhosDoLimite, "Cache-Control": "no-store" },
      },
    );
  } catch (err) {
    if (err instanceof EmailJaTemContaError) {
      return fail(
        "owner_email_ja_tem_conta",
        "Esse e-mail já tem conta nesta instalação — convide a pessoa pela tela da empresa.",
        409,
        { requestId },
      );
    }
    if (err instanceof ProvisionConflictError) {
      return fail(
        "provisioning_conflict",
        "Já existe uma organização com este identificador que não nasceu deste provisionamento.",
        409,
        { requestId },
      );
    }
    // #2846 (doc 146): com a cobrança ligada e planos oferecidos sem um padrão, o
    // gatilho da 0679 não deixa a empresa nascer sem plano. É configuração da
    // instalação, não falha: o integrador recebe o motivo, e repetir depois que
    // houver padrão funciona (o dono já criado é reaproveitado).
    if (err instanceof Error && err.message.includes("plano_obrigatorio")) {
      return fail(
        "plano_obrigatorio",
        "Esta instalação cobra por plano e ainda não tem um plano padrão para empresas novas. Peça a quem administra para definir um.",
        409,
        { requestId },
      );
    }
    logger.error("[tenants.provision] falhou", {
      requestId,
      erro: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", "Não foi possível provisionar a organização.", 500, { requestId });
  }
}

/**
 * O link de criar a senha, para o e-mail REGISTRADO do dono: na repetição, o
 * corpo pode trazer outro endereço, e mandar para ele entregaria a conta de
 * alguém a quem só sabe o identificador dela. Nunca lança — a empresa já existe,
 * e "Esqueci minha senha" resolve quem não recebeu.
 */
async function mandarAcesso(
  organizationId: string,
  ownerId: string,
): Promise<{ access_email_sent: boolean; trial_ends_at: string | null }> {
  const admin = createAdminClient();
  const [org, assinatura, dono] = await Promise.all([
    admin.from("organizations").select("locale, timezone").eq("id", organizationId).maybeSingle(),
    admin.from("cobranca_assinaturas").select("estado, trial_ate").eq("organization_id", organizationId).maybeSingle(),
    admin.auth.admin.getUserById(ownerId),
  ]);
  const teste = assinatura.data?.estado === "trial" ? assinatura.data.trial_ate : null;
  const resposta = { access_email_sent: false, trial_ends_at: teste };
  const email = dono.data?.user?.email;
  if (!email) {
    logger.error("[tenants.provision] dono sem e-mail", { organizationId });
    return resposta;
  }
  const vez = await checkRateLimit(`tenants_provision:acesso:${organizationId}`, LINKS_POR_EMPRESA_POR_HORA, 3600);
  if (!vez.allowed) return resposta;
  const enviado = await enviarLinkDeCriarSenha(admin, {
    organizationId,
    email,
    idioma: normalizarIdioma(org.data?.locale),
    teste: { ate: teste ? new Date(teste) : null, fuso: org.data?.timezone ?? null },
  });
  return { ...resposta, access_email_sent: enviado };
}
