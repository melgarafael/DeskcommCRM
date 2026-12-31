/**
 * Consome `media.derive_requested`: baixa a mídia persistida (Onda 0), gera o
 * derivado textual model-agnóstico (transcrição/visão/pdf) e grava em
 * messages.media_derived_text. Camada UNIVERSAL da Onda 3 — o texto alimenta
 * qualquer modelo de chat. Retry/backoff delegados ao drain (padrão do repo).
 */
import { generateText } from "ai";
import type pg from "pg";

import { extractPdfText, PdfExtractError } from "@/lib/ai/rag/extractors/pdf";
import { provedorDaChamada } from "@/lib/ai/log-invocation";
import { visaoEmVigor } from "@/lib/ai/pontos/capacidade-em-vigor";
import { PONTO_TRANSCRICAO_DE_AUDIO, PONTO_VISAO_DE_IMAGEM } from "@/lib/ai/pontos/registro";
import { costCents, type TokenUsage } from "@/lib/agent-engine/edge/llm/pricing";
import { centsComDegrau } from "@/lib/ai/custo-escalonado";
import { custoDoModeloForaDoMotor } from "@/lib/agent-engine/edge/llm/pricing-do-catalogo";
import { decidirCustoDaChamada, haUsoMedido } from "@/lib/agent-engine/edge/llm/custo-da-chamada";
import {
  aplicarOrcamento,
  LlmBudgetExceededError,
  LlmModeloForaDoPlanoError,
  type EntradaDoGate,
  normalizarErro,
  tetoDeSaida,
  tetoDeSaidaDaOrganizacao,
} from "@/lib/agent-engine/edge/llm/run-model-call";
import { normalizarChaveDeOrcamento } from "@/lib/agent-engine/edge/llm/orcamento";
import { chaveDeOrcamentoDaInstalacao } from "@/lib/instalacao/comportamento";
import {
  resolveOrgLlmConfig,
  type LlmEdgeConfig,
  type OrgLlmConfig,
} from "@/lib/agent-engine/edge/llm/credentials";
import { createDefaultRegistry } from "@/lib/agent-engine/edge/llm/providers";
import { createPool } from "@/lib/agent-engine/db/pool";
import { env } from "@/lib/env";
import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { deriveMediaText, type DeriveDeps } from "@/lib/messaging/media/derive";
import { isMediaPathInOrganization } from "@/lib/messaging/media/upload-validation";
import { MARCADOR_NAO_LIDA, TIPOS_DERIVAVEIS } from "@/lib/messaging/media/derivable";
import { PROMPT_DA_VISAO } from "@/lib/messaging/media/prompt-de-visao";
import { deriveVideoText } from "@/lib/messaging/media/video-derive";
import {
  PROVEDOR_DE_SERVICO_COMPATIVEL,
  decidirTranscricao,
  type DecisaoDeTranscricao,
  type OrigemDaTranscricao,
} from "@/lib/messaging/media/escada-de-transcricao";
import { TranscriptionTooLargeError, type TranscriptionProvider } from "@/lib/messaging/media/transcription";
import { logger } from "@/lib/logger";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";
import { validarParProvedorModelo } from "@/lib/ai/par-provedor-modelo";
import { reagirAConclusaoDeDerivacao } from "@/lib/escalacao/handoff-tecnico";
import { createAdminClient } from "@/lib/supabase/admin";
import { motivoDaRecusaDeDestino } from "@/lib/automation/destinos-internos-autorizados";
import { DETALHE_TECNICO } from "@/lib/event-log/aviso-de-evento-morto";
import { DETALHE_CREDENCIAL_AUSENTE, erroDeConfiguracao } from "@/lib/event-log/erro-de-configuracao";
import { MENSAGEM_REDIGIDA } from "@/lib/lgpd/cascata";
import { lerPessoalDaConversa } from "@/lib/contacts/contato-pessoal";
import { avaliarPedidosFalados } from "@/workers/media-derive-worker.pedidos";

export const MEDIA_DERIVE_CONSUMER_KEY = "media_derive_v1";
const DRAIN_MAX_ATTEMPTS = 5; // espelho de lib/event-log/drain.ts

/**
 * O texto do desfecho terminal por falta de credencial (#5862).
 *
 * Exportado porque as três frases são CHAVES do dicionário
 * (`lib/i18n/avisos-da-central.ts`): a Central grava o aviso já no idioma da
 * organização, e o teste das chaves compara exatamente estes textos com o que
 * está traduzido — mudar a frase aqui sem mexer lá deixa o espanhol em
 * português, que é o defeito que aquele teste existe para pegar.
 */
export const MOTIVO_SEM_CREDENCIAL =
  "a organização não tem credencial de IA ativa e válida, e sem ela não há como ler o arquivo — repetir a leitura não muda o resultado";
export const CONSEQUENCIA_SEM_CREDENCIAL =
  "A resposta desta conversa não espera mais pela leitura, e este arquivo não é lido depois: configurada a credencial, a próxima já sai com a leitura.";
export const ORIENTACAO_SEM_CREDENCIAL =
  "Para resolver, cadastre uma chave ativa e validada em Agente de IA → Provedores, ou aponte o modelo padrão da organização para um provedor que tenha chave.";

// Lista compartilhada com o drain do turno — ver lib/messaging/media/derivable.ts.

// ponytail: singleton lazy — o drain só nos dá o admin client; resolveOrgLlmConfig
// exige pg.Pool direto. Sem pool global no processo Next.js, então criamos um sob
// demanda (nunca no import). `pg.Pool` só conecta na primeira query — se
// SUPABASE_DB_URL faltar, o erro aparece ali (capturado pelo try/catch abaixo),
// não na construção.
let _pool: pg.Pool | null = null;
function derivePool(): pg.Pool {
  if (!_pool) _pool = createPool(process.env.SUPABASE_DB_URL ?? "");
  return _pool;
}

interface MessageRow {
  id: string;
  organization_id: string;
  /** A conversa da mensagem: é onde o handoff da #2210 deixa a sua marca. */
  conversation_id: string;
  type: string;
  media_mime: string | null;
  media_storage_path: string | null;
  media_derived_status: string | null;
  /**
   * Onde o motivo do `failed` mora: sem ele o operador vê o estado sem a causa.
   * É também o marcador da retenção (migration 0557, #1534): `media_status='expired'`
   * separa "arquivo que ainda vai chegar" de "arquivo que a política já retirou".
   */
  metadata: Record<string, unknown> | null;
  /** Só a mensagem ENTRADA do cliente vira pedido (#2233) — ver o guard lá embaixo. */
  direction: string | null;
  /** Áudio do atendente não é pedido nenhum: `user` e `external_device` são gente. */
  sent_via: string | null;
  /** Quando a mensagem entrou, para `aConversaAgora` comparar com o handoff. */
  created_at: string | null;
}

/**
 * Os `sent_via` de quem é PESSOA (mesma lista da consulta da #2210: quem
 * responde do inbox ou do celular). Um áudio mandado pelo atendente não é
 * pedido de nada — é conversa nossa entrando no histórico.
 */
const ENVIADO_POR_PESSOA: ReadonlySet<string> = new Set(["user", "external_device"]);

export async function deriveMessageMedia(row: EventRow): Promise<HandlerResult> {
  const consumer_key = MEDIA_DERIVE_CONSUMER_KEY;
  const messageId = (row.payload.message_id as string | undefined) ?? row.entity_id;
  if (!messageId) return { consumer_key, status: "skipped", detail: "no message_id" };

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("messages")
    .select(
      "id, organization_id, conversation_id, type, media_mime, media_storage_path, media_derived_status, metadata, direction, sent_via, created_at",
    )
    .eq("id", messageId)
    .eq("organization_id", row.organization_id)
    .maybeSingle();
  if (error) return { consumer_key, status: "error", detail: error.message };

  const msg = data as MessageRow | null;
  if (!msg) return { consumer_key, status: "skipped", detail: "no media" };

  // O aviso da Central diz "o cliente enviou" e "o agente responde avisando":
  // nenhuma das duas vale para a mídia que NÓS enviamos (áudio da equipe, #5585).
  // A falha dela fica no status da linha; a do cliente segue abrindo o aviso.
  const avisar: typeof avisarMidiaNaoLida =
    msg.direction === "outbound" ? async () => {} : avisarMidiaNaoLida;

  // Desistir DE PROPÓSITO grava `skipped` (terminal em DERIVACAO_TERMINADA).
  // Sem a marca, a linha ficava com status null para sempre e o drain do turno,
  // que espera a mídia da CONVERSA, segurava a resposta do texto seguinte até o
  // teto de 120s por uma leitura que nunca ia acontecer.
  const markSkipped = async (detail: string): Promise<HandlerResult> => {
    try {
      const { error } = await admin.from("messages")
        .update({ media_derived_status: "skipped" })
        .eq("id", msg.id).eq("organization_id", msg.organization_id);
      if (!error) return { consumer_key, status: "skipped", detail };
    } catch {
      // O dreno precisa tentar de novo; a causa externa não vai para o recibo.
    }
    return { consumer_key, status: "error", detail: "skip_status_update_failed" };
  };

  // A linha é da org do evento; o objeto apontado por ela ainda precisa ser.
  // O admin ignora a RLS do Storage: marque só a desistência terminal antes
  // de baixar, resolver credencial ou derivar; falha da marca pede nova tentativa.
  if (msg.media_storage_path && !isMediaPathInOrganization(msg.media_storage_path, row.organization_id)) {
    return markSkipped("invalid_media_path");
  }

  // A retenção já retirou esta mídia (migration 0557, #1534): não há o que
  // derivar e, principalmente, nada a baixar do provedor — o `media_storage_path`
  // foi anulado junto, mas o DETALHE tem de dizer o motivo real, senão o turno
  // seguinte esperaria 120s por uma leitura que a política proibiu.
  if (msg.metadata?.media_status === "expired") return markSkipped("expired by retention");

  if (!msg.media_storage_path) return markSkipped("no media");
  if (msg.media_derived_status === "ready") return { consumer_key, status: "skipped", detail: "already derived" };

  // ⚠️ CONTATO PESSOAL (spec 21) NÃO É LEITURA DE IA — #3592.
  //
  // A marca tira o contato da operação inteira: a conversa fechada, o
  // follow-up, a campanha e a prospecção param, o RAG esquece, e a entrada de
  // mensagem pula os efeitos. A derivação de mídia era o único caminho que
  // olhava só a mensagem — baixava o arquivo do bucket e mandava o áudio
  // (transcrição), a foto (visão), o vídeo (quadros) ou o documento ao
  // provedor. Dois custos, e o segundo não se paga com dinheiro: token da
  // organização em conteúdo que ninguém da operação vai ler, e a vida privada
  // de alguém indo parar num terceiro — exatamente o que a marca promete
  // evitar. O arquivo CONTINUA salvo e tocável na conversa; o que não nasce é
  // o `media_derived_text`.
  //
  // A régua é uma só (`contacts.is_personal`, via
  // `lib/contacts/contato-pessoal.ts`): este worker só conhece a conversa, e
  // resolver o dono aqui dentro com um SELECT próprio criaria a segunda régua
  // que divergiria na primeira condição nova. O corte vem DEPOIS do
  // `already derived` de propósito: rebaixar `ready` para `skipped` sem apagar
  // o texto faria a linha mentir sobre o próprio estado.
  //
  // `skipped` é TERMINAL no dreno do turno (`DERIVACAO_TERMINADA`): sem a
  // marca, o drain da conversa esperaria o teto de 120s por uma leitura que
  // ninguém vai fazer.
  const donoDaMidia = await lerPessoalDaConversa(admin, {
    organizationId: msg.organization_id,
    conversationId: msg.conversation_id,
  });
  // Falha de leitura FECHA O GASTO em vez de abrir. Na entrada de mensagem a
  // mesma dúvida segue o fluxo (a mensagem já está gravada; falhar ali viraria
  // 500 para o provider) — aqui a política é a inversa e é de propósito: sem
  // saber de quem é o arquivo, mandar o áudio de alguém a um terceiro é o dano
  // que não tem desfazer, e o dreno ainda tem cinco tentativas para a leitura
  // voltar. A causa vai para o log; o recibo do evento leva um código estável.
  if (donoDaMidia.erro) {
    logger.warn("[media-derive] leitura de is_personal falhou; a mídia não vai ao provedor", {
      organization_id: msg.organization_id,
      conversation_id: msg.conversation_id,
      detail: donoDaMidia.erro,
    });
    return { consumer_key, status: "error", detail: "personal_check_failed" };
  }
  if (donoDaMidia.pessoal) return markSkipped("contato pessoal");

  if (!TIPOS_DERIVAVEIS.has(msg.type)) return { consumer_key, status: "skipped", detail: `type ${msg.type}` };
  // Vídeo é opt-in (custo: ffmpeg + N chamadas de visão): só deriva se algum agente
  // publicado da org tem video_frames_enabled=true (flag da migration 0058).
  if (msg.type === "video") {
    const { data: flag } = await admin
      .from("ai_agent_versions")
      .select("id")
      .eq("organization_id", row.organization_id)
      .eq("status", "published")
      .eq("video_frames_enabled", true)
      .limit(1)
      .maybeSingle();
    if (!flag) return markSkipped("video_frames_disabled");
  }

  /** O que o operador chama de "isto" — o aviso não pode falar em `msg.type`. */
  const rotuloDoTipo =
    ({ image: "imagem", audio: "áudio", document: "documento", video: "vídeo" } as Record<
      string,
      string
    >)[msg.type] ?? "mídia";

  // Grava o MARCADOR junto do `failed`, e é o que separa "o agente não sabe que
  // existe arquivo" de "o agente sabe que não conseguiu ler".
  //
  // Sem ele, `get-lead-context` cai no marcador de tipo — `[documento]` — que
  // diz que veio um arquivo e não diz que a leitura falhou. Medido numa VPS em
  // produção (17/09): um PDF de catálogo, sem camada de texto, falhou no
  // extrator; o agente recebeu `[documento]` e respondeu ao cliente que o
  // material "parece ser de distribuidora/promocional" — uma afirmação sobre um
  // conteúdo que ele nunca leu. As RECUSAS já entregavam este marcador há
  // tempos (`MARCADOR_NAO_LIDA`, seis caminhos); só a falha permanente não
  // entregava, e é justamente a que erra por invenção em vez de silêncio.
  //
  // O turno que já rodou não volta atrás — o dreno tem teto de espera. O que
  // isto conserta é todo turno seguinte da conversa, que lê o histórico.
  //
  // O `motivo` é o item 2 da #2171: "ninguém tentou" e "tentou e não deu"
  // eram o MESMO nulo, e o drain nem chegava aqui — ele desistia no teto de
  // 8 minutos com a coluna ainda nula. Agora todo desfecho terminal da
  // derivação é `failed` + a razão, gravada em `metadata.media_derived_motivo`,
  // que é o que o operador lê antes de sair mexendo em Provedores de IA.
  const markFailed = async (motivo: string) => {
    return admin.from("messages")
      .update({
        media_derived_text: MARCADOR_NAO_LIDA,
        media_derived_status: "failed",
        metadata: { ...(msg.metadata ?? {}), media_derived_motivo: motivo },
      })
      .eq("id", msg.id).eq("organization_id", msg.organization_id)
      // A mesma guarda LGPD do caminho `ready` (#1991): `metadata` aqui é a
      // foto lida no começo, e a anonimização que acontecer no meio a zera —
      // regravá-la devolveria à linha redigida o que a cascata apagou.
      .filter("body", "isdistinct", MENSAGEM_REDIGIDA);
  };

  /**
   * ─── FALTA DE CREDENCIAL ENCERRA A DERIVAÇÃO, NA PRIMEIRA (#5862) ────────
   *
   * Antes: o erro subia, o handler devolvia `error`, o dreno reagendava em 2^n
   * minutos e só na QUINTA tentativa este worker gravava `failed` e avisava.
   * Nesse intervalo `media_derived_status` ficava nulo, a régua do turno o
   * contava como pendente e TODA resposta com foto da organização esperava o
   * teto de 120s. Medido em produção (CRM 1.140.0): 2min16s a 2min30s por foto,
   * contra 20s de texto e áudio, sem nenhum item na Central.
   *
   * `failed` é terminal em `DERIVACAO_TERMINADA`: o turno para de esperar já na
   * primeira passada. O aviso vai junto, com o motivo e o lugar de consertar —
   * é ele que faltava enquanto o operador via só um agente lento.
   *
   * O trade-off é declarado de propósito: esta mídia NÃO é refeita sozinha
   * quando a credencial aparecer (o evento não fica em `pending` esperando). O
   * aviso diz isso a quem opera, e a próxima foto já sai com leitura.
   */
  const encerrarSemCredencial = async (causa: unknown): Promise<HandlerResult> => {
    logger.warn("[media-derive] org sem credencial LLM utilizavel: derivacao encerrada na primeira tentativa", {
      organization_id: row.organization_id,
      media_type: msg.type,
      error: causa instanceof Error ? causa.message : String(causa),
    });
    try {
      const { error } = await markFailed(MOTIVO_SEM_CREDENCIAL);
      if (error) return { consumer_key, status: "error", detail: "failed_status_update_failed" };
    } catch {
      // Sem a marca não há desfecho terminal: o dreno tenta de novo, como antes.
      return { consumer_key, status: "error", detail: "failed_status_update_failed" };
    }
    await avisar(
      msg.organization_id,
      rotuloDoTipo,
      MOTIVO_SEM_CREDENCIAL,
      CONSEQUENCIA_SEM_CREDENCIAL,
      undefined,
      ORIENTACAO_SEM_CREDENCIAL,
    );
    return { consumer_key, status: "skipped", detail: DETALHE_CREDENCIAL_AUSENTE };
  };

  try {
    const dl = await admin.storage.from("whatsapp-media").download(msg.media_storage_path);
    if (dl.error || !dl.data) throw new Error(`storage_download_failed: ${dl.error?.message ?? "no_data"}`);
    const buffer = Buffer.from(await dl.data.arrayBuffer());

    // Credencial BYOK da org p/ visão (imagem).
    const llmCfg: LlmEdgeConfig = {
      anthropicApiKey: process.env.ANTHROPIC_API_KEY,
      openaiApiKey: process.env.OPENAI_API_KEY,
      // Sem esta linha, a instalação que escolheu OpenRouter no install.sh (a
      // primeira opção do menu) não tem chave nenhuma que este seam aceite:
      // toda derivação de mídia lança LlmNotConfiguredError ANTES de chegar ao
      // aviso, e o desfecho é 5 tentativas, media_derived_status='failed' e
      // ZERO avisos na Central — só um logger.error no log do contêiner.
      openrouterApiKey: process.env.OPENROUTER_API_KEY,
      cacheTtl: "1h",
    };

    // ─── O painel de provedores manda AQUI também ────────────────────────────
    //
    // `visao_de_imagem` está no registro de pontos, sem `fixo`, e fora dos
    // pontos governados pela versão publicada — ou seja, a tela o oferece como
    // editável. Enquanto este worker resolvia só pela config da organização, o
    // operador escolhia um modelo com visão, a tela dizia "salvo", a linha
    // entrava em `ai_purpose_bindings` e a descrição de imagem seguia usando o
    // modelo padrão. É textualmente a classe de defeito que
    // `lib/ai/gateway-binding.ts` declara ter vindo matar — três pontos foram
    // fechados e este ficou igual.
    //
    // ⚠️ Resolver primeiro o padrão da organização falha quando a org não tem
    // credencial padrão (ex.: onboarding com google/gemini sem chave), mesmo com
    // `visao_de_imagem` configurado e ativo com OpenAI/Anthropic (#1591). Por
    // isso, tentamos primeiro o binding de visão; se ele não existir ou falhar,
    // caímos no padrão da organização.
    const bindingDaVisao = await lerBindingDoPonto(admin, row.organization_id, "visao_de_imagem");
    // A `base_url` do binding de visão, para descer até o factory do provedor.
    //
    // ⚠️ O ponto `visao_de_imagem` aceita um endpoint próprio (é o que o painel
    // de Provedores oferece), e o TURNO DO AGENTE já o honra: `run-model-call`
    // chama `factory(config.apiKey, model, decisao.baseUrl ?? undefined)`. Aqui
    // a chamada era `factory(llm.apiKey, llm.defaultModel ?? "")`, sem o
    // terceiro argumento — então quem apontava o binding para um gateway
    // compatível via o factory cair no OPENROUTER_ENDPOINT e a derivação falhar
    // (ou pior: ir para a internet com a chave do operador), enquanto o mesmo
    // binding funcionava no chat. Um caminho só: a base_url lida aqui é a mesma
    // que o turno usa.
    let baseUrlDaVisao: string | null = null;
    let llm: Awaited<ReturnType<typeof resolveOrgLlmConfig>> | null = null;
    // De onde veio o MODELO que vai sair (binding do ponto ou padrão da org) —
    // é metade do log estruturado da chamada (issue #2377).
    let origemDoModelo: "padrao" | "binding" = "padrao";

    if (bindingDaVisao) {
      try {
        const comBinding = await resolveOrgLlmConfig(derivePool(), llmCfg, row.organization_id, {
          provider: bindingDaVisao.provider,
          credentialId: bindingDaVisao.credential_id,
        });
        llm = { ...comBinding, defaultModel: bindingDaVisao.model_id };
        origemDoModelo = "binding";
        // Só vale se a credencial do binding resolveu: no catch abaixo o worker
        // volta para o padrão da org, e aí o endpoint do padrão é o correto.
        baseUrlDaVisao = bindingDaVisao.base_url;
      } catch (err) {
        // Binding apontando para provedor sem chave não pode derrubar a
        // derivação inteira: cai no padrão da organização e AVISA, que é o
        // desfecho que deixa rastro em vez de silêncio.
        logger.warn("[media-derive] binding de visão sem credencial utilizável; usando o padrão da org", {
          organization_id: row.organization_id,
          provider: bindingDaVisao.provider,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (!llm) {
      try {
        llm = await resolveOrgLlmConfig(derivePool(), llmCfg, row.organization_id);
        // ⚠️ O ENDEREÇO DA CREDENCIAL DA ORGANIZAÇÃO TAMBÉM VAI PARA A
        // DERIVAÇÃO (#5523, item 3 do mantenedor). Antes, `baseUrlDaVisao` só
        // era preenchida pelo binding de `visao_de_imagem`: uma empresa em
        // provedor personalizado, com o endpoint na PRÓPRIA credencial e sem
        // binding de visão, mandava a imagem para o endpoint DEFAULT do
        // provedor — o factory caía no endereço genérico e a leitura falhava
        // num gateway que estava correto. `resolveOrgLlmConfig` já devolve a
        // `base_url` da credencial `custom` (`OrgLlmConfig.baseUrl`); só
        // faltava entregá-la a quem monta a chamada.
        baseUrlDaVisao = llm.baseUrl;
      } catch (err) {
        // ─── SEM CREDENCIAL: A ESCADA DE TRANSCRIÇÃO OU O FIM (#5862) ──────
        //
        // Áudio e vídeo seguem com `llm` nulo: o serviço de transcrição da
        // instalação (degrau 1) não precisa de chave de IA, e a escada de
        // `lib/messaging/media/escada-de-transcricao.ts` decide o degrau. Esse
        // caminho é o de HOJE e não muda.
        //
        // Imagem e documento não têm escada nenhuma atrás: sem credencial não
        // existe quem descreva a foto. Deixar o erro subir custava 5 tentativas
        // com espera de 2^n minutos, `media_derived_status` nulo segurando o
        // turno até o teto e nenhum aviso na Central — o defeito do #5862.
        // Agora encerra aqui, na PRIMEIRA passada, com `failed` + aviso.
        //
        // Erro que NÃO é falta de credencial (banco fora, org inexistente)
        // continua subindo e virando nova tentativa, como antes.
        const semCredencial = erroDeConfiguracao(err);
        const temEscadaDeTranscricao = msg.type === "audio" || msg.type === "video";
        if (semCredencial && !temEscadaDeTranscricao) {
          return encerrarSemCredencial(err);
        }
        if (!semCredencial) {
          throw err;
        }
        logger.warn("[media-derive] org sem credencial LLM utilizavel, mas midia e audio/video; prosseguindo para escada de transcricao", {
          organization_id: row.organization_id,
          media_type: msg.type,
          error: err instanceof Error ? err.message : String(err),
        });
        llm = null;
      }
    }

    // ─── DE QUEM É O OUVIDO: a escada, não a árvore de if (#2171) ──────────
    //
    // O comentário antigo — "a transcrição é SEMPRE do Whisper (api.openai.com),
    // então precisa de uma chave OpenAI" — era verdadeiro, e é justamente o
    // defeito: uma organização rodando Gemini com a chave do Google validada
    // recebia o áudio, não transcrevia, e a falha ficava MUDA. O ponto fixo
    // `transcricao_de_audio` só fala o protocolo da OpenAI; quem fala o
    // protocolo do modelo de conversa é a escada em
    // `lib/messaging/media/escada-de-transcricao.ts`, e é ela quem decide o
    // degrau. Aqui só se monta a entrada dela.
    //
    // O 401 de 09/2025 (chave da Anthropic indo para api.openai.com) continua
    // tratado: o degrau OpenAI só usa a chave do chat quando o chat É OpenAI;
    // fora disso resolve a credencial OpenAI à parte (`chaveOpenai` abaixo).
    // Só áudio e vídeo têm quem transcreva: imagem e documento não precisam
    // desta pergunta, e fazê-la à toa resolveria o padrão da organização numa
    // leitura de foto que nunca vai usar o degrau (o teste #1591 cobre justamente
    // que o binding de visão não dispare uma resolução que ninguém pediu).
    const precisaTranscricao = msg.type === "audio" || msg.type === "video";
    let conversa: Awaited<ReturnType<typeof resolveOrgLlmConfig>> | null = llm;
    if (precisaTranscricao && bindingDaVisao) {
      // O `llm` acima é o binding de VISÃO. O degrau 3 pede o modelo de
      // CONVERSA — o padrão da organização, resolvido sem override. Pode não
      // existir credencial padrão nenhuma; aí o degrau simplesmente não existe
      // e a escada devolve `nada` com o motivo, em vez de um nulo mudo.
      try {
        conversa = await resolveOrgLlmConfig(derivePool(), llmCfg, row.organization_id);
      } catch {
        conversa = null;
      }
    }

    // Thunk, não valor: a credencial OpenAI só é LIDA se o serviço de
    // transcrição da instalação (degrau 1) não valer.
    const chaveOpenai = async (): Promise<string | null> => {
      if (llm?.provider === "openai") return llm.apiKey;
      try {
        const oa = await resolveOrgLlmConfig(derivePool(), llmCfg, row.organization_id, {
          provider: "openai",
        });
        return oa.apiKey;
      } catch {
        return null; // sem credencial e sem chave da instalação: nenhum degrau OpenAI
      }
    };

    // A escada roda SEMPRE: `deps.transcriber` existe para todo tipo (vídeo
    // também transcreve), e antes da escada ele era montado sem condicional.
    // O que é condicional é a PERGUNTA ao modelo de conversa — só áudio e
    // vídeo precisam de quem ouça, e uma leitura de foto não pode custar uma
    // resolução de credencial que ninguém pediu (o teste #1591 aperta exatamente
    // isso: o binding de visão resolve, e mais nada).
    const decisao: DecisaoDeTranscricao = await decidirTranscricao({
      conversa:
        precisaTranscricao && conversa
          ? { provider: conversa.provider, apiKey: conversa.apiKey, modelId: conversa.defaultModel }
          : null,
      chaveOpenai,
      // Degrau 0: o Scribe que a organização escolheu no painel. Binding
      // apontando para ElevenLabs sem chave utilizável NÃO derruba a derivação —
      // a escada segue para o degrau seguinte e o log diz por quê, a mesma
      // regra do binding de visão acima.
      elevenlabsEscolhido: async () => {
        if (!precisaTranscricao) return null;
        const binding = await lerBindingDoPonto(admin, row.organization_id, "transcricao_de_audio");
        if (binding?.provider !== "elevenlabs") return null;
        try {
          const el = await resolveOrgLlmConfig(derivePool(), llmCfg, row.organization_id, {
            provider: "elevenlabs",
            credentialId: binding.credential_id,
          });
          return { apiKey: el.apiKey, modelId: binding.model_id || "scribe_v1" };
        } catch (err) {
          logger.warn("[media-derive] ElevenLabs escolhido para transcrever, sem credencial utilizável; seguindo a escada", {
            organization_id: row.organization_id,
            error: err instanceof Error ? err.message : String(err),
          });
          return null;
        }
      },
      // Degrau 0b (#4713): o serviço compatível com OpenAI ESCOLHIDO pela
      // organização. O endereço, o modelo e o idioma são do BINDING do ponto; a
      // chave é a credencial `custom` da própria organização — o mesmo caminho
      // que ela já usa para conversar com o gateway dela. Escolha incompleta
      // (sem endereço ou sem modelo) NÃO chama nada: a escada registra a recusa
      // e segue; aqui só se entrega o que está gravado.
      servicoCompativelEscolhido: async () => {
        if (!precisaTranscricao) return null;
        const binding = await lerBindingDoPonto(admin, row.organization_id, "transcricao_de_audio");
        if (binding?.provider !== PROVEDOR_DE_SERVICO_COMPATIVEL) return null;
        try {
          const cfg = await resolveOrgLlmConfig(derivePool(), llmCfg, row.organization_id, {
            provider: PROVEDOR_DE_SERVICO_COMPATIVEL,
            credentialId: binding.credential_id,
          });
          // Endereço próprio exige chave própria (decisão 22-a do produto):
          // com `base_url` da organização e chave da instalação, a leitura é
          // recusada em vez de mandar a chave de todas as empresas para o
          // endereço de uma. A recusa cai na escada, com motivo.
          if (cfg.origemDaChave !== "credencial_da_organizacao") return null;
          return {
            apiKey: cfg.apiKey,
            baseUrl: binding.base_url,
            modelId: binding.model_id,
            languages: binding.languages,
          };
        } catch (err) {
          logger.warn(
            "[media-derive] serviço compatível com OpenAI escolhido para transcrever, sem credencial utilizável; seguindo a escada",
            {
              organization_id: row.organization_id,
              error: err instanceof Error ? err.message : String(err),
            },
          );
          return null;
        }
      },
    });
    logger.info("[media-derive] transcrição resolvida", {
      organization_id: row.organization_id,
      origem: decisao.origem,
      motivo: decisao.motivo,
      // Escolhas que existiam e não puderam ser cumpridas (#4713) — a diferença
      // entre "a organização não escolheu nada" e "escolheu e ficou incompleto".
      recusas: decisao.recusas,
    });

    // ─── `nada` é uma RESPOSTA, não um silêncio ─────────────────────────────
    //
    // Antes: sem chave OpenAI o worker gravava um texto-marcador e seguia —
    // `media_derived_status` acabava em `ready` (ou ficava nulo, quando o
    // degrau falhava antes). Agora, para áudio sem quem transcreva, o desfecho
    // é terminal e com causa: `failed` + motivo, que é o item 2 da #2171.
    if (msg.type === "audio" && !decisao.transcriber) {
      await markFailed(decisao.motivo);
      await avisar(
        msg.organization_id,
        rotuloDoTipo,
        decisao.motivo,
        "Cadastre a chave do provedor de conversa da organização (Provedores de IA) ou a chave OpenAI que transcreve — depois disso a próxima nota de voz volta a virar texto.",
      );
      return { consumer_key, status: "ok", detail: `transcricao_indisponivel: ${decisao.origem}` };
    }

    // ─── A chave de QUEM vai para o endereço de QUEM ────────────────────────
    //
    // `resolveOrgLlmConfig` cai na chave da INSTALAÇÃO (`.env`) quando a
    // organização não tem credencial própria ativa e validada — é o último
    // degrau da escada em `credentials.ts`. O endereço, por outro lado, é
    // escolhido por quem administra a ORGANIZAÇÃO, no painel de Provedores.
    // Juntando os dois, a chave que paga a conta de todas as empresas da
    // instalação sai para um endereço que uma delas escolheu. `motivoDaRecusaDeDestino`
    // não tem nada a dizer sobre isso: ele recusa destino INTERNO, e este caso é
    // um destino externo perfeitamente público.
    //
    // Decisão 22-a do dono do produto: endereço próprio exige chave própria.
    // Com endereço da organização e chave da instalação, a leitura é RECUSADA
    // com aviso na Central, em vez de a chave sair. Quem cadastra a credencial
    // da própria empresa segue funcionando — que é o caminho que o produto já
    // oferece na mesma tela. O turno do agente aplica o mesmo corte no seam
    // (`run-model-call.ts`).
    //
    // A origem vem do RESOLVEDOR, que é quem sabe qual degrau da escada
    // escolheu a chave. Até aqui ela era deduzida comparando o plaintext com as
    // chaves do `.env` — uma segunda cópia da escada, que o chat não tinha e que
    // divergiria no primeiro degrau novo.
    const chaveEhDaInstalacao = llm?.origemDaChave === "chave_da_instalacao";

    // O 5º argumento é a `base_url` do binding: o factory precisa dela para não
    // cair no endpoint padrão do provedor (ver o comentário lá em cima).
    // O degrau 4 fala com a config de CONVERSA, que pode não ser a da visão: a régua do plano
    // olha a chave dela, não a do binding de visão.
    const deps = buildDeriveDeps(llm, decisao, row.organization_id, admin, baseUrlDaVisao, chaveEhDaInstalacao, origemDoModelo, avisar, conversa?.origemDaChave ?? null);

    const text = await deriveMediaText(msg.type, buffer, msg.media_mime ?? "application/octet-stream", deps);

    // ─── Transcrição que veio VAZIA também é `failed` + motivo (#2171) ──────
    //
    // Um provedor que responde 200 sem nada fazia o worker gravar `ready` com
    // `media_derived_text=''`: o turno seguia sem a mensagem, o operador via
    // "pronto" no painel e ninguém sabia por quê. Silêncio pro cliente com
    // status de sucesso é pior que o nulo — era o mesmo defeito de olhar.
    if (msg.type === "audio" && !text.trim()) {
      const motivo =
        `o modelo devolveu a transcrição do áudio vazia (${decisao.origem}: ${decisao.motivo})`;
      await markFailed(motivo);
      await avisar(
        msg.organization_id,
        rotuloDoTipo,
        {
          chave: "o modelo devolveu a transcrição do áudio vazia ({origem}: {motivo})",
          valores: { origem: decisao.origem, motivo: { traduzivel: decisao.motivo } },
        },
        "O provedor respondeu sem texto. Confira o modelo em Provedores de IA: se ele aceita áudio mas devolve vazio, troque por outro modelo com capacidade audio.",
      );
      return { consumer_key, status: "ok", detail: "transcricao_vazia" };
    }

    // ─── LGPD: nunca gravar transcrição em mensagem já redigida (#1991) ────
    //
    // A anonimização apaga o body (vira `'[mensagem anonimizada]'`) e zera a
    // mídia. Se a virada acontece ENTRE a leitura desta mensagem e esta
    // gravação, a linha já está redigida — e este UPDATE regravaria o
    // `media_derived_text` que a cascata LGPD mandou zerar (a varredura diária
    // do passo 9 só alcança em D+1). A guarda `body IS DISTINCT FROM '[...]'`
    // faz o PostgREST casar ZERO linhas; conferimos o resultado para não
    // devolver "ok" sobre uma escrita que o banco recusou.
    //
    // `isdistinct`, nunca `neq`: áudio sem legenda tem body NULL, e
    // `NULL <> '...'` é NULL — o `neq` recusaria TODA nota de voz.
    const { data: gravados, error: erroDaGravacao } = await admin
      .from("messages")
      .update({ media_derived_text: text, media_derived_status: "ready" })
      .eq("id", msg.id)
      .eq("organization_id", msg.organization_id)
      .filter("body", "isdistinct", MENSAGEM_REDIGIDA)
      .select("id");
    if (erroDaGravacao) return { consumer_key, status: "error", detail: erroDaGravacao.message };
    if (!gravados || gravados.length === 0) {
      return { consumer_key, status: "skipped", detail: "message_redacted" };
    }
    // #2210 — o texto chegou. Se o turno já tiver rodado SEM ele e tiver
    // passado a conversa para humano por "não há transcrição de texto", é aqui
    // que a falha transitória deixa de ser permanente: a reação corrige o
    // motivo gravado (o banco já o desmentiu), devolve pela MESMA função do
    // botão "Devolver ao automático" e reenfileira o turno tardio.
    await reagirAConclusaoDeDerivacao(admin, {
      organizationId: msg.organization_id,
      conversationId: msg.conversation_id,
      messageId: msg.id,
      requestId: row.id,
    });
    // ─── O pedido DITO no áudio, agora que ele virou texto (#2233) ──────────
    //
    // A cascata da onda 3 sobre a transcrição — a regra de hoje e, só onde ela
    // disse não, o Jev —, que é o que faz um "não quero mais receber" falado
    // ser tratado como o escrito. Aqui e não na ingestão: o `body` do áudio
    // chegou vazio, e é o caminho que grava o bloqueio quem não o enxergava.
    //
    // Só ÁUDIO, só ENTRADA e nunca áudio do atendente (`user` /
    // `external_device`): imagem e documento derivam DESCRIÇÃO, não fala, e
    // rolar a regra sobre "o cliente mandou um comprovante" seria caçar
    // palavra em texto que ninguém disse. A mensagem redigida já ficou de fora
    // em cima: a gravação acima só escreve quando `body` não é a linha
    // anonimizada (#1991 / #2191), e é depois dela que este caminho roda.
    //
    // Nada aqui bloqueia, passa, cala ou responde — só o aviso na Central
    // (ver `./media-derive-worker.pedidos.ts`), e uma falha vira log: o áudio
    // já virou texto, que era o que a derivação existia para conseguir.
    if (
      msg.type === "audio" &&
      msg.direction === "inbound" &&
      !ENVIADO_POR_PESSOA.has(msg.sent_via ?? "") &&
      text.trim() !== ""
    ) {
      await avaliarPedidosFalados(admin, {
        organizationId: msg.organization_id,
        messageId: msg.id,
        conversationId: msg.conversation_id,
        transcricao: text,
        recebidaEm: msg.created_at ?? null,
      });
    }
    return { consumer_key, status: "ok" };
  } catch (err) {
    // ─── A MESMA CREDENCIAL TAMBÉM PODE FALTAR MAIS ADIANTE (#5862) ─────────
    //
    // O binding de visão e o degrau de transcrição resolvem credencial por
    // conta própria, e o provedor pode ser resolvido DENTRO de
    // `deriveMediaText`. Quando a falta de credencial aparece por esses
    // caminhos ela chega aqui como exceção, e até hoje custava as cinco
    // tentativas da escada de 2^n mesmo sendo o mesmo desfecho imutável. A
    // classificação é a mesma (`erroDeConfiguracao`), o desfecho é o mesmo da
    // resolução do topo: `failed` + aviso na PRIMEIRA tentativa.
    if (erroDeConfiguracao(err)) {
      return encerrarSemCredencial(err);
    }
    if (err instanceof TranscriptionTooLargeError) {
      const motivo = "o áudio excede o limite de 25 MB da transcrição pela OpenRouter e não foi enviado ao serviço";
      try {
        const { error } = await markFailed(motivo);
        if (error) return { consumer_key, status: "error", detail: "failed_status_update_failed" };
      } catch {
        return { consumer_key, status: "error", detail: "failed_status_update_failed" };
      }
      await avisar(
        msg.organization_id, rotuloDoTipo, motivo,
        "Envie um áudio menor, de até 25 MB, para que o conteúdo possa ser transcrito.",
      );
      return { consumer_key, status: "skipped", detail: "transcription_audio_too_large" };
    }
    // ─── PDF escaneado não é falha de infraestrutura (#4889) ────────────────
    //
    // O extrator distingue os dois casos por `motivo`: `sem_texto` = o arquivo
    // abriu inteiro e não tem letra selecionável; `falha` = a engine não
    // conseguiu ler. Aqui os dois caíam no MESMO `catch`, e o PDF sem texto
    // custava o que só o erro real deveria custar: cinco tentativas, descrição
    // inventada pelo agente, aviso de "a leitura deu erro em todas as
    // tentativas" e um `event_dead` aberto. Com o índice único
    // `agent_inbox_event_dead_aberto_unico` (migration 0491), esse evento morto
    // silencioso ocupa a única vaga da organização e ESCONDE a próxima falha de
    // verdade — foi o que a issue mediu.
    //
    // Desfecho TERMINAL: `failed` com a razão (para o turno seguinte saber que
    // existe arquivo ilegível, em vez de supor o conteúdo), `skipped` para o
    // dreno não recontar, e NADA na Central — não há o que o operador consertar
    // num PDF que o cliente mandou escaneado. O `motivo` é contrato do erro;
    // a frase inglesa não decide nada aqui.
    if (err instanceof PdfExtractError && err.motivo === "sem_texto") {
      const motivo = "o PDF não tem texto selecionável (é escaneado ou só imagem)";
      logger.info("[media-derive] PDF sem texto: derivação encerrada sem nova tentativa", {
        message_id: msg.id,
      });
      try {
        const { error } = await markFailed(motivo);
        if (error) return { consumer_key, status: "error", detail: "failed_status_update_failed" };
      } catch {
        return { consumer_key, status: "error", detail: "failed_status_update_failed" };
      }
      return { consumer_key, status: "skipped", detail: "pdf_sem_texto" };
    }
    const detail = err instanceof Error ? err.message : String(err);
    if (row.attempts >= DRAIN_MAX_ATTEMPTS - 1) {
      logger.error("[media-derive] failed permanently", { message_id: msg.id, detail });
      await markFailed(
        `a derivação da ${rotuloDoTipo} falhou em todas as tentativas: ${detail.slice(0, 200)}`,
      );
      // ─── E AVISA. Desistir calado era o desfecho mais comum ────────────────
      //
      // As recusas que este worker já sabia explicar — modelo sem visão,
      // provedor indisponível, falta de chave da OpenAI para transcrever —
      // abrem `midia_nao_lida` lá embaixo, e por isso pareciam cobrir o
      // assunto. Não cobriam: o que estoura como EXCEÇÃO (credencial recusada,
      // modelo que a conta não pode usar, tempo esgotado, e também o download
      // do Storage que falhou) cai aqui, marcava `failed` e não dizia nada.
      //
      // Medido numa VPS em produção (org real, 14/09): quatro imagens JPEG com
      // `media_derived_status='failed'`, os quatro eventos mortos em
      // `event_log` com "The model `claude-sonnet-5` does not exist or you do
      // not have access to it" — e a Central com ZERO avisos de mídia.
      //
      // O QUE A CENTRAL MOSTRA NESTA TENTATIVA: dois avisos, não um. Este
      // handler devolve `error` na tentativa em que `drainEventLog` desiste
      // (`row.attempts + 1 >= 5`, o mesmo limiar de `DRAIN_MAX_ATTEMPTS`), e o
      // dreno abre `event_dead` para o evento morto. Cada um só abre se não
      // houver outro da mesma família aberto na organização — então, numa pane,
      // são no máximo um de cada. O `event_dead` diz que um processamento
      // parou; este diz o que fazer (a orientação da política aponta
      // Provedores de IA).
      //
      // O marcador de "não consegui interpretar" agora É gravado por
      // `markFailed` — a consequência é a mesma das recusas dali em diante. O
      // que continua valendo é o turno que já correu: ele seguiu sem o texto,
      // dentro do teto de espera do dreno do agent-engine, e por isso a frase
      // fala do PRÓXIMO turno, não do que passou.
      //
      // O `detail` entra porque é a frase do PROVEDOR, e é ela que distingue
      // "chave errada" de "modelo que sua conta não assina" — duas ações
      // diferentes para quem opera. Mas entra no FIM, como detalhe técnico:
      // é inglês de API, e quem lê a Central não programa.
      await avisar(
        msg.organization_id,
        rotuloDoTipo,
        "a leitura deu erro em todas as tentativas, ao abrir o arquivo ou ao chamar o provedor de IA",
        "O conteúdo do arquivo não chegou ao agente. Da próxima mensagem em diante ele sabe que houve um arquivo que não deu para ler, e responde avisando em vez de supor o que estava nele.",
        detail.slice(0, 200),
      );
    }
    return { consumer_key, status: "error", detail };
  }
}

/**
 * Lê o binding de um ponto. Fora do `gateway-binding.ts` de propósito: aquele
 * módulo devolve um `LanguageModel` pronto do SDK, e aqui o que se precisa é do
 * par provider/modelo/credencial para alimentar `resolveOrgLlmConfig`, que é
 * quem sabe decifrar a chave BYOK desta organização.
 */
async function lerBindingDoPonto(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  purpose: string,
): Promise<{
  provider: string;
  model_id: string;
  credential_id: string | null;
  base_url: string | null;
  /** Idioma do ponto (#4713); nulo/vazio = o serviço detecta sozinho. */
  languages: string[] | null;
} | null> {
  const { data, error } = await admin
    .from("ai_purpose_bindings")
    .select("provider, model_id, credential_id, base_url, languages")
    .eq("organization_id", organizationId)
    .eq("purpose", purpose)
    .eq("is_enabled", true)
    .maybeSingle();
  if (error) {
    logger.warn("[media-derive] não consegui ler o binding do ponto", {
      organization_id: organizationId,
      purpose,
      error: error.message,
    });
    return null;
  }
  return (
    (data as {
      provider: string;
      model_id: string;
      credential_id: string | null;
      base_url: string | null;
      languages: string[] | null;
    } | null) ?? null
  );
}

function buildDeriveDeps(
  llm:
    | Pick<
        OrgLlmConfig,
        | "provider"
        | "apiKey"
        | "defaultModel"
        | "orcamento"
        | "orcamentoIndisponivelPorque"
        | "origemDaChave"
        | "params"
        // A marca de visão da ORGANIZAÇÃO (#5523) desce até a derivação por
        // aqui: é ela que responde por `custom`, e o worker não tem outra
        // fonte (o catálogo é da instalação).
        | "visionModels"
      >
    | null,
  decisao: DecisaoDeTranscricao,
  orgId: string,
  admin: ReturnType<typeof createAdminClient>,
  // Endpoint próprio do binding de visão, quando houver. `null` = usa o padrão
  // do provedor, que é o comportamento do turno do agente sem `baseUrl`.
  baseUrlDaVisao: string | null = null,
  chaveEhDaInstalacao = false,
  // De onde veio o MODELO (issue #2377): o log da recusa de par precisa dizer
  // se veio do binding do ponto ou do padrao da organizacao.
  origemDoModelo: "padrao" | "binding" = "padrao",
  avisar: typeof avisarMidiaNaoLida = avisarMidiaNaoLida,
  // A chave que o degrau 4 da transcrição carrega (a config de conversa). Sem binding de visão,
  // é a mesma de `llm`.
  origemDaChaveDaConversa: OrgLlmConfig["origemDaChave"] | null = llm?.origemDaChave ?? null,
): DeriveDeps {
  const registry = createDefaultRegistry();
  // Thunk, não consulta: nada vai ao banco até a visão ser de fato perguntada,
  // e num provedor direto `visaoEmVigor` nem pergunta.
  //
  // ⚠️ Por que a consulta é escrita aqui, e também em `media-parts.ts`, em vez de
  // morar num helper compartilhado: casar o client do Supabase contra a interface
  // estreita de um helper faz o checador estourar em TS2589 ("type instantiation
  // is excessively deep") — é o parser de colunas do PostgREST, não uma
  // incompatibilidade real. E ele estoura de forma DESIGUAL: `tsc --noEmit`
  // passava e o `next build` reprovava, no mesmo arquivo e na mesma linha, o que
  // torna o helper uma armadilha que só aparece no CI. O que precisava ser único
  // é a REGRA, e ela é: `visaoEmVigor` decide, aqui e em `media-parts.ts`.
  const catalogo = async (): Promise<boolean | null> => {
    if (!llm) return null;
    const { data } = await admin
      .from("ai_models")
      .select("supports_vision")
      .eq("provider", llm.provider)
      .eq("model_id", llm.defaultModel ?? "")
      .is("deprecated_at", null)
      .maybeSingle();
    return data?.supports_vision ?? null;
  };
  // O gate de orçamento do seam, não uma cópia: mesmo veredito, mesmo item
  // `budget_exceeded` na Central, mesma linha `orcamento_esgotado` em
  // Execuções. Vale para toda chamada de LLM cobrada por token que este
  // worker faz — a visão e o degrau 4 da transcrição (o modelo de conversa da
  // organização). Os serviços dos degraus 1 a 3 conservam o comportamento
  // anterior, sem este gate de LLM. O custo informado pela OpenRouter pode
  // entrar na soma de gastos; sua ausência continua null, sem estimativa.
  const barradoPeloTeto = async (d: {
    tipo: "imagem" | "áudio";
    oQueNaoSaiu: string;
    purpose: string;
    provider: string;
    model: string;
    origem: EntradaDoGate["origem"];
    /** De quem é a chave que vai falar nesta chamada; o padrão é a de `llm` (a visão). */
    origemDaChave?: OrgLlmConfig["origemDaChave"];
  }): Promise<boolean> => {
    if (!llm) return false;
    try {
      await aplicarOrcamento({
        db: derivePool(),
        organizationId: orgId,
        orcamentoDaConfig: llm.orcamento,
        orcamentoIndisponivelPorque: llm.orcamentoIndisponivelPorque,
        // A mesma chave efetiva do seam: a tela de admin vence, o `.env` é o piso.
        chave: chaveDeOrcamentoDaInstalacao(normalizarChaveDeOrcamento(env.AI_BUDGET_ENFORCEMENT)),
        // O teto do PLANO só vincula a chave da instalação (cobrança do revendedor §5).
        origemDaChave: d.origemDaChave ?? llm.origemDaChave,
        purpose: d.purpose,
        provider: d.provider,
        model: d.model,
        origem: d.origem,
        input: { tenantId: orgId },
        log: logger,
      });
      return false;
    } catch (err) {
      if (err instanceof LlmModeloForaDoPlanoError) {
        // Antes do orçamento: subir o limite não resolve um modelo fora do plano.
        await avisar(
          orgId,
          d.tipo,
          {
            chave: "o modelo {modelo} não está incluído no plano desta empresa e só roda com a chave dela, então {o_que_nao_saiu} ao provedor",
            valores: { modelo: d.model, o_que_nao_saiu: { traduzivel: d.oQueNaoSaiu } },
          },
          undefined,
          undefined,
          "Para resolver, escolha um modelo incluído em Agente de IA › Provedores, ou cadastre e valide a chave da empresa em IA › Credenciais.",
        );
        return true;
      }
      if (!(err instanceof LlmBudgetExceededError)) throw err;
      await avisar(
        orgId,
        d.tipo,
        {
          chave:
            "o limite de gasto com IA deste mês foi atingido e a IA está configurada para parar nele, então {o_que_nao_saiu} ao provedor",
          valores: { o_que_nao_saiu: { traduzivel: d.oQueNaoSaiu } },
        },
        "Enquanto o limite valer, a IA também não responde: as conversas vão para a fila de atendimento humano.",
        undefined,
        "Para resolver, suba o limite ou desligue a parada em Uso de IA › Orçamento.",
      );
      return true;
    }
  };
  const describeImage: DeriveDeps["describeImage"] = async (buffer, mime) => {
    // Sem credencial só chega aqui o quadro de um VÍDEO (imagem sem chave
    // para antes, no resolvedor): vazio tira o quadro do texto e fica a
    // transcrição, em vez de N marcadores de "não consegui interpretar".
    if (!llm) return "";
    // ⚠️ A resposta é resolvida AQUI, não na montagem das deps, porque num
    // roteador ela depende do catálogo e a consulta é assíncrona. Antes disto
    // a pergunta ia direto ao registro, que num roteador responde pelo prefixo
    // do fabricante: `openai/gpt-3.5-turbo` era dado como capaz de ver, a
    // chamada de visão saía e o aviso ao operador nunca abria.
    // A MARCA DA ORGANIZAÇÃO (#5523): no provedor de endpoint próprio a
    // resposta não está no catálogo da instalação — cada empresa aponta o
    // próprio gateway, e a marca mora em `settings.llm.vision_models`. Ela já
    // vem no config resolvido, sem query nova. Lista vazia = "não sei": o
    // aviso abaixo não pode afirmar "não enxerga" o que ninguém declarou.
    // `?? []`: config montada à mão (testes, chamador antigo) não traz o campo.
    const marcasDaVisao = llm.visionModels ?? [];
    const modeloDaChamada = llm.defaultModel ?? "";
    const visao = await visaoEmVigor({
      provider: llm.provider,
      modelId: modeloDaChamada,
      catalogo,
      marcaDaOrganizacao: async () =>
        marcasDaVisao.length === 0 ? null : marcasDaVisao.includes(modeloDaChamada),
    });
    const visionCapable = visao.enxerga;
    // ─── Falha VISÍVEL, não string vazia ────────────────────────────────────
    //
    // Antes daqui, modelo sem visão devolvia "" e pronto: o cliente mandava a
    // foto do produto ou o comprovante, o agente respondia como se nada tivesse
    // chegado, e não havia erro, log nem aviso em lugar nenhum. Para quem
    // instalou, o produto parecia estar ignorando o cliente de propósito.
    //
    // Agora o texto derivado DIZ que a mídia não pôde ser lida — o agente passa
    // a saber que recebeu algo que não consegue interpretar, em vez de achar
    // que a mensagem veio vazia — e um aviso abre na Central para o operador
    // poder agir (invariante 7 da doutrina do Sistema Vivo: todo laço se fecha).
    if (!visionCapable) {
      // "não sei" e "não consegue" são estados diferentes, e o aviso precisa
      // dizer qual é. Um modelo que este registro não conhece cai em
      // `{image:false}` por conservadorismo — afirmar ao operador que ele "não
      // enxerga imagens" seria gravar uma alegação que ninguém verificou (e
      // era o que acontecia com todo modelo da OpenRouter).
      const modeloDaVisao = llm.defaultModel ?? { traduzivel: "configurado" };
      const motivo: FraseDoAviso = visao.sabemos
        ? { chave: "o modelo {modelo} não enxerga imagens", valores: { modelo: modeloDaVisao } }
        : llm.provider === "custom"
          ? {
              // No gateway próprio não existe "modelo do catálogo" para escolher:
              // a capacidade é a marca da organização, e o caminho é o
              // interruptor. Mandar a pessoa ao catálogo aqui era mandá-la a um
              // lugar onde o modelo dela nunca vai aparecer (#5523).
              chave:
                "não sei se o modelo {modelo} enxerga imagens no provedor personalizado, então não arrisquei enviar a foto — ligue \"Este modelo enxerga imagens\" em Agente de IA → Provedores",
              valores: { modelo: modeloDaVisao },
            }
          : {
              chave:
                "não sei se o modelo {modelo} enxerga imagens, então não arrisquei enviar a foto — escolha um modelo do catálogo em Agente de IA → Provedores",
              valores: { modelo: modeloDaVisao },
            };
      await avisar(orgId, "imagem", motivo);
      return MARCADOR_NAO_LIDA;
    }
    // O endereço é escolhido por quem administra a instalação (o campo de
    // endereço do binding) e a chamada leva a chave do provedor no cabeçalho:
    // sem esta recusa, um destino interno — o metadata da nuvem, o Postgres do
    // compose — recebe credencial da instalação e ainda pode devolver resposta
    // forjada ao agente. Mesma recusa das saídas de webhook, e antes de a
    // chave sair daqui.
    // Endereço escolhido pela organização + chave da instalação: a recusa vem
    // ANTES da checagem de destino, porque aqui nem o endereço mais público do
    // mundo torna a saída aceitável — o que está errado é de quem é a chave.
    if (baseUrlDaVisao && chaveEhDaInstalacao) {
      await avisar(
        orgId,
        "imagem",
        "o endereço de IA configurado para esta empresa só é usado com a credencial dela: cadastre a chave da empresa em Agente de IA e Provedores, ou tire o endereço próprio para voltar ao provedor padrão da instalação",
      );
      return MARCADOR_NAO_LIDA;
    }
    if (baseUrlDaVisao) {
      const recusa = await motivoDaRecusaDeDestino(baseUrlDaVisao, "organizacao");
      if (recusa) {
        await avisar(
          orgId,
          "imagem",
          "o endereço configurado para a visão não foi aceito como destino, então não enviei a imagem nem a chave para lá — confira o endereço do provedor em Agente de IA e Provedores; endereço escolhido pela empresa não pode apontar para a rede interna do servidor",
          undefined,
          recusa,
        );
        return MARCADOR_NAO_LIDA;
      }
    }
    const factory = registry[llm.provider];
    if (!factory) {
      await avisar(orgId, "imagem", {
        chave: "o provedor {provedor} não está disponível nesta instalação",
        valores: { provedor: llm.provider },
      });
      return MARCADOR_NAO_LIDA;
    }
    // ─── O PAR ANTES DE ENVIAR A FOTO ──────────────────────────────────────
    //
    // Caminho especializado: era um dos que falhavam sozinhos enquanto o
    // atendimento de texto ia bem, porque o `default_model` resolvido aqui
    // podia ser um id da Anthropic sobre o provedor da OpenAI (issue #2377).
    // A recusa abre o MESMO aviso da Central das outras de mídia — o operador
    // vê o motivo em vez de o worker tentar de novo até esgotar — e o log leva
    // provedor, modelo, propósito e origem da configuração.
    const parDaVisao = validarParProvedorModelo(llm.provider, llm.defaultModel ?? "");
    if (!parDaVisao.valido) {
      logger.warn("ia: par provedor+modelo recusado antes da chamada", {
        organization_id: orgId,
        purpose: "visao_de_imagem",
        provider: llm.provider,
        model: llm.defaultModel ?? "",
        origem_da_configuracao: origemDoModelo,
        motivo: parDaVisao.motivo,
      });
      await avisar(orgId, "imagem", parDaVisao.motivo);
      return MARCADOR_NAO_LIDA;
    }
    const modelo = llm.defaultModel ?? "";
    // ─── O TETO DE GASTO, ANTES DE SAIR BYTE ───────────────────────────────
    //
    // A visão grava custo em `llm_calls` e soma no gasto do mês, mas chama o
    // provedor fora do `runModelCall` — então o "Parar a IA ao chegar no
    // limite" barrava o atendimento e deixava a foto seguir saindo, paga.
    // Fica depois de `validarParProvedorModelo` pela razão do seam: a recusa
    // grava o modelo em `llm_calls` (`model text not null`), e antes dessa
    // validação o nome não é confiável — gravar um valor inventado numa tabela
    // de auditoria é pior que a linha faltando. De quebra, não se consulta o
    // gasto de uma chamada que a configuração já impediu.
    if (
      await barradoPeloTeto({
        tipo: "imagem",
        oQueNaoSaiu: "a foto não foi enviada",
        purpose: PONTO_VISAO_DE_IMAGEM,
        provider: llm.provider,
        model: modelo,
        origem: origemDoModelo,
      })
    ) {
      return MARCADOR_NAO_LIDA;
    }
    const inicio = Date.now();
    let res: Awaited<ReturnType<typeof generateText>>;
    try {
      res = await generateText({
        model: factory(llm.apiKey, modelo, baseUrlDaVisao ?? undefined),
        messages: [
          {
            role: "user",
            content: [
              // Documento é TRANSCRITO campo a campo, não resumido (#6163) — o
              // texto do prompt mora em `lib/messaging/media/prompt-de-visao.ts`.
              { type: "text", text: PROMPT_DA_VISAO },
              // AI SDK v7: file part com mediaType (o antigo image part é deprecated).
              { type: "file", data: buffer, mediaType: mime.split(";")[0]! },
            ],
          },
        ],
        // Sem teto, a OpenRouter reserva o MÁXIMO do modelo contra o saldo da
        // chave e recusa com crédito baixo. O mesmo teto das respostas do
        // agente: o que a organização configurou, ou 4096, muito acima da
        // saída medida (máx. 182 tokens).
        maxOutputTokens: tetoDeSaida(tetoDeSaidaDaOrganizacao(llm.params), undefined),
      });
    } catch (err) {
      registrarChamadaDeMidia(admin, orgId, () =>
        linhaDeFalha(err, { purpose: PONTO_VISAO_DE_IMAGEM, provider: llm.provider, model: modelo, inicio }),
      );
      throw err;
    }
    registrarChamadaDeMidia(admin, orgId, () => {
      const latency_ms = Date.now() - inicio;
      const uso = {
        inputTokens: res.usage.inputTokens ?? 0,
        outputTokens: res.usage.outputTokens ?? 0,
        cacheReadTokens: res.usage.inputTokenDetails.cacheReadTokens ?? 0,
        cacheWriteTokens: res.usage.inputTokenDetails.cacheWriteTokens ?? 0,
      };
      const linhaCom = (cost_cents: number | null): ChamadaDeMidia => ({
        purpose: PONTO_VISAO_DE_IMAGEM,
        provider: llm.provider,
        model: modelo,
        input_tokens: uso.inputTokens,
        output_tokens: uso.outputTokens,
        cache_read_tokens: uso.cacheReadTokens,
        cache_write_tokens: uso.cacheWriteTokens,
        cost_cents,
        latency_ms,
      });
      // A mesma régua do seam: tabela estática primeiro; o catálogo da instalação só
      // quando ela não conhece o modelo — e depois de o texto já ter voltado.
      return custoComCatalogo(modelo, llm.provider, uso, linhaCom);
    });
    return res.text;
  };
  // Sem chave OpenAI não há como transcrever: devolver string vazia é honesto
  // (o derivado fica vazio e o marcador "[áudio]" continua valendo) e evita o
  // loop de 401 que retentava a cada drain.
  const semTranscricao: DeriveDeps["transcriber"] = {
    transcribe: async () => {
      // Mesma razão da visão: devolver "" fazia o agente responder ao áudio
      // como se ele não existisse. O aviso é o que dá ao operador a chance
      // de cadastrar a chave — sem ele, o sintoma é indistinguível de "o
      // agente é ruim".
      await avisar(orgId, "áudio", "falta uma chave da OpenAI para transcrever");
      return MARCADOR_NAO_LIDA;
    },
  };
  // O endereço do serviço de transcrição — o do .env da instalação (degrau 1) ou
  // o que a organização escolheu no ponto (degrau 0b) — leva a chave no
  // cabeçalho: mesma recusa do endereço da visão, e antes de a chave sair daqui.
  // A régua é a de QUEM escolheu o endereço: a instalação pode liberar destinos
  // internos; a organização, não.
  const transcriberComDestinoConferido = (
    servico: NonNullable<DeriveDeps["transcriber"]>,
    enderecoDoServico: string | undefined,
    quemEscolheu: "instalacao" | "organizacao",
    oQueConferir: string,
  ): DeriveDeps["transcriber"] => ({
    transcribe: async (audio, mime) => {
      const recusa = enderecoDoServico
        ? await motivoDaRecusaDeDestino(enderecoDoServico, quemEscolheu)
        : null;
      if (recusa) {
        await avisar(orgId, "áudio", oQueConferir, undefined, recusa);
        return MARCADOR_NAO_LIDA;
      }
      return servico.transcribe(audio, mime);
    },
  });
  // As três chaves da transcrição vêm do `env` — a MESMA régua do app
  // (`lib/env.ts`), não do `process.env` cru: o schema é quem dá o default e
  // quem recusa valor malformado, e uma leitura paralela aqui divergiria no dia
  // em que a régua mudasse — sem ninguém ver, porque este arquivo roda no
  // worker, não no Next. Não é dependência nova: o worker já carrega o módulo
  // por `lib/supabase/admin`.
  // ─── O degrau que a ESCADA escolheu, com a recusa onde ela vale ──────────
  //
  // Só o degrau 1 (o serviço de transcrição do `.env`) e o 0b (o serviço que a
  // organização escolheu no ponto) apontam para um endereço configurado à mão
  // — por isso são os que passam pela recusa de destino interno antes da chave
  // sair. Os degraus 2, 3 e 4 vão para o endereço público do provedor com a
  // chave da própria organização.
  // `semTranscricao` continua sendo o fallback de quem não é áudio (vídeo e
  // imagem têm o caminho deles), porque o degrau 5 `nada` já foi tratado no
  // corpo do handler — lá em cima, com `failed` + motivo.
  //
  // Todo degrau que transcreve passa por `comCustoRegistrado`: a chamada paga
  // vira linha em `llm_calls`, sucesso ou falha. O provedor é o do ANÚNCIO da
  // escada (#4697) — uma regra só, a mesma que a tela mostra.
  // ─── O PROVEDOR DA LINHA É O QUE A ESCADA ANUNCIOU (#4697) ───────────────
  //
  // Aqui havia uma SEGUNDA regra de provedor, só para este ramo: com
  // `TRANSCRIPTION_BASE_URL` preenchido, a linha saía com
  // `provider = 'desconhecido'` mesmo quando a escada já sabia quem ouviu o
  // áudio — era o `whisper-large-v3-turbo` da instalação real sempre como
  // `desconhecido`, e o painel de uso não conseguia agrupar o gasto de áudio.
  //
  // O anúncio da escada (`escada-de-transcricao.ts`) já é a fonte única do que
  // a tela mostra; nos degraus 1 e 2 ele diz `openai` como PROTOCOLO
  // (`/v1/audio/transcriptions`), não como empresa — está escrito no tipo
  // `AnuncioDaTranscricao`. Uma regra só, a mesma que o operador vê.
  const comCusto = (servico: TranscriptionProvider): TranscriptionProvider =>
    comCustoRegistrado(servico, {
      admin,
      orgId,
      provider: decisao.anuncio.provider,
      model: decisao.anuncio.modelId ?? "desconhecido",
      origem: decisao.origem,
    });
  // O degrau 4 é o modelo de conversa da organização: chamada de LLM cobrada
  // por token, então passa pelo teto antes de o áudio sair, como a visão.
  const transcriberDoModelo = (servico: TranscriptionProvider): TranscriptionProvider => ({
    transcribe: async (audio, mime) => {
      if (
        await barradoPeloTeto({
          tipo: "áudio",
          oQueNaoSaiu: "o áudio não foi enviado",
          purpose: PONTO_TRANSCRICAO_DE_AUDIO,
          provider: decisao.anuncio.provider,
          model: decisao.anuncio.modelId ?? "",
          origem: decisao.origem,
          ...(origemDaChaveDaConversa !== null ? { origemDaChave: origemDaChaveDaConversa } : {}),
        })
      ) {
        return MARCADOR_NAO_LIDA;
      }
      return servico.transcribe(audio, mime);
    },
  });
  const transcriber: DeriveDeps["transcriber"] = !decisao.transcriber
    ? semTranscricao
    : decisao.origem === "servico_da_instalacao"
      ? transcriberComDestinoConferido(
          comCusto(decisao.transcriber),
          env.TRANSCRIPTION_BASE_URL,
          "instalacao",
          "o endereço configurado para a transcrição não foi aceito como destino, então não enviei o áudio nem a chave para lá — confira TRANSCRIPTION_BASE_URL; se o serviço roda na rede interna, quem administra a instalação libera o endereço em Administração › Destinos internos",
        )
      : decisao.origem === "servico_compativel_da_organizacao"
        ? transcriberComDestinoConferido(
            comCusto(decisao.transcriber),
            decisao.enderecoDaOrganizacao,
            "organizacao",
            "o endereço escolhido pela empresa para a transcrição não foi aceito como destino, então não enviei o áudio nem a chave para lá — confira o endereço do serviço de transcrição em Agente de IA e Provedores; endereço escolhido pela empresa não pode apontar para a rede interna do servidor",
          )
        : decisao.origem === "modelo_da_organizacao"
          ? transcriberDoModelo(comCusto(decisao.transcriber))
          : comCusto(decisao.transcriber);
  return {
    transcriber,
    describeImage,
    extractPdf: extractPdfText,
    // Onda 3.1: vídeo → ffmpeg (áudio+frames) reusando transcrição e visão da org.
    deriveVideo: (buffer) => deriveVideoText(buffer, { transcriber, describeImage }),
  };
}

/** A linha de `llm_calls` de uma chamada deste worker, sem a organização. */
interface ChamadaDeMidia {
  purpose: typeof PONTO_VISAO_DE_IMAGEM | typeof PONTO_TRANSCRICAO_DE_AUDIO;
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  /** null = preço desconhecido; 0 diria "grátis" à tela de uso e ao teto. */
  cost_cents: number | null;
  latency_ms: number;
  /**
   * Na transcrição, o degrau da escada que ouviu o áudio. É o que separa a
   * ausência de custo informado por serviço (degraus 1 a 3) do preço de LLM
   * desconhecido (degrau 4), que acende o aviso.
   */
  origem_da_escolha?: OrigemDaTranscricao;
  /** Ausente = `ok`. */
  status?: "erro";
  error_code?: string;
  error_message?: string;
  http_status?: number | null;
}

/**
 * A linha de uma chamada que SAIU e falhou no provedor. Sem ela a tabela que
 * explica ficava vazia justo no caso que precisa de explicação (a mesma lição
 * de `registrarFalha` em `run-model-call.ts`, cuja classificação é reusada para
 * as duas telas darem o mesmo nome ao mesmo erro).
 */
function linhaDeFalha(
  err: unknown,
  d: {
    purpose: ChamadaDeMidia["purpose"];
    provider: string;
    model: string;
    inicio: number;
    origem?: OrigemDaTranscricao;
  },
): ChamadaDeMidia {
  return {
    purpose: d.purpose,
    provider: d.provider,
    model: d.model,
    ...(d.origem ? { origem_da_escolha: d.origem } : {}),
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_cents: null,
    latency_ms: Date.now() - d.inicio,
    status: "erro",
    ...normalizarErro(err),
  };
}

/**
 * Grava em `llm_calls` uma chamada que JÁ saiu — visão, transcrição e os frames
 * de vídeo, que passam pelas mesmas deps —, deu certo ou falhou. Sem esta linha
 * o gasto de mídia ficava fora da tela de uso e do teto de orçamento, que leem
 * `llm_calls`, e a falha ficava fora de Execuções.
 *
 * Insert direto, não `logInvocation`: o `InvocationKind` de lá espelha o CHECK
 * de `ai_invocations` (invariante de vocabulário), e `llm_calls.purpose` não
 * tem CHECK. Fire-and-forget: a linha de custo nunca derruba a derivação — e
 * por isso a montagem também fica dentro do try.
 *
 * O provedor EFETIVO do binding já vinha informado por quem chama (a visão
 * passa `llm.provider`) e continua vindo — o que muda é que ele atravessa a
 * MESMA régua dos outros dois escritores (`provedorDaChamada`, #3098), para a
 * coluna não voltar a ser preenchida por caminhos diferentes: o ponto de visão
 * de imagem era o outro citado na issue como atribuído à OpenRouter por causa
 * da barra no id do modelo.
 */
function registrarChamadaDeMidia(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  montar: () => ChamadaDeMidia | Promise<ChamadaDeMidia>,
): void {
  const avisoDeMontagem = (err: unknown) => {
    logger.warn("[media-derive] não consegui montar a linha de custo", {
      organization_id: orgId,
      error: err instanceof Error ? err.message : String(err),
    });
  };
  const gravar = (linha: ChamadaDeMidia) => {
    try {
      void Promise.resolve(
        admin.from("llm_calls").insert({
          organization_id: orgId,
          status: "ok",
          ...linha,
          provider: provedorDaChamada(linha.provider, linha.model),
        }),
      ).then(
        ({ error }) => {
          if (error) {
            logger.warn("[media-derive] o banco recusou a linha de custo", {
              organization_id: orgId,
              purpose: linha.purpose,
              error: error.message,
            });
          }
        },
        (err: unknown) => {
          logger.warn("[media-derive] não consegui gravar a linha de custo", {
            organization_id: orgId,
            purpose: linha.purpose,
            error: err instanceof Error ? err.message : String(err),
          });
        },
      );
    } catch (err) {
      avisoDeMontagem(err);
    }
  };
  let montada: ChamadaDeMidia | Promise<ChamadaDeMidia>;
  try {
    montada = montar();
  } catch (err) {
    avisoDeMontagem(err);
    return;
  }
  // Linha síncrona grava NA HORA, como sempre; só a que espera o catálogo vai
  // para a cadeia que ninguém espera — o texto da mídia nunca depende dela.
  if (montada instanceof Promise) void montada.then(gravar, avisoDeMontagem);
  else gravar(montada);
}

/**
 * O custo de uma chamada de mídia cobrada por token, pela MESMA régua do seam
 * (`run-model-call.ts`): a tabela estática do motor primeiro; quando ela não conhece
 * o modelo (provedor personalizado, modelo de catálogo), o preço do catálogo da
 * instalação. Síncrono quando a tabela resolve — o INSERT sai na hora, como antes
 * —, e uma promessa só no caso do catálogo. `custoDoModeloForaDoMotor` nunca
 * rejeita: banco fora do ar vira custo nulo com aviso.
 *
 * O degrau do Haiku 5.5 entra pela porta única (`centsComDegrau`, #5239), aplicado
 * ao número que a decisão escolheu: a mídia precifica UMA requisição, então o
 * `inputTokens` dela é o que a régua lê — venha o preço da tabela do motor ou do
 * catálogo da instalação, como na rota legada (`lib/ai/cost.ts`). Sem isto, a
 * visão e a transcrição pelo modelo da conversa gravavam o preço de tabela e
 * ficavam até 5× abaixo da fatura acima de 100 mil tokens de entrada.
 */
function custoComCatalogo(
  model: string,
  provider: string,
  uso: TokenUsage,
  linhaCom: (cost_cents: number | null) => ChamadaDeMidia,
): ChamadaDeMidia | Promise<ChamadaDeMidia> {
  const daTabelaDoMotor = costCents(model, uso);
  // A MESMA função que o seam usa (#4697): a ordem e a marca do custo saem de
  // `custo-da-chamada.ts`, não de uma segunda cópia aqui.
  const decidir = (doCatalogoDaInstalacao?: number | null) =>
    decidirCustoDaChamada({
      provider,
      // Mesmo corte de DADO do seam: modelo tarifado com `usage` zerado daria
      // `0` ("de graça") — vira nulo com motivo `sem_uso`.
      temUso: haUsoMedido(uso),
      informadoPeloProvedor: undefined,
      daTabelaDoMotor,
      doCatalogoDaInstalacao,
    });
  // O degrau é da CHAMADA, não da tabela: aplicado depois da decisão, cobre a
  // tabela do motor e o catálogo da instalação com a mesma regra (#5239).
  const linhaDe = (doCatalogoDaInstalacao?: number | null) =>
    linhaCom(centsComDegrau(decidir(doCatalogoDaInstalacao).costCents, model, uso.inputTokens));
  if (daTabelaDoMotor !== null) return linhaDe();
  return custoDoModeloForaDoMotor(derivePool(), { model, provider, usage: uso, log: logger }).then(linhaDe);
}

/**
 * "Custo nulo por tarifa desconhecida" DITO, uma vez por (provedor, modelo) —
 * a metade explícita do contrato da #4697, a mesma que
 * `custoDoModeloForaDoMotor` já aplica ao modelo cobrado por token. Sem este
 * aviso, uma transcrição cobrada por duração e sem tarifa na tabela gravava
 * `cost_cents` nulo em silêncio: indistinguível de "grátis" para quem lê o log.
 *
 * `Set` de módulo, como `avisados` do catálogo: a nota de voz é o caminho mais
 * quente do worker e um aviso por áudio inundaria o log sem dizer nada novo.
 */
const tarifasDeAudioAvisadas = new Set<string>();
function avisarTarifaDeAudioDesconhecida(provider: string, model: string): void {
  const chave = `${provider}|${model}`;
  if (tarifasDeAudioAvisadas.has(chave)) return;
  tarifasDeAudioAvisadas.add(chave);
  logger.warn("[media-derive] transcrição cobrada por duração sem tarifa conhecida — a linha grava custo nulo", {
    provider,
    model,
  });
}

/**
 * Embrulha o provedor que de fato chama o serviço pago. As recusas (sem chave,
 * destino não aceito, teto de gasto) ficam FORA deste embrulho, então não
 * gravam linha de custo.
 *
 * Dois tipos de cobrança passam aqui. O modelo de conversa (degrau 4) é LLM
 * cobrado por token e devolve o uso (`transcribeMedindo`): a linha leva tokens
 * e o custo pela régua do seam — a tabela de preços e, quando ela não conhece o
 * modelo, o catálogo da instalação —, nulo só quando nenhum dos dois o conhece.
 * O serviço `/v1/audio/transcriptions` (degraus 1 a 3) usa o custo informado
 * pela API: o `usage.cost` em USD da OpenRouter, ou a duração que a OpenAI
 * cobra (`usage.seconds` do `whisper-1`) vezes o preço por minuto. Sem esse
 * dado, fica null; não se estima preço por tokens nem se inventa zero.
 */
function comCustoRegistrado(
  servico: TranscriptionProvider,
  ctx: {
    admin: ReturnType<typeof createAdminClient>;
    orgId: string;
    provider: string;
    model: string;
    origem: OrigemDaTranscricao;
  },
): TranscriptionProvider {
  return {
    transcribe: async (audio, mime) => {
      const inicio = Date.now();
      let texto: string;
      let uso: TokenUsage | null = null;
      let custoInformado: number | null | undefined;
      try {
        if (servico.transcribeMedindo) {
          ({ texto, uso, custoCents: custoInformado } = await servico.transcribeMedindo(audio, mime));
        } else {
          texto = await servico.transcribe(audio, mime);
        }
      } catch (err) {
        // Limite recusado antes do fetch não é chamada paga nem falha da API.
        if (err instanceof TranscriptionTooLargeError) throw err;
        registrarChamadaDeMidia(ctx.admin, ctx.orgId, () =>
          linhaDeFalha(err, {
            purpose: PONTO_TRANSCRICAO_DE_AUDIO,
            provider: ctx.provider,
            model: ctx.model,
            inicio,
            origem: ctx.origem,
          }),
        );
        throw err;
      }
      registrarChamadaDeMidia(ctx.admin, ctx.orgId, () => {
        const latency_ms = Date.now() - inicio;
        const linhaCom = (cost_cents: number | null): ChamadaDeMidia => ({
          purpose: PONTO_TRANSCRICAO_DE_AUDIO,
          provider: ctx.provider,
          model: ctx.model,
          origem_da_escolha: ctx.origem,
          input_tokens: uso?.inputTokens ?? 0,
          output_tokens: uso?.outputTokens ?? 0,
          cache_read_tokens: uso?.cacheReadTokens ?? 0,
          cache_write_tokens: uso?.cacheWriteTokens ?? 0,
          cost_cents,
          latency_ms,
        });
        // Custo informado pelo serviço (USD da OpenRouter, duração cobrada pela
        // OpenAI) vence; o modelo de conversa (degrau 4) vai pela régua do seam.
        if (custoInformado !== undefined) return linhaCom(custoInformado);
        if (uso) return custoComCatalogo(ctx.model, ctx.provider, uso, linhaCom);
        // Sem uso e sem tarifa informada, o custo é DESCONHECIDO — nulo, nunca
        // zero (0 diria "grátis" ao painel e ao teto). A #4697 pede que o nulo
        // não seja CALADO: o motivo sai uma vez por (provedor, modelo), como o
        // aviso de sem-preço do catálogo. A decisão é a da MESMA regra do seam.
        avisarTarifaDeAudioDesconhecida(ctx.provider, ctx.model);
        return linhaCom(
          decidirCustoDaChamada({
            provider: ctx.provider,
            // Aqui o uso EXISTE (a duração gravada é a medida do áudio); o que
            // falta é a TARIFA. Marcar `sem_uso` mentiria sobre o motivo.
            temUso: true,
            informadoPeloProvedor: undefined,
            daTabelaDoMotor: null,
          }).costCents,
        );
      });
      return texto;
    },
  };
}

// Mora em lib/messaging/media/derivable.ts (sem import nenhum) porque o balão
// da inbox também precisa dele para não exibir o aviso como transcrição.
export { MARCADOR_NAO_LIDA };

/**
 * Abre UM aviso na Central por organização enquanto o problema durar.
 *
 * Um aviso por mensagem inundaria a Central numa operação com volume — e
 * Central inundada é Central que ninguém abre, que é como o alerta morre. A
 * condição de não-duplicar é a mesma que `budget_exceeded` já usa: enquanto
 * houver item aberto do mesmo kind, recusas novas não criam outro.
 *
 * Fire-and-forget: falhar ao avisar não pode derrubar a derivação da mídia.
 */
/**
 * O título e o corpo do aviso `midia_nao_lida`. Primeiro o que houve e o que
 * fazer, em português; a frase crua do provedor, quando existe, no fim e
 * rotulada (`DETALHE_TECNICO`) — mesma regra do aviso de evento morto.
 */
/**
 * Uma frase do aviso que leva valor de runtime (nome de modelo, de provedor):
 * a CHAVE vai ao dicionário com `{marcadores}` e os valores entram depois da
 * tradução. Valor `{ traduzivel }` é frase fixa do produto e também é traduzido.
 */
export interface FraseDoAviso {
  chave: string;
  valores: Readonly<Record<string, string | number | { traduzivel: string }>>;
}

/** A frase no idioma da organização. `pt-BR` devolve o texto de antes, byte a byte. */
function fraseNoIdioma(frase: string | FraseDoAviso, idioma: Idioma): string {
  if (typeof frase === "string") return traduzir(frase, idioma);
  const valores: Record<string, string | number> = {};
  for (const [nome, valor] of Object.entries(frase.valores)) {
    valores[nome] = typeof valor === "object" ? traduzir(valor.traduzivel, idioma) : valor;
  }
  return preencher(traduzir(frase.chave, idioma), valores);
}

/** O título por tipo de mídia: uma frase inteira por tipo, para cada idioma poder concordar. */
const TITULO_DA_MIDIA_NAO_LIDA: Record<string, string> = {
  imagem: "O agente não conseguiu ler imagem que o cliente enviou",
  "áudio": "O agente não conseguiu ler áudio que o cliente enviou",
  documento: "O agente não conseguiu ler documento que o cliente enviou",
  "vídeo": "O agente não conseguiu ler vídeo que o cliente enviou",
  "mídia": "O agente não conseguiu ler mídia que o cliente enviou",
};

export function textoDoAvisoDeMidiaNaoLida(
  aviso: {
    tipo: string;
    motivo: string | FraseDoAviso;
    consequencia: string;
    detalheTecnico?: string;
    /** Quando a saída não é modelo nem chave (ex.: o teto de gasto), o padrão mandaria o operador ao lugar errado. */
    paraResolver?: string;
  },
  /**
   * A Central mostra o texto como foi gravado (nunca passa por `t()`), então o
   * aviso nasce no idioma da organização. O detalhe técnico é a frase crua do
   * provedor e segue como veio.
   */
  idioma: Idioma = IDIOMA_PADRAO,
): { title: string; body: string } {
  const titulo = Object.hasOwn(TITULO_DA_MIDIA_NAO_LIDA, aviso.tipo)
    ? traduzir(TITULO_DA_MIDIA_NAO_LIDA[aviso.tipo]!, idioma)
    : preencher(traduzir("O agente não conseguiu ler {tipo} que o cliente enviou", idioma), { tipo: aviso.tipo });
  const paraResolver =
    aviso.paraResolver === undefined
      ? traduzir(
          "Para resolver, ajuste o modelo desse ponto em Agente de IA → Provedores, ou cadastre a chave necessária em Credenciais.",
          idioma,
        )
      : traduzir(aviso.paraResolver, idioma);
  return {
    title: titulo,
    body:
      preencher(traduzir("Motivo: {motivo}.", idioma), { motivo: fraseNoIdioma(aviso.motivo, idioma) }) +
      ` ${traduzir(aviso.consequencia, idioma)} ` +
      paraResolver +
      (aviso.detalheTecnico ? ` ${traduzir(DETALHE_TECNICO, idioma)} ${aviso.detalheTecnico}` : ""),
  };
}

async function avisarMidiaNaoLida(
  organizationId: string,
  tipo: string,
  motivo: string | FraseDoAviso,
  /**
   * O que aconteceu com o atendimento. O padrão vale para as recusas, que
   * entregam o marcador ao agente; a falha permanente não entrega nada.
   */
  consequencia = "Enquanto isso, o agente responde avisando que não conseguiu abrir o arquivo.",
  /** A frase crua do provedor ou do armazenamento, quando houver — vai no fim, rotulada. */
  detalheTecnico?: string,
  paraResolver?: string,
): Promise<void> {
  try {
    const admin = createAdminClient();
    const { data: jaAberto } = await admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("kind", "midia_nao_lida")
      .eq("status", "open")
      .limit(1)
      .maybeSingle();
    if (jaAberto) return;

    // Nunca lança: sem o idioma, o aviso sai em português, como antes.
    const idioma = await idiomaDoAviso(admin, organizationId);

    // `warn`, não `warning`: o CHECK de `agent_inbox_items.severity` aceita
    // info|warn|critical. Com o valor errado o INSERT era recusado com 23514 —
    // e o aviso NUNCA abria. A Central ficava vazia exatamente no caso que esta
    // função existe para tornar visível.
    const { error } = await admin.from("agent_inbox_items").insert({
      organization_id: organizationId,
      kind: "midia_nao_lida",
      severity: "warn",
      ...textoDoAvisoDeMidiaNaoLida({ tipo, motivo, consequencia, detalheTecnico, paraResolver }, idioma),
    });
    // E o retorno é CONFERIDO. O supabase-js devolve `{ error }` em vez de
    // lançar, então o `catch` abaixo era inalcançável para erro de banco: a
    // recusa era engolida, o worker devolvia "ok" e nada era logado. Um aviso
    // que falha em silêncio é pior que aviso nenhum — ele faz o próximo
    // diagnóstico começar da premissa errada.
    //
    // `23505` é a EXCEÇÃO, e não é recusa: é o índice único parcial da 0527
    // fazendo o trabalho dele. O `select` acima é uma pergunta sem trava, então
    // dois workers derivando mídia no mesmo instante podem os dois ler "não
    // existe"; quem chega segundo ao índice perde a corrida, e isso quer dizer
    // exatamente o que o aviso quer — já existe um aberto. Logar isso como aviso
    // de banco seria alarme falso em cima de um alarme correto.
    if (error && error.code !== "23505") {
      logger.warn("[media-derive] o banco recusou o aviso de mídia não lida", {
        organization_id: organizationId,
        error: error.message,
      });
    }
  } catch (err) {
    logger.warn("[media-derive] não consegui abrir o aviso de mídia não lida", {
      organization_id: organizationId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
