import { capacidadesDaOrganizacao, empresaHabilitouAssistente } from "@/lib/organizacao/capacidades";
import { custoDoAssistente } from "@/lib/assistente-gerencial/custo";
import { ehPontoDoAssistente } from "@/lib/assistente-gerencial/pontos";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  MENSAGEM_PROVEDOR_DESLIGADO,
  provedorDesligadoNaInstalacao,
  provedorOferecido,
} from "@/lib/ai/pontos/provedores-oferecidos";
/**
 * GET/PUT /api/v1/ai/providers — a configuração de IA de cada ponto do sistema.
 *
 * GET devolve, para a organização ativa: os pontos (de `lib/ai/pontos/registro`),
 * o que está valendo em cada um HOJE e POR QUÊ (a origem da escolha), as
 * credenciais cadastradas e os modelos que a organização consegue de fato usar.
 *
 * PUT grava a escolha de um ponto — e RECUSA a incompatível. A recusa acontece
 * aqui, na escrita, e não na hora da chamada: aqui existe alguém olhando a tela
 * para ler o motivo e corrigir; lá existe um cliente esperando resposta, e
 * recusar naquele instante trocaria uma configuração ruim por um atendimento
 * perdido.
 */
import { enxergaImagem } from "@/lib/ai/pontos/capacidade-em-vigor";
import {
  AVISO_SERVICO_COMPATIVEL_SEM_CHAVE,
  BindingDeEmbeddingIlegivelError,
  FamiliaDaBaseIlegivelError,
  resolverChaveDeEmbedding,
} from "@/lib/ai/embeddings/chave";
import {
  gravarMarcaDeVisao,
  marcaDeVisaoDe,
  marcasDeVisaoDe,
  PROVEDOR_COM_ENDPOINT_PROPRIO,
} from "@/lib/ai/pontos/visao-da-organizacao";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import {
  decidirBinding,
  escolherModeloEconomico,
  EXPLICACAO_DA_ORIGEM,
  PONTOS_DO_AGENTE_COM_ESCOLHA_NO_PAINEL,
  PONTOS_DO_AGENTE_PUBLICADO,
  PONTOS_QUE_HERDAM_DO_AGENTE,
  type LinhaDeBinding,
} from "@/lib/ai/pontos/resolver";
import { PAPEIS, PONTOS_DE_IA, PONTO_POR_ID, PONTO_TRANSCRICAO_DE_AUDIO } from "@/lib/ai/pontos/registro";
import { PROVEDORES, ehProvedorSuportado, PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { ehProvedorDeServicoSuportado } from "@/lib/ai/pontos/provedores-de-servico";
import { listarModelosDaAssinaturaOuVazio } from "@/lib/ai/catalogo/modelos-da-assinatura";
import { validarBinding } from "@/lib/ai/pontos/validar-binding";
import { lerAmbiente } from "@/lib/instalacao/ambiente";
import {
  PROVEDOR_DE_SERVICO_COMPATIVEL,
  decidirTranscricao,
} from "@/lib/messaging/media/escada-de-transcricao";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { temPrecoNoMotor } from "@/lib/agent-engine/edge/llm/pricing";
import { modeloAposentadoNoProvedor } from "@/lib/agent-engine/edge/llm/modelos-aposentados";

export const dynamic = "force-dynamic";

interface ModeloDoCatalogo {
  provider: string;
  model_id: string;
  display_name: string;
  supports_tools: boolean;
  supports_vision: boolean;
  supports_embedding: boolean;
  input_price_per_million_cents: number | null;
  output_price_per_million_cents: number | null;
  context_window: number | null;
}

/** O knob de ambiente dos pontos do degrau econômico — o mesmo que `lib/agent-engine/env.ts` lê no worker. */
function knobDoPontoEconomico(pontoId: string): string | undefined {
  const nome =
    pontoId === "stage_classifier"
      ? "STAGE_CLASSIFIER_MODEL"
      : pontoId === "jailbreak_detect"
        ? "JAILBREAK_CLASSIFIER_MODEL"
        : undefined;
  const valor = nome === undefined ? undefined : process.env[nome]?.trim();
  return valor ? valor : undefined;
}

export async function GET(): Promise<Response> {
  const authz = await requireRole("manager", { resource: "ai_providers" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org } = authz;

  const db = await createClient();

  const [bindingsRes, credsRes, modelosRes, orgRes, agenteRes] = await Promise.all([
    db
      .from("ai_purpose_bindings")
      .select("purpose, provider, credential_id, model_id, base_url, languages, is_enabled")
      .eq("organization_id", org.orgId),
    db
      .from("ai_provider_credentials")
      .select("id, provider, label, api_key_last4, validated_at, is_active, models_available")
      .eq("organization_id", org.orgId)
      .eq("is_active", true),
    db
      .from("ai_models")
      .select(
        "provider, model_id, display_name, supports_tools, supports_vision, supports_embedding, input_price_per_million_cents, output_price_per_million_cents, context_window",
      )
      .is("deprecated_at", null)
      .order("provider")
      .order("display_name"),
    db.from("organizations").select("settings").eq("id", org.orgId).maybeSingle(),
    db
      .from("ai_agents")
      .select(
        "id, name, published_version_id, versao:ai_agent_versions!ai_agents_published_version_id_fkey(provider, model, credential_id)",
      )
      .eq("organization_id", org.orgId)
      .is("archived_at", null)
      .not("published_version_id", "is", null)
      .limit(1)
      .maybeSingle(),
  ]);

  const bindings = new Map<string, LinhaDeBinding>(
    ((bindingsRes.data ?? []) as LinhaDeBinding[]).map((b) => [b.purpose, b]),
  );

  const llm = ((orgRes.data?.settings as { llm?: Record<string, unknown> } | null)?.llm ??
    {}) as { provider?: string; default_model?: string | null; enabled_models?: unknown };
  const padraoDaOrganizacao = {
    provider: typeof llm.provider === "string" ? llm.provider : "anthropic",
    defaultModel: typeof llm.default_model === "string" ? llm.default_model : null,
  };

  const versao = (agenteRes.data as { versao?: { provider: string; model: string; credential_id: string | null } } | null)
    ?.versao;
  const agentePublicado = versao
    ? { provider: versao.provider, credentialId: versao.credential_id, model: versao.model }
    : null;

  // ⚠️ A LISTA QUE A TELA DESENHA sai daqui, e `supports_vision` dela vinha da
  // coluna — a mesma que discordava do motor. Reconciliar aqui, uma vez, é o
  // que faz a lista, o aviso do binding e o motor darem a MESMA resposta.
  // Ver `lib/ai/pontos/capacidade-em-vigor.ts`.
  //
  // No provedor de endpoint próprio (`custom`) a resposta NÃO vem do catálogo:
  // vem da marca que ESTA organização gravou (`settings.llm.vision_models`).
  // Uma linha de `ai_models` para `custom` é da instalação inteira e, portanto,
  // de outra empresa — não pode ligar a foto no endpoint desta.
  const marcasDeVisao = marcasDeVisaoDe(llm);
  const modelosGlobais = ((modelosRes.data ?? []) as ModeloDoCatalogo[]).map((m) => ({
    ...m,
    supports_vision: enxergaImagem({
      provider: m.provider,
      modelId: m.model_id,
      doCatalogo: m.supports_vision,
      marcaDaOrganizacao:
        m.provider === PROVEDOR_COM_ENDPOINT_PROPRIO
          ? marcaDeVisaoDe(marcasDeVisao, m.model_id)
          : null,
    }),
  }));
  const temAssinatura = (credsRes.data ?? []).some(
    (credential) => credential.provider === PROVEDOR_POR_ASSINATURA,
  );
  // A listagem da assinatura só ALIMENTA esta tela: se a API do catálogo SIWC
  // falhar, a tela de Credenciais continua abrindo (com a lista vazia e o
  // motivo no log) — o editor do agente é quem recebe o erro de cara (#2602).
  const modelosDaAssinatura = temAssinatura
    ? await listarModelosDaAssinaturaOuVazio(org.orgId)
    : null;

  // ─── OS MODELOS DO GATEWAY DA PRÓPRIA ORGANIZAÇÃO ─────────────────────────
  //
  // O modelo de um gateway próprio NÃO tem linha em `ai_models` — e, por
  // decisão do mantenedor na #5523, o interruptor não cria uma: a marca é da
  // organização. Sem esta lista, o cartão do modelo que o operador escolheu
  // não teria onde mostrar o interruptor, porque a tela desenha (e o seletor
  // oferece) o que vem em `modelos`.
  //
  // As fontes são as mesmas que `modeloConfiguradoNoPersonalizado` aceita como
  // "esta organização usa este modelo": binding de um ponto, padrão da
  // organização, `/models` da credencial e as marcas já gravadas (que mantêm o
  // cartão visível mesmo depois de o modelo sair de um ponto).
  const modelosDoPersonalizado = new Set<string>();
  for (const binding of bindings.values()) {
    if (binding.provider === PROVEDOR_COM_ENDPOINT_PROPRIO && binding.model_id) {
      modelosDoPersonalizado.add(binding.model_id);
    }
  }
  if (padraoDaOrganizacao.provider === PROVEDOR_COM_ENDPOINT_PROPRIO) {
    if (padraoDaOrganizacao.defaultModel) modelosDoPersonalizado.add(padraoDaOrganizacao.defaultModel);
  }
  for (const credencial of (credsRes.data ?? []) as { provider: string; models_available?: unknown }[]) {
    if (credencial.provider !== PROVEDOR_COM_ENDPOINT_PROPRIO) continue;
    if (!Array.isArray(credencial.models_available)) continue;
    for (const modelo of credencial.models_available) {
      if (typeof modelo === "string" && modelo !== "") modelosDoPersonalizado.add(modelo);
    }
  }
  for (const modelo of marcasDeVisao) modelosDoPersonalizado.add(modelo);

  const jaNaLista = new Set(modelosGlobais.map((m) => `${m.provider}|${m.model_id}`));
  const modelos = [
    ...modelosGlobais,
    ...[...modelosDoPersonalizado]
      .filter((modelId) => !jaNaLista.has(`${PROVEDOR_COM_ENDPOINT_PROPRIO}|${modelId}`))
      .map((modelId) => ({
        provider: PROVEDOR_COM_ENDPOINT_PROPRIO,
        model_id: modelId,
        display_name: modelId,
        // O catálogo não opina sobre um modelo que ele nunca viu, e assumir
        // "sem ferramentas" aqui faria a tela avisar de um defeito que ninguém
        // mediu num endpoint que ela não conhece. `true` é o default que a
        // linha manual antiga recebia do banco — o mesmo que valia antes.
        supports_tools: true,
        supports_vision: marcaDeVisaoDe(marcasDeVisao, modelId) === true,
        supports_embedding: false,
        input_price_per_million_cents: null,
        output_price_per_million_cents: null,
        context_window: null,
      })),
    ...(modelosDaAssinatura ?? []).map((m) => ({
      ...m,
      supports_vision: enxergaImagem({
        provider: "openai",
        modelId: m.model_id,
        doCatalogo: m.supports_vision,
      }),
    })),
  ];
  const capacidadePorModelo = new Map(modelos.map((m) => [`${m.provider}|${m.model_id}`, m]));

  // ─── QUEM OUVE O ÁUDIO: a MESMA escada do worker (#2189/#2190) ────────────
  //
  // A tela não decide sozinha o que o worker decide lá longe: ela roda a
  // escada com os MESMOS dados que já estão nesta requisição — credenciais
  // ativas da organização e knobs do `.env` do processo — e entrega a decisão
  // ao resolvedor. Um lugar decide; os dois lados leem o mesmo lugar; a régua
  // `tests/unit/a-tela-e-o-motor-concordam-sobre-imagem.test.ts` compara.
  //
  // A aproximação é sobre EXISTIR chave, nunca sobre qual é: o anúncio só
  // precisa saber em qual degrau o áudio cai. "Existe" aqui é o mesmo critério
  // de `resolveOrgLlmConfig` — credencial ATIVA e VALIDADA da organização, ou
  // a chave da instalação em `.env` (o Google não tem chave de instalação, e
  // `lerAmbiente` devolve `false` para ele, como o runtime recusa).
  const ambienteDaInstalacao = lerAmbiente();
  const credenciais = (credsRes.data ?? []) as { provider: string; validated_at: string | null }[];
  const chaveExiste = (provider: string): string | null =>
    credenciais.some((c) => c.provider === provider && c.validated_at) ||
    ambienteDaInstalacao.chavesDeProvedor[provider] === true
      ? "chave-existente"
      : null;
  const transcricao = await decidirTranscricao({
    conversa:
      padraoDaOrganizacao.defaultModel !== null
        ? {
            provider: padraoDaOrganizacao.provider,
            apiKey: chaveExiste(padraoDaOrganizacao.provider),
            modelId: padraoDaOrganizacao.defaultModel,
            // A base do provedor custom não é selecionada aqui; ela só muda
            // PARA ONDE a chamada vai, e este lado pergunta QUAL degrau roda.
            baseUrl: null,
          }
        : null,
    chaveOpenai: async () => chaveExiste("openai"),
    // Degrau 0: o mesmo critério do worker — binding ligado no Scribe E chave
    // do ElevenLabs existente. Sem a chave, a tela anuncia o degrau seguinte,
    // que é o que o worker de fato roda.
    elevenlabsEscolhido: async () => {
      const b = bindings.get("transcricao_de_audio");
      return b?.is_enabled && b.provider === "elevenlabs" && chaveExiste("elevenlabs")
        ? { apiKey: "chave-existente", modelId: b.model_id ?? "scribe_v1" }
        : null;
    },
    // Degrau 0b (#4713): o serviço compatível com OpenAI que a organização
    // escolheu. Aqui a tela só precisa saber QUAL degrau vale — a chave é um
    // marcador, como no Scribe acima, e a escada recusa a escolha incompleta
    // com a frase que o cartão mostra. Sem chave `custom` utilizável, o degrau
    // não existe e o anúncio diz o degrau que o worker de fato roda.
    servicoCompativelEscolhido: async () => {
      const b = bindings.get("transcricao_de_audio");
      if (!b?.is_enabled || b.provider !== PROVEDOR_DE_SERVICO_COMPATIVEL) return null;
      if (!chaveExiste(PROVEDOR_DE_SERVICO_COMPATIVEL)) return null;
      return {
        apiKey: "chave-existente",
        baseUrl: b.base_url,
        modelId: b.model_id,
        languages: b.languages ?? null,
      };
    },
  });

  const assistenteLigado = empresaHabilitouAssistente(orgRes.data?.settings)
    && await moduloLigado(createAdminClient(), "studio", org.orgId);
  // O serviço compatível escolhido para o material que o motor não pode
  // cumprir (chave apagada, desativada ou não validada): a MESMA pergunta que o
  // indexador faz, para a tela não anunciar uma escolha que está parada.
  const servicoCompativelParado = new Set<string>();
  for (const ponto of ["embedding_indexar", "embedding_consultar"] as const) {
    if (bindings.get(ponto)?.provider !== "custom") continue;
    try {
      if ((await resolverChaveDeEmbedding(org.orgId, ponto)) === null) servicoCompativelParado.add(ponto);
    } catch (err) {
      // Leitura falhou agora: a tela não afirma nada; o worker tenta de novo.
      if (!(err instanceof FamiliaDaBaseIlegivelError || err instanceof BindingDeEmbeddingIlegivelError)) {
        throw err;
      }
    }
  }

  const pontos = PONTOS_DE_IA.filter((ponto) => assistenteLigado || !ehPontoDoAssistente(ponto.id)).map((ponto) => {
    const decisao = decidirBinding({
      pontoId: ponto.id,
      binding: bindings.get(ponto.id) ?? null,
      // Só os pontos que de fato consomem o agente. Em runtime quem sinaliza a
      // herança é a PRESENÇA do `llmOverride`, e esta tela não tem esse sinal:
      // passar o agente para todo ponto faria a coluna "está usando" anunciar o
      // modelo do agente em ponto que nunca o herda — a mesma tela que mente,
      // virada do avesso. O follow-up (`PONTOS_DO_AGENTE_COM_ESCOLHA_NO_PAINEL`)
      // entra: sem escolha no painel, ele É o agente — e a tela tem de anunciar
      // o modelo da versão publicada, não o padrão da organização.
      agentePublicado:
        PONTOS_DO_AGENTE_PUBLICADO.has(ponto.id) ||
        PONTOS_DO_AGENTE_COM_ESCOLHA_NO_PAINEL.has(ponto.id) ||
        PONTOS_QUE_HERDAM_DO_AGENTE.has(ponto.id)
          ? agentePublicado
          : null,
      // DÍVIDA, não impossibilidade. A justificativa aqui dizia "o servidor web
      // não enxerga o env do worker", e isso é falso: `docker-compose.prod.yml`
      // dá o MESMO `env_file: .env` ao serviço `app` e ao `worker`. O que de
      // fato só existe do lado do worker são os knobs de NOME DE MODELO
      // (STAGE_CLASSIFIER_MODEL e irmãos), declarados apenas no schema Zod de
      // `lib/agent-engine/env.ts` — `process.env` os lê normalmente aqui, como
      // `lib/instalacao/ambiente.ts` já faz para as chaves.
      // Enquanto ficar `undefined`, a origem "veio da instalação" nunca aparece
      // nesta tela, mesmo quando é ela que vale em runtime.
      // Os dois pontos do degrau econômico leem o knob: com ele preenchido, o
      // motor roda o knob e a tela anunciaria o econômico. Os demais seguem a
      // dívida descrita acima.
      modeloDeAmbiente: knobDoPontoEconomico(ponto.id),
      padraoDaOrganizacao,
      // A MESMA escolha econômica do seam (`binding-do-ponto.ts`), sobre o mesmo
      // catálogo e a mesma restrição de modelos habilitados — senão a tela
      // anunciaria o modelo do agente num classificador que roda no econômico.
      economicoDoProvedor: (provider, modeloAtual) =>
        escolherModeloEconomico(
          modelosRes.data ?? [],
          provider,
          modeloAtual,
          Array.isArray(llm.enabled_models)
            ? llm.enabled_models.filter((m): m is string => typeof m === "string")
            : [],
          temPrecoNoMotor,
          modeloAposentadoNoProvedor,
        ),
      // A escada só muda a resposta do ponto que ela governa; o resolvedor a
      // lê apenas em `fixo.escada`.
      transcricao,
    });
    const chave = `${decisao.provider}|${decisao.modelId ?? ""}`;
    const capacidade = capacidadePorModelo.get(chave);
    return {
      id: ponto.id,
      rotulo: ponto.rotulo,
      oQueFaz: ponto.oQueFaz,
      papel: ponto.papel,
      exige: ponto.exige,
      sintomaDeFalha: ponto.sintomaDeFalha,
      fixo: ponto.fixo ?? null,
      /**
       * Escolha do agente publicado — a tela mostra como leitura, com link.
       *
       * Depende de EXISTIR versão publicada: é a mesma condição que o resolvedor
       * usa (`resolver.ts` exige `agentePublicado !== null`). Sem o `&&`, uma
       * instalação recém-feita — nenhum agente publicado ainda — abria o painel
       * com os DOIS pontos que respondem o cliente sem seletor, dizendo que são
       * governados por uma versão publicada que não existe e mandando
       * configurar num lugar vazio. É a primeira tela da feature; travá-la no
       * primeiro uso é o pior lugar para esse defeito estar.
       */
      mandadoPeloAgente: agentePublicado !== null && PONTOS_DO_AGENTE_PUBLICADO.has(ponto.id),
      efetivo: {
        provider: decisao.provider,
        // O modelo de transcrição vem DA ESCADA, e não de um literal no
        // registro nem de um override aqui (#2190): a mesma
        // `decidirTranscricao` do worker escolhe o degrau, e o resolvedor
        // devolve o anúncio daquele degrau. Um override seria um segundo
        // lugar decidindo o mesmo assunto — a forma como o defeito nasceu.
        modelId: decisao.modelId,
        credentialId: decisao.credentialId,
        baseUrl: decisao.baseUrl,
        // Idioma do ponto (#4713): o cartão só mostra o campo no serviço
        // compatível com OpenAI, e edita o que já está gravado.
        languages: decisao.languages ?? null,
        origem: decisao.origem,
        // O motivo ESCOLHIDO, quando a origem tem um (a escada devolve o do
        // degrau escolhido): "por que este áudio vai para aquele lugar", que a
        // frase genérica da origem não sabe dizer.
        porQue: decisao.motivo ?? EXPLICACAO_DA_ORIGEM[decisao.origem],
      },
      avisos: [
        ...decisao.avisos,
        // A escolha que não pôde ser cumprida (#4713) aparece no cartão, e não
        // só no log do worker: quem gravou a linha sem endereço precisa ler na
        // tela por que o áudio continua caindo no serviço da instalação.
        ...(ponto.id === PONTO_TRANSCRICAO_DE_AUDIO ? transcricao.recusas : []),
        ...(servicoCompativelParado.has(ponto.id) ? [t(AVISO_SERVICO_COMPATIVEL_SEM_CHAVE)] : []),
        // O aviso de capacidade é recalculado aqui porque só o servidor tem o
        // catálogo; o resolvedor puro não consulta banco.
        ...(capacidade && ponto.exige.tools === true && !capacidade.supports_tools
          ? [
              t(`O modelo em uso não sabe usar as ferramentas do CRM — o agente conversa, mas não registra nada no funil.`),
            ]
          : []),
      ],
    };
  });

  // O módulo `login_codex` desligado tira a assinatura da lista E a linha do
  // login das credenciais — a mesma regra da tela de Credenciais.
  const oferece = await provedorOferecido(createAdminClient());

  return ok({
    ...(assistenteLigado ? { custo_assistente: await custoDoAssistente(org.orgId) } : {}),
    papeis: PAPEIS,
    pontos,
    // O padrão decide o modelo de TODO ponto sem binding explícito — numa
    // instalação nova, 24 dos 25. Ele já era usado aqui para resolver cada
    // ponto; o que faltava era CHEGAR À TELA, e sem isso não havia como
    // mostrá-lo nem trocá-lo (invariante 6: toda configuração tem superfície).
    padrao: padraoDaOrganizacao,
    provedores: PROVEDORES.filter((p) => oferece(p.id)),
    // Só chave de quem CONVERSA. A do Jev contada aqui apagaria o aviso "você
    // ainda não cadastrou nenhuma chave" com a empresa sem IA para atender, e
    // nenhum ponto desta tela sabe usá-la.
    credenciais: (credsRes.data ?? []).filter((c) => oferece(c.provider)),
    // Sem chave cadastrada, o aviso só pode dizer "o atendimento usa a chave que
    // veio na instalação" quando ela existe. A mesma conta de
    // `app/app/ai/credentials/page.tsx`.
    instalacaoTemChave: instalacaoTemChaveDeIa(),
    modelos,
    podeEditar: roleAtLeast(org.role, "admin"),
  });
}

const corpoDoPut = z.object({
  purpose: z.string().min(1),
  // A migration 0127 removeu os CHECKs do banco dizendo que "a garantia de que
  // a tela não oferece opção inválida passa a morar" na lista de provedores —
  // mas a lista não era aplicada em NENHUM ponto de escrita. Um PUT direto (e a
  // API é pública) gravava `provider: "foobar"`, a rota respondia 200, e todo
  // uso daquele ponto morria em produção com provedor desconhecido. Metade da
  // defesa transferida e nunca instalada.
  //
  // Também aceita provedor de SERVIÇO (voz, hoje): um ponto fixo-com-menu
  // (`transcricao_de_audio`) pode gravar `provider: "elevenlabs"`, que não
  // está em `ehProvedorSuportado` (lista de chat). Qual provider vale para
  // qual PONTO é checado abaixo, em `validarBinding` — aqui só se confirma
  // que a instalação CONHECE o provider, de algum dos dois mundos.
  provider: z
    .string()
    .min(1)
    .refine((p) => ehProvedorSuportado(p) || ehProvedorDeServicoSuportado(p), {
      message:
        "provedor não suportado por esta instalação — escolha um da lista em Agente de IA → Provedores",
    }),
  model_id: z.string().min(1),
  credential_id: z.string().uuid().nullable().optional(),
  base_url: z.string().url().nullable().optional(),
  /**
   * Idioma da ESCUTA deste ponto (#4713), opcional. Mesma forma tolerante de
   * `TRANSCRIPTION_LANGUAGES`: ISO-639-1 (2 a 3 letras). Vazio/nulo = o
   * serviço detecta sozinho.
   */
  languages: z
    .array(z.string().trim().regex(/^[a-z]{2,3}$/i, "use o código do idioma, como pt, es ou en"))
    .max(6)
    .nullable()
    .optional(),
  is_enabled: z.boolean().optional(),
});

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("admin", { resource: "ai_providers" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user, org } = authz;

  const parsed = corpoDoPut.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("invalid_body", t("corpo inválido"), 422, { details: parsed.error.issues });
  }
  const corpo = parsed.data;
  if (ehPontoDoAssistente(corpo.purpose) &&
      !(await capacidadesDaOrganizacao(createAdminClient(), org.orgId)).includes("assistente_do_crm")) {
    return fail("not_found", t("O assistente está desligado nesta empresa."), 404);
  }
  const desligado = await provedorDesligado(corpo.provider);
  if (desligado) return desligado;

  const ponto = PONTO_POR_ID.get(corpo.purpose);
  if (!ponto) return fail("ponto_desconhecido", `"${corpo.purpose}" não é um ponto do sistema`, 404);

  const db = await createClient();

  // A capacidade vem do catálogo (o que o FABRICANTE declara), nunca de
  // heurística sobre o nome do modelo.
  const { data: modelo } = await db
    .from("ai_models")
    .select("model_id, supports_tools, supports_vision")
    .eq("provider", corpo.provider)
    .eq("model_id", corpo.model_id)
    .is("deprecated_at", null)
    .maybeSingle();

  // Modelos da assinatura são por organização e não entram no catálogo global
  // `ai_models`. Resolva o catálogo da conta conectada para validar capacidades
  // com a mesma informação que alimenta o seletor da tela. Se a consulta falhar
  // (rede, 401/403), o modelo fica "desconhecido" e grava com aviso — o mesmo
  // caminho de antes —, em vez de a falha virar um 500 na gravação.
  const modeloDaAssinatura =
    corpo.provider === PROVEDOR_POR_ASSINATURA
      ? (await listarModelosDaAssinaturaOuVazio(org.orgId)).find((m) => m.model_id === corpo.model_id) ?? null
      : null;
  const modeloConhecido =
    corpo.provider === PROVEDOR_POR_ASSINATURA ? modeloDaAssinatura !== null : modelo !== null;

  const validacao = validarBinding({
    pontoId: corpo.purpose,
    provider: corpo.provider,
    modelo: {
      model_id: corpo.model_id,
      supports_tools:
        corpo.provider === PROVEDOR_POR_ASSINATURA
          ? modeloDaAssinatura?.supports_tools ?? false
          : modelo?.supports_tools ?? false,
      // A capacidade vem do MOTOR, não da coluna: os dois discordavam e a tela
      // avisava "não enxerga imagens" sobre modelo que enxerga. Ver
      // `lib/ai/pontos/capacidade-em-vigor.ts`.
      supports_vision: enxergaImagem({
        provider: modeloDaAssinatura ? "openai" : corpo.provider,
        modelId: corpo.model_id,
        doCatalogo:
          corpo.provider === PROVEDOR_POR_ASSINATURA
            ? modeloDaAssinatura?.supports_vision ?? null
            : modelo?.supports_vision ?? null,
      }),
      conhecido: modeloConhecido,
    },
  });
  if (!validacao.ok) {
    return fail(validacao.codigo, validacao.mensagem, 422);
  }

  // A credencial precisa ser DESTA organização. O client de sessão já aplica
  // RLS, mas a checagem explícita devolve mensagem em vez de um silencioso
  // "0 linhas" que a tela leria como sucesso.
  if (corpo.credential_id) {
    const { data: cred } = await db
      .from("ai_provider_credentials")
      .select("id, provider")
      .eq("id", corpo.credential_id)
      .eq("organization_id", org.orgId)
      .maybeSingle();
    if (!cred) return fail("credencial_invalida", t("chave não encontrada nesta organização"), 422);
    if (cred.provider !== corpo.provider) {
      return fail(
        "credencial_de_outro_provedor",
        `a chave escolhida é de ${cred.provider}, mas o ponto foi configurado para ${corpo.provider}. ` +
          `Modelo e chave precisam ser do mesmo provedor, senão a chamada é recusada pelo endpoint.`,
        422,
      );
    }
  }

  // #4713 · A ESCOLHA INCOMPLETA NÃO É GRAVADA. Aqui há alguém olhando a tela
  // para ler o motivo; na hora da chamada há um cliente esperando resposta. A
  // escada também recusa (e cai para o próximo degrau), mas o lugar de avisar
  // quem configurou é a porta de escrita.
  const opcaoEscolhida = ponto.fixo?.opcoes?.find(
    (o) => o.provider === corpo.provider && (o.modeloLivre === true || o.modelId === corpo.model_id),
  );
  if (opcaoEscolhida?.modeloLivre === true && !corpo.base_url) {
    return fail(
      "escolha_incompleta",
      t(
        "o serviço compatível com OpenAI precisa do endereço (base URL) para onde o áudio vai — sem ele a escolha não pode ser cumprida e o áudio continua no serviço desta instalação",
      ),
      422,
    );
  }
  // O serviço compatível dos pontos de embedding (par fechado, sem modelo
  // livre) tem o endereço na própria credencial `custom`. Sem chave escolhida,
  // a tela passaria a anunciar o serviço e o motor seguiria na escada — a
  // chave automática que a pessoa quis justamente deixar de usar.
  if (opcaoEscolhida?.provider === "custom" && opcaoEscolhida.modeloLivre !== true && !corpo.credential_id) {
    return fail(
      "escolha_incompleta",
      t(
        "o serviço compatível com OpenAI precisa de uma chave personalizada cadastrada em Credenciais — sem ela o material continua sendo lido pela chave automática",
      ),
      422,
    );
  }

  const { data: gravado, error } = await db
    .from("ai_purpose_bindings")
    .upsert(
      {
        organization_id: org.orgId,
        purpose: corpo.purpose,
        provider: corpo.provider,
        model_id: corpo.model_id,
        credential_id: corpo.credential_id ?? null,
        base_url: corpo.base_url ?? null,
        // Só o ponto de transcrição lê esta coluna hoje; gravar nula nos outros
        // mantém a linha honesta (o mesmo lugar que a lê é o único que a usa).
        languages: corpo.purpose === PONTO_TRANSCRICAO_DE_AUDIO ? (corpo.languages ?? null) : null,
        is_enabled: corpo.is_enabled ?? true,
      },
      { onConflict: "organization_id,purpose" },
    )
    .select("id, purpose, provider, model_id, credential_id, base_url, languages, is_enabled")
    .maybeSingle();

  if (error) return fail("save_failed", error.message, 500);
  if (!gravado) {
    // Upsert que casa zero linhas devolve sucesso no PostgREST — a tela diria
    // "salvo" sem nada ter sido gravado.
    return fail("save_failed", t("nada foi gravado — verifique as permissões da organização"), 500);
  }

  void audit({
    action: "ai.purpose_binding_updated",
    organizationId: org.orgId,
    actorUserId: user.id,
    resourceType: "ai_purpose_binding",
    // O ID DA LINHA, não o `purpose`. `api_audit_log.resource_id` é **uuid**, e
    // `purpose` é texto (`stage_classifier`): o INSERT falhava com 22P02
    // (`invalid input syntax for type uuid`) e — como o audit é
    // fire-and-forget — o erro ia só para o log do servidor. Resultado: NENHUMA
    // troca de modelo era auditada, num painel cujo efeito é justamente mudar
    // para onde o dinheiro e os dados do cliente vão. Achado dirigindo a tela;
    // nenhum gate via, porque nada assertava a linha de auditoria.
    resourceId: (gravado as { id?: string }).id ?? null,
    // O modelo entra no metadata, a credencial NÃO — só o id dela seria
    // inócuo, mas o hábito de mandar campo de credencial para o audit é o que
    // acaba vazando a chave quando alguém troca o campo de lugar.
    metadata: {
      purpose: corpo.purpose,
      provider: corpo.provider,
      model_id: corpo.model_id,
      tem_endpoint_proprio: Boolean(corpo.base_url),
    },
  });

  return ok({ binding: gravado, avisos: validacao.avisos });
}


const corpoDoPatch = z.object({
  provider: z
    .string()
    .min(1)
    .refine(ehProvedorSuportado, {
      message:
        "provedor não suportado por esta instalação — escolha um da lista em Agente de IA → Provedores",
    }),
  default_model: z.string().min(1),
});

/**
 * Troca o PADRÃO da organização — o modelo que vale em todo ponto sem binding
 * explícito.
 *
 * Uma escrita aqui muda o comportamento de dezenas de pontos de uma vez, e é
 * por isso que exige `admin` como o PUT: quem pode mudar um ponto pode mudar
 * todos, mas quem não pode mudar nenhum não muda o padrão pela porta dos fundos.
 */
export async function PATCH(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("admin", { resource: "ai_providers" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user, org } = authz;

  const parsed = corpoDoPatch.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("invalid_body", t("corpo inválido"), 422, { details: parsed.error.issues });
  }
  const corpo = parsed.data;
  const desligado = await provedorDesligado(corpo.provider);
  if (desligado) return desligado;

  const db = await createClient();

  // O modelo tem de existir no catálogo DAQUELE provedor. Sem esta conferência,
  // um erro de digitação vira padrão da organização e derruba todo ponto
  // herdado — o mesmo modo de falha que o `PUT` já evita ponto a ponto.
  const { data: modelo } = await db
    .from("ai_models")
    .select("model_id")
    .eq("provider", corpo.provider)
    .eq("model_id", corpo.default_model)
    .maybeSingle();

  const modeloDaAssinatura =
    corpo.provider === PROVEDOR_POR_ASSINATURA
      ? (await listarModelosDaAssinaturaOuVazio(org.orgId)).find((m) => m.model_id === corpo.default_model) ?? null
      : null;

  // MAS A CONFERÊNCIA SÓ VALE SE HOUVER CATÁLOGO PARA CONFERIR. `ai_models` é
  // populada pela sincronização do catálogo; numa instalação recém-feita, ou
  // numa que não roda scheduler, ela está VAZIA para o provedor escolhido — e o
  // `404` abaixo recusava todo modelo, inclusive o certo, digitado de dentro da
  // tela, que é o único caminho que sobra quando o combo está vazio. Era a
  // segunda porta do mesmo defeito que o `PUT` já tinha resolvido: lá o
  // `validar-binding.ts` aceita modelo fora do catálogo e devolve
  // `conhecido: false` como aviso (é o que o `CartaoDoPonto` mostra).
  //
  // Então a pergunta muda de "conheço ESTE modelo?" para "conheço algum modelo
  // deste provedor?": com catálogo presente o `404` continua e segue pegando o
  // erro de digitação; sem catálogo nenhum, não há o que conferir — a escrita
  // passa e sai com aviso. Recusar aqui seria inventar uma verificação que esta
  // instalação não tem como fazer, e travar a tela que existe justamente para
  // configurar isso.
  let avisos: string[] = [];
  const modeloConhecido =
    corpo.provider === PROVEDOR_POR_ASSINATURA ? modeloDaAssinatura !== null : modelo !== null;
  if (!modeloConhecido) {
    if (corpo.provider !== PROVEDOR_POR_ASSINATURA) {
      const { data: algumDoProvedor } = await db
        .from("ai_models")
        .select("model_id")
        .eq("provider", corpo.provider)
        .limit(1)
        .maybeSingle();
      if (algumDoProvedor) {
        return fail(
          "modelo_desconhecido",
          t(`"${corpo.default_model}" não está no catálogo de ${corpo.provider}`),
          404,
        );
      }
    }
    avisos = [
      t(
        `o catálogo de ${corpo.provider} ainda não foi sincronizado nesta instalação, então não deu para conferir "${corpo.default_model}" — se o identificador estiver errado, todo ponto que herda o padrão vai falhar.`,
      ),
    ];
  }

  // ⚠️ CLIENTE ADMIN, E NÃO É ATALHO: a RLS de `organizations` só deixa
  // ESCREVER quem é platform admin. Com o cliente de sessão, o `update` abaixo
  // casa ZERO linhas para o `admin` do próprio tenant — e o PostgREST devolve
  // SUCESSO, sem erro. Medido: `admin` da org → 0 linhas afetadas; mesmo
  // comando com o cliente admin → 1. É a pior forma de falhar, porque a tela
  // diria "salvo".
  //
  // Como o `install.sh` cria o dono da instalação COMO platform admin, o
  // caminho funcionaria na máquina de quem testa e quebraria para o segundo
  // administrador do time — o tipo de defeito que só aparece no cliente.
  //
  // É o que fazem os oito escritores de `organizations` deste repo, com o
  // gêmeo exato em `app/actions/auth/politicaDeMfa.ts:62`, que escreve o MESMO
  // jsonb. O `.eq("id", org.orgId)` abaixo é obrigatório e não decorativo: o
  // service role passa por cima da RLS, então o filtro de tenant vira
  // responsabilidade deste arquivo. `org.orgId` vem do `requireRole` (cookie/
  // JWT), nunca do corpo.
  const admin = createAdminClient();

  // MERGE, nunca sobrescrita. `organizations.settings` é um jsonb compartilhado
  // — `branding` (a marca da instalação) e `security` (a política de MFA) moram
  // nele. Um `update({ settings: { llm } })` ingênuo apaga os dois em silêncio, e
  // o sintoma aparece dias depois, longe daqui.
  const { data: orgAtual, error: readErr } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", org.orgId)
    .maybeSingle();
  if (readErr || !orgAtual) return fail("internal_error", t("Não consegui ler esta configuração agora."), 500);

  const settingsAtuais = ((orgAtual?.settings ?? {}) as Record<string, unknown>) || {};
  const settings = {
    ...settingsAtuais,
    llm: { provider: corpo.provider, default_model: corpo.default_model },
  };

  const { data: gravado, error } = await admin
    .from("organizations")
    .update({ settings })
    .eq("id", org.orgId)
    .select("settings")
    .maybeSingle();

  if (error) return fail("save_failed", error.message, 500);
  if (!gravado) {
    // Mesma armadilha do PUT: no PostgREST, update que casa zero linhas volta
    // como sucesso, e a tela diria "salvo" sem nada ter sido gravado.
    return fail("save_failed", t("nada foi gravado — verifique as permissões da organização"), 500);
  }

  void audit({
    action: "ai.org_default_updated",
    organizationId: org.orgId,
    actorUserId: user.id,
    resourceType: "organization",
    resourceId: org.orgId,
    metadata: { provider: corpo.provider, default_model: corpo.default_model },
  });

  return ok({
    padrao: { provider: corpo.provider, defaultModel: corpo.default_model },
    avisos,
  });
}

const PROVEDOR_PERSONALIZADO = PROVEDOR_COM_ENDPOINT_PROPRIO;

const corpoDoPost = z.object({
  // Só o provedor personalizado: nos demais, a capacidade vem do catálogo
  // sincronizado e a tela não oferece o controle.
  provider: z
    .string()
    .min(1)
    .refine(ehProvedorSuportado, {
      message:
        "provedor não suportado por esta instalação — escolha um da lista em Agente de IA → Provedores",
    }),
  model_id: z.string().min(1),
  supports_vision: z.boolean(),
});

/**
 * Declara se UM modelo do provedor personalizado enxerga imagens.
 *
 * ═══ Por que esta porta existe ════════════════════════════════════════════════
 *
 * O provedor personalizado (`custom`) é tratado como ROTEADOR pelo motor
 * (`lib/agent-engine/edge/llm/capabilities.ts`): o CRM não adivinha capacidade
 * pelo nome de um modelo que ele nunca viu. Quem decide, nesse caso, é a marca
 * que o operador deu — e não havia NENHUM escritor dessa marca na tela, só o
 * ajuste à mão no banco que a issue #5523 relata. Sem a marca, toda foto do
 * cliente vira "[o cliente enviou uma mídia que não consegui interpretar]".
 *
 * ═══ A MARCA É DA ORGANIZAÇÃO, NÃO DO CATÁLOGO ══════════════════════════════
 *
 * `ai_models` é o catálogo da INSTALAÇÃO: uma linha ali vale para todas as
 * empresas do clone. Com o provedor personalizado, cada empresa aponta o
 * PRÓPRIO endpoint — "o modelo X aceita imagem" é um fato do gateway dela, e
 * aceitar qualquer `model_id` no catálogo global ligaria a foto de todas as
 * outras empresas num endpoint que ninguém verificou. (Além disso, uma linha
 * nova em `ai_models` muda `escolherModeloNoCatalogo` e o padrão EFETIVO dos
 * pontos que herdam o padrão da organização — medido pelo mantenedor.)
 *
 * Então a gravação é em `organizations.settings.llm.vision_models`, com o
 * parser/escritor central em `lib/ai/pontos/visao-da-organizacao.ts`. Nenhuma
 * linha de `ai_models` é criada, e o catálogo (e o padrão da organização)
 * ficam exatamente como estavam.
 *
 * ═══ Guardas ═════════════════════════════════════════════════════════════════
 *
 * `admin`, como o PUT e o PATCH: mudar a capacidade errada tem o mesmo custo
 * de trocar o modelo de um ponto — a foto deixa de ser lida em silêncio.
 * O `provider` é restrito a `custom`: nos demais a capacidade vem do catálogo
 * do fabricante, e aceitar a marca daqui criaria uma segunda verdade sobre a
 * mesma pergunta (o defeito que o #524 já consertou).
 *
 * ═══ Só modelo CONFIGURADO ═══════════════════════════════════════════════════
 *
 * Antes de gravar a rota confere que o `model_id` é um modelo que esta
 * organização de fato usa no provedor personalizado — binding de algum ponto,
 * padrão da organização, linha existente no catálogo ou modelo anunciado pelo
 * `/models` da credencial. Sem isso a porta viraria um cadastro livre de ids
 * na configuração de IA da empresa, e um id digitado errado ficaria mudo para
 * sempre (a marca nunca casaria com modelo nenhum).
 *
 * ═══ O que NÃO passa por aqui ════════════════════════════════════════════════
 *
 * `default_model` e binding continuam sendo escritos só pelo PATCH e pelo PUT.
 * Esta rota mexe numa marca de capacidade, não na escolha de ninguém.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("admin", { resource: "ai_providers" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user, org } = authz;

  const parsed = corpoDoPost.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("invalid_body", t("corpo inválido"), 422, { details: parsed.error.issues });
  }
  const corpo = parsed.data;

  if (corpo.provider !== PROVEDOR_PERSONALIZADO) {
    return fail(
      "provedor_sem_capacidade_manual",
      t(
        "só o provedor personalizado declara se o modelo enxerga imagens — nos demais provedores a capacidade vem do catálogo sincronizado",
      ),
      422,
    );
  }
  const desligado = await provedorDesligado(corpo.provider);
  if (desligado) return desligado;

  const admin = createAdminClient();

  const configurado = await modeloConfiguradoNoPersonalizado(admin, org.orgId, corpo.model_id);
  if (!configurado) {
    return fail(
      "modelo_nao_configurado",
      // Placeholder em vez de template: `t()` com chave montada em runtime
      // sairia sempre em português (a chave não existe no dicionário).
      t(
        "O modelo \"{modelo}\" não está configurado no provedor personalizado — escolha o modelo em um ponto ou no padrão antes de marcar a capacidade",
      ).replace("{modelo}", corpo.model_id),
      422,
    );
  }

  const resultado = await gravarMarcaDeVisao({
    admin,
    orgId: org.orgId,
    modelId: corpo.model_id,
    enxerga: corpo.supports_vision,
  });
  if (!resultado.ok) {
    // Mesma armadilha do PUT/PATCH: update que casa zero linhas volta como
    // sucesso no PostgREST. A escrita por organização CONFIRMA a linha.
    return fail("save_failed", t("nada foi gravado — verifique as permissões da organização"), 500);
  }

  void audit({
    action: "ai.model_vision_updated",
    organizationId: org.orgId,
    actorUserId: user.id,
    resourceType: "organization",
    // A marca agora mora no jsonb da organização: não há id de linha de
    // catálogo para carimbar aqui (`resource_id` é uuid).
    resourceId: org.orgId,
    metadata: {
      provider: PROVEDOR_PERSONALIZADO,
      model_id: corpo.model_id,
      supports_vision: corpo.supports_vision,
      // Onde a marca foi gravada — quem lê a auditoria vê o desenho, não só o
      // efeito. A linha de `ai_models` não é tocada.
      escopo: "organizacao",
    },
  });

  // A resposta devolve a marca como ficou gravada. Quem traduz a lista na
  // capacidade que o motor usa é o GET (via `enxergaImagem`), e é ele que a
  // tela relê logo depois do POST — uma segunda régua otimista aqui só criaria
  // um lugar a mais para divergir do que ficou no banco.
  return ok({
    modelo: {
      provider: PROVEDOR_PERSONALIZADO,
      model_id: corpo.model_id,
      display_name: corpo.model_id,
      supports_vision: corpo.supports_vision,
      escopo: "organizacao",
    },
  });
}

/**
 * O `model_id` é um modelo que ESTA organização usa no provedor personalizado?
 *
 * A pergunta não é "existe no catálogo": o caso da issue é justamente um modelo
 * de gateway próprio que catálogo nenhum conhece. Também não é "existe em
 * qualquer lugar": a marca é da organização, e aceitar um id que ela nunca
 * apontou deixaria uma capacidade muda na configuração da empresa (marcar
 * "enxerga" um modelo que nenhum ponto usa).
 *
 * Então as fontes são as que a tela consegue produzir para este provedor:
 *
 *  1. a linha já existente no catálogo (ajustes manuais de antes desta rota);
 *  2. um ponto desta organização que já grava o par `custom` + `model_id`;
 *  3. o padrão da organização, quando ele é `custom`;
 *  4. os modelos que o `/models` da credencial do gateway anunciou no teste.
 *
 * Qualquer uma basta; nenhuma delas é inventável pela tela sem que o operador
 * tenha apontado o modelo em algum lugar antes.
 */
async function modeloConfiguradoNoPersonalizado(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  modelId: string,
): Promise<boolean> {
  const { data: noCatalogo } = await admin
    .from("ai_models")
    .select("model_id")
    .eq("provider", PROVEDOR_PERSONALIZADO)
    .eq("model_id", modelId)
    .maybeSingle();
  if (noCatalogo) return true;

  const { data: noBinding } = await admin
    .from("ai_purpose_bindings")
    .select("purpose")
    .eq("organization_id", orgId)
    .eq("provider", PROVEDOR_PERSONALIZADO)
    .eq("model_id", modelId)
    .limit(1)
    .maybeSingle();
  if (noBinding) return true;

  const { data: org } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", orgId)
    .maybeSingle();
  const llm = ((org?.settings as { llm?: { provider?: string; default_model?: string | null } } | null)
    ?.llm ?? {}) as { provider?: string; default_model?: string | null };
  if (llm.provider === PROVEDOR_PERSONALIZADO && llm.default_model === modelId) return true;

  const { data: credenciais } = await admin
    .from("ai_provider_credentials")
    .select("models_available")
    .eq("organization_id", orgId)
    .eq("provider", PROVEDOR_PERSONALIZADO)
    .eq("is_active", true);
  return ((credenciais ?? []) as { models_available?: unknown }[]).some(
    (c) => Array.isArray(c.models_available) && c.models_available.includes(modelId),
  );
}

/**
 * O Zod já recusou o provedor que o sistema não conhece; aqui cai o que ele
 * conhece mas esta instalação desligou (a assinatura do ChatGPT, com o módulo
 * `login_codex` fora). Sem isto, um PUT/PATCH direto gravava a assinatura num
 * ponto ou no padrão que a tela nem oferece.
 */
async function provedorDesligado(provider: string): Promise<Response | null> {
  if (!(await provedorDesligadoNaInstalacao(createAdminClient(), provider))) return null;
  return fail("provedor_desligado", MENSAGEM_PROVEDOR_DESLIGADO, 422);
}

function instalacaoTemChaveDeIa(): boolean {
  const ambiente = lerAmbiente();
  return ambiente.gateway || Object.values(ambiente.chavesDeProvedor).some(Boolean);
}
