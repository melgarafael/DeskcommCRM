/**
 * GET /api/v1/contacts/{id}/avatar — serve a foto de perfil do contato.
 *
 * O bucket `whatsapp-media` é PRIVADO, então a tela não pode apontar direto
 * para o objeto. Esta rota resolve o contato dentro da organização ativa,
 * assina uma URL curta e redireciona.
 *
 * Por que redirecionar em vez de devolver o binário: assim o browser baixa a
 * imagem direto do Storage e ela entra no cache dele — o app não vira proxy de
 * imagem em toda rolagem da lista de conversas.
 *
 * Contato anonimizado NUNCA devolve foto, mesmo que sobrasse arquivo: a
 * anonimização é irreversível por contrato, e uma rota de leitura não pode ser
 * a brecha que devolve o rosto de quem pediu remoção.
 *
 * ─── Dois modos de autenticação (#3420) ──────────────────────────────────────
 * A mesma dualidade das demais rotas de `/api/v1/*` (`lib/api/auth-dual.ts`):
 *
 *  a) Sessão do navegador (cookie) → `loadAuthUser` + `orgAtivaDaApi`, o
 *     caminho de SEMPRE desta rota, intocado por completo: a tela continua
 *     recebendo o mesmo 307, o mesmo `Cache-Control` e o mesmo 404.
 *  b) Cabeçalho `authorization` com um Bearer `dsk_…` de escopo
 *     `contacts:read` →
 *     `resolveAuthDual`, e a organização sai da LINHA DO TOKEN, nunca do path
 *     nem de query. Um Bearer de uma organização não alcança contato de outra.
 *     Token inválido/expirado fecha em 401; token válido sem `contacts:read`
 *     fecha em 403 — as mesmas recusas de todas as irmãs Dual.
 *
 * ⚠️ NÃO BASTA o handler: o `proxy.ts` roda ANTES de qualquer route handler e
 * só reconhece cookie de sessão. Sem a entrada de
 * `lib/auth/public-paths.ts` para `/api/v1/contacts/{id}/avatar`, todo Bearer
 * recebe 401 do proxy antes de chegar aqui e a porta (b) é inalcançável.
 * "Público" ali quer dizer "o proxy não decide", nunca "sem autenticação".
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { comIdDaRequisicao, fail } from "@/lib/api/wrappers";
import { loadAuthUser } from "@/lib/auth/server";
import { orgAtivaDaApi } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { extractBearer } from "@/lib/mcp/auth";
import { isMediaPathInOrganization } from "@/lib/messaging/media/upload-validation";
import { createAdminClient } from "@/lib/supabase/admin";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { pareceSvg } from "@/lib/branding/logo-arquivo";
import {
  BUCKET_DO_AVATAR,
  ORIGEM_MANUAL,
  ORIGEM_WHATSAPP,
  TAMANHO_MAXIMO_DO_AVATAR,
  caminhoDoAvatarManual,
  farejarTipo,
  podeApagarAvatarManual,
} from "@/lib/contacts/avatar-manual";
import { requireSupportWrite } from "@/lib/impersonate/support";

export const dynamic = "force-dynamic";

/** Vida da URL assinada. Curta de propósito: se vazar, expira sozinha. */
const SIGNED_TTL_SECONDS = 300;

/**
 * Quanto o browser guarda o próprio redirect.
 *
 * Sem isto a lista de conversas refazia a rota inteira — sessão, organização
 * ativa, SELECT em `contacts` e `createSignedUrl` — uma vez por foto, a cada
 * render. Com 39 contatos com foto numa instalação pequena isso é ~3s de
 * trabalho de servidor por carga de lista, e o Realtime invalida a lista a cada
 * mensagem que chega.
 *
 * `private` é obrigatório e não é detalhe: a autorização desta rota é por
 * organização (a da sessão ou a da LINHA DO TOKEN), então um cache
 * compartilhado (CDN, proxy) que guardasse a resposta serviria o rosto de um
 * contato para outro tenant.
 *
 * Tem que ser MENOR que SIGNED_TTL_SECONDS, senão o browser reusa um redirect
 * que aponta para uma assinatura já vencida e a foto some. A folga de 60s cobre
 * o caso de o redirect ser seguido no último instante da janela.
 */
const BROWSER_CACHE_SECONDS = 240;

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await ctx.params;

  // Porta (b) — servidor. Entra só quem mandou um Bearer no `authorization`:
  // o `resolveAuthDual` é o MESMO das demais rotas v1, e a organização vem da
  // LINHA DO TOKEN, nunca do path, então um token de uma organização não
  // alcança contato de outra. Sem Bearer, o ramo (a) de baixo roda intocado.
  let orgId: string;
  let navegador = false;
  if (extractBearer(req.headers.get("authorization"))) {
    const authz = await resolveAuthDual(req, {
      requestId,
      resource: "contacts",
      role: "viewer",
      scope: "contacts:read",
    });
    if (!authz.ok) return authz.response;
    // Esta rota está em PUBLIC_PATHS, logo não há estrangulamento a montante:
    // o que não for contado aqui não é contado em lugar nenhum. É o par
    // chamada + return que a varredura viva
    // (`tests/unit/rotas-bearer-aplicam-teto-de-escrita.test.ts`) cobra de
    // TODA rota que chama resolveAuthDual.
    const teto = await tetoDeEscritaDoToken(authz, "contacts", requestId);
    if (teto) return teto;
    orgId = authz.organizationId;
  } else {
    // Porta (a) — navegador: loadAuthUser + organização ativa, o caminho de
    // SEMPRE desta rota, sem linha nova de comportamento.
    const authUser = await loadAuthUser();
    const ativa = await orgAtivaDaApi(authUser, requestId);
    if (!ativa.ok) return ativa.response;
    const activeOrg = ativa.org;
    if (!activeOrg) {
      return fail("no_active_org", "No active organization.", 403, { requestId });
    }
    orgId = activeOrg.orgId;
    navegador = true;
  }

  // A sessão humana respeita o recorte RLS; Bearer mantém o escopo
  // contacts:read já conferido e a organização da linha do token.
  if (navegador) {
    const session = await createClient();
    const { data: visible, error: scopeError } = await session
      .from("contacts")
      .select("id")
      .eq("organization_id", orgId)
      .eq("id", id)
      .maybeSingle();
    if (scopeError)
      return fail("internal_error", "Não foi possível conferir o contato.", 500, { requestId });
    if (!visible) return comIdDaRequisicao(new Response(null, { status: 404 }), requestId);
  }
  const admin = createAdminClient();
  // Service role bypassa RLS: o filtro por organization_id é obrigatório e vem
  // da sessão ou da LINHA DO TOKEN, nunca do path (doutrina do CLAUDE.md).
  const { data: contato } = await admin
    .from("contacts")
    .select("avatar_storage_path, is_anonymized")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();

  const row = contato as { avatar_storage_path?: string | null; is_anonymized?: boolean } | null;
  if (
    !row?.avatar_storage_path ||
    row.is_anonymized ||
    // A leitura autoriza a linha; o arquivo é da mesma organização pelo caminho.
    !isMediaPathInOrganization(row.avatar_storage_path, orgId)
  ) {
    // 404 e não erro: "sem foto" é o estado normal da maioria dos contatos, e o
    // <AvatarFallback> das iniciais assume sozinho.
    return comIdDaRequisicao(new Response(null, { status: 404 }), requestId);
  }

  const { data: signed, error } = await admin.storage
    .from("whatsapp-media")
    .createSignedUrl(row.avatar_storage_path, SIGNED_TTL_SECONDS);

  if (error || !signed?.signedUrl) {
    return comIdDaRequisicao(new Response(null, { status: 404 }), requestId);
  }

  // Response.redirect() devolve headers imutáveis — não dá pra anexar o
  // Cache-Control depois. Por isso o 307 é montado à mão.
  return comIdDaRequisicao(new Response(null, {
    status: 307,
    headers: {
      Location: signed.signedUrl,
      "Cache-Control": `private, max-age=${BROWSER_CACHE_SECONDS}`,
    },
  }), requestId);
}

/**
 * POST /api/v1/contacts/{id}/avatar — a equipe coloca a foto do contato.
 *
 * ─── POR QUE ESTA ROTA EXISTE ───────────────────────────────────────────────
 *
 * A foto do contato tinha UM escritor, e ele é o WhatsApp. Quem não tem foto
 * lá — prospecção, lead de formulário, fornecedor — ficava condenado às
 * iniciais para sempre, mesmo com o operador sabendo exatamente quem é a
 * pessoa. Uma imagem, ainda que escolhida à mão, é o que permite reconhecer o
 * cliente na lista de conversas e no funil.
 *
 * ─── O QUE ELA NÃO FAZ ──────────────────────────────────────────────────────
 *
 * Não converte, não recorta, não redimensiona: guarda o arquivo como veio e
 * devolve o caminho. Não apaga a foto do WhatsApp que já estava lá — o objeto
 * do cron pertence ao cron, e ele volta sozinho depois de um DELETE.
 *
 * Autorização: `agent+` na organização ativa, sessão ou token com `mcp:write`
 * (`resolveAuthDual`, a mesma porta das demais escritas de contato), e
 * `requireSupportWrite` primeiro — escrita em sessão de suporte só-leitura é
 * recusada antes de qualquer leitura.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;

  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "contacts",
    role: "agent",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "contacts", requestId);
  if (teto) return teto;
  const orgId = authz.organizationId;

  const admin = createAdminClient();
  const { data: contato } = await admin
    .from("contacts")
    .select("id, is_anonymized, avatar_storage_path, avatar_source")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();

  const atual = contato as {
    id?: string;
    is_anonymized?: boolean;
    avatar_storage_path?: string | null;
    avatar_source?: string | null;
  } | null;

  if (!atual?.id) {
    return fail("not_found", "Contato não encontrado.", 404, { requestId });
  }

  // Anonimização é irreversível por contrato (LGPD): aceitar imagem aqui seria
  // reintroduzir o rosto de quem pediu remoção, pelo caminho da escrita. Mesmo
  // critério do GET, que já recusa devolver a foto nesse estado.
  if (atual.is_anonymized) {
    return fail(
      "contact_anonymized",
      "Contato anonimizado não recebe imagem: a anonimização é irreversível.",
      409,
      { requestId },
    );
  }

  // Teto de corpo ANTES de qualquer parse: 64 KB de folga para o envelope
  // multipart sobre o teto do arquivo.
  const corpo = await lerCorpoComTeto(req, TAMANHO_MAXIMO_DO_AVATAR + 64 * 1024, {
    requestId,
    acimaDoTeto: "A imagem precisa ter até 2 MB.",
  });
  if (!corpo.ok) return corpo.response;

  const form = await corpo.corpo.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return fail("validation_failed", "Campo 'file' (multipart) obrigatório.", 422, { requestId });
  }
  if (file.size > TAMANHO_MAXIMO_DO_AVATAR) {
    return fail("payload_too_large", "A imagem precisa ter até 2 MB.", 413, { requestId });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());

  // SVG pode executar script quando aberto direto do endereço da imagem — a
  // mesma recusa, e o mesmo motivo, do upload de logo.
  if (pareceSvg(bytes)) {
    return fail(
      "avatar_svg_recusado",
      "SVG não é aceito como foto de contato: ele pode executar código quando aberto direto do endereço da imagem. Envie a mesma imagem em JPG ou PNG.",
      415,
      { requestId },
    );
  }

  // O tipo sai dos BYTES. O que o cliente declarou entra só no log: é o campo
  // que o atacante escolhe, e guardá-lo é o que permite ver a mentira depois.
  const tipo = farejarTipo(bytes);
  if (!tipo) {
    return fail("unsupported_media_type", "A imagem precisa ser JPG ou PNG.", 415, {
      requestId,
      details: { content_type_declarado: file.type || null },
    });
  }

  // `uuid` no fim do nome: duas trocas simultâneas no mesmo contato não podem
  // uma apagar o arquivo da outra.
  const caminho = caminhoDoAvatarManual(orgId, tipo, randomUUID());

  const { error: erroUp } = await admin.storage
    .from(BUCKET_DO_AVATAR)
    .upload(caminho, bytes, { contentType: tipo, upsert: false });
  if (erroUp) {
    return fail("internal_error", "Erro ao subir a imagem.", 500, { requestId });
  }

  const { data: gravadas, error: erroGravacao } = await admin
    .from("contacts")
    .update({
      avatar_storage_path: caminho,
      avatar_source: ORIGEM_MANUAL,
      // Carimbo de propósito: marca quando a equipe agiu. Não serve para o cron
      // (ele nem visita quem está em 'manual'), serve para a ficha e a auditoria.
      avatar_updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("organization_id", orgId)
    // A conferência de `is_anonymized` lá em cima é uma LEITURA; entre ela e
    // esta escrita cabe o upload inteiro, e a anonimização pode rodar nesse
    // meio. Repetir a condição no próprio UPDATE é o que fecha a janela.
    .eq("is_anonymized", false)
    .select("id");

  if (erroGravacao) {
    // O banco recusou DEPOIS do upload: o arquivo novo é que vira órfão. Sem
    // `await`, como no upload de logo — o erro já foi respondido.
    void admin.storage.from(BUCKET_DO_AVATAR).remove([caminho]);
    return fail("internal_error", "Erro ao gravar a imagem no contato.", 500, { requestId });
  }
  if (!gravadas?.length) {
    // Zero linhas: o contato foi anonimizado (ou apagado) durante o upload. O
    // arquivo recém-enviado não pode ficar no bucket com o rosto de quem pediu
    // remoção — sai na hora, e a resposta é a mesma da recusa de cima.
    void admin.storage.from(BUCKET_DO_AVATAR).remove([caminho]);
    return fail(
      "contact_anonymized",
      "Contato anonimizado não recebe imagem: a anonimização é irreversível.",
      409,
      { requestId },
    );
  }

  // Só apaga o anterior se ele era NOSSO. Foto de origem 'whatsapp' pertence ao
  // cron: apagá-la deixaria o contato sem imagem nenhuma até a varredura
  // seguinte, e o `avatar_storage_path` antigo já não aponta para ela.
  if (
    atual.avatar_source === ORIGEM_MANUAL &&
    atual.avatar_storage_path &&
    atual.avatar_storage_path !== caminho &&
    // Cerca de prefixo, não de confiança no banco: `service_role` ignora RLS.
    podeApagarAvatarManual(atual.avatar_storage_path, orgId)
  ) {
    void admin.storage.from(BUCKET_DO_AVATAR).remove([atual.avatar_storage_path]);
  }

  await audit({
    action: "contacts.avatar_uploaded",
    actorUserId: authz.actor.type === "user" ? authz.actor.id : null,
    actorApiTokenId: authz.apiTokenId ?? null,
    organizationId: orgId,
    resourceType: "contact",
    resourceId: id,
    requestId,
    metadata: {
      actor_type: authz.actor.type,
      tipo_declarado: file.type || null,
      tipo_medido: tipo,
      bytes: file.size,
      anterior_era_manual: atual.avatar_source === ORIGEM_MANUAL,
    },
  });

  return ok({ avatar_source: ORIGEM_MANUAL, avatar_storage_path: caminho }, { requestId });
}

/**
 * DELETE /api/v1/contacts/{id}/avatar — desfaz a foto manual.
 *
 * O estado de volta é o do produto antes da imagem manual: `avatar_source` volta
 * para 'whatsapp', o caminho fica NULL e o carimbo também. Assim o cron visita o
 * contato na próxima varredura e, se o WhatsApp tiver foto, ela reaparece; se não
 * tiver, o contato volta às iniciais — que é a verdade.
 *
 * Deixar a coluna em 'manual' com caminho NULL esconderia o contato do refresh
 * para sempre, e "removi a imagem" viraria "este contato nunca mais terá foto".
 *
 * ─── FOTO DO WHATSAPP: PEDIR DE NOVO NÃO APAGA (#6287) ──────────────────────
 *
 * O botão "Atualizar foto do WhatsApp" da ficha chama esta mesma rota num
 * contato que NÃO está em 'manual'. Ali não há o que desfazer: o arquivo é o do
 * cron (`{org}/avatars/{id}.jpg`) e só ele o troca. Então o caminho FICA e o
 * carimbo vira o mais antigo possível, não nulo:
 *  - a varredura pega o contato logo depois dos nunca buscados (`< cutoff`);
 *  - a versão da ficha muda (`?v=`), e o GET segue servindo a foto atual até
 *    o cron trocá-la — a busca que não traz foto (sessão parada, privacidade)
 *    carimba sem tocar o caminho, como em qualquer refresh.
 */
export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;

  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "contacts",
    role: "agent",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "contacts", requestId);
  if (teto) return teto;
  const orgId = authz.organizationId;

  const admin = createAdminClient();
  const { data: contato } = await admin
    .from("contacts")
    .select("id, avatar_storage_path, avatar_source")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();

  const atual = contato as {
    id?: string;
    avatar_storage_path?: string | null;
    avatar_source?: string | null;
  } | null;

  if (!atual?.id) {
    return fail("not_found", "Contato não encontrado.", 404, { requestId });
  }

  const eraManual = atual.avatar_source === ORIGEM_MANUAL;
  const caminhoAnterior = atual.avatar_storage_path ?? null;

  const caminhoQueFica = eraManual ? null : caminhoAnterior;
  const { error } = await admin
    .from("contacts")
    .update({
      avatar_storage_path: caminhoQueFica,
      avatar_source: ORIGEM_WHATSAPP,
      avatar_updated_at: eraManual ? null : new Date(0).toISOString(),
    })
    .eq("id", id)
    .eq("organization_id", orgId);

  if (error) {
    return fail("internal_error", "Erro ao remover a imagem do contato.", 500, { requestId });
  }

  if (eraManual && caminhoAnterior && podeApagarAvatarManual(caminhoAnterior, orgId)) {
    void admin.storage.from(BUCKET_DO_AVATAR).remove([caminhoAnterior]);
  }

  await audit({
    action: "contacts.avatar_removed",
    actorUserId: authz.actor.type === "user" ? authz.actor.id : null,
    actorApiTokenId: authz.apiTokenId ?? null,
    organizationId: orgId,
    resourceType: "contact",
    resourceId: id,
    requestId,
    metadata: { actor_type: authz.actor.type, era_manual: eraManual },
  });

  return ok({ avatar_source: ORIGEM_WHATSAPP, avatar_storage_path: caminhoQueFica }, { requestId });
}
