/**
 * DE ONDE VEM QUEM OUVE O ÁUDIO DO CLIENTE (#2171).
 *
 * O worker de derivação resolvia a transcrição por uma árvore de `if` que só
 * conhecia a OpenAI: sem chave OpenAI em lugar nenhum, o áudio não era
 * transcrito — mesmo para uma organização cujo MODELO DE CONVERSA já entende
 * áudio (Gemini com a chave do Google validada no painel). E o desfecho era
 * mudo: `media_derived_status` ficava nulo, o drain esperava o teto de 8
 * minutos e o turno rodava com a mensagem vazia.
 *
 * Este módulo é a ESCADA, no formato de `lib/ai/embeddings/chave.ts`: degraus
 * do mais específico ao mais genérico, cada um com a razão escrita, e um
 * `null` legítimo no fim que o chamador grava como `failed` + motivo — nunca
 * silêncio, nunca nulo.
 *
 *  0. **ElevenLabs Scribe escolhido pela organização** — uma das escolhas que o
 *     painel oferece neste ponto (menu de `transcricao_de_audio` em
 *     `lib/ai/pontos/registro.ts`; os outros itens são "Automático", a escada
 *     daqui para baixo, e o serviço compatível com OpenAI do degrau 0b). Vem
 *     antes de tudo porque é escolha EXPLÍCITA de quem administra a
 *     organização, para ESTE ponto. Sem chave do ElevenLabs utilizável o degrau
 *     não existe e a escada segue — nunca um áudio mudo por causa de uma
 *     escolha que não pode ser cumprida.
 *  0b. **Serviço compatível com OpenAI escolhido pela organização** (#4713) —
 *     o segundo item do mesmo menu, e o degrau que faz a escolha da organização
 *     VENCER o `.env` da instalação. Endereço (`base_url`), modelo e chave são
 *     da organização: a chave vem da credencial `custom` que ela já cadastra,
 *     e o idioma é o dela, opcional. Escolha INCOMPLETA (sem endereço ou sem
 *     modelo) não chama serviço nenhum pela metade: a escada registra a recusa
 *     legível em `decisao.recusas` e segue para o degrau seguinte.
 *  1. **Serviço de transcrição da instalação** (`TRANSCRIPTION_API_KEY`) — a
 *     escolha EXPLÍCITA de transcrição do `.env`. Ignorá-la em silêncio para
 *     falar com o modelo de conversa seria trocar o fornecedor de quem já
 *     transcreve por outro, sem avisar (a mesma cautela do degrau 5 da escada
 *     de embedding, que protege quem já pagava por um provedor).
 *  2. **Padrão OpenAI-compatível** — a chave OpenAI resolvida como sempre
 *     (credencial da organização, senão a da instalação), com `whisper-1` ou
 *     `TRANSCRIPTION_MODEL`. Vem ANTES do modelo da organização pelo motivo
 *     escrito em `lib/ai/embeddings/chave.ts` (degraus 5 e 7): quem já
 *     transcrevia pela OpenAI não troca de fornecedor — nem de conta que paga —
 *     numa atualização. Vale para nota de voz e para a trilha de áudio do
 *     vídeo, que usa o mesmo transcriber.
 *  3. **Provedor de conversa OpenRouter** (#3382) — a própria OpenRouter
 *     transcreve, em `/audio/transcriptions` da MESMA chave e do MESMO
 *     endpoint da conversa. Existe porque o degrau 4 nunca funcionou para
 *     ela: o caminho de chat do `@ai-sdk/openai` recusa a parte `audio/ogg`
 *     ANTES de a chamada sair (`audio content parts with media type audio/ogg
 *     functionality not supported`), então numa instalação só-OpenRouter
 *     TODA nota de voz terminava `failed`. O OpenRouter tem serviço de
 *     transcrição próprio — o mantenedor provou `openai/whisper-large-v3`
 *     funcionando —, e ele é OpenAI-compatível, então não precisa de SDK
 *     novo. Vem ANTES do modelo de conversa: depois dele, o degrau 4 só
 *     responde para quem conversa com um provedor que de fato aceita áudio na
 *     entrada (Gemini, modelo OpenAI de áudio).
 *  4. **Modelo de conversa da organização, quando declarar `audio`** — paga
 *     com a mesma credencial BYOK da conversa, que a organização já validou.
 *     É o degrau da #2171: a organização SEM chave OpenAI passa a ouvir o
 *     áudio. `transcreveAudio` é o registro de capacidades (`capabilities.ts`).
 *  5. **Nada** — resposta legítima, com o motivo. É o que o item 2 da issue
 *     pede: hoje "ninguém tentou" e "tentou e não deu" são o mesmo nulo.
 *
 * ── Quem ANUNCIA esta escada (#2190) ────────────────────────────────────────
 *
 * A tela de Provedores precisa dizer o MESMO que aqui se decide — e não
 * dizia: o registro fixava `provider: "openai"` / `modelId: "whisper-1"` no
 * ponto, então a organização da #2190 (Gemini, sem conta OpenAI, transcrevendo
 * pelo próprio modelo de conversa) via `whisper-1` na tela, ao lado de um texto
 * dizendo que "exige uma chave desse serviço". Dois caminhos anunciados para um
 * mesmo áudio.
 *
 * Por isso cada degrau devolve, junto do transcriber, o `anuncio` — provider e
 * modelo daquele degrau. A rota do painel roda esta escada e entrega a decisão
 * ao resolvedor (`lib/ai/pontos/resolver.ts`), que é quem fala com o operador:
 * UM lugar decide, os dois lados leem o mesmo lugar, e a régua em
 * `tests/unit/a-tela-e-o-motor-concordam-sobre-imagem.test.ts` compara os dois.
 *
 * Os knobs TRANSCRIPTION_* são lidos pela régua `env` de `lib/env.ts`, nunca
 * pelo `process.env` cru (#855/#964): a guarda de destino do worker
 * (`workers/media-derive-worker.ts`) lê `env.TRANSCRIPTION_BASE_URL`, e duas
 * réguas para o mesmo knob divergem caladas. Teste que precisa variar esses
 * knobs mocka `@/lib/env` (ver `tests/unit/midia-base-url-do-binding.test.ts`).
 */
import { generateText } from "ai";

import { transcreveAudio } from "@/lib/agent-engine/edge/llm/capabilities";
import {
  OPENROUTER_ENDPOINT,
  cabecalhosDeAtribuicaoOpenRouter,
  createDefaultRegistry,
  fetchDoEnderecoDoProvedor,
  fetchDoProvedor,
} from "@/lib/agent-engine/edge/llm/providers";
import { env } from "@/lib/env";

import type { TranscriptionProvider } from "@/lib/messaging/media/transcription";
import { elevenLabsTranscriptionProvider } from "@/lib/messaging/media/transcription-elevenlabs";
import {
  apiTranscriptionProvider,
  idiomasDaTranscricao,
  modeloDeTranscricaoEmVigor,
  type ORIGENS_DA_TRANSCRICAO_POR_SERVICO,
} from "@/lib/messaging/media/transcription";

export type OrigemDaTranscricao =
  | (typeof ORIGENS_DA_TRANSCRICAO_POR_SERVICO)[number]
  | "modelo_da_organizacao"
  | "nada";

/** O que o degrau escolhido RODA — e o que a tela pode anunciar. */
export interface AnuncioDaTranscricao {
  /**
   * Provedor/protocolo do degrau. `"openai"` nos degraus 1 e 2 é PROTOCOLO
   * (`/v1/audio/transcriptions`), não a empresa: o degrau 1 aceita outro
   * serviço compatível via `TRANSCRIPTION_BASE_URL`.
   */
  provider: string;
  /**
   * `null` SÓ no degrau `nada`: não há o que anunciar, e a tela diz "—" em vez
   * de prometer um caminho que ninguém vai usar.
   */
  modelId: string | null;
}

/**
 * O porquê de cada desfecho da escada, em frase FIXA. A tela de Provedores
 * mostra este motivo traduzido por `t()`, que casa a frase inteira e não
 * interpola — por isso o modelo não entra no texto (#2205): na tela ele já
 * aparece ao lado, e no worker o log carrega a organização. Toda frase daqui
 * precisa de tradução: `tests/unit/i18n-provedores-e-pontos.test.ts` cobra.
 */
export const MOTIVOS_DA_TRANSCRICAO = {
  elevenlabsEscolhido:
    "a organização escolheu o ElevenLabs (Scribe) para ouvir os áudios, com a chave do ElevenLabs dela",
  servicoDaOrganizacao:
    "a organização escolheu o serviço compatível com OpenAI deste ponto, e ele ouve os áudios com o endereço, o modelo e a chave dela",
  servicoDaInstalacao:
    "o serviço de transcrição configurado nesta instalação (TRANSCRIPTION_API_KEY) é o que ouve os áudios",
  chaveOpenai: "a chave OpenAI desta organização ou instalação usa o padrão de transcrição de sempre",
  modeloDaOrganizacao:
    "o modelo de conversa da organização declara a capacidade audio e transcreve com a própria chave",
  assinaturaDaOrganizacao:
    "a assinatura do ChatGPT da organização ouve os áudios com a própria conta, sem chave de API",
  openrouterDaConversa:
    "o provedor de conversa desta organização é a OpenRouter, que transcreve na própria API com a mesma chave",
  semModeloDeConversa:
    "não consegui resolver o modelo de conversa desta organização e não há chave OpenAI para transcrever",
  modeloSemAudio:
    "o modelo de conversa da organização não declara a capacidade audio, e não há chave OpenAI para o serviço de transcrição",
  ninguem: "não há chave OpenAI nem modelo de conversa com capacidade audio nesta organização",
} as const;

/**
 * A RECUSA LEGÍVEL DE UMA ESCOLHA INCOMPLETA (#4713).
 *
 * O menu do ponto grava `provider: "custom"` + `base_url` + modelo. Se algum
 * desses campos faltar (endereço vazio, modelo vazio), o degrau 0b NÃO pode
 * chamar o serviço pela metade — `/v1/audio/transcriptions` sem `base_url` iria
 * para a OpenAI com a chave de outro gateway, e sem modelo iria com `whisper-1`
 * para um serviço que talvez não o tenha. Então a escolha é RECUSADA com a
 * frase abaixo, registrada em `decisao.recusas`, e a escada segue para o
 * degrau seguinte: o áudio continua sendo transcrito por quem já transcrevia.
 *
 * As frases são fixas (sem interpolar valor) pelo mesmo motivo dos motivos:
 * `t()` na tela casa a frase inteira, e o log do worker carrega a organização.
 */
export const RECUSAS_DA_TRANSCRICAO = {
  servicoSemEndereco:
    "a organização escolheu um serviço compatível com OpenAI para ouvir os áudios, mas o endereço (base URL) do serviço não está preenchido — a escolha não foi usada e a escada seguiu",
  servicoSemModelo:
    "a organização escolheu um serviço compatível com OpenAI para ouvir os áudios, mas o modelo do serviço não está preenchido — a escolha não foi usada e a escada seguiu",
} as const;

/**
 * O degrau 0b, já LIDO da organização por quem tem o banco (#4713).
 *
 * A chave chega resolvida porque quem chama é quem sabe decifrar a credencial
 * (`resolveOrgLlmConfig`); a escada não fala com o banco.
 */
export interface ServicoCompativelDaOrganizacao {
  apiKey: string;
  /** Endereço do serviço. Vazio/nulo = escolha incompleta (ver `RECUSAS_DA_TRANSCRICAO`). */
  baseUrl: string | null;
  /** Modelo do serviço no endereço (ex.: `whisper-large-v3`). Vazio/nulo = escolha incompleta. */
  modelId: string | null;
  /**
   * Idiomas esperados no áudio, DA ORGANIZAÇÃO. Vazio = o serviço detecta
   * sozinho — NÃO herda `TRANSCRIPTION_LANGUAGES`, que foi escrito para o
   * serviço da instalação (#4713).
   */
  languages?: readonly string[] | null;
}

/** Lista tolerante de idiomas, a mesma régua de `TRANSCRIPTION_LANGUAGES`. */
export function idiomasDoServicoDaOrganizacao(bruto: readonly string[] | null | undefined): string[] {
  return (bruto ?? [])
    .map((x) => (x ?? "").trim().toLowerCase())
    .filter((x) => /^[a-z]{2,3}$/.test(x));
}


/**
 * O modelo que a OpenRouter transcreve no degrau 3 (#3382), no formato
 * `familia/modelo` que o catálogo dela exige — `whisper-1`, o default dos
 * degraus OpenAI-compatíveis, não existe lá. `openai/whisper-large-v3` é o id
 * que o mantenedor mediu funcionando em `/audio/transcriptions` da própria
 * OpenRouter.
 *
 * Fixo de propósito: `TRANSCRIPTION_MODEL` é o knob do SERVIÇO da instalação
 * (degrau 1), escrito para outro serviço — mandá-lo para a OpenRouter
 * trocaria um modelo que funciona por um id que o catálogo dela não tem.
 */
export const MODELO_DE_TRANSCRICACAO_OPENROUTER = "openai/whisper-large-v3";

/**
 * O provedor do degrau 0b (#4713): o `custom` de `lib/ai/pontos/provedores.ts`
 * ("Provedor personalizado (compatível com OpenAI)"). É o MESMO id que o
 * binding do ponto grava e que a credencial da organização usa — um lugar só
 * para os três lados que precisam concordar.
 */
export const PROVEDOR_DE_SERVICO_COMPATIVEL = "custom";
/** Multipart oficial: 25 MB. O teto global do Storage continua 50 MiB. */
export const LIMITE_MULTIPART_OPENROUTER_BYTES = 25_000_000;

/** O modelo de CONVERSA da organização, já resolvido pelo worker. */
export interface ConversaDaOrganizacao {
  provider: string;
  apiKey: string | null;
  modelId: string | null;
  baseUrl?: string | null;
}

export interface DecisaoDeTranscricao {
  origem: OrigemDaTranscricao;
  /** `null` SÓ no degrau "nada" — e aí `motivo` diz por quê. */
  transcriber: TranscriptionProvider | null;
  /**
   * Razoamento em PT-BR, pronto para `metadata.media_derived_motivo`. Sem ele
   * o operador vê `failed` e não sabe o que fazer a seguir.
   */
  motivo: string;
  /** O anúncio fiel do degrau escolhido — a tela repassa ao resolvido. */
  anuncio: AnuncioDaTranscricao;
  /**
   * Escolhas que EXISTIAM e não puderam ser cumpridas (#4713), na ordem em que
   * a escada as encontrou. Hoje só o degrau 0b alimenta esta lista: escolha
   * incompleta recusa com motivo legível e cai, em vez de chamar um serviço
   * pela metade em silêncio. O worker loga; a rota do painel mostra ao lado do
   * ponto.
   */
  recusas: string[];
  /**
   * O endereço que o degrau chama quando é escolha da ORGANIZAÇÃO (degrau 0b).
   * O worker confere o destino antes de a chave sair, como faz com o endereço
   * da visão, para o operador ver o motivo na Central; o transporte confere
   * de novo a cada chamada. Ausente nos degraus cujo endereço não é dela.
   */
  enderecoDaOrganizacao?: string;
}


/**
 * O pedido ao modelo de conversa. Um PROVEDOR DE TRANSCRIÇÃO como os outros:
 * mesma interface `TranscriptionProvider`, só que o backend é o modelo da
 * organização em vez de `/v1/audio/transcriptions`.
 *
 * O texto pede SÓ a transcrição porque a derivação é camada universal: o
 * derivado vira `media_derived_text` e qualquer modelo de chat lê depois. Um
 * resumo ou uma resposta aqui contaminaria o turno.
 */
function promptDeTranscricao(languages: readonly string[]): string {
  const idioma =
    languages.length > 0
      ? ` O áudio está em ${languages.join(" ou ")} — transcreva nesse idioma.`
      : "";
  return `Transcreva o áudio anexado. Devolva somente o que foi falado, sem comentários, sem rótulos e sem aspas.${idioma}`;
}

/**
 * Teto de saída da transcrição pelo modelo da organização. Sem teto, a
 * OpenRouter reserva o máximo do modelo contra o saldo da chave e recusa com
 * crédito baixo. 8192, não 4096: o texto guardado vai a 8000 caracteres
 * (~2,7k tokens, `derive.ts`) e, em modelo de raciocínio, o raciocínio conta no
 * teto — 4096 poderia cortar um áudio longo antes disso.
 */
export const TETO_DE_SAIDA_DA_TRANSCRICAO = 8192;

export function transcricaoPeloModelo(modelo: {
  provider: string;
  modelId: string;
  apiKey: string;
  baseUrl?: string | null;
  languages?: readonly string[];
}): TranscriptionProvider {
  const registry = createDefaultRegistry();
  // É uma chamada de LLM cobrada por token, não um serviço de transcrição: o
  // uso volta junto do texto para o worker gravar tokens e custo.
  const transcribeMedindo: NonNullable<TranscriptionProvider["transcribeMedindo"]> = async (audio, mime) => {
    const factory = registry[modelo.provider];
    if (!factory) {
      // Mesma recusa do resto da cadeia: provedor sem fábrica não transcreve,
      // e a exceção vira `failed` + motivo no worker em vez de texto vazio.
      throw new Error(`transcription_provider_unavailable: ${modelo.provider}`);
    }
    const res = await generateText({
      model: factory(modelo.apiKey, modelo.modelId, modelo.baseUrl ?? undefined),
      messages: [
        {
          role: "user",
          content: [
            { type: "file", data: audio, mediaType: mime.split(";")[0]!.trim() },
            { type: "text", text: promptDeTranscricao(modelo.languages ?? []) },
          ],
        },
      ],
      maxOutputTokens: TETO_DE_SAIDA_DA_TRANSCRICAO,
    });
    return {
      texto: (res.text ?? "").trim(),
      uso: {
        inputTokens: res.usage.inputTokens ?? 0,
        outputTokens: res.usage.outputTokens ?? 0,
        cacheReadTokens: res.usage.inputTokenDetails.cacheReadTokens ?? 0,
        cacheWriteTokens: res.usage.inputTokenDetails.cacheWriteTokens ?? 0,
      },
    };
  };
  return {
    transcribe: async (audio, mime) => (await transcribeMedindo(audio, mime)).texto,
    transcribeMedindo,
  };
}

/**
 * A escada. `chaveOpenai` é um DEGRAU com thunk: só é consultado quando o
 * serviço de transcrição da instalação não vale.
 */
export async function decidirTranscricao(entrada: {
  conversa?: ConversaDaOrganizacao | null;
  idiomas?: readonly string[];
  chaveOpenai?: () => Promise<string | null>;
  /**
   * Degrau 0. Thunk como `chaveOpenai`: só quem tem o binding do ponto sabe se a
   * organização escolheu o Scribe, e a credencial só é LIDA nesse caso. `null` =
   * não escolheu, ou escolheu sem chave utilizável.
   */
  elevenlabsEscolhido?: () => Promise<{ apiKey: string; modelId: string } | null>;
  /**
   * Degrau 0b (#4713). Thunk como os outros: só quem tem o binding do ponto
   * sabe se a organização escolheu o serviço compatível com OpenAI, e a chave
   * só é DECIFRADA nesse caso. `null` = não escolheu.
   *
   * O que vier daqui é VALIDADO na escada (endereço e modelo): escolha
   * incompleta vira recusa legível em `decisao.recusas` e a escada segue.
   */
  servicoCompativelEscolhido?: () => Promise<ServicoCompativelDaOrganizacao | null>;
}): Promise<DecisaoDeTranscricao> {
  const idiomas = entrada.idiomas ?? idiomasDaTranscricao(env.TRANSCRIPTION_LANGUAGES);
  /** Escolhas que existiam e não puderam ser cumpridas — ver `DecisaoDeTranscricao.recusas`. */
  const recusas: string[] = [];

  // 0 · ElevenLabs Scribe escolhido no painel — escolha explícita para o ponto.
  const scribe = entrada.elevenlabsEscolhido ? await entrada.elevenlabsEscolhido() : null;
  if (scribe) {
    return {
      origem: "elevenlabs_escolhido",
      transcriber: elevenLabsTranscriptionProvider({ apiKey: scribe.apiKey, model: scribe.modelId }),
      motivo: MOTIVOS_DA_TRANSCRICAO.elevenlabsEscolhido,
      anuncio: { provider: "elevenlabs", modelId: scribe.modelId },
      recusas,
    };
  }

  // 0b · Serviço compatível com OpenAI ESCOLHIDO PELA ORGANIZAÇÃO (#4713) —
  //      o degrau que faz a escolha dela vencer o `.env` da instalação. Fica
  //      ANTES do degrau 1 de propósito: o `.env` é o padrão de quem não
  //      escolheu nada, não um veto a quem escolheu.
  const escolhido = entrada.servicoCompativelEscolhido
    ? await entrada.servicoCompativelEscolhido()
    : null;
  if (escolhido) {
    const baseUrl = (escolhido.baseUrl ?? "").trim();
    const modelo = (escolhido.modelId ?? "").trim();
    if (baseUrl === "") {
      // Nunca chamar pela metade: sem endereço, o pedido iria para a OpenAI
      // com a chave de outro gateway.
      recusas.push(RECUSAS_DA_TRANSCRICAO.servicoSemEndereco);
    } else if (modelo === "") {
      recusas.push(RECUSAS_DA_TRANSCRICAO.servicoSemModelo);
    } else {
      return {
        origem: "servico_compativel_da_organizacao",
        transcriber: apiTranscriptionProvider({
          apiKey: escolhido.apiKey,
          baseUrl,
          model: modelo,
          // Idioma da ORGANIZAÇÃO, não o da instalação: `TRANSCRIPTION_LANGUAGES`
          // foi escrito para o serviço do `.env` (#4713). Vazio = o serviço
          // detecta sozinho, que é o comportamento documentado de
          // `TranscriptionCreds.languages`.
          languages: idiomasDoServicoDaOrganizacao(escolhido.languages),
          // O endereço é escolha da ORGANIZAÇÃO: o transporte é o mesmo de todo
          // provedor com endereço próprio (`fetchDoEnderecoDoProvedor`), que
          // julga o destino a cada chamada e não segue redirect.
        }, fetchDoEnderecoDoProvedor(baseUrl, baseUrl)),
        enderecoDaOrganizacao: baseUrl,
        motivo: MOTIVOS_DA_TRANSCRICAO.servicoDaOrganizacao,
        anuncio: { provider: "custom", modelId: modelo },
        recusas,
      };
    }
  }

  // 1 · Serviço de transcrição da instalação — escolha explícita.
  const servico = env.TRANSCRIPTION_API_KEY;
  if (servico) {
    // Com a chave do serviço na mão, `modeloDeTranscricaoEmVigor` devolve
    // exatamente o modelo que o transcriber abaixo vai mandar: o de
    // `TRANSCRIPTION_MODEL`, ou `whisper-1` quando vazio.
    const modelo = modeloDeTranscricaoEmVigor({
      model: env.TRANSCRIPTION_MODEL,
      apiKey: servico,
      baseUrl: env.TRANSCRIPTION_BASE_URL,
    });
    return {
      origem: "servico_da_instalacao",
      transcriber: apiTranscriptionProvider({
        apiKey: servico,
        baseUrl: env.TRANSCRIPTION_BASE_URL || undefined,
        model: env.TRANSCRIPTION_MODEL || undefined,
        languages: idiomas,
      }),
      motivo: MOTIVOS_DA_TRANSCRICAO.servicoDaInstalacao,
      anuncio: { provider: "openai", modelId: modelo },
      recusas,
    };
  }

  // 2 · Padrão OpenAI-compatível — o degrau de sempre, antes do modelo da
  //     organização para ninguém trocar de fornecedor numa atualização.
  const chaveOpenai = entrada.chaveOpenai ? await entrada.chaveOpenai() : null;
  if (chaveOpenai) {
    const modelo = modeloDeTranscricaoEmVigor({
      model: env.TRANSCRIPTION_MODEL,
      apiKey: env.TRANSCRIPTION_API_KEY,
      baseUrl: env.TRANSCRIPTION_BASE_URL,
    });
    return {
      origem: "padrao_openai_compativel",
      transcriber: apiTranscriptionProvider({
        apiKey: chaveOpenai,
        model: modelo,
        languages: idiomas,
      }),
      motivo: MOTIVOS_DA_TRANSCRICAO.chaveOpenai,
      anuncio: { provider: "openai", modelId: modelo },
      recusas,
    };
  }

  // 3 · Provedor de conversa OpenRouter — a própria OpenRouter transcreve, na
  //     MESMA conta e no MESMO endpoint da conversa (#3382). ANTES do degrau 4
  //     de propósito: o caminho de chat do `@ai-sdk/openai` recusa a parte
  //     `audio/ogg` antes de a chamada sair, então quem conversa pela
  //     OpenRouter nunca chegou a usar o modelo de conversa para áudio — era
  //     `failed` em toda nota de voz. O serviço de transcrição deles é
  //     OpenAI-compatível (`/audio/transcriptions`), então é o MESMO
  //     transcriber dos degraus 1 e 2, só que com a chave da conversa.
  const conversa = entrada.conversa;
  if (conversa?.apiKey && (conversa.provider ?? "").toLowerCase() === "openrouter") {
    const endpoint = conversa.baseUrl || OPENROUTER_ENDPOINT;
    return {
      origem: "padrao_openrouter",
      transcriber: apiTranscriptionProvider({
        apiKey: conversa.apiKey,
        baseUrl: endpoint,
        model: MODELO_DE_TRANSCRICACAO_OPENROUTER,
        languages: idiomas,
        // Opcional na OpenRouter e só de atribuição (ranking/estatística de
        // les): os valores saem da INSTALAÇÃO, nunca literais aqui
        // (`providers.ts` é quem os lê).
        headers: cabecalhosDeAtribuicaoOpenRouter(),
        maxAudioBytes: LIMITE_MULTIPART_OPENROUTER_BYTES,
        medirCustoEmUsd: true,
      }, fetchDoProvedor(endpoint)),
      motivo: MOTIVOS_DA_TRANSCRICAO.openrouterDaConversa,
      // É ESTE anúncio — e não `whisper-1` — que a tela mostra: o provedor é
      // o da conversa, e o modelo é o do serviço de transcrição deles.
      anuncio: { provider: "openrouter", modelId: MODELO_DE_TRANSCRICACAO_OPENROUTER },
      recusas,
    };
  }

  // 4 · Modelo de conversa da organização que declara a capacidade `audio` —
  //     ou a assinatura do ChatGPT (#6324), reconhecida no registro de
  //     capacidades e transcrita com a conta conectada.
  if (
    conversa?.apiKey &&
    conversa.modelId &&
    transcreveAudio(conversa.provider, conversa.modelId)
  ) {
    const daAssinatura = (conversa.provider ?? "").toLowerCase() === "openai-assinatura";
    return {
      origem: "modelo_da_organizacao",
      transcriber: transcricaoPeloModelo({
        provider: conversa.provider,
        modelId: conversa.modelId,
        apiKey: conversa.apiKey,
        baseUrl: conversa.baseUrl ?? null,
        languages: idiomas,
      }),
      motivo: daAssinatura
        ? MOTIVOS_DA_TRANSCRICAO.assinaturaDaOrganizacao
        : MOTIVOS_DA_TRANSCRICAO.modeloDaOrganizacao,
      // É ESTE anúncio — e não `whisper-1` — que a tela precisa mostrar quando
      // a organização não tem chave OpenAI (#2190).
      anuncio: { provider: conversa.provider, modelId: conversa.modelId },
      recusas,
    };
  }

  // 5 · Nada — e o motivo é do caso, não um "deu erro" genérico.
  const motivo = !conversa
    ? MOTIVOS_DA_TRANSCRICAO.semModeloDeConversa
    : conversa.modelId && !transcreveAudio(conversa.provider, conversa.modelId)
      ? MOTIVOS_DA_TRANSCRICAO.modeloSemAudio
      : MOTIVOS_DA_TRANSCRICAO.ninguem;
  return {
    origem: "nada",
    transcriber: null,
    motivo,
    // Sem quem transcreva não há modelo a anunciar: `modelId: null` é o que a
    // tela desenha como "—", ao lado do motivo. O `provider` repete o da
    // conversa (vazio quando ela não veio) só como etiqueta: o cartão de um
    // ponto fixo não o mostra nem o deixa editar, e ninguém chama esse
    // provedor para transcrever — anunciar um MODELO aqui é que recriaria, na
    // tela, a mentira que a #2190 veio matar.
    anuncio: { provider: conversa?.provider ?? "", modelId: null },
    recusas,
  };
}
