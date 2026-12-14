/**
 * POST /api/v1/profile/avatar — a pessoa põe a PRÓPRIA foto, sem link externo.
 * DELETE — tira a foto.
 *
 * ─── O defeito que esta rota fecha (issue #6002) ────────────────────────────
 *
 * O Perfil só aceitava colar uma URL no campo «Avatar URL», e o link que a
 * pessoa tem à mão (Drive, Instagram) costuma ser de uma página, não de uma
 * imagem: o `<AvatarImage src={user.avatar_url}>` do `UserMenu` fica em branco
 * e a pessoa continua nas iniciais. A imagem passa a ser guardada no Storage da
 * PRÓPRIA instalação e servida por `/api/v1/profile/avatar/{id}` — same-origin,
 * que já cabe no `img-src 'self'` da política alvo (`next.config.ts`; hoje só
 * no Report-Only, que registra e não bloqueia).
 *
 * ─── A ORDEM, e por que ela é a decisão desta rota ──────────────────────────
 *
 *  1. **sessão** — antes de ler um byte. Sem sessão não há de quem ser o
 *     arquivo, e um upload anônimo não tem para onde ir: 401 nomeado.
 *  2. **rate limit** — por USUÁRIO, depois do gate. A instalação self-host não
 *     tem proxy (`x-forwarded-for` não existe no kit padrão), então um balde por
 *     IP seria um balde global; quem chegou aqui já tem identidade estável.
 *  3. **teto (413)** — `lerCorpoComTeto` recusa pelo `content-length` antes de
 *     ler e aborta o stream no primeiro byte além do limite quando o cabeçalho
 *     não existe (envio em partes). O `file.size` abaixo é a segunda conferência,
 *     para o corpo que já veio inteiro abaixo do teto do envelope.
 *  4. **SVG (415)** — com a razão dita em português. Servido pela nossa rota, um
 *     SVG executaria script no NOSSO origin; a frase explica e oferece a saída.
 *  5. **tipo pelos BYTES (415)** — `file.type` é o campo que o cliente escolhe
 *     e não decide nada; ele entra só no `details`, para o log mostrar a mentira.
 *  6. **sobe → grava → só então apaga.** Inverter troca "sobra um arquivo" por
 *     "a pessoa fica sem foto": se a gravação falhar depois do delete, o
 *     `avatar_url` aponta para um objeto que não existe mais. O custo do erro na
 *     ordem certa é um órfão de ≤2 MB.
 *
 * ─── QUEM é sobrescrito: só a própria pessoa, e isso é estrutural ───────────
 *
 * Não existe parâmetro de usuário em lugar nenhum: o id vem de `loadAuthUser()`,
 * o caminho é montado com ELE (`perfil/<id>/<uuid>`) e o `updateUser` da sessão
 * só alcança a própria linha. Um `user_id` mandado no corpo é ignorado — não há
 * ramo que o leia. A cerca de exclusão (`podeApagarAvatar`) assevera o prefixo
 * na hora de apagar, porque o `remove()` roda como `service_role`, que ignora
 * RLS: um `avatar_url` adulterado (versão antiga, escrita direta no banco) não
 * pode virar a remoção do arquivo de outra pessoa.
 *
 * ─── Sem código de auditoria novo ───────────────────────────────────────────
 *
 * Reusa `profile.updated`, a MESMA ação de `app/actions/settings/updateProfile.ts`:
 * o objeto mudado é o mesmo (o perfil), e um código por campo faria o filtro do
 * painel crescer sem responder pergunta nova.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { comIdDaRequisicao, fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { invalidarUsuario } from "@/lib/auth/cache-curto";
import { loadAuthUser } from "@/lib/auth/server";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import {
  caminhoDoAvatar,
  idDoAvatarGravado,
  podeApagarAvatar,
  TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL,
  urlDoAvatar,
  BUCKET_DO_AVATAR_DO_PERFIL,
} from "@/lib/profile/avatar";
import {
  farejarTipoDeAvatar,
  pareceSvg,
  RECUSA_DE_FORMATO,
  RECUSA_DE_SVG,
} from "@/lib/profile/avatar-arquivo";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** 10 trocas de foto por pessoa a cada 5 min — mesma régua do logo. */
const TETO_POR_USUARIO = 10;
const JANELA_SEGUNDOS = 300;

/** Folga do envelope multipart sobre o teto do arquivo. */
const FOLGA_DO_ENVELOPE = 64 * 1024;

/**
 * Apaga um objeto — e só se ele estiver na pasta de QUEM PEDIU.
 *
 * Nunca falha a requisição: quando chega aqui, o `avatar_url` novo já está
 * gravado e a tela já mostra a foto certa. O que não pode é a recusa ser
 * silenciosa — caminho fora do escopo é dado adulterado, e este é o único lugar
 * onde esse sinal aparece.
 */
async function apagarObjeto(
  caminho: string | null,
  userId: string,
  motivo: "troca" | "remocao" | "desfazer-upload",
): Promise<void> {
  if (!caminho) return;
  if (!podeApagarAvatar(caminho, userId)) {
    logger.error("[profile/avatar] recusei apagar arquivo fora da pasta de quem pediu", {
      motivo,
      caminho_recusado: caminho,
    });
    return;
  }
  const { error } = await createAdminClient()
    .storage.from(BUCKET_DO_AVATAR_DO_PERFIL)
    .remove([caminho]);
  if (error) {
    logger.warn("[profile/avatar] arquivo ficou órfão", {
      motivo,
      caminho,
      detalhe: error.message,
    });
  }
}

/** Caminho do arquivo GRAVADO no perfil de quem pediu, se ele for desta instalação. */
function caminhoDoAvatarGravado(url: string | null | undefined, userId: string): string | null {
  const arquivoId = idDoAvatarGravado(url, userId);
  return arquivoId ? caminhoDoAvatar(userId, arquivoId) : null;
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();

  // 1. Sessão ANTES do corpo: sem identidade não há dono para o arquivo.
  const user = await loadAuthUser();
  if (!user) {
    return fail("unauthenticated", "Faça login para enviar sua foto.", 401, { requestId });
  }

  // 2. Rate limit por usuário (ver o cabeçalho).
  const limite = await checkRateLimit(
    `profile-avatar:${user.id}`,
    TETO_POR_USUARIO,
    JANELA_SEGUNDOS,
  );
  if (!limite.allowed) {
    return fail("rate_limited", traduzir("Muitas trocas de foto seguidas. Tente em alguns minutos.", user.idioma), 429, {
      requestId,
      headers: { "Retry-After": String(JANELA_SEGUNDOS) },
    });
  }

  // 3. Teto antes de qualquer leitura de arquivo.
  const corpo = await lerCorpoComTeto(req, TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL + FOLGA_DO_ENVELOPE, {
    requestId,
    idioma: user.idioma,
    acimaDoTeto: traduzir("A foto precisa ter até 2 MB.", user.idioma),
  });
  if (!corpo.ok) return corpo.response;

  const form = await corpo.corpo.formData().catch(() => null);
  const arquivo = form?.get("file");
  if (!(arquivo instanceof File)) {
    return fail("validation_failed", "Campo 'file' (multipart) obrigatório.", 422, { requestId });
  }
  if (arquivo.size > TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL) {
    return fail("payload_too_large", traduzir("A foto precisa ter até 2 MB.", user.idioma), 413, {
      requestId,
    });
  }

  const bytes = new Uint8Array(await arquivo.arrayBuffer());

  // 4. SVG tem recusa PRÓPRIA: é o formato em que se exporta imagem vetorial, e
  //    um "não suportado" genérico não diz o que fazer.
  if (pareceSvg(bytes)) {
    return fail("avatar_svg_recusado", traduzir(RECUSA_DE_SVG, user.idioma), 415, { requestId });
  }

  // 5. Tipo decidido pelos BYTES.
  const tipo = farejarTipoDeAvatar(bytes);
  if (!tipo) {
    return fail("unsupported_media_type", traduzir(RECUSA_DE_FORMATO, user.idioma), 415, {
      requestId,
      details: { content_type_declarado: arquivo.type || null },
    });
  }

  // 6. sobe → grava → apaga o anterior.
  const anterior = caminhoDoAvatarGravado(user.avatar_url, user.id);
  const novoId = randomUUID();
  const caminho = caminhoDoAvatar(user.id, novoId);

  const { error: erroUpload } = await createAdminClient()
    .storage.from(BUCKET_DO_AVATAR_DO_PERFIL)
    .upload(caminho, bytes, { contentType: tipo, upsert: false });
  if (erroUpload) {
    logger.error("[profile/avatar] upload falhou", {
      requestId,
      detalhe: erroUpload.message,
    });
    return fail("internal_error", traduzir("Erro ao subir a foto.", user.idioma), 500, { requestId });
  }

  const url = urlDoAvatar(user.id, novoId);
  const supabase = await createClient();
  const { error: erroGravacao } = await supabase.auth.updateUser({ data: { avatar_url: url } });
  if (erroGravacao) {
    // A gravação falhou DEPOIS do upload: o objeto novo é que vira órfão. Tentar
    // apagá-lo é o caminho certo e não bloqueia a resposta.
    void createAdminClient()
      .storage.from(BUCKET_DO_AVATAR_DO_PERFIL)
      .remove([caminho])
      .catch(() => undefined);
    logger.error("[profile/avatar] gravação do avatar_url falhou", {
      requestId,
      detalhe: erroGravacao.message,
    });
    return fail("internal_error", traduzir("Erro ao gravar a foto.", user.idioma), 500, {
      requestId,
    });
  }

  await apagarObjeto(anterior, user.id, "troca");

  // O `getUser` fica em cache curto: sem isto, outra aba da pessoa seguiria com
  // o `avatar_url` velho (mesmo motivo do #3696 em `updateProfile.ts`).
  invalidarUsuario(user.id);

  await audit({
    action: "profile.updated",
    actorUserId: user.id,
    organizationId: null,
    resourceType: "user",
    resourceId: user.id,
    requestId,
    ip: ipDoCliente(req.headers),
    userAgent: req.headers.get("user-agent") ?? null,
    metadata: { fields_changed: ["avatar_url"], avatar_definido: true },
  });

  return ok({ avatar_url: url }, { requestId });
}

/**
 * DELETE — a pessoa tira a própria foto.
 *
 * A ordem é: apaga o PONTEIRO primeiro, o arquivo depois. Se a remoção do
 * arquivo falhar, sobra um órfão; na ordem inversa a tela apontaria para um
 * objeto que não existe mais, e o que se vê é uma imagem quebrada.
 *
 * O campo aceita link externo colado à mão. Nesse caso não há objeto nosso — o
 * `avatar_url` é zerado e o Storage não é tocado.
 */
export async function DELETE(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();

  const user = await loadAuthUser();
  if (!user) {
    return fail("unauthenticated", "Faça login para remover sua foto.", 401, { requestId });
  }

  const anterior = caminhoDoAvatarGravado(user.avatar_url, user.id);

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ data: { avatar_url: null } });
  if (error) {
    logger.error("[profile/avatar] remoção do avatar_url falhou", {
      requestId,
      detalhe: error.message,
    });
    return fail("internal_error", traduzir("Erro ao remover a foto.", user.idioma), 500, {
      requestId,
    });
  }

  await apagarObjeto(anterior, user.id, "remocao");
  invalidarUsuario(user.id);

  await audit({
    action: "profile.updated",
    actorUserId: user.id,
    organizationId: null,
    resourceType: "user",
    resourceId: user.id,
    requestId,
    ip: ipDoCliente(req.headers),
    userAgent: req.headers.get("user-agent") ?? null,
    metadata: { fields_changed: ["avatar_url"], avatar_definido: false },
  });

  return comIdDaRequisicao(ok({ avatar_url: null }, { requestId }), requestId);
}
