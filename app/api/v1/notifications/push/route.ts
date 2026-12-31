import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET  — chave VAPID pública (ou enabled=false se o operador não configurou) e a
 *        opção da empresa para a tela bloqueada, que a bandeja do app aberto aplica.
 * PUT  — grava a inscrição deste navegador e os tipos de aviso que ele calou.
 * PATCH — o navegador trocou a inscrição (`pushsubscriptionchange`): grava a
 * nova herdando empresa e tipos calados da antiga e apaga a antiga.
 * DELETE — remove a inscrição pelo endpoint.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { lerTelaBloqueada } from "@/lib/notifications/tela-bloqueada";
import { vapidPronto, vapidPublica } from "@/lib/notifications/vapid";
import { ehServicoDePushConhecido } from "@/lib/notifications/servicos-de-push";
import { traduzir } from "@/lib/i18n/dicionario";
import { NOTIFY_UI_CATEGORIES } from "@/lib/notifications/prefs";

export const dynamic = "force-dynamic";

// Tetos de tamanho: a rota grava o que o navegador manda, e nenhum campo legítimo
// chega perto destes valores (p256dh = 65 bytes em base64url, auth = 16 bytes,
// endpoints dos serviços de push ficam abaixo de 1 KB).
const MAX_ENDPOINT = 2048;
const MAX_P256DH = 128;
const MAX_AUTH = 64;
// O corpo inteiro de um PUT/PATCH cabe folgado em 8 KB.
const MAX_CORPO_BYTES = 8 * 1024;

const subSchema = z.object({
  endpoint: z
    .string()
    .max(MAX_ENDPOINT)
    .url()
    .refine(ehServicoDePushConhecido, "Serviço de push não reconhecido."),
  keys: z.object({
    p256dh: z.string().min(1).max(MAX_P256DH),
    auth: z.string().min(1).max(MAX_AUTH),
  }),
  // Ausente = navegador de antes desta versão: grava vazio, que é "recebe todos".
  tipos_calados: z.array(z.enum(NOTIFY_UI_CATEGORIES)).max(NOTIFY_UI_CATEGORIES.length).optional(),
});

// Recusa de corpo inválido, igual no PUT e no PATCH.
function recusaDoCorpo(
  erro: z.ZodError,
  t: (texto: string) => string,
  requestId: string,
): Response {
  // O serviço de push fora da lista tem recusa PRÓPRIA (issue #3116): a frase
  // do `refine` ("Serviço de push não reconhecido.") morria em
  // `details.fieldErrors.endpoint`, e a tela só recebia "Campos inválidos." —
  // verdade que não diz nada a quem precisa saber que ESTE navegador não é
  // aceito aqui, nem o que fazer a respeito.
  const endpointForaDaLista = erro.issues.some(
    (issue) => issue.path[0] === "endpoint" && issue.code === "custom",
  );
  if (endpointForaDaLista) {
    return fail(
      "push_service_unsupported",
      t(
        "O serviço de push deste navegador não está entre os que esta instalação entrega — atualize o navegador e refaça a inscrição.",
      ),
      422,
      { requestId, details: erro.flatten() },
    );
  }
  return fail("validation_failed", t("Campos inválidos."), 422, {
    requestId,
    details: erro.flatten(),
  });
}

// Lê o corpo com teto de bytes (o corpo é lido ANTES do schema, e o schema não
// limita o que já foi para a memória) e interpreta o JSON.
async function lerJson(
  req: NextRequest,
  t: (texto: string) => string,
  requestId: string,
): Promise<{ ok: true; valor: unknown } | { ok: false; response: Response }> {
  const corpo = await lerCorpoComTeto(req, MAX_CORPO_BYTES, {
    requestId,
    acimaDoTeto: t("O envio passa do tamanho máximo aceito."),
  });
  if (!corpo.ok) return { ok: false, response: corpo.response };
  try {
    return { ok: true, valor: await corpo.corpo.json() };
  } catch {
    return { ok: false, response: fail("invalid_request", t("Body JSON inválido."), 400, { requestId }) };
  }
}

type InscricaoAntiga = { organization_id: string; tipos_calados: string[] | null };

const renovacaoSchema = z.object({
  endpoint: subSchema.shape.endpoint,
  keys: subSchema.shape.keys,
  // Ausente = o navegador não informou a antiga: vale a linha do endpoint novo,
  // se o aparelho já estava inscrito, e só depois a empresa da sessão.
  endpoint_antigo: z.string().max(MAX_ENDPOINT).url().optional(),
});

interface LinhaDaInscricao {
  organization_id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  tipos_calados: string[];
}

/**
 * Traz para a empresa da sessão a inscrição que um acompanhamento encerrado
 * deixou na do cliente (#7206). Só o service role a enxerga, então os filtros
 * daqui fazem o papel da RLS: mesma pessoa, e sem vínculo ativo com a empresa da
 * linha. Na dúvida (leitura que falha), não move.
 */
async function soltarInscricaoPresa(linha: LinhaDaInscricao): Promise<boolean> {
  const admin = createAdminClient();
  const { data: presa } = await admin
    .from("push_subscriptions")
    .select("organization_id")
    .eq("endpoint", linha.endpoint)
    .eq("user_id", linha.user_id)
    .maybeSingle();
  if (!presa) return false;

  const vinculo = await admin
    .from("user_organizations")
    .select("id")
    .eq("user_id", linha.user_id)
    .eq("organization_id", presa.organization_id)
    .is("revoked_at", null)
    .maybeSingle();
  if (vinculo.error || vinculo.data) return false;

  const { error } = await admin
    .from("push_subscriptions")
    .update({ organization_id: linha.organization_id })
    .eq("endpoint", linha.endpoint)
    .eq("user_id", linha.user_id)
    .eq("organization_id", presa.organization_id);
  return !error;
}

/** Grava a inscrição; se a RLS recusar por causa de uma linha presa, solta e tenta uma vez mais. */
async function gravarInscricao(
  supabase: Awaited<ReturnType<typeof createClient>>,
  linha: LinhaDaInscricao,
  podeSoltar: boolean,
) {
  const gravar = () =>
    supabase
      .from("push_subscriptions" as never)
      .upsert({ ...linha, updated_at: new Date().toISOString() } as never, { onConflict: "endpoint" });
  const primeira = await gravar();
  if (primeira.error?.code !== "42501" || !podeSoltar) return primeira;
  return (await soltarInscricaoPresa(linha)) ? gravar() : primeira;
}

/**
 * No acompanhamento a empresa ativa é a do cliente, e o acesso a ela acaba com a
 * sessão: a inscrição gravada ali ficaria presa, invisível para o dono (#7206).
 */
function recusaNoAcompanhamento(t: (texto: string) => string, requestId: string): Response {
  return fail(
    "forbidden",
    t("Durante o acompanhamento, a inscrição deste aparelho não muda de empresa."),
    403,
    { requestId },
  );
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const { modo } = await lerTelaBloqueada(createAdminClient(), authz.org.orgId);
  return ok(
    {
      enabled: vapidPronto(),
      public_key: vapidPublica(),
      conteudo: modo,
      // O navegador não regrava a inscrição enquanto a empresa ativa é a do cliente (#7206).
      em_acompanhamento: Boolean(authz.user.support),
    },
    { requestId },
  );
}

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  if (authz.user.support) return recusaNoAcompanhamento(t, requestId);
  if (!vapidPronto()) {
    return fail("unavailable", t("Web Push não configurado nesta instalação."), 503, { requestId });
  }

  const lido = await lerJson(req, t, requestId);
  if (!lido.ok) return lido.response;
  const parsed = subSchema.safeParse(lido.valor);
  if (!parsed.success) return recusaDoCorpo(parsed.error, t, requestId);

  const { user, org } = authz;
  const supabase = await createClient();
  const { error } = await gravarInscricao(
    supabase,
    {
      organization_id: org.orgId,
      user_id: user.id,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      tipos_calados: [...new Set(parsed.data.tipos_calados ?? [])],
    },
    true,
  );

  if (error) {
    if (error.code === "PGRST205") {
      return fail("unavailable", t("Web Push ainda não está no banco desta instalação."), 503, { requestId });
    }
    return fail("internal_error", t("Não foi possível gravar a inscrição."), 500, {
      requestId,
      causa: error,
    });
  }

  void audit({
    action: "notification_prefs.changed",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "push_subscription",
    requestId,
    metadata: { channel: "web_push", tipos_calados: [...new Set(parsed.data.tipos_calados ?? [])] },
  });

  return ok({ ok: true }, { requestId });
}

export async function PATCH(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  if (!vapidPronto()) {
    return fail("unavailable", t("Web Push não configurado nesta instalação."), 503, { requestId });
  }

  const lido = await lerJson(req, t, requestId);
  if (!lido.ok) return lido.response;
  const parsed = renovacaoSchema.safeParse(lido.valor);
  if (!parsed.success) return recusaDoCorpo(parsed.error, t, requestId);

  const { user, org } = authz;
  const { endpoint, keys, endpoint_antigo: antigo } = parsed.data;
  const supabase = await createClient();

  // Lê a linha de um endpoint DO USUÁRIO da sessão: o filtro por `user_id`
  // impede herdar a empresa e os tipos calados de uma inscrição alheia.
  const lerLinha = (alvo: string) =>
    supabase
      .from("push_subscriptions" as never)
      .select("organization_id, tipos_calados")
      .eq("user_id" as never, user.id)
      .eq("endpoint" as never, alvo)
      .maybeSingle();
  const recusaDoBanco = (erro: { code?: string; message: string }): Response => {
    if (erro.code === "PGRST205") {
      return fail("unavailable", t("Web Push ainda não está no banco desta instalação."), 503, {
        requestId,
      });
    }
    // O detalhe do banco fica no log; ao cliente, só o requestId (no cabeçalho).
    logger.error("notifications.push: consulta ao banco falhou na renovação", {
      requestId,
      code: erro.code,
      error: erro.message,
    });
    return fail("internal_error", t("Não foi possível renovar a inscrição."), 500, { requestId });
  };

  // 1) A antiga, quando o navegador a informou e é outra.
  let herdada: InscricaoAntiga | null = null;
  if (antigo && antigo !== endpoint) {
    const lida = await lerLinha(antigo);
    if (lida.error) return recusaDoBanco(lida.error);
    herdada = lida.data as InscricaoAntiga | null;
  }
  // 2) Sem antiga (ou ela não existe mais): o aparelho já pode estar inscrito
  //    com o endpoint NOVO (a RLS e o filtro restringem ao próprio usuário), e
  //    regravar não pode zerar a preferência dele.
  if (!herdada) {
    const lida = await lerLinha(endpoint);
    if (lida.error) return recusaDoBanco(lida.error);
    herdada = lida.data as InscricaoAntiga | null;
  }

  // Com linha anterior, a renovação segue na empresa dela; sem, cairia na do cliente.
  if (!herdada && user.support) return recusaNoAcompanhamento(t, requestId);

  const organizationId = herdada?.organization_id ?? org.orgId;
  // O que vem do banco é conferido contra o vocabulário atual: valor que já
  // saiu do enum não é regravado.
  const vocabulario: readonly string[] = NOTIFY_UI_CATEGORIES;
  const tiposCalados = [
    ...new Set((herdada?.tipos_calados ?? []).filter((tipo) => vocabulario.includes(tipo))),
  ];
  const { error } = await gravarInscricao(
    supabase,
    {
      organization_id: organizationId,
      user_id: user.id,
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      tipos_calados: tiposCalados,
    },
    !user.support,
  );
  if (error) return recusaDoBanco(error);

  if (antigo && antigo !== endpoint) {
    // A nova já está gravada: se a antiga sobrar, morre no primeiro envio que
    // o serviço de push recusar (404/410). Não derruba a renovação.
    const apagada = await supabase
      .from("push_subscriptions" as never)
      .delete()
      .eq("endpoint" as never, antigo)
      .eq("user_id" as never, user.id);
    if (apagada.error) {
      logger.warn("notifications.push: não apagou a inscrição antiga", {
        requestId,
        code: apagada.error.code,
        error: apagada.error.message,
      });
    }
  }

  void audit({
    action: "notification_prefs.changed",
    actorUserId: user.id,
    organizationId,
    resourceType: "push_subscription",
    requestId,
    // Nunca o endpoint nem as chaves: são credenciais de entrega.
    metadata: { channel: "web_push", tipos_calados: tiposCalados, motivo: "renovacao" },
  });

  return ok({ ok: true }, { requestId });
}

export async function DELETE(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "push_subscriptions" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = z.object({ endpoint: z.string().url() }).safeParse(raw);
  if (!parsed.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, { requestId });
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("push_subscriptions" as never)
    .delete()
    .eq("endpoint" as never, parsed.data.endpoint)
    .eq("user_id" as never, authz.user.id)
    .select("organization_id");

  if (error) return fail("internal_error", error.message, 500, { requestId });
  // Sem linha removida não houve mutação, e não há o que auditar.
  const removida = (data as Array<{ organization_id: string }> | null)?.[0];
  if (removida) {
    void audit({
      action: "notification_prefs.push_subscription_removed",
      actorUserId: authz.user.id,
      organizationId: removida.organization_id,
      resourceType: "push_subscription",
      requestId,
      metadata: { channel: "web_push", escopo: "aparelho" },
    });
  }
  return ok({ ok: true }, { requestId });
}
