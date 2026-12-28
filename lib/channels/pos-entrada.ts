/**
 * OS EFEITOS QUE TRANSFORMAM UMA MENSAGEM EM TRABALHO.
 *
 * ─── Por que este arquivo existe ────────────────────────────────────────────
 *
 * Gravar a mensagem é só metade da ingestão. A outra metade é o que o CRM FAZ
 * com ela: respeitar quem pediu para sair, abrir a demanda no funil e acordar o
 * agente. Esses três efeitos moravam dentro de `lib/waha/ingest.ts`, e por isso
 * só aconteciam no canal por QR — medido em produção:
 *
 *   ai_agent.dispatch_requested   QR 806   oficial 0
 *   leads a partir da conversa    QR  19   oficial 1  (em 28 conversas)
 *   contatos bloqueados por STOP           0 em 101
 *
 * A pessoa que escrevia para o número oficial entrava no CRM e parava ali. Sem
 * erro, sem log, sem aviso — que é o pior modo de falhar, porque ninguém
 * procura o que não reclama.
 *
 * ─── A ORDEM é a regra, não um detalhe de implementação ─────────────────────
 *
 * Os três rodam em sequência e a sequência carrega significado:
 *
 *   1. opt-out  — grava `is_blocked` ANTES do lead;
 *   2. lead     — `garantirLeadDaConversa` RELÊ o contato e recusa criar card
 *                 para bloqueado. Inverter 1 e 2 faz quem acabou de pedir para
 *                 sair virar oportunidade nova no funil;
 *   3. despacho — o turno do agente resolve o lead ativo do contato. Emitir
 *                 antes do passo 2 faria o primeiro turno rodar sem lead.
 *
 * Trocar a ordem não quebra teste de tipo nem derruba nada em runtime: quebra
 * em silêncio, semanas depois, num card que não devia existir. Por isso está
 * escrito aqui e vigiado por `tests/unit/pos-entrada-*.test.ts`.
 *
 * ─── Nada aqui pode derrubar a ingestão ─────────────────────────────────────
 *
 * A mensagem do cliente JÁ está gravada quando esta função roda. Uma exceção
 * que suba daqui viraria 500 para o provider, e ele reenviaria tudo — trocaria
 * um efeito faltando por uma tempestade de reentregas. Cada passo falha para
 * dentro, com log, e o seguinte roda mesmo assim.
 */
import { audit } from "@/lib/audit";
import { idsDosCanaisDesativados } from "@/lib/channels/desativado";
import { encerraDemanda } from "@/lib/leads/encerramento";
import { garantirLeadDaConversa } from "@/lib/leads/nascimento-do-lead";
import type { AtribuicaoDeAnuncio } from "@/lib/leads/atribuicao-de-anuncio";
import type { CanonicalLostReason } from "@/lib/schemas/leads";
import {
  ehAPrimeiraMensagemDoContato,
  estamparOrigemDaPagina,
  extrairOrigemDaPagina,
} from "@/lib/leads/origem-do-site";
import { logger } from "@/lib/logger";
import { PADRAO_DO_REF } from "@/lib/plataformas-de-anuncio/captura-de-clique";
import { extrairEEstamparAtribuicaoGoogle } from "@/lib/plataformas-de-anuncio/google/atribuicao";
import { casarClickRef } from "@/lib/plataformas-de-anuncio/meta/captura-de-clique";
import { casarOrigemPorHorario } from "@/lib/leads/origem-por-horario";
import type { createAdminClient } from "@/lib/supabase/admin";
import { ehPedidoDeOptOut } from "@/lib/opt-out/deteccao";
import { classificarSemInteresse } from "@/lib/opt-out/sem-interesse";
import { registrarSemInteresse } from "@/lib/lgpd/registrar-sem-interesse";
import { campanhaDeProspeccaoDaConversa } from "@/lib/lgpd/sem-interesse";
import {
  criarTarefaDeRetomada,
  dentroDaJanelaDaProspeccao,
  lerJanelaDaProspeccao,
} from "@/lib/prospecting/resposta-da-prospeccao";
import { portaDaAplicacao } from "@/lib/db";
import { encerrarFollowupsDaProspeccao } from "@/lib/followup/encerrar-pela-recusa";
import { ehContatoDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { acelerarFollowupDoInbound, drenarEventosDoInbound } from "@/lib/dev/kick-local-pipeline";
import { origemDoNegocioPeloCanal } from "@/lib/channels/origem-do-negocio";
import { autorizarContatoParaIA } from "@/lib/ai/elegibilidade/autorizacao";
import { casarCampanha, lerCampanhas } from "@/lib/ai/elegibilidade/campanha";
import { lerPessoalDoContato } from "@/lib/contacts/contato-pessoal";
import { moduloQueAssumeAEntrada } from "@/lib/modulos/desvios-da-entrada";
import { atenderMenuSemIa } from "@/lib/atendimento/menu/atender";
import { portasDoMenu } from "@/lib/atendimento/menu/portas";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { applyReactivityEvent, createSupabaseReactivityClient } from "@/lib/followup/reactivity";
import { aplicarRespostaNaCampanha } from "@/lib/campanhas/resposta";
import { marcarConversaComMensagem } from "@/lib/channels/marcar-conversa";
import { capturarRespostaDeSatisfacao } from "@/lib/atendimento/satisfacao";
import { capturarRespostaDePresenca } from "@/lib/agenda/resposta-de-presenca";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Quem pediu para sair, sai — mas quem só usou a palavra, não.
 *
 * A regra mora em `lib/opt-out/deteccao.ts`, e não aqui, porque o vocabulário do
 * opt-out é regra de negócio (e de LGPD) do produto inteiro — não característica
 * de um transporte. Uma cópia por canal diverge na primeira vez que alguém
 * acrescentar um termo, e foi exatamente o que aconteceu: o runtime tinha um
 * detector calibrado enquanto ESTE caminho, o que grava o bloqueio, usava uma
 * regex de palavra solta.
 *
 * ─── A história deste ponto, em duas correções ──────────────────────────────
 *
 * A primeira versão usava `\b`, que em JavaScript é ASCII: "amanhã ele sairá" e
 * "pararão as obras" bloqueavam o contato, porque a letra acentuada vira
 * fronteira. Trocou-se por lookarounds Unicode e a colagem parou de casar.
 *
 * Mas o falso positivo continuou, porque o alvo estava errado: a regex caçava a
 * PALAVRA em qualquer posição da frase. Medido numa clínica em produção,
 * "tem como parar a dor?" e "posso sair antes das 15h?" bloqueavam o paciente na
 * ingestão — e todo envio seguinte voltava `contato_bloqueado`. Ele sumia sem
 * ninguém saber. O mesmo erro escondia o outro lado: "não quero mais receber",
 * que é opt-out inequívoco, passava batido.
 *
 * O que vale agora é a INTENÇÃO — verbo de cessação com objeto de comunicação,
 * ou a palavra sozinha. O falso positivo continua sendo o pior dos dois erros
 * possíveis aqui: quem pede para sair e não é atendido reclama de novo; quem é
 * bloqueado sem pedir simplesmente some.
 */

export interface EntradaDeMensagem {
  organizationId: string;
  contactId: string;
  conversationId: string;
  /**
   * `null` quando a linha não nasceu agora (reentrega).
   *
   * Sem id não há o que despachar: o agente precisa da mensagem que disparou o
   * turno, e inventar um id faria o worker buscar uma linha inexistente.
   */
  messageId: string | null;
  channelSessionId: string;
  /** O texto que o cliente escreveu — é onde se procura o pedido de saída. */
  texto: string | null;
  /**
   * Payload do botão tocado, quando o canal o entrega e ele tem o formato do
   * lembrete de agendamento (#5147). É o que grava a confirmação de presença
   * no compromisso certo, sem depender do texto do rótulo.
   */
  buttonPayload?: string | null;
  /** Ausente: o canal delega a captura ao pós-entrada. Null: já consultou e não encontrou clique Google. */
  atribuicaoGoogleDaMensagem?: AtribuicaoDeAnuncio | null;
  /** Nome exibido pelo canal, quando houver. Serve para batizar o card novo. */
  nomeDoContato: string | null;
  /** Correlaciona a linha de auditoria com a request que a originou. */
  requestId?: string;
  /**
   * Rótulo da origem, só para `metadata` e log.
   *
   * Não é decisão: nenhum passo abaixo ramifica por este valor. Serve para que,
   * lendo o `event_log` meses depois, se saiba por onde a mensagem entrou.
   */
  origem: string;
  /**
   * O valor de `conversations.channel` desta conversa (`instagram`,
   * `facebook`…). Ausente quer dizer WhatsApp.
   *
   * Este sim decide: é dele que sai a origem do negócio que nasce
   * (`origemDoNegocioPeloCanal`). Sem ele, o negócio do direct do Instagram
   * nascia com `source = 'whatsapp'`.
   */
  canal?: string;
}

/**
 * Roda os três efeitos, em ordem, para uma mensagem de ENTRADA recém-gravada.
 *
 * Só para `inbound`: um envio nosso (ou feito do celular do operador) não pede
 * para sair, não abre demanda e não acorda o agente.
 */
export async function aplicarEfeitosPosEntrada(
  admin: Admin,
  entrada: EntradaDeMensagem,
): Promise<void> {
  // ── CINTO DE SEGURANÇA, nunca a defesa principal ────────────────────────
  //
  // Os ingestores cortam o número interno de avisos ANTES de `upsertContact`,
  // que é o que importa (é o INSERT da conversa que dispara o rodízio). Este
  // aqui existe para o caminho que alguém venha a esquecer — um ingestor novo,
  // um provedor novo, uma reentrega por outro caminho. Chegando até aqui, o
  // contato e a conversa já nasceram; o que ainda dá para impedir é o resto:
  // opt-out, demanda, campanha, follow-up e o despacho do agente.
  //
  // Custo zero para quem nunca ligou o aviso: a leitura vem do memo de 30 s e
  // sai sem tocar o banco quando não há número interno configurado.
  if (await ehContatoDoNumeroInterno(admin, entrada.organizationId, entrada.contactId)) {
    logger.info("[pos-entrada] efeitos pulados: mensagem do número interno de avisos", {
      organizationId: entrada.organizationId,
      origem: entrada.origem,
    });
    return;
  }

  await aplicarOptOut(admin, entrada);
  // "Não tenho interesse" na conversa de PROSPECÇÃO vira recusa de marketing (D3).
  // Depois do PARAR (que, quando casa, já cobre tudo) e ANTES do lead: o passo 2
  // recusa recriar o card da prospecção que este passo acabou de encerrar.
  await aplicarSemInteresseDaProspeccao(admin, entrada);

  // ── #5147: A CONFIRMAÇÃO DE PRESENÇA DO LEMBRETE ────────────────────────
  //
  // O botão "Confirmo" / "Não vou poder ir" carrega o ID do compromisso no
  // payload; a resposta vira `calendar_appointments.presence_confirmation`.
  //
  //  - "Confirmo": a conversa e a demanda que o toque reabriu voltam a encerrar
  //    (mesma porta da nota de satisfação), o follow-up anda e o agente NÃO é
  //    despachado — a IA não acorda para responder a um "Confirmo".
  //  - "Não vou poder ir": o follow-up anda e o atendimento segue o caminho
  //    normal; a demanda fica aberta, com a equipe, para remarcar ou ligar.
  //
  // Toque repetido da MESMA resposta não reescreve o banco (o CAS recusa), mas
  // também não cai no agente: se já estava confirmada, a conversa reaberta pelo
  // lembrete seguinte volta a encerrar. Resposta diferente depois de um degrau
  // novo é mudança de ideia e vale.
  if (entrada.buttonPayload) {
    const desfechoDaPresenca = await capturarRespostaDePresenca(admin, {
      organizationId: entrada.organizationId,
      contactId: entrada.contactId,
      payload: entrada.buttonPayload,
      respondidoEm: new Date(),
    });
    const estadoDaPresenca = desfechoDaPresenca.capturada
      ? desfechoDaPresenca.estado
      : desfechoDaPresenca.motivo === "resposta_repetida"
        ? desfechoDaPresenca.estado
        : null;
    if (estadoDaPresenca === "confirmada") {
      await acelerarFollowupDoInbound(admin, {
        organizationId: entrada.organizationId,
        contactId: entrada.contactId,
        messageId: entrada.messageId,
        texto: entrada.texto,
      });
      const reencerrada = await devolverAoEncerramentoDepoisDaResposta(admin, entrada, {
        motivo: "confirmacao_de_presenca",
        ator: "confirmacao-de-presenca",
        requestIdPrefixo: "confirmacao-de-presenca",
      });
      logger.info("[pos-entrada] confirmação de presença gravada", {
        organizationId: entrada.organizationId,
        compromissoId: desfechoDaPresenca.capturada ? desfechoDaPresenca.compromissoId : null,
        estado: estadoDaPresenca,
        reencerrada,
      });
      return;
    }
    if (desfechoDaPresenca.capturada) {
      logger.info("[pos-entrada] presença recusada: a demanda fica aberta com a equipe", {
        organizationId: entrada.organizationId,
        compromissoId: desfechoDaPresenca.compromissoId,
        estado: desfechoDaPresenca.estado,
      });
    } else if (desfechoDaPresenca.motivo !== "payload_invalido") {
      logger.info("[pos-entrada] resposta de presença ignorada", {
        organizationId: entrada.organizationId,
        motivo: desfechoDaPresenca.motivo,
      });
    }
  }

  // ── #4023: A RESPOSTA DA PESQUISA DE SATISFAÇÃO ────────────────────────
  //
  // A resposta do cliente à pergunta de 1 a 5 chega por AQUI, pelo caminho
  // normal do WhatsApp — não existe segundo webhook nem número dedicado. Ela
  // vira a nota do pedido aberto e a mensagem NÃO pede resposta: um "5" que
  // acordasse o agente faria a IA responder a uma nota, e o cliente já tinha
  // encerrado o atendimento. Só o dígito sozinho é capturado; "vcs demoraram"
  // segue o fluxo de sempre, porque é conversa, não nota.
  const notaDaPesquisa = await capturarRespostaDeSatisfacao(admin, {
    organizationId: entrada.organizationId,
    conversationId: entrada.conversationId,
    texto: entrada.texto,
    messageId: entrada.messageId,
    enviadaEm: new Date(),
  });
  if (notaDaPesquisa.capturada) {
    const reencerrada = await devolverAoEncerramentoDepoisDaResposta(admin, entrada, {
      motivo: "nota_da_pesquisa_de_satisfacao",
      ator: "pesquisa-de-satisfacao",
      requestIdPrefixo: "satisfacao",
    });
    logger.info("[pos-entrada] nota da pesquisa de satisfação gravada", {
      organizationId: entrada.organizationId,
      conversationId: entrada.conversationId,
      nota: notaDaPesquisa.nota,
      reencerrada,
    });
    await audit({
      action: "satisfacao.nota_recebida",
      organizationId: entrada.organizationId,
      resourceType: "conversation",
      resourceId: entrada.conversationId,
      requestId: entrada.requestId ?? `satisfacao:${entrada.conversationId}`,
      metadata: {
        pedido_id: notaDaPesquisa.pedidoId ?? null,
        message_id: entrada.messageId,
        reencerrada,
        actor_type: "system",
        actor_id: "pesquisa-de-satisfacao",
      },
    });
    return;
  }

  // Contato pessoal (spec 21, etapa 6): a mensagem já está gravada, com o
  // carimbo de não-lida que o ingest gravou — mas NADA nasce dela: sem negócio,
  // sem campanha, sem follow-up, sem IA (fila e resposta). O STOP continua na
  // frente: `aplicarOptOut` rodou acima de propósito, então um STOP de pessoal
  // ainda bloqueia (a ordem 1-2-3 do cabeçalho não muda).
  if (await ehContatoPessoal(admin, entrada)) {
    logger.info("[pos-entrada] efeitos pulados: contato pessoal", {
      organizationId: entrada.organizationId,
      origem: entrada.origem,
    });
    return;
  }
  // ── MÓDULO OPCIONAL que assume a mensagem · ANTES de virar demanda ───────
  //
  // É o último instante em que dá para não criar o card. Módulo desligado (ou
  // mensagem que não é dele) devolve `null`, e tudo abaixo roda como sempre.
  if (await desviadaPorModulo(admin, entrada)) return;

  const atribuicaoDaMensagem = await guardarOrigemDaPagina(admin, entrada);
  await abrirDemanda(admin, entrada, atribuicaoDaMensagem);
  await avaliarCampanha(admin, entrada);
  const sinal = {
    organizationId: entrada.organizationId,
    contactId: entrada.contactId,
    messageId: entrada.messageId,
    texto: entrada.texto,
  };
  // UMA VOZ: a resposta do cliente avança o follow-up DESTE contato antes de o
  // turno do agente ser pedido.
  await acelerarFollowupDoInbound(admin, sinal);
  await pedirDespachoDoAgente(admin, entrada);
  // O dreno do event_log vem DEPOIS do despacho: nenhum handler dele decide se
  // o agente fala (o "cliente voltou" é previsto por `deveCederTurnoAoRetorno`
  // nas duas ordens), e cada evento drenado aqui atrasava o pedido do turno.
  await drenarEventosDoInbound(admin, sinal);
}

/**
 * #4023 · A NOTA NÃO REABRE O ATENDIMENTO.
 *
 * A mensagem do cliente reabre a conversa encerrada ANTES de chegar aqui: o
 * INSERT em `messages` roda `fn_service_inbound` (gatilho
 * `trg_demanda_abre_no_inbound`), que põe a conversa em `open` (ou `claimed`,
 * com "a conversa fica com quem atendeu"), sobe `service_revision`, carimba
 * `service_started_at`, solta dono/agente ativo e abre uma DEMANDA nova
 * ("Responder à nova mensagem do cliente") como `current_demanda_id`. Quando
 * essa mensagem era só a nota da pesquisa, a equipe via uma conversa aberta
 * com uma nota dentro.
 *
 * O desfazer passa pelas MESMAS portas de produção, e nada de SQL novo:
 *   - `fn_service_status(…, 'closed', revisão lida)` encerra de novo, como o
 *     botão "Encerrar" — o CAS da revisão recusa se alguém mexeu na conversa
 *     entre a reabertura e aqui (aí ela fica aberta, e a pessoa decide);
 *   - `fn_demanda_encerrar(…, 'nao_procede')` fecha a demanda que a nota abriu,
 *     como o botão "encerrar" da demanda (timeline e revisão do banco).
 *
 * Só quando foi ESTA mensagem quem reabriu: a conversa não está encerrada e o
 * episódio corrente (`service_revision`) tem esta mensagem e mais nenhuma. Se
 * outra mensagem entrou no episódio (o cliente escreveu antes, a IA ou a
 * equipe responderam), o atendimento é de verdade e não se mexe.
 *
 * O que NÃO se desfaz, porque não tem porta para isso: a revisão e
 * `service_closed_at` andam para a frente (o reencerramento é um fechamento
 * novo, e emite outro `conversation.closed`, que não tem consumidor); o dono
 * humano que a reabertura soltou não volta (com "a conversa fica com quem
 * atendeu" ele nunca saiu). O `message.received` desta mensagem já está no
 * `event_log` desde o INSERT, e os consumidores dele rodam no dreno do cron;
 * os que conferem a fronteira do atendimento (o worker de resposta da IA)
 * pulam a conversa encerrada.
 *
 * NUNCA lança: a nota já foi gravada; falhar aqui deixa a conversa aberta, que
 * é o comportamento de antes.
 */
async function devolverAoEncerramentoDepoisDaResposta(
  admin: Admin,
  entrada: EntradaDeMensagem,
  contexto: {
    motivo: "nota_da_pesquisa_de_satisfacao" | "confirmacao_de_presenca";
    ator: string;
    requestIdPrefixo: string;
  },
): Promise<boolean> {
  if (!entrada.messageId) return false;
  try {
    const { data: conversa, error: erroDaConversa } = await admin
      .from("conversations")
      .select("status, service_revision, current_demanda_id")
      .eq("organization_id", entrada.organizationId)
      .eq("id", entrada.conversationId)
      .maybeSingle();
    if (erroDaConversa || !conversa) return false;
    const c = conversa as { status: string; service_revision: number; current_demanda_id: string | null };
    if (["closed", "resolved", "archived"].includes(c.status)) return false;

    const { data: doEpisodio, error: erroDoEpisodio } = await admin
      .from("messages")
      .select("id")
      .eq("organization_id", entrada.organizationId)
      .eq("conversation_id", entrada.conversationId)
      .eq("service_revision", c.service_revision)
      .limit(2);
    if (erroDoEpisodio) return false;
    const ids = ((doEpisodio ?? []) as Array<{ id: string }>).map((m) => m.id);
    if (ids.length !== 1 || ids[0] !== entrada.messageId) return false;

    const { error: erroAoEncerrar } = await admin.rpc("fn_service_status", {
      p_org: entrada.organizationId,
      p_conversation: entrada.conversationId,
      p_status: "closed",
      p_expected: c.service_revision,
    });
    if (erroAoEncerrar) {
      logger.warn("[pos-entrada] a conversa reaberta pela resposta não voltou a ser encerrada", {
        organization_id: entrada.organizationId,
        conversation_id: entrada.conversationId,
        code: erroAoEncerrar.code,
        detail: erroAoEncerrar.message.slice(0, 160),
      });
      return false;
    }

    if (c.current_demanda_id) {
      await encerrarDemandaAbertaPelaResposta(admin, entrada, c.current_demanda_id, contexto);
    }
    return true;
  } catch (err) {
    logger.error("[pos-entrada] reencerrar depois da resposta falhou (a conversa segue aberta)", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
    return false;
  }
}

/** A demanda que a resposta abriu fecha pela porta do botão "encerrar" (`fn_demanda_encerrar`). */
async function encerrarDemandaAbertaPelaResposta(
  admin: Admin,
  entrada: EntradaDeMensagem,
  demandaId: string,
  contexto: {
    motivo: "nota_da_pesquisa_de_satisfacao" | "confirmacao_de_presenca";
    ator: string;
    requestIdPrefixo: string;
  },
): Promise<void> {
  const { data: demanda } = await admin
    .from("demandas")
    .select("id, revision, fechada_em")
    .eq("organization_id", entrada.organizationId)
    .eq("id", demandaId)
    .maybeSingle();
  const d = demanda as { id: string; revision: number; fechada_em: string | null } | null;
  if (!d || d.fechada_em !== null) return;
  const { error } = await admin.rpc("fn_demanda_encerrar", {
    p_org: entrada.organizationId,
    p_demanda: d.id,
    p_expected: d.revision,
    p_desfecho: "nao_procede",
    // `null` = não foi uma pessoa (mesma regra do opt-out, abaixo).
    p_actor: null as unknown as string,
  });
  if (error) {
    logger.warn("[pos-entrada] a demanda aberta pela resposta não foi encerrada", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      demanda_id: d.id,
      detail: error.message.slice(0, 160),
    });
    return;
  }
  await audit({
    action: "demanda.encerrada",
    organizationId: entrada.organizationId,
    resourceType: "demanda",
    resourceId: d.id,
    requestId: entrada.requestId ?? `${contexto.requestIdPrefixo}:${entrada.conversationId}`,
    metadata: {
      desfecho: "nao_procede",
      motivo: contexto.motivo,
      contact_id: entrada.contactId,
      actor_type: "system",
      actor_id: contexto.ator,
    },
  });
}

/**
 * 2a · Algum módulo opcional assume esta mensagem? (`lib/modulos/desvios-da-entrada.ts`)
 *
 * NUNCA lança: a mensagem já está gravada. Falha aqui segue o caminho de sempre —
 * sem saber se a mensagem é de um módulo, parar a ingestão inteira seria pior do
 * que o card.
 */
async function desviadaPorModulo(admin: Admin, entrada: EntradaDeMensagem): Promise<boolean> {
  try {
    const desvio = await moduloQueAssumeAEntrada(admin, {
      organizationId: entrada.organizationId,
      conversationId: entrada.conversationId,
      contactId: entrada.contactId,
      messageId: entrada.messageId,
      texto: entrada.texto,
    });
    if (!desvio) return false;

    // O rastro de que a mensagem NÃO sumiu: um módulo a tratou, e é por isso
    // que não há card.
    logger.info("[pos-entrada] efeitos pulados: um módulo opcional assumiu a mensagem", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      origem: entrada.origem,
      modulo: desvio.modulo,
      motivo: desvio.motivo,
    });
    return true;
  } catch (err) {
    logger.error("[pos-entrada] desvio por módulo falhou (a mensagem entra assim mesmo)", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
    return false;
  }
}

/**
 * A mensagem recuperada de uma queda (Spec 32 §3): a entrada de `EntradaDeMensagem`
 * com o que o efeito de "o cliente respondeu" precisa de mais. A hora é a REAL da
 * mensagem, nunca `now()`: a recuperação chega dias depois, e a campanha e a reatividade
 * comparam essa hora com a janela e com o último turno do follow-up.
 */
export type EntradaDaRecuperacao = EntradaDeMensagem & {
  /** ISO da hora em que o cliente mandou a mensagem (vinda do acervo). */
  enviadaEm: string;
  /** A prévia que a conversa mostra na caixa (mesma regra do ao vivo). */
  previa: string;
  /** Quem chama já passou por `aplicarOptOutPendente`: repetir duplicaria a auditoria. */
  optOutJaTratado?: boolean;
};

/**
 * Só os efeitos de "o cliente respondeu" da mensagem recuperada (Spec 32 §3).
 *
 * NUNCA chama despacho do agente, demanda nova, guarda de origem de página nem
 * drenagem de eventos: a mensagem é do passado, e acordar a IA ou abrir card por
 * ela responderia a alguém que já foi atendido. Também não emite `message.received`:
 * o efeito de follow-up roda com uma linha EM MEMÓRIA, que não entra no `event_log`.
 *
 * Guardas da ingestão, na mesma ordem: número interno de avisos e canal pausado
 * não recebem nada; o pedido de PARE vale mesmo para contato pessoal (é regra de
 * LGPD, a mesma da ingestão), e o restante é que é pulado para contato pessoal.
 *
 * Cada efeito falha para dentro, com log: um que falha não impede os outros nem
 * para a rodada.
 */
export async function aplicarEfeitosDaRecuperacao(
  admin: Admin,
  entrada: EntradaDaRecuperacao,
): Promise<void> {
  try {
    if (await ehContatoDoNumeroInterno(admin as unknown as SupabaseClient, entrada.organizationId, entrada.contactId)) {
      return;
    }
    const desativados = await idsDosCanaisDesativados(admin as unknown as SupabaseClient, entrada.organizationId);
    if (desativados.includes(entrada.channelSessionId)) {
      logger.info("pos-entrada: recuperação pulada — canal desativado", {
        organization_id: entrada.organizationId,
        origem: entrada.origem,
      });
      return;
    }

    if (!entrada.optOutJaTratado) {
      await passoDaRecuperacao("opt-out", () => aplicarOptOut(admin, entrada), entrada);
    }
    await passoDaRecuperacao(
      "sem-interesse",
      () => aplicarSemInteresseDaProspeccao(admin, entrada),
      entrada,
    );
    if (await ehContatoPessoal(admin, entrada)) {
      logger.info("pos-entrada: recuperação pulada — contato pessoal", {
        organization_id: entrada.organizationId,
        origem: entrada.origem,
      });
      return;
    }
    await passoDaRecuperacao("campanha", () => avaliarCampanha(admin, entrada), entrada);

    // Só a reatividade e o texto dos follow-ups: a mesma linha que o handler do
    // event_log recebe, montada aqui e nunca gravada.
    await passoDaRecuperacao(
      "follow-up",
      async () => {
        const evento: EventRow = {
          id: entrada.requestId ?? `recuperacao:${entrada.conversationId}:${entrada.enviadaEm}`,
          organization_id: entrada.organizationId,
          event_type: "message.received",
          entity_kind: "message",
          entity_id: null,
          payload: {
            message_id: null,
            conversation_id: entrada.conversationId,
            contact_id: entrada.contactId,
            direction: "inbound",
            channel_session_id: entrada.channelSessionId,
            body_preview: entrada.texto ? entrada.texto.slice(0, 280) : null,
            sent_at: entrada.enviadaEm,
          },
          metadata: { source: entrada.origem },
          consumed_by: [],
          attempts: 0,
          created_at: entrada.enviadaEm,
        };
        // A mensagem é de antes da volta: ela pode PARAR o fluxo que pede cancelamento na resposta,
        // mas nunca acordar a espera nem aplicar o texto como resposta (isso manda o próximo passo
        // agora, a quem pode já ter sido atendido pelo celular).
        await applyReactivityEvent(
          createSupabaseReactivityClient(admin as unknown as SupabaseClient),
          () => new Date(),
          evento,
          { semAcordar: true },
        );
      },
      entrada,
    );
    await passoDaRecuperacao(
      "resposta-de-campanha",
      () =>
        aplicarRespostaNaCampanha(admin as unknown as SupabaseClient, {
          organizationId: entrada.organizationId,
          contactId: entrada.contactId,
          recebidoEm: new Date(entrada.enviadaEm),
        }),
      entrada,
    );
    await passoDaRecuperacao(
      "conversa",
      async () => {
        // O carimbo da conversa só anda para a FRENTE: o que chegou ao vivo depois da volta já
        // marcou uma hora mais nova, e a RPC grava o que recebe, sem `greatest`. Sem esta
        // leitura a conversa voltava para a hora da mensagem velha, e a prévia mostrava o texto
        // antigo no lugar do mais recente.
        const { data } = await admin
          .from("conversations")
          .select("last_message_at")
          .eq("organization_id", entrada.organizationId)
          .eq("id", entrada.conversationId)
          .maybeSingle();
        const ultima = (data as { last_message_at?: string | null } | null)?.last_message_at;
        if (ultima && Date.parse(ultima) >= Date.parse(entrada.enviadaEm)) return;
        await marcarConversaComMensagem(admin as unknown as SupabaseClient, {
          organizationId: entrada.organizationId,
          conversationId: entrada.conversationId,
          direction: "inbound",
          preview: entrada.previa,
          at: entrada.enviadaEm,
          canal: "waha",
        });
      },
      entrada,
    );
  } catch (err) {
    logger.warn("pos-entrada: efeitos da recuperação falharam (a mensagem já está gravada)", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
}

/** Um efeito da recuperação: se falhar, registra e deixa os outros rodarem. */
async function passoDaRecuperacao(
  nome: string,
  efeito: () => Promise<unknown>,
  entrada: EntradaDeMensagem,
): Promise<void> {
  try {
    await efeito();
  } catch (err) {
    logger.warn(`pos-entrada: efeito da recuperação falhou (${nome}); os demais seguem`, {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
}

/**
 * 2b · A mensagem casa uma campanha registrada? (caso 2 da elegibilidade)
 *
 * Campanhas de Meta/Google que levam direto para o WhatsApp: o lead chega com
 * uma mensagem identificadora ("Quero saber mais sobre X"). Se ela casar uma
 * campanha em `organizations.settings.campanhas_whatsapp`, o contato fica
 * elegível para a IA. Só faz sentido consultar quando o canal tem o gate
 * `allowlist` ligado — no gate 'open' a IA já responde todo mundo. Roda ANTES do
 * despacho: o evento `ai_agent.dispatch_requested` desta mesma mensagem precisa
 * já encontrar o contato autorizado.
 *
 * Best-effort: qualquer falha aqui vira log e o despacho segue (e cai no
 * atendimento humano, o lado seguro).
 */
async function avaliarCampanha(admin: Admin, entrada: EntradaDeMensagem): Promise<void> {
  if (!entrada.texto || entrada.texto.trim() === "") return;
  try {
    const { data: sess } = await admin
      .from("channel_sessions")
      .select("metadata")
      .eq("organization_id", entrada.organizationId)
      .eq("id", entrada.channelSessionId)
      .maybeSingle();
    const gate = (sess?.metadata as Record<string, unknown> | null)?.ai_gate;
    if (gate !== "allowlist") return;

    const { data: contato } = await admin
      .from("contacts")
      .select("ai_authorized_at")
      .eq("organization_id", entrada.organizationId)
      .eq("id", entrada.contactId)
      .maybeSingle();
    if (contato?.ai_authorized_at != null) return; // já elegível — não reescreve a origem

    const { data: org } = await admin
      .from("organizations")
      .select("settings")
      .eq("id", entrada.organizationId)
      .maybeSingle();
    const campanhas = lerCampanhas(org?.settings ?? null);
    const casada = casarCampanha(entrada.texto, campanhas, entrada.channelSessionId);
    if (casada === null) return;

    await autorizarContatoParaIA(admin, {
      organizationId: entrada.organizationId,
      contactId: entrada.contactId,
      reason: `campanha:${casada.id}`,
      apenasSeNaoAutorizado: true,
    });
    logger.info("pos-entrada: contato autorizado para IA por campanha", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      campanha: casada.id,
    });
    // ─── 3º efeito: QUEM responde (#4024) ────────────────────────────────
    //
    // A elegibilidade é do CONTATO; a escolha do agente é da CONVERSA. A coluna
    // é lida por `resolve-turn-agent` (degrau 0b, acima do roteador) em todo
    // turno desta conversa — decisão do mantenedor (2026-11-05), a mesma regra
    // da campanha de saída. Só a conversa em que a frase casou é afetada: uma
    // conversa nova do mesmo contato volta à régua do número, e uma troca
    // explícita de agente continua possível.
    if (casada.agent_id !== undefined) {
      await registrarAgenteDaCampanhaDeEntrada(admin, entrada, casada.agent_id);
    }
  } catch (err) {
    logger.warn("pos-entrada: avaliação de campanha falhou (o despacho segue)", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
}

/**
 * 2c · O agente que a campanha de ENTRADA declarou, gravado na CONVERSA (#4024).
 *
 * A elegibilidade (`autorizarContatoParaIA` acima) é do contato e é permanente:
 * `ai_authorized_reason = campanha:<id>` continua respondendo "por que a IA pôde
 * assumir". Já "quem responde" é outra pergunta, e a resposta vale para ESTA
 * conversa: por isso o `agent_id` da campanha mora aqui, em
 * `conversations.campaign_entry_agent_id`, e não numa releitura da `reason`.
 *
 * `is("campaign_entry_agent_id", null)` NÃO é preciosismo: a primeira campanha
 * que casou é a que trouxe o cliente. Uma frase de outro anúncio escrita dias
 * depois, na mesma conversa, não troca o agente que já abriu o atendimento.
 *
 * Best-effort, como o resto do arquivo: falha aqui vira log e o turno segue pelo
 * agente do número — o lado seguro. A FK composta da 9415 ainda recusa, no
 * banco, um `agent_id` de OUTRA organização (a coluna nem é gravada, e o
 * `resolve-turn-agent` não tem como escolhê-lo).
 */
async function registrarAgenteDaCampanhaDeEntrada(
  admin: Admin,
  entrada: EntradaDeMensagem,
  agentId: string,
): Promise<void> {
  try {
    const { error } = await admin
      .from("conversations")
      .update({ campaign_entry_agent_id: agentId })
      .eq("organization_id", entrada.organizationId)
      .eq("id", entrada.conversationId)
      .is("campaign_entry_agent_id", null);
    if (error) {
      logger.warn("pos-entrada: agente da campanha de entrada NAO gravado (o turno segue pelo número)", {
        organization_id: entrada.organizationId,
        conversation_id: entrada.conversationId,
        agent_id: agentId,
        detail: error.message.slice(0, 160),
      });
      return;
    }
    logger.info("pos-entrada: conversa marcada com o agente da campanha de entrada", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      agent_id: agentId,
    });
  } catch (err) {
    logger.warn("pos-entrada: agente da campanha de entrada NAO gravado (o turno segue pelo número)", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      agent_id: agentId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
}

/**
 * Contato marcado como pessoal (`contacts.is_personal`, spec 21).
 *
 * Fail-open de propósito, como o resto do arquivo: a mensagem JÁ está gravada;
 * se a leitura falhar, o seguinte roda mesmo assim — e a segunda defesa (a
 * recusa em `garantirLeadDaConversa`, `contato_pessoal`) continua valendo para
 * o negócio. Uma exceção aqui viraria 500 para o provider e tempestade de
 * reentregas.
 *
 * A CONSULTA não mora aqui: ela é `lib/contacts/contato-pessoal.ts`, a régua
 * única da marca. Este arquivo só decide a POLÍTICA da dúvida (seguir), porque
 * essa decisão é da entrada de mensagem — a derivação de mídia usa a mesma
 * régua e decide o contrário (#3592: sem saber de quem é o arquivo, não gasta
 * token).
 */
async function ehContatoPessoal(admin: Admin, entrada: EntradaDeMensagem): Promise<boolean> {
  try {
    const { pessoal, erro } = await lerPessoalDoContato(admin, {
      organizationId: entrada.organizationId,
      contactId: entrada.contactId,
    });
    if (erro) {
      logger.warn("pos-entrada: leitura de is_personal falhou (os efeitos seguem)", {
        organization_id: entrada.organizationId,
        contact_id: entrada.contactId,
        detail: erro,
      });
    }
    return pessoal;
  } catch (err) {
    logger.warn("pos-entrada: leitura de is_personal falhou (os efeitos seguem)", {
      organization_id: entrada.organizationId,
      contact_id: entrada.contactId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
    return false;
  }
}

/**
 * 1b · "Não tenho interesse" numa conversa de PROSPECÇÃO (decisão D3).
 *
 * Grava a recusa de marketing (`lib/lgpd/registrar-sem-interesse.ts`) e encerra o
 * negócio da prospecção. Só na conversa que a prospecção abriu
 * (`conversations.metadata.prospecting_campaign_id`, gravado em
 * `lib/prospecting/store.ts`): num atendimento comum a mesma frase é cliente
 * escolhendo entre ofertas, e nada é gravado.
 *
 * E só DENTRO DA JANELA (doc 360 · 1A, `lib/prospecting/resposta-da-prospeccao.ts`):
 * negócio da prospecção aberto, ou última abordagem há no máximo 30 dias. A marca da
 * conversa nunca sai, e sem a janela o cliente antigo que diz "não tenho interesse"
 * sobre outra coisa ganhava recusa permanente.
 *
 * O ADIAMENTO ("não tenho interesse agora, me chama mês que vem", doc 360 · 2A) não é
 * recusa: nada vai para Perdido, o contato segue nas campanhas, e o vendedor ganha uma
 * tarefa para retomar. O follow-up AUTOMÁTICO da prospecção morre pelo mesmo caminho da
 * recusa (`encerrarFollowupsDaProspeccao`): quem pediu "me chama mês que vem" não recebe
 * mais toques, e a retomada é do vendedor. O follow-up de atendimento fica.
 *
 * Não é o PARAR e não mexe em `is_blocked`: quem casa o PARAR já foi tratado no
 * passo 1, e aqui sai sem fazer nada. A consulta da conversa só roda quando a frase
 * casa — a mensagem comum não paga leitura a mais.
 *
 * NUNCA lança: a mensagem já está gravada.
 */
async function aplicarSemInteresseDaProspeccao(admin: Admin, entrada: EntradaDeMensagem): Promise<void> {
  if (ehPedidoDeOptOut(entrada.texto)) return;
  const resposta = classificarSemInteresse(entrada.texto);
  if (!resposta) return;
  try {
    const { data, error } = await admin
      .from("conversations")
      .select("metadata, assigned_to_user_id")
      .eq("organization_id", entrada.organizationId)
      .eq("id", entrada.conversationId)
      .maybeSingle();
    if (error) {
      logger.warn("pos-entrada: conversa não lida para o 'sem interesse' (nada gravado)", {
        organization_id: entrada.organizationId,
        conversation_id: entrada.conversationId,
        detail: error.message.slice(0, 160),
      });
      return;
    }
    const conversa = data as { metadata?: unknown; assigned_to_user_id?: string | null } | null;
    const campanhaId = campanhaDeProspeccaoDaConversa(conversa?.metadata);
    if (!campanhaId) return;

    const janela = await lerJanelaDaProspeccao(
      admin as unknown as SupabaseClient,
      entrada.organizationId,
      entrada.contactId,
    );
    if (!janela) {
      logger.warn("pos-entrada: janela da prospecção não lida para o 'sem interesse' (nada gravado)", {
        organization_id: entrada.organizationId,
        conversation_id: entrada.conversationId,
      });
      return;
    }
    if (!dentroDaJanelaDaProspeccao(janela, Date.now())) {
      logger.info("pos-entrada: 'sem interesse' fora da janela da prospecção (nada gravado)", {
        organization_id: entrada.organizationId,
        conversation_id: entrada.conversationId,
        resposta,
      });
      return;
    }

    if (resposta === "adiamento") {
      const tarefa = await criarTarefaDeRetomada(portaDaAplicacao(), {
        organizationId: entrada.organizationId,
        contactId: entrada.contactId,
        texto: entrada.texto ?? "",
        negocio: janela.negocioAberto,
        atendenteDaConversa: conversa?.assigned_to_user_id ?? null,
        requestId: entrada.requestId ?? `adiamento:${entrada.conversationId}`,
      });
      const followupsEncerrados = await encerrarFollowupsDaProspeccao(admin as unknown as SupabaseClient, {
        organizationId: entrada.organizationId,
        contactId: entrada.contactId,
        conversationId: entrada.conversationId,
      });
      const campos = {
        organization_id: entrada.organizationId,
        conversation_id: entrada.conversationId,
        followups_encerrados: followupsEncerrados,
        ...(tarefa.criada ? { task_id: tarefa.tarefaId } : { motivo: tarefa.motivo }),
      };
      if (!tarefa.criada && tarefa.motivo === "falha")
        logger.error("pos-entrada: adiamento na prospecção sem tarefa de retomada", { ...campos, detail: tarefa.erro });
      else logger.info("pos-entrada: adiamento na conversa de prospecção — tarefa de retomada", campos);
      return;
    }

    const r = await registrarSemInteresse(admin as unknown as SupabaseClient, {
      organizationId: entrada.organizationId,
      contactId: entrada.contactId,
      origem: "conversa_de_prospeccao",
      actor: ATOR_DO_OPT_OUT,
      requestId: entrada.requestId ?? `sem-interesse:${entrada.conversationId}`,
      conversationId: entrada.conversationId,
      campanhaId,
    });
    logger.info("pos-entrada: 'sem interesse' na conversa de prospecção", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      origem: entrada.origem,
      gravado: r.gravado,
      ...(r.gravado ? {} : { motivo: r.motivo }),
      ...("negociosFechados" in r
        ? { negocios_fechados: r.negociosFechados, followups_encerrados: r.followupsEncerrados }
        : {}),
    });
  } catch (err) {
    logger.error("pos-entrada: 'sem interesse' NAO gravado — o contato segue elegível a ofertas", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
}

/** O que o opt-out precisa saber. A conversa falta quando a mensagem morreu antes de abrir uma. */
type PedidoDeSaida = Pick<EntradaDeMensagem, "organizationId" | "contactId" | "texto" | "requestId" | "origem"> & {
  conversationId: string | null;
};

/**
 * O pedido de sair de uma entrada que a ingestão não vai terminar.
 *
 * Diferente de `aplicarOptOut`, a mesma mensagem pode passar aqui mais de uma vez
 * (o fechamento da linha falhou e a rodada seguinte a relê), e por isso quem já está
 * bloqueado não recebe outra auditoria. Canal desativado não pula: como na ingestão,
 * o pedido vale nele.
 *
 * Lança se a gravação não aconteceu, para quem chama não dar a linha por encerrada.
 */
export async function aplicarOptOutPendente(admin: Admin, pedido: PedidoDeSaida): Promise<void> {
  if (!ehPedidoDeOptOut(pedido.texto)) return;
  if (await ehContatoDoNumeroInterno(admin, pedido.organizationId, pedido.contactId)) return;
  const { data, error } = await admin
    .from("contacts")
    .select("is_blocked")
    .eq("organization_id", pedido.organizationId)
    .eq("id", pedido.contactId)
    .maybeSingle();
  if (error) throw new Error(`opt-out não conferido: ${error.message}`);
  if (!data || data.is_blocked) return;
  if (!(await aplicarOptOut(admin, pedido))) throw new Error("opt-out não gravado");
}

/**
 * 1 · Quem pediu para sair, sai.
 *
 * O update é incondicional (não filtra por `is_blocked` atual) de propósito:
 * regravar `true` sobre `true` é barato, e a linha de auditoria de cada pedido
 * é justamente o que prova, depois, que o pedido chegou e foi respeitado.
 *
 * `false` = o pedido existe e o bloqueio não foi gravado.
 */
async function aplicarOptOut(admin: Admin, entrada: PedidoDeSaida): Promise<boolean> {
  if (!ehPedidoDeOptOut(entrada.texto)) return true;

  try {
    const agora = new Date().toISOString();
    const { error } = await admin
      .from("contacts")
      .update({ is_blocked: true, blocked_reason: "stop_keyword", blocked_at: agora })
      .eq("organization_id", entrada.organizationId)
      .eq("id", entrada.contactId);

    if (error) {
      // Falhar em silêncio aqui é o pior desfecho possível do arquivo inteiro:
      // o cliente pediu para sair, o sistema não gravou, e a campanha segue
      // escrevendo. Por isso é `error` e não `warn`.
      logger.error("pos-entrada: opt-out NAO gravado — o contato segue recebendo", {
        organization_id: entrada.organizationId,
        contact_id: entrada.contactId,
        origem: entrada.origem,
        detail: error.message.slice(0, 160),
      });
      return false;
    }

    await audit({
      action: "contact.blocked",
      organizationId: entrada.organizationId,
      resourceType: "contact",
      requestId: entrada.requestId,
      metadata: { reason: "stop_keyword", contact_id: entrada.contactId, origem: entrada.origem },
    });
  } catch (err) {
    logger.error("pos-entrada: opt-out NAO gravado — o contato segue recebendo", {
      organization_id: entrada.organizationId,
      contact_id: entrada.contactId,
      origem: entrada.origem,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
    // Sem o bloqueio gravado não há o que fechar: o contato segue recebendo, e
    // fechar o negócio de quem o sistema não conseguiu proteger esconderia o
    // problema no funil em vez de deixá-lo no log.
    return false;
  }

  await fecharNegociosAbertosDeQuemPediuParar(admin, entrada);
  await encerrarDemandasAbertasDeQuemPediuParar(admin, entrada);
  return true;
}

/**
 * Motivo canônico de perda (`CANONICAL_LOST_REASONS`, migration 0513): "Pediu
 * para não receber mensagens". Não é `requested_by_customer` ("Cliente solicitou
 * cancelamento") — pedir silêncio não é cancelar (decisão do dono, doc 85).
 */
const MOTIVO_DA_PERDA_POR_OPT_OUT = "opted_out_of_messages" satisfies CanonicalLostReason;

/**
 * O DESFECHO do opt-out nas DEMANDAS (issue #3288): `encerrada_pelo_cliente`.
 *
 * Já é vocabulário fechado do banco (`demandas.desfecho`, migration 0222), ao
 * lado de `perdida` e `expirada_sem_resposta` — não pede schema novo. Antes
 * disto o opt-out fechava os CARDS (`opted_out_of_messages`), mas a demanda
 * aberta do contato seguia no Radar acumulando: em 21/10 a prospecção abriu 26
 * demandas num dia, as "derivada" sem card que ninguém vai tratar.
 */
const DESFECHO_DA_DEMANDA_POR_OPT_OUT = "encerrada_pelo_cliente" as const;

/**
 * O ATOR de todo o caminho de opt-out: a mensagem chegou pelo canal e o produto
 * agiu — não foi uma pessoa. Nomeado para que o fechamento do CARD e o da
 * DEMANDA usem a MESMA origem: duas cópias divergem na primeira vez que alguém
 * trocar o id de um lado só.
 */
const ATOR_DO_OPT_OUT = { type: "webhook_source", id: "canal-inbound" } as const;

/**
 * Quem pediu para parar não é mais uma oportunidade: o negócio aberto dele vira
 * "Perdido — Pediu para não receber mensagens". Inclusive pedido já pago — o
 * dono escolheu fechar TODO negócio aberto (opção B, não B').
 *
 * Medido em produção: os dois opt-outs de um dia bloquearam o contato um segundo
 * depois do "parar" (`contact.blocked`, sem usuário), mas o negócio ficou aberto
 * na etapa de origem até um operador arrastá-lo à mão minutos depois. Enquanto
 * isso o card seguia contando como demanda viva e sujando o radar de risco.
 *
 * Roda DEPOIS do bloqueio gravado e ANTES do nascimento do lead (o passo 2 já
 * recusa contato bloqueado, então não nasce card novo para quem acabou de sair).
 * Usa `encerraDemanda` — a mesma regra do botão "perdido" e da IA —, que é
 * idempotente, filtra `organization_id`, grava a timeline e a auditoria.
 *
 * NUNCA lança: a mensagem já entrou e o bloqueio já foi gravado; uma falha aqui
 * (funil sem etapa de perdido, por exemplo) fica no log e não derruba a ingestão.
 */
async function fecharNegociosAbertosDeQuemPediuParar(
  admin: Admin,
  entrada: PedidoDeSaida,
): Promise<void> {
  try {
    const { data, error } = await admin
      .from("crm_leads")
      .select("id")
      .eq("organization_id", entrada.organizationId)
      .eq("contact_id", entrada.contactId)
      .eq("status", "open");
    if (error) {
      logger.warn("pos-entrada: negócios do contato que pediu para parar não lidos", {
        organization_id: entrada.organizationId,
        contact_id: entrada.contactId,
        detail: error.message.slice(0, 160),
      });
      return;
    }
    for (const lead of (data ?? []) as Array<{ id: string }>) {
      try {
        await encerraDemanda(
          admin,
          {
            organization_id: entrada.organizationId,
            // `webhook_source`, como o nascimento do lead: a mensagem chegou pelo
            // canal e o produto agiu — não foi uma pessoa. A timeline traduz para
            // "sistema".
            actor: ATOR_DO_OPT_OUT,
            requestId: entrada.requestId ?? `opt-out:${entrada.conversationId}`,
          },
          {
            leadId: lead.id,
            desfecho: "lost",
            motivo: MOTIVO_DA_PERDA_POR_OPT_OUT,
            razaoNaTimeline: "O cliente pediu para não receber mais mensagens",
            payloadNaTimeline: { conversation_id: entrada.conversationId },
          },
        );
      } catch (err) {
        logger.warn("pos-entrada: negócio de quem pediu para parar não foi fechado", {
          organization_id: entrada.organizationId,
          contact_id: entrada.contactId,
          lead_id: lead.id,
          detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
        });
      }
    }
  } catch (err) {
    logger.warn("pos-entrada: fechamento dos negócios de quem pediu para parar falhou", {
      organization_id: entrada.organizationId,
      contact_id: entrada.contactId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
}

/**
 * O opt-out TAMBÉM encerra as DEMANDAS ABERTAS do contato (issue #3288).
 *
 * Fechar a conversa ou o caso só preenche o próximo passo; a demanda continuava
 * aberta. É o outro lado do mesmo buraco que o fechamento dos cards acima fecha:
 * quem pediu para parar sai do funil, mas seguia contando como demanda viva no
 * Radar e empurrando o operador a resgatar o que já acabou.
 *
 * O desfecho é `encerrada_pelo_cliente` — pedir silêncio diz que AQUELE
 * atendimento não anda mais. Passa pela MESMA porta do botão "encerrar" da tela
 * (`fn_demanda_encerrar`, `app/api/v1/demandas/[id]/route.ts:89`): o CAS de
 * revisão, a timeline e o `encerrada_por` são do banco — não se escreve
 * `fechada_em` à mão aqui, senão passa a haver duas verdades sobre o que
 * "encerrada" significa.
 *
 * Só as ABERTAS (`fechada_em is null`): demanda já encerrada não é tocada nem
 * recebe rpc — encerrar de novo pela porta dos fundos seria efeito que ninguém
 * pediu.
 *
 * `p_actor` vai `null`: a coluna referencia `auth.users` e o ator daqui é o
 * SISTEMA, não uma pessoa. A origem do encerramento fica registrada na auditoria
 * (`demanda.encerrada`, com o MESMO `ATOR_DO_OPT_OUT` do fechamento do card).
 *
 * NUNCA lança: a mensagem já entrou e o bloqueio já foi gravado; uma falha aqui
 * (demanda que mudou de revisão entre a leitura e o rpc, por exemplo) fica no
 * log e não derruba a ingestão.
 */
async function encerrarDemandasAbertasDeQuemPediuParar(
  admin: Admin,
  entrada: PedidoDeSaida,
): Promise<void> {
  try {
    const { data, error } = await admin
      .from("demandas")
      .select("id, revision")
      .eq("organization_id", entrada.organizationId)
      .eq("contact_id", entrada.contactId)
      .is("fechada_em", null);
    if (error) {
      logger.warn("pos-entrada: demandas do contato que pediu para parar não lidas", {
        organization_id: entrada.organizationId,
        contact_id: entrada.contactId,
        detail: error.message.slice(0, 160),
      });
      return;
    }
    for (const demanda of (data ?? []) as Array<{ id: string; revision: number }>) {
      try {
        const { error: encerraErro } = await admin.rpc("fn_demanda_encerrar", {
          p_org: entrada.organizationId,
          p_demanda: demanda.id,
          p_expected: demanda.revision,
          p_desfecho: DESFECHO_DA_DEMANDA_POR_OPT_OUT,
          // `null` = não foi uma pessoa: `encerrada_por` referencia `auth.users`;
          // o ator de sistema fica no audit abaixo.
          p_actor: null as unknown as string,
        });
        if (encerraErro) {
          logger.warn("pos-entrada: demanda de quem pediu para parar não encerrada", {
            organization_id: entrada.organizationId,
            contact_id: entrada.contactId,
            demanda_id: demanda.id,
            detail: encerraErro.message.slice(0, 160),
          });
          continue;
        }
        await audit({
          action: "demanda.encerrada",
          organizationId: entrada.organizationId,
          resourceType: "demanda",
          resourceId: demanda.id,
          requestId: entrada.requestId ?? `opt-out:${entrada.conversationId}`,
          metadata: {
            desfecho: DESFECHO_DA_DEMANDA_POR_OPT_OUT,
            contact_id: entrada.contactId,
            actor_type: ATOR_DO_OPT_OUT.type,
            actor_id: ATOR_DO_OPT_OUT.id,
          },
        });
      } catch (err) {
        logger.warn("pos-entrada: demanda de quem pediu para parar não encerrada", {
          organization_id: entrada.organizationId,
          contact_id: entrada.contactId,
          demanda_id: demanda.id,
          detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
        });
      }
    }
  } catch (err) {
    logger.warn("pos-entrada: encerramento das demandas de quem pediu para parar falhou", {
      organization_id: entrada.organizationId,
      contact_id: entrada.contactId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
}

/**
 * 2 · A conversa vira demanda no funil.
 *
 * `garantirLeadDaConversa` é idempotente por contato e já recusa contato
 * bloqueado — por isso o passo 1 vem antes.
 */
async function abrirDemanda(
  admin: Admin,
  entrada: EntradaDeMensagem,
  atribuicaoDaMensagem?: AtribuicaoDeAnuncio | void,
): Promise<void> {
  // Sem ID retornado pelo INSERT, ainda tentamos abrir a demanda pelo caminho
  // legado. A prova CTWA exige um ID persistido e não nasce desta alternativa.
  try {
    const nascimento = await garantirLeadDaConversa(admin, {
      organizationId: entrada.organizationId,
      contactId: entrada.contactId,
      conversationId: entrada.conversationId,
      messageId: entrada.messageId,
      nomeDoContato: entrada.nomeDoContato,
      origem: origemDoNegocioPeloCanal(entrada.canal),
      channelSessionId: entrada.channelSessionId,
      ...(atribuicaoDaMensagem ? { atribuicaoDaMensagem } : {}),
    });

    // Os DOIS desfechos viram log. Sem a linha do "não criou", o silêncio de
    // "já existia" e o de "a organização não tem funil configurado" têm a mesma
    // cara — e o segundo é falha de configuração que alguém precisa ver.
    logger.info(nascimento.criado ? "pos-entrada: lead criado" : "pos-entrada: lead nao criado", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      origem: entrada.origem,
      ...(nascimento.criado ? { lead_id: nascimento.leadId } : { motivo: nascimento.motivo }),
    });
  } catch (err) {
    logger.error("pos-entrada: nascimento do lead falhou (a mensagem entra assim mesmo)", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      origem: entrada.origem,
      error: err instanceof Error ? err.message.slice(0, 120) : "unknown",
    });
  }
}

/**
 * 3 · Acorda o agente.
 *
 * Emitir o evento NÃO faz o assistente responder: o consumidor só abre turno se
 * a organização tiver versão publicada apontando para esta sessão. Sem versão
 * publicada, o evento é gravado e nada acontece — que é o estado de quem atende
 * à mão. O que este passo conserta é a cañería, não a decisão de ligar o robô.
 *
 * O payload é o MESMO dos dois canais, campo a campo. Um payload por canal
 * faria o consumidor adivinhar de quem veio — e o consumidor é um só
 * (`lib/agent-engine/edge/crm/drain.ts`).
 *
 * ─── O MENU DE ATENDIMENTO SEM IA TEM A PALAVRA ANTES (#4594) ───────────────
 *
 * Com `settings.menu_de_atendimento.ativa === true`, o menu determinístico
 * responde a mensagem e o evento abaixo NÃO é emitido — é esta linha que faz o
 * "sem gastar token" da issue ser verdade, não uma promessa na descrição da
 * feature. O lugar é aqui, e não antes de `abrirDemanda`, porque um menu de
 * entrada é ATENDIMENTO: a conversa continua virando card no funil, do mesmo
 * jeito que quando quem responde é a IA ou uma pessoa.
 *
 * Desligado (o padrão de fábrica), `atenderMenuSemIa` lê a configuração, não
 * acha a chave e devolve `tratado: false` — uma leitura a mais por mensagem, e o
 * caminho de hoje intacto.
 *
 * Por que NÃO em `DESVIOS_DA_ENTRADA` (`lib/modulos/desvios-da-entrada.ts`): o
 * registro é para o módulo que TIRA a mensagem do caminho comercial. O menu não
 * tira — ele atende e o card do funil continua nascendo, como quando quem
 * responde é uma pessoa. Entrar no registro faria a conversa deixar de virar
 * demanda, que é justamente o que o menu não quer.
 */
async function pedirDespachoDoAgente(admin: Admin, entrada: EntradaDeMensagem): Promise<void> {
  if (!entrada.messageId) return;

  // Canal desativado pelo operador nunca acorda o agente: a entrega foi gravada
  // (quarentena), mas não gera turno, fila nem gasto. Uma ida curta, antes do
  // `emit_event` — o ponto mais barato da cadeia, comum aos canais.
  // Falha para dentro de propósito: se a leitura falhar, despacha — as
  // barreiras de baixo (drain, elegibilidade, turno) também leem o flag, e a
  // ingestão nunca pode virar 500 por causa de um passo de efeito.
  try {
    const idsOff = await idsDosCanaisDesativados(admin, entrada.organizationId);
    if (idsOff.includes(entrada.channelSessionId)) {
      logger.info("pos-entrada: canal desativado — despacho pulado", {
        organization_id: entrada.organizationId,
        conversation_id: entrada.conversationId,
        origem: entrada.origem,
      });
      return;
    }
  } catch (err) {
    logger.warn("pos-entrada: leitura de canais desativados falhou — despachando", {
      organization_id: entrada.organizationId,
      detail: err instanceof Error ? err.message.slice(0, 120) : "unknown",
    });
  }

  // O menu não lança: qualquer desfecho dele é um `tratado` booleano, e
  // `false` significa "não é comigo, siga o caminho de sempre".
  const menu = await atenderMenuSemIa(
    admin,
    {
      organizationId: entrada.organizationId,
      conversationId: entrada.conversationId,
      contactId: entrada.contactId,
      channelSessionId: entrada.channelSessionId,
      messageId: entrada.messageId,
      texto: entrada.texto,
    },
    portasDoMenu(admin, {
      organizationId: entrada.organizationId,
      conversationId: entrada.conversationId,
      contactId: entrada.contactId,
      channelSessionId: entrada.channelSessionId,
      messageId: entrada.messageId,
      texto: entrada.texto,
    }),
  );
  if (menu.tratado) {
    logger.info("pos-entrada: menu de atendimento assumiu — IA não despachada", {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      motivo: menu.motivo,
    });
    return;
  }

  const { error } = await admin.rpc("emit_event" as never, {
    p_event_type: "ai_agent.dispatch_requested",
    p_entity_kind: "message",
    p_entity_id: entrada.messageId,
    p_payload: {
      organization_id: entrada.organizationId,
      conversation_id: entrada.conversationId,
      contact_id: entrada.contactId,
      channel_session_id: entrada.channelSessionId,
      inbound_message_id: entrada.messageId,
    },
    p_metadata: { source: entrada.origem, request_id: entrada.requestId },
    p_organization_id: entrada.organizationId,
  } as never);

  if (error) {
    logger.warn("pos-entrada: emit ai_agent.dispatch_requested falhou", {
      organization_id: entrada.organizationId,
      message_id: entrada.messageId,
      origem: entrada.origem,
      detail: error.message.slice(0, 160),
    });
  }
}

/**
 * 4 · A origem de site/landing page veio junto com o texto? (#924)
 *
 * Roda ANTES de `abrirDemanda`: o card COPIA a origem do contato quando nasce
 * (ver `ROTULO_DE_ANUNCIO` em `lib/leads/nascimento-do-lead.ts`). Estampar
 * depois deixaria o card com a origem de sempre e o dado só no contato — que é
 * exatamente onde ninguém olha.
 *
 * Duas condições da decisão da #924 estão aqui, e nenhuma delas é re-medida:
 * (a) a origem vale SÓ na PRIMEIRA mensagem do contato — um link encaminhado
 * adiante não vira atribuição de quem o recebeu (o filtro roda no banco, em
 * `ehAPrimeiraMensagemDoContato`); (b) o PRIMEIRO TOQUE nunca é sobrescrito, e
 * isso continua sendo da `fn_estampar_atribuicao_de_anuncio`, não deste arquivo.
 *
 * Falha aqui é LOG, nunca exceção: a mensagem do cliente JÁ está gravada, e
 * devolver erro ao provider faria ele reenviar a mensagem. Trocar um rótulo de
 * origem faltando por uma tempestade de reentregas é um péssimo negócio.
 *
 * ─── Dois transportes para a MESMA origem ──────────────────────────────────
 *
 * `[dk1:<base64url>]` carrega as UTMs dentro do próprio texto, e `[ref:XXXXXX]`
 * carrega só um ref de seis caracteres, cujas UTMs ficaram no servidor quando a
 * rota de captura recebeu o clique. O resto — primeira mensagem, primeiro
 * toque, formato do que é gravado — é idêntico nos dois, e é por isso que eles
 * compartilham este bloco em vez de ganharem um caminho cada.
 *
 * O `[dk1:]` é tentado PRIMEIRO porque é o que não custa consulta nenhuma: ele
 * se resolve no texto. O ref só vai ao banco quando o texto não trouxe UTM.
 */
async function guardarOrigemDaPagina(
  admin: Admin,
  entrada: EntradaDeMensagem,
): Promise<AtribuicaoDeAnuncio | void> {
  // O Google também usa [ref:] e precisa atravessar TODOS os canais antes do
  // nascimento do card. Preserva a regra já existente: contato importado ou
  // antigo ainda sem atribuição pode reivindicar o clique; a RPC continua
  // protegendo o primeiro toque e o recibo continua de consumo único.
  if (!entrada.canal || entrada.canal === "whatsapp") {
    const atribuicao = entrada.atribuicaoGoogleDaMensagem === undefined
      ? await extrairEEstamparAtribuicaoGoogle(admin, entrada.organizationId, entrada.contactId, entrada.texto)
      : entrada.atribuicaoGoogleDaMensagem;
    if (atribuicao) return atribuicao;
  }
  const achada = extrairOrigemDaPagina(entrada.texto);
  // O ref não é lido no banco aqui: a leitura CONSOME o clique, e consumir um
  // clique fora da primeira mensagem o queimaria sem estampar ninguém.
  const ref = achada ? null : (PADRAO_DO_REF.exec(entrada.texto ?? "")?.[1] ?? null);
  // O caso comum: quase nenhuma mensagem traz código de página nem ref. Sem
  // código, ainda pode ser quem clicou num link rastreável e APAGOU o código ao
  // editar a mensagem — a origem sai do horário do clique, e o caso sem clique
  // pendente custa uma consulta (ver `lib/leads/origem-por-horario.ts`).
  if (!achada && !ref) {
    await casarOrigemPorHorario(admin, entrada);
    return;
  }

  try {
    // A consulta vem ANTES de qualquer escrita, e DENTRO do try: falha de
    // leitura não pode virar estampa. O `estampar` só roda depois de a
    // primeira mensagem estar confirmada.
    if (
      !(await ehAPrimeiraMensagemDoContato(
        admin,
        entrada.organizationId,
        entrada.contactId,
        entrada.messageId,
      ))
    ) {
      logger.info("pos-entrada: código de origem fora da primeira mensagem (ignorado)", {
        contactId: entrada.contactId,
        messageId: entrada.messageId,
      });
      return;
    }

    const casado =
      !achada && ref
        ? await casarClickRef(admin, entrada.organizationId, ref, entrada.contactId)
        : null;
    const utm = achada ? achada.utm : casado?.utm;
    if (!utm) {
      // Ref que não casa é sinal NOSSO que não fechou: já consumido, de outra
      // organização, ou de um clique que nunca foi gravado. Não é tráfego
      // orgânico, então vale um aviso — ao contrário da mensagem sem marcador
      // nenhum, que nem chega aqui.
      logger.warn("pos-entrada: ref da página não casou (a mensagem entra assim mesmo)", {
        contactId: entrada.contactId,
      });
      return;
    }

    // `cliqueEm` é a hora do clique gravado pelo link (só no caminho do ref):
    // é ela, e não a hora desta mensagem, que entra no `fbc` quando o clique
    // não trouxe o cookie `_fbc` do Pixel (#5391).
    const origem = {
      utm,
      capturadaEm: new Date().toISOString(),
      cliqueEm: casado?.criadoEm ?? null,
      ...(casado?.cookiesDoPixel ? { cookiesDoPixel: casado.cookiesDoPixel } : {}),
    };

    const gravou = await estamparOrigemDaPagina(admin, entrada.organizationId, entrada.contactId, origem);
    if (!gravou) {
      logger.warn("pos-entrada: origem da página NÃO gravada (a mensagem entra assim mesmo)", {
        contactId: entrada.contactId,
        utm_source: origem.utm.utm_source ?? null,
      });
      return;
    }
    logger.info("pos-entrada: origem da página gravada", {
      contactId: entrada.contactId,
      utm: Object.keys(origem.utm),
    });
  } catch (erro) {
    logger.error("pos-entrada: origem da página falhou (a mensagem entra assim mesmo)", {
      contactId: entrada.contactId,
      error: erro instanceof Error ? erro.message.slice(0, 160) : String(erro).slice(0, 160),
    });
  }
}
