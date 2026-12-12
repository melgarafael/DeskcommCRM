/**
 * GET    /api/v1/profile/avatar — serve a foto de perfil da pessoa logada.
 * POST   /api/v1/profile/avatar — a pessoa envia a PRÓPRIA foto (multipart).
 * DELETE /api/v1/profile/avatar — a pessoa tira a própria foto.
 *
 * ─── O defeito que esta rota fecha (#6002) ──────────────────────────────────
 *
 * O Perfil só aceitava colar uma URL, e o CSP da instalação é `img-src 'self'
 * data: blob:` (`next.config.ts`). Qualquer link do Drive ou do Instagram é
 * bloqueado pelo navegador: o `<AvatarImage src={user.avatar_url}>` do
 * `UserMenu` fica em branco. Aqui o arquivo vai para o Storage da PRÓPRIA
 * instalação e volta por esta rota — same-origin, que o `'self'` aceita sem
 * afrouxar uma diretiva sequer.
 *
 * ─── O caminho, e por que `<org>/avatars/perfil/…` ──────────────────────────
 *
 * O bucket é o `whatsapp-media` (já privado, já alcançado pela varredura de
 * órfãos). A segunda parte do caminho é `avatars` de propósito: é por ela que a
 * varredura de órfãos (`supabase/baseline.sql`) encontra o objeto. O `uuid` no
 * fim impede que duas trocas simultâneas se sobrescrevam.
 *
 * ─── O que fica no metadata ─────────────────────────────────────────────────
 *
 * `avatar_storage_path` guarda o caminho do objeto (para o GET assinar e para o
 * POST/DELETE apagarem o anterior); `avatar_url` guarda a URL same-origin que o
 * `UserMenu` renderiza. O campo de URL do Perfil continua valendo para quem tem
 * imagem pública — esta rota não o remove, só oferece a porta que faltava.
 *
 * ─── Quem é sobrescrito: só a própria pessoa ────────────────────────────────
 *
 * Não há parâmetro de usuário em lugar nenhum: a identidade vem de
 * `loadAuthUser()` e o `updateUser` da sessão só alcança a própria linha. A
 * cerca `ehCaminhoDoPerfil` assevera o prefixo na hora de assinar e de apagar,
 * porque o Storage é alcançado como `service_role`, que ignora RLS.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { comIdDaRequisicao, fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { invalidarUsuario } from "@/lib/auth/cache-curto";
import { loadAuthUser, metadadosDaSessao } from "@/lib/auth/server";
import { orgAtivaDaApi } from "@/lib/auth/require-role";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  BUCKET_DO_AVATAR_DO_PERFIL,
  CHAVE_DO_CAMINHO_NO_METADATA,
  TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL,
  URL_DO_AVATAR_DO_PERFIL,
  caminhoDoAvatarDoPerfil,
  ehCaminhoDoPerfil,
  farejarTipo,
  pareceSvg,
} from "@/lib/perfil/avatar";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Vida da URL assinada. Curta de propósito: se vazar, expira sozinha. */
const SIGNED_TTL_SECONDS = 300;

/**
 * Quanto o browser guarda o próprio redirect.
 *
 * Tem de ser MENOR que a assinatura, senão o browser reusa um redirect que já
 * aponta para uma URL vencida e a foto some. `private` é obrigatório: a
 * autorização é por sessão, e um cache compartilhado não pode servir a foto de
 * uma pessoa para outra.
 */
const BROWSER_CACHE_SECONDS = 240;

/** Folga do envelope multipart sobre o teto do arquivo. */
const FOLGA_DO_ENVELOPE = 64 * 1024;

/** O caminho gravado no metadata, se for uma string. */
async function caminhoGravado(): Promise<string | null> {
  const meta = await metadadosDaSessao();
  const valor = meta[CHAVE_DO_CAMINHO_NO_METADATA];
  return typeof valor === "string" ? valor : null;
}

/**
 * GET — 307 para a URL assinada do Storage, ou 404 quando não há foto.
 *
 * Redirecionar (em vez de devolver o binário) mantém o app fora do caminho de
 * proxy de imagem: o browser baixa direto do Storage e guarda no cache dele.
 * O 404 é o estado normal de quem nunca enviou foto — o `<AvatarFallback>` das
 * iniciais assume sozinho.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();

  const user = await loadAuthUser();
  if (!user) {
    return fail("unauthenticated", "Faça login para ver a foto.", 401, { requestId });
  }

  const ativa = await orgAtivaDaApi(user, requestId);
  if (!ativa.ok) return ativa.response;
  const orgId = ativa.org?.orgId;
  if (!orgId) {
    return fail("no_active_org", "Nenhuma empresa ativa.", 403, { requestId });
  }

  const caminho = await caminhoGravado();
  // 404 e não erro: "sem foto" é o estado normal da maioria das pessoas. A
  // cerca também recusa caminho fora desta organização — `service_role` assina
  // qualquer objeto, e o metadata pode ter vindo de escrita direta no banco.
  if (!caminho || !ehCaminhoDoPerfil(caminho, orgId)) {
    return comIdDaRequisicao(new Response(null, { status: 404 }), requestId);
  }

  const admin = createAdminClient();
  const { data: signed, error } = await admin.storage
    .from(BUCKET_DO_AVATAR_DO_PERFIL)
    .createSignedUrl(caminho, SIGNED_TTL_SECONDS);

  if (error || !signed?.signedUrl) {
    return comIdDaRequisicao(new Response(null, { status: 404 }), requestId);
  }

  // `Response.redirect()` devolve headers imutáveis — não dá para anexar o
  // `Cache-Control` depois. Por isso o 307 é montado à mão.
  return comIdDaRequisicao(
    new Response(null, {
      status: 307,
      headers: {
        Location: signed.signedUrl,
        "Cache-Control": `private, max-age=${BROWSER_CACHE_SECONDS}`,
      },
    }),
    requestId,
  );
}

/**
 * POST — recebe o arquivo, decide o tipo pelos BYTES, sobe e grava o caminho.
 *
 * A ordem importa: sobe → grava o metadata → só então apaga o anterior. Inverter
 * trocaria "sobra um arquivo órfão" por "a pessoa fica sem foto": se a gravação
 * falhasse depois do remover, o `avatar_url` apontaria para um objeto que não
 * existe mais. O custo do erro na ordem certa é um órfão de até 2 MB.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("x-request-id") ?? randomUUID();

  const user = await loadAuthUser();
  if (!user) {
    return fail("unauthenticated", "Faça login para enviar sua foto.", 401, { requestId });
  }

  const ativa = await orgAtivaDaApi(user, requestId);
  if (!ativa.ok) return ativa.response;
  const orgId = ativa.org?.orgId;
  if (!orgId) {
    return fail("no_active_org", "Nenhuma empresa ativa.", 403, { requestId });
  }

  // Teto de corpo ANTES de qualquer parse: 64 KB de folga para o envelope
  // multipart sobre o teto do arquivo.
  const corpo = await lerCorpoComTeto(req, TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL + FOLGA_DO_ENVELOPE, {
    requestId,
    acimaDoTeto: "A imagem precisa ter até 2 MB.",
  });
  if (!corpo.ok) return corpo.response;

  const form = await corpo.corpo.formData().catch(() => null);
  const arquivo = form?.get("file");
  if (!(arquivo instanceof File)) {
    return fail("validation_failed", "Campo 'file' (multipart) obrigatório.", 422, { requestId });
  }
  if (arquivo.size > TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL) {
    return fail("payload_too_large", "A imagem precisa ter até 2 MB.", 413, { requestId });
  }

  const bytes = new Uint8Array(await arquivo.arrayBuffer());

  // SVG pode executar script quando aberto direto do endereço da imagem — a
  // mesma recusa, e o mesmo motivo, do upload de logo e da foto do contato.
  if (pareceSvg(bytes)) {
    return fail(
      "avatar_svg_recusado",
      "SVG não é aceito como foto de perfil: ele pode executar código quando aberto direto do endereço da imagem. Envie a mesma imagem em JPG ou PNG.",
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
      details: { content_type_declarado: arquivo.type || null },
    });
  }

  const admin = createAdminClient();

  // Ler o caminho ANTERIOR antes de gravar o novo: `metadadosDaSessao` é memoizado
  // por requisição e devolveria o retrato de antes do `updateUser` — o que é
  // exatamente o que se quer aqui, mas só se a leitura vier primeiro.
  const anterior = await caminhoGravado();

  const caminho = caminhoDoAvatarDoPerfil(orgId, tipo, randomUUID());

  const { error: erroUpload } = await admin.storage
    .from(BUCKET_DO_AVATAR_DO_PERFIL)
    .upload(caminho, bytes, { contentType: tipo, upsert: false });
  if (erroUpload) {
    return fail("internal_error", "Erro ao subir a imagem.", 500, { requestId });
  }

  const supabase = await createClient();
  const { error: erroGravacao } = await supabase.auth.updateUser({
    data: {
      [CHAVE_DO_CAMINHO_NO_METADATA]: caminho,
      avatar_url: URL_DO_AVATAR_DO_PERFIL,
    },
  });

  if (erroGravacao) {
    // O banco recusou DEPOIS do upload: o arquivo novo é que vira órfão. Sem
    // `await`, como no upload de logo — o erro já foi respondido.
    void admin.storage.from(BUCKET_DO_AVATAR_DO_PERFIL).remove([caminho]);
    return fail("internal_error", "Erro ao gravar a imagem no perfil.", 500, { requestId });
  }

  // Só apaga o anterior se ele era NOSSO. Link externo colado à mão não tem
  // objeto nesta instalação, e caminho fora da organização é dado adulterado:
  // recusar custa um órfão, não recusar apaga arquivo de outro tenant.
  if (anterior && anterior !== caminho && ehCaminhoDoPerfil(anterior, orgId)) {
    void admin.storage.from(BUCKET_DO_AVATAR_DO_PERFIL).remove([anterior]);
  }

  // O `getUser` fica em cache curto: sem isto, outra aba da pessoa seguiria com
  // o `avatar_url` velho (mesmo motivo do #3696 em `updateProfile.ts`).
  invalidarUsuario(user.id);

  await audit({
    action: "profile.updated",
    actorUserId: user.id,
    organizationId: orgId,
    resourceType: "user",
    resourceId: user.id,
    requestId,
    ip: ipDoCliente(req.headers),
    userAgent: req.headers.get("user-agent") ?? null,
    metadata: {
      fields_changed: ["avatar_url"],
      avatar_storage_path: caminho,
      tipo_declarado: arquivo.type || null,
      tipo_medido: tipo,
      bytes: arquivo.size,
    },
  });

  return ok({ avatar_url: URL_DO_AVATAR_DO_PERFIL, avatar_storage_path: caminho }, { requestId });
}

/**
 * DELETE — apaga o objeto e zera o ponteiro.
 *
 * O `avatar_url` volta a `null` (o `UserMenu` cai nas iniciais) e o caminho é
 * limpo. Apaga-se o PONTEIRO primeiro e o arquivo depois: se o `remove()`
 * falhar, sobra um órfão; na ordem inversa a tela apontaria para um objeto que
 * não existe mais, e o que se vê é uma imagem quebrada.
 */
export async function DELETE(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("x-request-id") ?? randomUUID();

  const user = await loadAuthUser();
  if (!user) {
    return fail("unauthenticated", "Faça login para remover sua foto.", 401, { requestId });
  }

  const ativa = await orgAtivaDaApi(user, requestId);
  if (!ativa.ok) return ativa.response;
  const orgId = ativa.org?.orgId;
  if (!orgId) {
    return fail("no_active_org", "Nenhuma empresa ativa.", 403, { requestId });
  }

  const anterior = await caminhoGravado();

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({
    data: {
      [CHAVE_DO_CAMINHO_NO_METADATA]: null,
      avatar_url: null,
    },
  });
  if (error) {
    return fail("internal_error", "Erro ao remover a imagem do perfil.", 500, { requestId });
  }

  if (anterior && ehCaminhoDoPerfil(anterior, orgId)) {
    void createAdminClient().storage.from(BUCKET_DO_AVATAR_DO_PERFIL).remove([anterior]);
  }

  invalidarUsuario(user.id);

  await audit({
    action: "profile.updated",
    actorUserId: user.id,
    organizationId: orgId,
    resourceType: "user",
    resourceId: user.id,
    requestId,
    ip: ipDoCliente(req.headers),
    userAgent: req.headers.get("user-agent") ?? null,
    metadata: { fields_changed: ["avatar_url"], avatar_removido: true },
  });

  return ok({ avatar_url: null, avatar_storage_path: null }, { requestId });
}
