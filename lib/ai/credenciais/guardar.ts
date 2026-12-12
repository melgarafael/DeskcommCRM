/**
 * GUARDAR A CHAVE DE UM PROVEDOR DE IA — o miolo, sem HTTP.
 *
 * Extraído de `POST /api/v1/ai/credentials` porque agora há um SEGUNDO caminho
 * que precisa exatamente disto: o wizard. O passo de treinar detecta que a
 * instalação não tem chave nenhuma e oferece colar uma ali — antes ele apenas
 * informava "Falta a chave da inteligência artificial", que é um beco: a pessoa
 * lê o diagnóstico e não tem o que fazer com ele.
 *
 * O que mora aqui é o que os dois caminhos precisam fazer IGUAL, e cada item
 * desta lista tem consequência de segurança se divergir: cifrar AES-GCM (nunca
 * guardar plaintext), gravar só os últimos 4 dígitos em claro, registrar no
 * audit, e validar a chave em segundo plano sem segurar a resposta. Uma segunda
 * cópia disso na Server Action divergiria no primeiro ajuste — e o ajuste que
 * divergisse seria justamente o de segurança.
 *
 * O que NÃO mora aqui: autenticação, papel e formato do erro. São do chamador,
 * porque a rota responde JSON com `requestId` e a Server Action responde para
 * uma tela em português.
 */
import { audit } from "@/lib/audit";
import { bufToBytea, encryptKey } from "@/lib/crypto/aes_gcm";
import {
  ehProvedorDeAssinatura,
  PROVEDOR_POR_ASSINATURA,
  type ProvedorComChave,
  type ProvedorDeAssinatura,
} from "@/lib/ai/pontos/provedores";
import { validateProviderKey, type ServiceProvider } from "@/lib/ai/provider-validators";
import type { createAdminClient } from "@/lib/supabase/admin";

export type ResultadoDeGuardar =
  | { ok: true; id: string; last4: string }
  | {
      ok: false;
      /**
       * `label_em_uso` é o único que o chamador precisa distinguir: é escolha do
       * usuário e tem conserto óbvio (mudar o nome). O resto é falha nossa.
       */
      motivo: "cifragem" | "label_em_uso" | "banco" | "assinatura_so_pelo_login";
      detalhe?: string;
    };

/**
 * A recusa de quem tenta CADASTRAR a assinatura do ChatGPT colando um texto.
 * Os chamadores (rota REST e onboarding) mostram esta frase quando o motivo é
 * `assinatura_so_pelo_login`.
 */
export const MENSAGEM_ASSINATURA_SO_PELO_LOGIN =
  "A conta do ChatGPT não se cadastra colando uma chave: ela se conecta pelo botão de login em IA › Credenciais.";

export type ResultadoDeRotacionar =
  | { ok: true; id: string; last4: string | null; trocouChave: boolean }
  | {
      ok: false;
      /**
       * `nao_encontrada` cobre a corrida em que a credencial sumiu entre a
       * leitura da rota e o update. `label_em_uso` é escolha do usuário; o
       * resto é falha nossa — mesma divisão de `guardarCredencial`.
       */
      motivo: "cifragem" | "label_em_uso" | "nao_encontrada" | "banco";
      detalhe?: string;
    };

export interface PedidoDeGuardar {
  admin: ReturnType<typeof createAdminClient>;
  orgId: string;
  userId: string;
  provider: ProvedorComChave | ServiceProvider;
  label: string;
  /** Plaintext. Vive só no escopo desta chamada — nunca persistido nem logado. */
  apiKey: string;
  /**
   * O endereço do provedor personalizado (#1642), GRAVADO na mesma linha da
   * chave — sem ele a validação em segundo plano lê `base_url` nulo e a
   * credencial nasce `base_url_ausente`. `undefined` para os nativos: o
   * endereço deles é intrínseco e esta coluna não é deles.
   */
  baseUrl?: string;
  requestId?: string;
}

/**
 * As colunas cifradas de uma chave nova. Existe para o cadastro e a rotação
 * usarem a MESMA cifragem: uma segunda chamada a `encryptKey` com parâmetros
 * diferentes (ou, pior, um caminho que gravasse plaintext) divergiria em
 * silêncio, e o ajuste que divergisse seria o de segurança.
 */
function colunasCifradas(apiKey: string, provider: ProvedorComChave | ServiceProvider) {
  const encrypted = encryptKey(apiKey);
  const last4 = ehProvedorDeAssinatura(provider) ? ultimo4DoLogin(apiKey) : encrypted.last4;
  return {
    api_key_encrypted: bufToBytea(encrypted.ciphertext),
    api_key_iv: bufToBytea(encrypted.iv),
    api_key_tag: bufToBytea(encrypted.tag),
    api_key_last4: last4,
    last4,
  };
}

/**
 * O RAMO DO LOGIN POR ASSINATURA em `api_key_last4` (#1672, item 3).
 *
 * O plaintext desta credencial é `JSON.stringify({access_token, refresh_token})`,
 * e o `slice(-4)` de um JSON seria o fim do objeto (`":}`) — um "últimos 4"
 * que não identifica nada. Aqui são os últimos 4 do ACCESS_TOKEN, que é o
 * token que a tela pode mostrar sem entregar o refresh. Se o JSON não tiver o
 * formato esperado, cai no mesmo recorte do resto: a coluna é NOT NULL e um
 * valor honesto vale mais que um erro de coluna.
 */
function ultimo4DoLogin(json: string): string {
  try {
    const bruto = JSON.parse(json) as Partial<{ access_token: unknown }>;
    if (typeof bruto.access_token === "string" && bruto.access_token.length > 0) {
      return bruto.access_token.slice(-4);
    }
  } catch {
    // Não é o JSON do login — o recorte de baixo responde.
  }
  return json.slice(-4);
}

/**
 * O cadastro GENÉRICO — rota REST e onboarding, onde a pessoa cola uma chave.
 *
 * Recusa a assinatura do ChatGPT SEMPRE, com o módulo `login_codex` ligado ou
 * não: a linha dela nasce marcada como validada (#1672, item 4) porque quem a
 * prova é a troca do código do login. Um texto colado por aqui viraria uma
 * credencial "validada" que ninguém provou, desviando do login inteiro. A guarda
 * mora no miolo, e não na borda, porque todo cadastro passa por aqui — um
 * chamador novo herda a recusa sem saber dela.
 */
export async function guardarCredencial(p: PedidoDeGuardar): Promise<ResultadoDeGuardar> {
  if (p.provider === PROVEDOR_POR_ASSINATURA) return { ok: false, motivo: "assinatura_so_pelo_login" };
  return inserirCredencial(p);
}

/**
 * O ÚNICO caminho de nascimento da credencial da assinatura: `guardarLoginCodex`
 * (`./login-codex.ts`), depois de o login provar o par de tokens.
 */
export async function guardarCredencialDoLogin(
  p: Omit<PedidoDeGuardar, "provider" | "baseUrl"> & { provider?: ProvedorDeAssinatura },
): Promise<ResultadoDeGuardar> {
  // O `provider` é opcional porque o primeiro login (ChatGPT) já nascia sem ele;
  // o segundo (#6056) precisa dizer o seu. Recusa qualquer id que não seja de
  // assinatura: esta porta grava PAR DE TOKENOS, e chave de API entra por
  // `guardarCredencial`.
  if (p.provider !== undefined && !ehProvedorDeAssinatura(p.provider)) {
    return { ok: false, motivo: "cifragem", detalhe: "guardarCredencialDoLogin: provedor sem login" };
  }
  return inserirCredencial({ ...p, provider: p.provider ?? PROVEDOR_POR_ASSINATURA });
}

async function inserirCredencial(p: PedidoDeGuardar): Promise<ResultadoDeGuardar> {
  let cifrada: ReturnType<typeof colunasCifradas>;
  try {
    cifrada = colunasCifradas(p.apiKey, p.provider);
  } catch (err) {
    // Sem `console.error` com a chave por perto: o que interessa é que falhou.
    return { ok: false, motivo: "cifragem", detalhe: err instanceof Error ? err.message : undefined };
  }

  const { data: created, error } = await p.admin
    .from("ai_provider_credentials")
    .insert({
      organization_id: p.orgId,
      provider: p.provider,
      label: p.label,
      api_key_encrypted: cifrada.api_key_encrypted,
      api_key_iv: cifrada.api_key_iv,
      api_key_tag: cifrada.api_key_tag,
      api_key_last4: cifrada.api_key_last4,
      ...(p.baseUrl !== undefined ? { base_url: p.baseUrl } : {}),
      // O LOGIN POR ASSINATURA nasce VALIDADO (#1672, item 4): quem prova o
      // login é a troca do código colado, que acabou de acontecer aqui em
      // cima. `loadCredential` recusa credencial sem `validated_at`, então
      // gravar sem isto faria a fiação encontrar a credencial e recusá-la.
      ...(ehProvedorDeAssinatura(p.provider) ? { validated_at: new Date().toISOString() } : {}),
      is_active: true,
      created_by: p.userId,
    })
    .select("id")
    .single();

  if (error || !created) {
    if (error?.code === "23505") return { ok: false, motivo: "label_em_uso" };
    return { ok: false, motivo: "banco", detalhe: error?.message };
  }

  const id = created.id as string;

  await audit({
    action: "ai.credential_created",
    actorUserId: p.userId,
    organizationId: p.orgId,
    resourceType: "ai_provider_credential",
    resourceId: id,
    ...(p.requestId ? { requestId: p.requestId } : {}),
    metadata: { provider: p.provider, label: p.label, last4: cifrada.last4 },
  });

  // Fire-and-forget: o plaintext vive até o callback resolver, e a resposta não
  // espera uma ida ao provedor. Guardar a chave e validá-la são coisas
  // diferentes — a segunda pode falhar por rede sem que a primeira precise ser
  // desfeita.
  void validarEmSegundoPlano(p.admin, id, p.orgId, p.provider, p.apiKey);

  return { ok: true, id, last4: cifrada.last4 };
}

/**
 * ROTACIONAR A CHAVE SEM TROCAR DE CREDENCIAL.
 *
 * É o caminho que faltava: a exclusão é bloqueada pela FK enquanto qualquer
 * versão de agente apontar para a credencial, e "excluir e recriar" era a única
 * saída oferecida — beco sem fundo no instante em que o agente está publicado.
 * Aqui a mesma credencial ganha chave nova (e/ou rótulo novo): o vínculo das
 * versões continua apontando para ela, e no próximo turno elas já usam a chave
 * nova.
 *
 * Sem `apiKey` NÃO se toca na chave: renomear não pode revalidar nada, porque
 * não há chave nova para o provedor testar. Sem `label` o nome fica; quem decide
 * o que mudou é o chamador, e o que faltar simplesmente não entra no patch.
 */
export interface PedidoDeRotacionar {
  admin: ReturnType<typeof createAdminClient>;
  orgId: string;
  /** `null` só na renovação automática do login por assinatura: a coluna é uuid. */
  userId: string | null;
  credentialId: string;
  provider: ProvedorComChave | ServiceProvider;
  /** Presente = trocar a chave. Ausente = manter a atual. Plaintext: nunca logado. */
  apiKey?: string;
  /** Presente = trocar o rótulo. Ausente = manter. */
  label?: string;
  /**
   * Só para a assinatura: a renovação automática do token é a MESMA conta, então a lista
   * de modelos continua valendo. Sem isto, cada renovação apagava `models_available` e todo
   * "Publicar" seguinte respondia `model_not_found`. Reconectar (conta que pode ser outra)
   * não passa este campo e continua zerando a lista.
   */
  manterModelos?: boolean;
  requestId?: string;
}

export async function rotacionarCredencial(
  p: PedidoDeRotacionar,
): Promise<ResultadoDeRotacionar> {
  const patch: Record<string, unknown> = {};
  let last4: string | null = null;

  if (p.apiKey !== undefined) {
    let cifrada: ReturnType<typeof colunasCifradas>;
    try {
      cifrada = colunasCifradas(p.apiKey, p.provider);
    } catch (err) {
      return { ok: false, motivo: "cifragem", detalhe: err instanceof Error ? err.message : undefined };
    }
    last4 = cifrada.last4;
    patch.api_key_encrypted = cifrada.api_key_encrypted;
    patch.api_key_iv = cifrada.api_key_iv;
    patch.api_key_tag = cifrada.api_key_tag;
    patch.api_key_last4 = cifrada.api_key_last4;
    if (ehProvedorDeAssinatura(p.provider)) {
      // O RAMO DO LOGIN (#1672, item 3): aqui não entra chave nova de API,
      // entra o par de tokens RENOVADO — e o refresh aceito PROVA o login.
      // Logo o `validated_at` passa a valer agora, em vez de zerar: zerar
      // faria `loadCredential` recusar justamente a credencial que a
      // renovação acabou de confirmar (item 4).
      patch.validated_at = new Date().toISOString();
      patch.validation_error = null;
      if (!p.manterModelos) patch.models_available = null;
    } else {
      // Chave nova = veredito antigo deixa de valer. Sem zerar, a tela mostraria
      // "Validada" (e os modelos da chave anterior) sobre uma chave que ninguém
      // testou ainda — mentira com cara de confirmação.
      patch.validated_at = null;
      patch.validation_error = null;
      patch.models_available = null;
    }
  }

  if (p.label !== undefined) patch.label = p.label;

  const { data: updated, error } = await p.admin
    .from("ai_provider_credentials")
    .update(patch)
    .eq("id", p.credentialId)
    .eq("organization_id", p.orgId)
    .select("id")
    .maybeSingle();

  if (error) {
    if (error.code === "23505") return { ok: false, motivo: "label_em_uso" };
    return { ok: false, motivo: "banco", detalhe: error.message };
  }
  if (!updated) return { ok: false, motivo: "nao_encontrada" };

  await audit({
    action: "ai.credential_updated",
    actorUserId: p.userId,
    organizationId: p.orgId,
    resourceType: "ai_provider_credential",
    resourceId: p.credentialId,
    ...(p.requestId ? { requestId: p.requestId } : {}),
    // `last4` (não a chave) e o rótulo: a trilha responde "quando girou e para
    // onde", que é a pergunta de auditoria — nunca o segredo.
    metadata: {
      provider: p.provider,
      label: p.label ?? null,
      last4,
      trocou_chave: p.apiKey !== undefined,
    },
  });

  if (p.apiKey !== undefined) {
    // Mesmo contrato do POST: validar é um segundo momento, que pode falhar por
    // rede sem desfazer a rotação; a resposta não espera o provedor.
    void validarEmSegundoPlano(p.admin, p.credentialId, p.orgId, p.provider, p.apiKey);
  }

  return { ok: true, id: p.credentialId, last4, trocouChave: p.apiKey !== undefined };
}

/**
 * O `base_url` gravado do provedor personalizado — e só dele.
 *
 * Coluna nova (migration 0413): a leitura devolve erro em vez de lançar, e o
 * `undefined` faz o validador responder `base_url_ausente` — a tela diz qual
 * endereço falta em vez de marcar "validada" uma credencial que ninguém testou.
 */
export async function lerBaseUrlDaCredencial(
  admin: ReturnType<typeof createAdminClient>,
  credentialId: string,
  organizationId: string,
): Promise<string | undefined> {
  const { data, error } = await admin
    .from("ai_provider_credentials")
    .select("base_url")
    .eq("id", credentialId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) return undefined;
  const url = typeof data?.base_url === "string" ? data.base_url.trim() : "";
  return url === "" ? undefined : url;
}

async function validarEmSegundoPlano(
  admin: ReturnType<typeof createAdminClient>,
  credentialId: string,
  organizationId: string,
  provider: ProvedorComChave | ServiceProvider,
  apiKey: string,
): Promise<void> {
  // O RAMO DO LOGIN POR ASSINATURA (#1672, item 3): não existe endpoint de
  // CHAVE para pingar neste provider. Quem prova o login é a troca do código
  // colado (ou a renovação do refresh), e é ela quem grava `validated_at`.
  // Chamar `validateProviderKey` aqui devolveria
  // `unknown_provider:openai-assinatura` e ZERARIA o `validated_at` que a
  // prova acabou de gravar — a fiação encontraria a credencial e a recusaria.
  if (ehProvedorDeAssinatura(provider)) return;
  try {
    // O endereço do provedor personalizado vem DA LINHA gravada, nunca do
    // chamador: cadastrar e revalidar testam exatamente o que o runtime vai
    // usar, e a rotação (que não mexe no endereço) continua revalidando com ele.
    const baseUrl =
      provider === "custom"
        ? await lerBaseUrlDaCredencial(admin, credentialId, organizationId)
        : undefined;
    const r = await validateProviderKey(provider, apiKey, baseUrl);
    await admin
      .from("ai_provider_credentials")
      .update(
        r.ok
          ? {
              validated_at: new Date().toISOString(),
              validation_error: null,
              models_available: r.models,
            }
          : { validated_at: null, validation_error: r.error, models_available: null },
      )
      .eq("id", credentialId)
      .eq("organization_id", organizationId);
  } catch {
    // Falha de rede na validação não pode derrubar nada: a credencial existe e
    // o campo `validated_at` continua nulo, que é a leitura honesta de "ainda
    // não sei".
  }
}
