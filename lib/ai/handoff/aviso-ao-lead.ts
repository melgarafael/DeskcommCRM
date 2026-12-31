import type { ServiceBoundary } from "@/lib/atendimento/fronteira";
/**
 * O ENVIO do aviso de escalação — lado do CRM (`supabase-js`).
 *
 * ## Por que existe um segundo emissor
 *
 * O repo tem DOIS motores de passagem para humano, e eles não se falam:
 *
 *   - `performHumanHandoff` (`lib/agent-engine/agent/human-handoff.ts`) roda no
 *     motor de conversa, sobre `pg.Pool`, dentro de um turno com job e canal;
 *   - `triggerHandoff` (`./orchestrator.ts`) roda no mundo do CRM, sobre
 *     `supabase-js`, disparado por evento (sentimento) ou por tool MCP — sem
 *     job, sem `pg.Pool`, às vezes dentro de uma requisição Next.
 *
 * Consertar só o primeiro conserta metade do defeito. A conversa `b934ba2d`
 * medida em produção em 2026-08-26 — a que ficou muda depois que a IA PERGUNTOU
 * o e-mail do cliente — foi silenciada por ESTE lado, com
 * `last_handoff_reason='low_sentiment'`.
 *
 * ## Por que o texto é o mesmo e o encanamento não
 *
 * O texto é `lib/escalacao/aviso-ao-lead.ts`, compartilhado — duas redações
 * envelheceriam separadas. O encanamento não pode ser: `runBeforeSend` exige
 * `pg.Pool` e um `job_id` para o ledger, e aqui não há nem um nem outro. Abrir
 * um pool dentro de uma rota Next para mandar uma frase seria pagar caro por
 * simetria de fachada.
 *
 * O que se perde sem a cadeia, dito com todas as letras: janela/throttle
 * anti-ban, spinning, disclosure e o gate de LGPD. O que NÃO se perde é o que
 * mais importa aqui — `sendMessageHandler` recusa contato `is_blocked` com 403
 * (`app/api/v1/messages/_handler.ts`), que é a trava irrevogável (regra dura
 * nº 2). E o aviso do lado do motor, esse sim, passa pela cadeia inteira.
 *
 * ## As quatro guardas, e a ordem delas
 *
 * 1. a IA precisa ter FALADO nesta conversa;
 * 2. um aviso por conversa a cada 24 h;
 * 3. o CLIENTE precisa estar esperando resposta (#4797 — a frase responde a
 *    uma mensagem dele, não a um relógio). E "esperando" é o Step 0 nas palavras
 *    dele: a pessoa falou e NINGUÉM respondeu — a fala do automático que está
 *    saindo não vale como resposta (#4804, o caso `b934ba2d`);
 * 4. fora de turno, a HORA é a da organização (#4797 — 22h soa como robô).
 *
 * As duas primeiras são de 2026-09-27; as duas últimas vêm do incidente de
 * 16/11, em que um aviso saiu três dias depois da última entrada, às 22h, com
 * nenhuma mensagem nova do cliente. O porquê de cada uma está no ponto onde
 * ela mora.
 *
 * ## Ordem
 *
 * Chamado ANTES do UPDATE que silencia. Do lado do motor a ordem é obrigatória
 * (o `force_human` que ele grava arma o `stopGate` e mata o envio seguinte);
 * deste lado ela é apenas honesta — `triggerHandoff` não grava `force_human`, e
 * o silêncio que ele grava não é lido pelo caminho de envio. Mantê-la igual nos
 * dois evita que alguém "otimize" um deles sem perceber que no outro isso apaga
 * a mensagem.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import {
  motivoDoAviso,
  textoDoAviso,
  type MotivoDoAviso as MotivoDaFrase,
} from "@/lib/escalacao/aviso-ao-lead";
import { comecaComPalavraDeSaida } from "@/lib/opt-out/deteccao";
import { lerFraseDoAvisoConfigurada } from "@/lib/escalacao/frase-do-aviso-configurada";
import { carregarRosterDeAtendimento, podeAssumirAgora } from "@/lib/escalacao/atendentes";
// Dois `MotivoDoAviso` no repositório: o de `escalacao/aviso-ao-lead` diz QUE
// FRASE o cliente lê; este diz POR QUE ele não leu nada. O apelido impede a
// confusão numa leitura rápida.
import type {
  DesfechoDoAvisoAoCliente,
  MotivoDoAviso as MotivoDoAvisoDaPassagem,
  OrigemDaPassagem,
} from "@/lib/escalacao/passagem";
import type { QuemPodeAssumir } from "@/lib/escalacao/disponibilidade";
import {
  resolverAgenteDaConversa,
  type CandidatoDeAgente,
} from "@/lib/ai/agents/agente-da-conversa";
import { logger } from "@/lib/logger";
import { adiarAteAJanelaAbrir } from "@/lib/automation/janela-do-canal";
import { mensagemIncerta } from "@/lib/channels/falha-de-envio";
import { windowRemainingMs } from "@/lib/agent-engine/guardrails/messaging-window";

/** Ator do envio — é o automático falando, não uma pessoa. */
const ATOR_DO_AVISO = "handoff-orchestrator";

/** Um aviso por conversa dentro desta janela (ver as guardas em `avisarLeadDoCrm`). */
const JANELA_DO_AVISO_MS = 24 * 60 * 60 * 1000;

export interface AvisoDoCrmInput {
  serviceBoundary?: ServiceBoundary;
  organizationId: string;
  conversationId: string;
  /** `contacts.id` — semente da variante do texto (nada dele aparece na frase). */
  contactId: string;
  /** `conversations.last_handoff_reason` que está sendo gravado agora. */
  reason: string;
  /**
   * Por onde a passagem entrou. Só `mcp_externo` muda algo aqui: ver a exceção
   * da guarda 1 em `avisarLeadDoCrm`.
   */
  origem?: OrigemDaPassagem;
}

/** Status de `messages` que significam "chegou ao cliente". */
const STATUS_ENTREGUE = new Set(["sent", "delivered", "read"]);

/**
 * O desfecho do aviso. É o MESMO tipo do outro emissor, por definição — ver
 * `DesfechoDoAvisoAoCliente`: enquanto eram dois, este lado tinha um
 * `{ avisado: boolean }` solto, e foi por essa folga que "avisado: true" passou
 * sem ninguém olhar o status da mensagem.
 */
export type DesfechoDoAvisoDoCrm = DesfechoDoAvisoAoCliente;

/**
 * `messages.error_code` → o motivo fechado. Parcial de propósito: código que não
 * está aqui vira "não avisado, motivo desconhecido", que é a verdade disponível.
 */
const CODIGO_DO_ERRO: Readonly<Record<string, MotivoDoAvisoDaPassagem>> = {
  pre_go_live: "pre_go_live",
  pre_go_live_indisponivel: "pre_go_live",
  channel_archived: "canal_arquivado",
  missing_phone_number: "sem_telefone",
};

/**
 * Avisa o lead. NUNCA lança: o orquestrador inteiro é fire-and-forget por
 * contrato ("nunca propaga exceção pro caller"), e um erro aqui não pode impedir
 * a passagem que ele antecede.
 *
 * ⚠️ **O QUE MUDOU, e por que era grave.** Esta função devolvia `avisado: true`
 * sempre que `sendMessageHandler` não LANÇAVA — e ele quase nunca lança: canal
 * em modo de teste, canal arquivado, contato sem telefone e recusa do transporte
 * viram `status='failed'` DENTRO da linha da mensagem, com `error_code`, e a
 * chamada volta normal. O resultado é que a Central afirmava "O cliente JÁ FOI
 * avisado" para uma pessoa que não recebeu nada, e o atendente abria a conversa
 * respondendo a alguém que não sabia que ele vinha. Agora o desfecho é lido do
 * `status` da mensagem devolvida, que é o único lugar onde ele existe.
 */
export async function avisarLeadDoCrm(
  admin: SupabaseClient,
  input: AvisoDoCrmInput,
): Promise<DesfechoDoAvisoDoCrm> {
  try {
    // ═══ DUAS GUARDAS ANTES DE QUALQUER TEXTO ═══
    //
    // 1. A IA precisa ter FALADO nesta conversa. O aviso existe para o cliente
    //    não ficar falando com o vazio quando a IA se retira — mas numa
    //    instalação sem agente publicado (ou numa conversa que sempre foi
    //    humana), não há retirada a anunciar. Medido numa instalação real: o
    //    worker de sentimento roda para TODA mensagem, com ou sem agente,
    //    disparou `low_sentiment` numa organização sem agente ativo, e dois
    //    clientes receberam "Já acionei o time" sem nunca terem falado com IA.
    //    O próprio aviso NÃO conta como fala (`aviso_de_escalacao`): sem essa
    //    distinção, o primeiro aviso indevido legitimaria o segundo.
    //
    // 2. UM aviso por conversa por janela de 24 h, contado no BANCO. No mesmo
    //    incidente um cliente recebeu o aviso QUATRO vezes em cinco minutos: o
    //    envio travou (canal fora do ar), o disparo foi refeito, e cada nova
    //    tentativa virou mensagem nova — o `requestId` não segura, porque cada
    //    disparo é uma chamada nova. A janela deixa passar o retrigger honesto
    //    (uma passagem nova amanhã avisa) e mata a repetição.
    //
    // As guardas moram deste lado (o CRM) porque é o único alcançável sem um
    // turno de agente: o aviso do motor só roda de dentro de um turno ativo, em
    // que a IA já falou por construção.
    //
    // Leitura que falha não avisa (fail-closed, como o gate de elegibilidade do
    // orquestrador): mandar a frase para quem nunca falou com IA é o defeito que
    // estas guardas existem para impedir.
    //
    // EXCEÇÃO da guarda 1 — `origem: "mcp_externo"`. Um agente externo
    // conectado por MCP com chave emitida pela tela (sem o escopo
    // `actor:ai_agent`, decisão de 19/09) tem as falas gravadas como
    // `sent_via='system'` (`origemDaMensagem` em `_handler.ts`), então a guarda
    // não as enxerga. Mas foi ele quem declarou a passagem — houve atendimento
    // automático — e o contrato de `crm_request_human_handoff` manda o agente
    // NÃO avisar, porque o aviso é deste lado. Sem a exceção, o cliente ficaria
    // sem aviso nenhum.
    const { data: falas, error: erroDasFalas } = await admin
      .from("messages")
      .select("metadata, created_at, status, error_code")
      .eq("organization_id", input.organizationId)
      .eq("conversation_id", input.conversationId)
      .eq("direction", "outbound")
      .eq("sent_via", "ai")
      .order("created_at", { ascending: false })
      .limit(20);
    if (erroDasFalas) {
      logger.warn("[handoff-orchestrator] falas da IA não lidas — aviso não enviado", {
        conversation_id: input.conversationId,
        error: erroDasFalas.message.slice(0, 200),
      });
      return { avisado: false, porque: "falas_da_ia_nao_lidas" };
    }
    const linhas = (falas ?? []) as {
      metadata: Record<string, unknown> | null;
      created_at: string;
      status: string | null;
      error_code?: string | null;
    }[];
    const iaJaFalou = linhas.some((m) => m.metadata?.aviso_de_escalacao !== true);
    if (!iaJaFalou && input.origem !== "mcp_externo") {
      return { avisado: false, porque: "ia_nunca_falou_nesta_conversa" };
    }
    // Aviso `failed` não conta: ele nunca chegou (a linha nasce com o metadata
    // ANTES do envio e vira `failed` em pre_go_live, canal arquivado, sem
    // telefone ou recusa do transporte). Contá-lo seguraria por 24 h o aviso que
    // o cliente ainda não recebeu. `queued`/`sending` contam: o
    // `session-reconciler` reenvia o que está preso, e era isso que repetia.
    const corte = Date.now() - JANELA_DO_AVISO_MS;
    const avisosRecentes = linhas.filter(
      (m) =>
        m.metadata?.aviso_de_escalacao === true &&
        // `failed` sem confirmação PODE ter chegado: conta, para não repetir.
        (m.status !== "failed" || mensagemIncerta(m)) &&
        new Date(m.created_at).getTime() > corte,
    );
    // O desfecho de quem é barrado diz a verdade sobre o aviso que JÁ existe —
    // senão a Central escreve "o cliente NÃO foi avisado (motivo desconhecido)"
    // para quem foi avisado há minutos.
    if (avisosRecentes.some((m) => STATUS_ENTREGUE.has(m.status ?? ""))) return { avisado: true };
    if (avisosRecentes.length > 0) {
      return {
        avisado: false,
        porque: "aviso_ja_enviado_na_janela",
        motivoCodigo: "na_fila_canal_fora",
      };
    }

    // ═══ GUARDA 3 — O AVISO RESPONDE A UMA MENSAGEM DO CLIENTE ═══
    //
    // A frase existe para o cliente que FALOU e ficou sem resposta não achar que
    // está falando com o vazio. Se ninguém falou — ou se a última fala dele já
    // foi respondida —, não há a quem responder: o aviso chega do nada, e "deixei
    // com uma pessoa da equipe" três dias depois, às 22h, lê-se como robô perdido.
    //
    // Medido em produção (#4797, conversa de canal de mensageria): última mensagem do
    // cliente em 13/11 15:23, resposta do agente em 15:24, mensagem MANUAL do
    // atendente em 14/11 16:42 — e em 16/11 22:19 saiu "Deixei isso com uma pessoa
    // da equipe, que continua daqui. Agora não tem ninguém livre…" com
    // `sent_via: ai`, `ai_actor_id: handoff-orchestrator`, `aviso_de_escalacao:
    // true`. As guardas 1 e 2 não tinham o que dizer sobre isso: a IA JÁ tinha
    // falado (13/11), e a passagem anterior tinha mais de 24 h. A pergunta "alguém
    // está esperando resposta?" não era feita por ninguém.
    //
    // E DO OUTRO LADO, o incidente `b934ba2d` (26/08, o que criou o Step 0 em
    // `./orchestrator.ts`): o agente PERGUNTOU o e-mail do cliente, o envio dele
    // moveu `last_outbound_at`, o worker de sentimento disparou a passagem — e a
    // pergunta "a última entrada é mais nova que a última saída?", feita contra as
    // duas colunas da conversa, respondeu "não" porque a saída mais nova era a
    // PRÓPRIA pergunta da IA. O aviso não saiu, a conversa foi silenciada
    // (`bot_silenced_until = 'infinity'`) e o cliente respondeu o e-mail para o
    // vazio.
    //
    // ⚠️ A régua, então, é a do Step 0 nas palavras dele: "a pessoa falou e
    // NINGUÉM respondeu". Quem responde é GENTE — `last_outbound_at` é o máximo
    // por direção e mistura a fala de um atendente com a do automático que está
    // justamente SAINDO de campo, e é essa mistura que zerava a espera. O que
    // fecha a espera é a última saída de uma PESSOA (`sent_via` em `user`, `crm`
    // ou `external_device` — o vocabulário de "fala humana" do resto do produto,
    // ver `fn_mensagem_do_vendedor_e_atividade` no baseline) ou o aviso de
    // passagem JÁ ENTREGUE, que é a despedida do automático dita ao cliente.
    // O envio do agente não conta como resposta: ele não é alguém que vai
    // continuar a conversa.
    //
    // Fica deste lado (CRM) porque é aqui que o envio acontece sem turno: o
    // emissor do motor só roda de dentro de um turno, e turno, por construção,
    // nasce de uma entrada do cliente.
    //
    // SEM ISENÇÃO DE ORIGEM — nem `mcp_externo`, nem `caso_escalado`. A exceção
    // que o `mcp_externo` tinha (as falas do agente externo são `sent_via='system'`
    // e a conversa podia "parecer respondida") existia porque a régua antiga não
    // sabia distinguir automação de gente; com a régua do Step 0 ela desaparece,
    // e o que sobra é o que o mantenedor cobrou no #4804: a conversa parada e já
    // respondida por uma pessoa não avisa venha de onde vier, e a passagem logo
    // depois da fala do automático avisa venha de onde vier. Quem decide a hora
    // (guarda 4) continua sendo só quem está fora de turno.
    const decididaPorPessoa = input.origem === "caso_escalado";
    const foraDeTurno = input.origem === "mcp_externo" || decididaPorPessoa;
    // O aviso de passagem já ENTREGUE fecha a espera: ele é a despedida do
    // automático, e o cliente já a leu — repetir 24 h depois, sem mensagem nova,
    // é a repetição que a guarda 2 existe para segurar. `failed` não conta (a
    // linha nasce com o metadata antes do envio e o cliente nunca a viu).
    const ultimoAvisoEntregue =
      linhas.find((m) => m.metadata?.aviso_de_escalacao === true && STATUS_ENTREGUE.has(m.status ?? ""))
        ?.created_at ?? null;
    // UMA leitura serve às duas guardas: a conversa sabe qual é a última entrada do
    // cliente e por qual canal ela sai. `lerConversa` devolve três estados porque
    // "indeterminado" não pode virar nem "esperando" nem "sem espera".
    const conversa = await lerConversa(admin, input);
    // Leitura que falha não avisa (fail-closed, como as guardas acima e como o
    // gate de elegibilidade): mandar a frase sem saber se alguém espera é
    // exatamente o defeito que esta guarda existe para impedir.
    if (conversa.tipo === "indeterminado") {
      return { avisado: false, porque: "espera_do_cliente_nao_lida" };
    }
    if (!esperandoResposta(conversa.entrada, [conversa.respostaHumana, ultimoAvisoEntregue])) {
      return { avisado: false, porque: "sem_mensagem_nova_do_cliente" };
    }

    // ═══ GUARDA 3 (24 H) — O AVISO TEM PRAZO ═══
    //
    // A pergunta do Step 0 acima ("a pessoa falou e ninguém respondeu") deixa
    // passar um caso que o mantenedor fechou no #5793: só a automação respondeu,
    // o cliente está calado há dias, e uma passagem disparada por MCP externo,
    // automação por relógio ou execução retomada manda o aviso "deixei isso com
    // uma pessoa" do nada. No WhatsApp oficial o corte já existia como falha de
    // envio (`janela_fechada`, lida como `ApiError`); no QR, no Telegram e no
    // webchat não havia corte nenhum.
    //
    // A régua nova é a MESMA da janela de atendimento (`messaging-window.ts`),
    // não um segundo número: a última mensagem do cliente tem de ser mais nova
    // que `agora - WINDOW_MS` — ou, na leitura que não trata sinal, sobra janela
    // (`windowRemainingMs > 0`). Em 24 h exatas ela já fechou.
    //
    // Isto NÃO bloqueia a passagem: só o aviso. O orquestrador trata `avisado:
    // false` como desfecho e segue silenciando a IA, abrindo o caso na Central e
    // registrando a linha da passagem.
    if (conversa.entrada === null) {
      // Inalcançável depois de `esperandoResposta`, mas o compilador não sabe:
      // a resposta honesta continua sendo "sem mensagem nova", não o corte.
      return { avisado: false, porque: "sem_mensagem_nova_do_cliente" };
    }
    if (!dentroDaJanelaDeAviso(conversa.entrada, new Date())) {
      return { avisado: false, porque: "cliente_sem_mensagem_recente" };
    }

    // ═══ GUARDA 4 — FORA DE TURNO, A HORA É A DA ORGANIZAÇÃO ═══
    //
    // O caminho do MOTOR já passa por `runBeforeSend`, que aplica a janela do
    // canal; este lado não passa (ver o cabeçalho: aqui não há `pg.Pool` nem
    // `job_id`). Era essa a segunda metade do defeito #4797: a frase saiu às 22h
    // porque nada, neste caminho, perguntava que horas são para quem vai receber.
    //
    // A janela é a MESMA que a automação e o follow-up já respeitam
    // (`channel_knobs`, no fuso da ORGANIZAÇÃO — ver `lib/automation/janela-do-canal.ts`),
    // não uma segunda régua. Sem linha em `channel_knobs`, valem os padrões do
    // pacing, que já seguram a madrugada.
    //
    // Só para quem está fora de turno: um cliente que acabou de escrever e não foi
    // respondido recebe o aviso a qualquer hora — deixá-lo no escuro até as 8h
    // seria trocar um incômodo por um abandono.
    if (foraDeTurno && conversa.tipo === "ok" && conversa.canal !== null) {
      const proxima = await adiarAteAJanelaAbrir(
        admin,
        input.organizationId,
        conversa.canal,
        new Date(),
      );
      if (proxima !== null) {
        logger.info("[handoff-orchestrator] aviso fora da janela de envio — não enviado", {
          conversation_id: input.conversationId,
          proxima_abertura: proxima,
        });
        return {
          avisado: false,
          porque: "fora_da_janela_de_envio",
          motivoCodigo: "fora_da_janela",
        };
      }
    }

    // O aviso sai no idioma da ORGANIZAÇÃO (ver `textoDoAviso`). A leitura que
    // falha não pode derrubar o aviso: sem idioma, sai em português, como antes.
    let idioma: string | null = null;
    try {
      const { data: org } = await admin
        .from("organizations")
        .select("locale")
        .eq("id", input.organizationId)
        .maybeSingle();
      idioma = (org as { locale?: string | null } | null)?.locale ?? null;
    } catch {
      idioma = null;
    }
    const body = textoDoAviso(
      await motivoDaFrase(admin, input),
      await quemPodeAssumir(admin, input.organizationId),
      input.contactId,
      idioma,
      // #3725 — a frase do tenant, quando ele escreveu uma. Lida aqui porque
      // este emissor não tem turno: a conversa diz qual agente está ativo, e o
      // agente diz a frase. Falha de leitura ⇒ `null` ⇒ o padrão do produto;
      // um aviso de passagem nunca deixa de sair por causa de uma preferência.
      await fraseDoAgente(admin, input),
    );
    const mensagem = await sendMessageHandler(
      admin,
      {
        organization_id: input.organizationId,
        serviceBoundary: input.serviceBoundary,
        actor: { type: "ai_agent", id: ATOR_DO_AVISO, role: "manager" },
        requestId: `handoff-aviso-${input.conversationId}`,
      },
      {
        conversation_id: input.conversationId,
        type: "text",
        body,
        // A linha se DECLARA. Sem isto, no banco e na tela, este aviso é
        // indistinguível de uma fala do agente — e ele não é: é texto de
        // sistema, escrito em código, que sai no instante em que a IA se
        // retira. Quem audita a conversa depois precisa saber a diferença, e
        // quem escreve teste sobre este caminho também.
        metadata: { aviso_de_escalacao: true, handoff_reason: input.reason },
      },
    );
    if (mensagem.status === "sent") return { avisado: true };
    if (mensagem.status === "queued") {
      // `queued` é canal fora do ar OU instalação sem transporte configurado —
      // nos dois casos o cliente não recebeu nada e pode nunca receber. Chamar
      // isso de "avisado" é a promessa que quebrava a primeira frase de quem
      // assume a conversa.
      return {
        avisado: false,
        porque: "na_fila_canal_fora",
        motivoCodigo: "na_fila_canal_fora",
      };
    }
    const codigo = CODIGO_DO_ERRO[mensagem.error_code ?? ""] ?? "falhou_no_envio";
    return { avisado: false, porque: mensagem.error_code ?? "falhou_no_envio", motivoCodigo: codigo };
  } catch (err) {
    // PII fora do log: só o motivo da falha.
    const porque = err instanceof Error ? err.name : "erro_desconhecido";
    logger.warn("[handoff-orchestrator] aviso ao lead não saiu", {
      conversation_id: input.conversationId,
      error: err instanceof Error ? err.message.slice(0, 200) : String(err),
    });
    return { avisado: false, porque };
  }
}


/**
 * A frase própria do tenant (#3725 e #5560): QUAL agente atende esta conversa.
 *
 * ## Dois caminhos, e o porquê
 *
 * - `low_sentiment` vindo do worker de clima é o caminho do #5560: a conversa
 *   pode não ter `active_ai_agent_id` (o campo só existe quando o router já
 *   grudou o agente), e o worker resolve o agente por
 *   `resolverAgenteDaConversa()`. Ler só a coluna fazia o aviso cair na frase
 *   padrão mesmo com a «Frase do aviso de passagem» configurada. Aqui a MESMA
 *   régua do worker decide — stickiness, versão publicada no número, agente
 *   único — e a frase vem desse agente.
 * - Todo o resto (`requested_human`, `mcp_externo`, …) continua lendo
 *   `active_ai_agent_id` direto: um agente externo pode nunca ter sido atendido
 *   pelo agente local, e herdar a frase dele trocaria um defeito por outro.
 *   Também é a compatibilidade de quem já tinha o campo preenchido.
 *
 * ## Direção de falha
 *
 * Qualquer erro, linha ausente, agente sem frase ou ambiguidade devolve `null`,
 * e `textoDoAviso` sai com o padrão do produto. Cada consulta de lista confere
 * `error` de propósito: `(data ?? [])` transformaria uma leitura quebrada em
 * "não há versão/agente" e, com um agente único, mandaria a frase dele.
 */
async function fraseDoAgente(
  admin: SupabaseClient,
  input: AvisoDoCrmInput,
): Promise<string | null> {
  try {
    if (input.reason === "low_sentiment" && input.origem === "sentimento") {
      return await fraseDoAgenteDaConversa(admin, input);
    }

    const { data: conversa, error: erroDaConversa } = await admin
      .from("conversations")
      .select("active_ai_agent_id")
      .eq("organization_id", input.organizationId)
      .eq("id", input.conversationId)
      .maybeSingle();
    if (erroDaConversa) return null;
    const agentId = (conversa as { active_ai_agent_id?: string | null } | null)?.active_ai_agent_id;
    if (!agentId) return null;
    const { data: agente, error: erroDoAgente } = await admin
      .from("ai_agents")
      .select("config")
      .eq("organization_id", input.organizationId)
      .eq("id", agentId)
      .maybeSingle();
    if (erroDoAgente) return null;
    return lerFraseDoAvisoConfigurada((agente as { config?: unknown } | null)?.config);
  } catch {
    return null;
  }
}

/**
 * Quem atende a conversa, pela régua do worker de clima (#5560).
 *
 * As duas consultas são as de `workers/ai-sentiment-worker.ts` (por volta de
 * 211–233): as versões PUBLICADAS no número da conversa e os candidatos vivos
 * da organização. `null` em `versoesPublicadasNaSessao` significa "não
 * consultei" (conversa sem sessão), diferente de `[]` = "consultei e não há";
 * a régua trata os dois como "sem versão", mas quem depura precisa da diferença.
 */
async function fraseDoAgenteDaConversa(
  admin: SupabaseClient,
  input: AvisoDoCrmInput,
): Promise<string | null> {
  const { data: conversa, error: erroDaConversa } = await admin
    .from("conversations")
    .select("active_ai_agent_id, channel_session_id")
    .eq("organization_id", input.organizationId)
    .eq("id", input.conversationId)
    .maybeSingle();
  // Conversa inexistente não é "sem agente ativo": sem a linha não há como
  // saber quem atende, e a régua do agente único elegeria alguém por acidente.
  if (erroDaConversa || !conversa) return null;

  const fatos = conversa as {
    active_ai_agent_id?: string | null;
    channel_session_id?: string | null;
  };

  let versoesPublicadasNaSessao: string[] | null = null;
  if (fatos.channel_session_id) {
    const { data: versoes, error: erroDasVersoes } = await admin
      .from("ai_agent_versions")
      .select("id")
      .eq("organization_id", input.organizationId)
      .eq("channel_session_id", fatos.channel_session_id)
      .eq("status", "published");
    if (erroDasVersoes) return null;
    versoesPublicadasNaSessao = (versoes ?? []).map((v) => v.id as string);
  }

  const { data: candidatos, error: erroDosCandidatos } = await admin
    .from("ai_agents")
    .select(
      "id, config, kind, channel, is_active, paused_at, published_version_id, archived_at, priority, created_at",
    )
    .eq("organization_id", input.organizationId)
    .is("archived_at", null);
  if (erroDosCandidatos) return null;

  const { agente } = resolverAgenteDaConversa(
    (candidatos ?? []) as Array<CandidatoDeAgente & { config: unknown }>,
    {
      active_ai_agent_id: fatos.active_ai_agent_id ?? null,
      versoesPublicadasNaSessao,
    },
  );
  if (agente === null) return null;
  return lerFraseDoAvisoConfigurada(agente.config);
}

/**
 * Qual frase o cliente lê. Parte do motivo gravado (`last_handoff_reason`) e só
 * o troca num caso: o motivo é o GENÉRICO ("outro" — clima ruim, baixa
 * confiança…) e a última coisa que o cliente escreveu COMEÇA com a palavra de
 * saída ("Parar não é daqui"). Aí a frase é a de suspeita de opt-out — "Entendi.
 * Vou parar de te enviar mensagens automáticas por aqui." — e não "passei seu
 * pedido para um atendente humano. Fica por aqui que já te respondem.", que
 * promete atendimento a quem acabou de dizer que não quer mais mensagens.
 *
 * Medido em produção (30/09/2026): um lead respondeu "Parar não é daqui"; o
 * detector de bloqueio não casa (exige a palavra sozinha), o sentimento
 * escalou como `low_sentiment` e a frase genérica saiu. `pediu_humano` e
 * `orcamento_de_ia` têm frase própria e não são reavaliados.
 *
 * Leitura que falha devolve o motivo gravado: errar para o lado de como era antes.
 */
async function motivoDaFrase(
  admin: SupabaseClient,
  input: AvisoDoCrmInput,
): Promise<MotivoDaFrase> {
  const gravado = motivoDoAviso(input.reason);
  if (gravado !== "outro") return gravado;
  try {
    const { data } = await admin
      .from("messages")
      .select("body")
      .eq("organization_id", input.organizationId)
      .eq("conversation_id", input.conversationId)
      .eq("direction", "inbound")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const ultima = (data as { body?: string | null } | null)?.body ?? null;
    return comecaComPalavraDeSaida(ultima) ? "suspeita_de_opt_out" : gravado;
  } catch {
    return gravado;
  }
}

/**
 * Quantos podem assumir agora, no vocabulário que o texto espera.
 *
 * Reusa `carregarRosterDeAtendimento` + `podeAssumirAgora` — o par supabase-js
 * que a rota do painel e a capacidade do agente já usam. Não é um terceiro
 * leitor: é o MESMO predicado (`isAttendantEligible`) que o motor lê por `pg` em
 * `quemPodeAssumirAgora`. Duas portas, uma régua.
 *
 * `null` quando a leitura falha — e `textoDoAviso` lê `null` como "não prometa
 * prazo", que é a direção certa do erro.
 */
async function quemPodeAssumir(
  admin: SupabaseClient,
  organizationId: string,
): Promise<QuemPodeAssumir | null> {
  try {
    const agora = new Date();
    const roster = await carregarRosterDeAtendimento(admin, organizationId, agora);
    return {
      total: roster.length,
      disponiveis: roster.filter((a) => podeAssumirAgora(a, agora)).length,
    };
  } catch (err) {
    logger.warn("[handoff-orchestrator] disponibilidade não lida — aviso sem prazo", {
      organization_id: organizationId,
      error: err instanceof Error ? err.message.slice(0, 200) : String(err),
    });
    return null;
  }
}

/**
 * `messages.sent_via` de quem é GENTE: o Inbox do CRM (`user`/`crm`) e o aparelho
 * conectado (`external_device`). É o mesmo vocabulário que o resto do produto usa
 * para separar gente de máquina — `fn_mensagem_do_vendedor_e_atividade`
 * (baseline, migration 0686) chama de "fala humana do vendedor" exatamente estas
 * três e é dela que sai o `por_humano_*` do atrito. O que NÃO está aqui importa
 * tanto quanto o que está: `ai` (o agente, este aviso incluído), `system` (o
 * agente externo por MCP, chave sem `actor:ai_agent`) e `automation` (regra) são
 * máquina — nenhum deles é alguém que vai continuar a conversa depois.
 */
const SENT_VIA_DE_GENTE: string[] = ["user", "crm", "external_device"];

/**
 * O cliente falou e ainda não foi RESPONDIDO?
 *
 * "Respondido" no sentido do Step 0 (`./orchestrator.ts`): alguém respondeu. Não
 * é "a última mensagem é dele?" — essa pergunta, feita contra
 * `conversations.last_outbound_at`, conta a fala do próprio automático como
 * resposta e foi o que silenciou a conversa `b934ba2d` (ver a guarda 3).
 *
 * `respostas` são as datas que fecham a espera — a última saída de uma pessoa e o
 * último aviso de passagem entregue. Vazio, ou tudo mais velho que a entrada, é
 * espera. Empate de relógio não é espera (mandar a frase por um empate seria
 * avisar sem motivo), e entrada ausente (contato que nunca escreveu) também não.
 */
function esperandoResposta(entrada: string | null, respostas: (string | null)[]): boolean {
  if (entrada === null) return false;
  const entradaEm = Date.parse(entrada);
  // Data ilegível não vira "pode mandar": a guarda é fail-closed, como a leitura.
  if (Number.isNaN(entradaEm)) return false;
  const ultimaResposta = respostas.reduce<number | null>((maior, data) => {
    if (data === null) return maior;
    const quando = Date.parse(data);
    if (Number.isNaN(quando)) return maior;
    return maior === null || quando > maior ? quando : maior;
  }, null);
  return ultimaResposta === null || entradaEm > ultimaResposta;
}

/**
 * A última mensagem do cliente ainda está dentro da janela de 24 h?
 *
 * `windowRemainingMs` é a MESMA conta da janela do canal oficial (24 h, borda
 * exclusiva, carimbo no futuro não estende). Devolver `false` aqui é o que o
 * #5793 chama de "o cliente não escreve há mais de um dia".
 */
function dentroDaJanelaDeAviso(entrada: string, agora: Date): boolean {
  const quando = Date.parse(entrada);
  if (Number.isNaN(quando)) return false;
  return windowRemainingMs(agora, new Date(quando)) > 0;
}

/**
 * A CONVERSA, nas duas perguntas das guardas 3 e 4 — em UMA leitura.
 *
 * `entrada` é `last_inbound_at` (a última mensagem do cliente) e `respostaHumana`
 * é a última SAÍDA DE UMA PESSOA —`messages` filtrada por `SENT_VIA_DE_GENTE`,
 * porque `conversations.last_outbound_at` é o máximo por direção e mistura o
 * atendente com o automático. Quem decide se há espera é `esperandoResposta`,
 * não esta função: aqui só se lê.
 *
 * Três estados, e o terceiro não é decoração: `indeterminado` (linha ausente,
 * leitura da conversa ou das respostas que falhou) NÃO vira "sem espera". A
 * guarda 3 trata como "não avisa", e o `porque` devolvido nomeia a leitura — não
 * a conversa — como a causa do silêncio.
 *
 * `canal` é o `channel_session_id` da MESMA linha: a janela de horário é a do
 * número por onde esta conversa sai, nunca a de outro número da organização.
 */
type ConversaDoAviso =
  | { tipo: "ok"; entrada: string | null; respostaHumana: string | null; canal: string | null }
  | { tipo: "indeterminado" };

async function lerConversa(
  admin: SupabaseClient,
  input: AvisoDoCrmInput,
): Promise<ConversaDoAviso> {
  try {
    const { data, error } = await admin
      .from("conversations")
      .select("last_inbound_at, channel_session_id")
      .eq("organization_id", input.organizationId)
      .eq("id", input.conversationId)
      .maybeSingle();
    if (error) {
      logger.warn("[handoff-orchestrator] conversa não lida — aviso não enviado", {
        conversation_id: input.conversationId,
        error: error.message.slice(0, 200),
      });
      return { tipo: "indeterminado" };
    }
    const c = data as {
      last_inbound_at?: string | null;
      channel_session_id?: string | null;
    } | null;
    // Conversa que não está lá é conversa que não tem a quem avisar: mandar
    // seria criar mensagem órfã. Fail-closed, como a leitura que falha.
    if (c === null || c === undefined) return { tipo: "indeterminado" };

    // A resposta de GENTE, na mesma organização e conversa. `limit(1)` pela data
    // decrescente: só a última interessa — é ela que fecha (ou não) a espera.
    const { data: respostas, error: erroDasRespostas } = await admin
      .from("messages")
      .select("created_at")
      .eq("organization_id", input.organizationId)
      .eq("conversation_id", input.conversationId)
      .eq("direction", "outbound")
      .in("sent_via", SENT_VIA_DE_GENTE)
      .order("created_at", { ascending: false })
      .limit(1);
    // Sem saber se uma pessoa respondeu, não se avisa: é o mesmo fail-closed das
    // outras leituras desta função.
    if (erroDasRespostas) {
      logger.warn("[handoff-orchestrator] resposta humana não lida — aviso não enviado", {
        conversation_id: input.conversationId,
        error: erroDasRespostas.message.slice(0, 200),
      });
      return { tipo: "indeterminado" };
    }
    const respostaHumana =
      ((respostas ?? []) as { created_at: string }[])[0]?.created_at ?? null;

    const canal = c.channel_session_id ?? null;
    return {
      tipo: "ok",
      entrada: c.last_inbound_at ?? null,
      respostaHumana,
      canal: canal !== "" ? canal : null,
    };
  } catch (err) {
    logger.warn("[handoff-orchestrator] conversa não lida — aviso não enviado", {
      conversation_id: input.conversationId,
      error: err instanceof Error ? err.message.slice(0, 200) : String(err),
    });
    return { tipo: "indeterminado" };
  }
}
