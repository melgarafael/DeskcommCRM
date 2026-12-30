/**
 * Devolver o atendimento ao agente — a regra, num lugar só.
 *
 * ## O defeito que este arquivo existe para consertar
 *
 * `POST /conversations/[id]/reactivate-bot` limpava `bot_silenced_until` e
 * declarava `{ reactivated: true }`. Só que a passagem para humano tem TRÊS
 * travas, não uma, e ela soltava a mais fraca:
 *
 *   1. `contacts.force_human = true`   → `workers/ai-response-worker.ts` pula com
 *      `skip("force_human")`, `isLeadInHandoff` (harness) devolve true antes de
 *      qualquer chamada de modelo, e `before-send.ts` veta TODO envio com
 *      `(is_blocked or force_human) as stopped`;
 *   2. `conversations.assignee_kind = 'user'` → `skip("assigned_to_human")`;
 *   3. `conversations.bot_silenced_until` → a única que era limpa.
 *
 * Ninguém, em lugar nenhum do repo, escrevia `force_human = false`. Ou seja: o
 * botão de devolver o atendimento não devolvia nada, e o modo de falha era o pior
 * possível — a rota respondia sucesso e o agente ficava mudo para sempre.
 *
 * ## Por que a função e não a rota
 *
 * A tool do agente e a rota da tela precisam operar pela MESMA regra. Se a IA
 * devolvesse o atendimento por um caminho e a pessoa por outro, o sistema mentiria
 * para um dos dois — e este arquivo é justamente a prova de que isso acontece
 * quando a regra mora dentro do `route.ts`.
 *
 * `force_human` continua **irrevogável pelo agente** (a regra dura do harness):
 * quem chama isto decide devolver, e a tool que expõe esta função ao modelo é
 * marcada como capacidade de risco crítico — não entra ligada por pacote.
 *
 * ─── A trava PERMANENTE (issue 2379) ────────────────────────────────────────
 *
 * Existe uma segunda marca no contato, `contacts.ai_opt_out` (migration 0624):
 * "sempre atendimento humano". Ela é separada de `force_human` de propósito —
 * `force_human` nasce da escalação e morre aqui, e misturar os dois faria toda
 * escalação automática virar permanente.
 *
 * `ai_opt_out` é o pred que este arquivo consulta PRIMEIRO, antes de qualquer
 * escrita. Com ela ligada, devolver o comando é exatamente o gesto que a
 * operação pediu para não acontecer: a conversa ficaria com a IA de novo sem
 * ninguém decidir. Então a função recusa (`erro: "contato_sempre_humano"`) e o
 * estado volta intacto — silêncio, dono, `force_human` e autorização.
 *
 * A leitura sozinha não basta: a marca pode ser ligada entre ela e a escrita.
 * Por isso a escrita que limpa `force_human` carrega a condição `ai_opt_out =
 * false` no próprio UPDATE. Zero linhas = a marca está ligada agora, e a função
 * recusa antes de tocar em dono, silêncio ou autorização. Se um passo seguinte
 * falhar, a trava é restaurada.
 *
 * ─── A ORDEM DAS DUAS ESCRITAS (issue #6117) ────────────────────────────────
 *
 * `force_human` é a trava dura; `conversations.metadata.ia_retomada.em` é a marca
 * que tira a vez de um turno que já estava `running`
 * (`requireCurrentAutonomousTurn`, `lib/atendimento/fronteira-server.ts`). A
 * devolução solta as duas, e a ordem entre elas importa: soltar `force_human`
 * antes de gravar a marca abre uma janela em que NENHUMA das duas protege — o
 * contato já não está travado e o turno antigo ainda não perdeu a vez —, e o
 * turno que passou pela guarda antes da devolução pode gravar `force_human =
 * true` por cima da decisão de quem devolveu.
 *
 * Por isso a marca é o passo (0a), ANTES da soltura. Antes dela o turno é barrado
 * por `force_human`; depois dela, pela guarda. Não há instante em que esteja
 * solto. As duas escritas dizem o mesmo instante (`agora` é lido uma vez), e se
 * a devolução não se completa a marca é desfeita — não sobra um `ia_retomada` de
 * um fato que não aconteceu.
 *
 * Os dois caminhos passam por aqui: o botão da tela/tool e o cron
 * `handoff-devolucao` (chama esta MESMA função com `origem.automatica`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { resolveActiveLeadForContact, type LeadCandidate } from "@/lib/leads/active-lead";
import { logger } from "@/lib/logger";
import { autorizarContatoParaIA } from "@/lib/ai/elegibilidade/autorizacao";
import { RECUSA_DO_ATENDIMENTO_AUTOMATIZADO, recusouAtendimentoAutomatizado } from "@/lib/lgpd/recusa-registrada";
import { limparSetorDaIaNaDevolucao } from "@/lib/atendimento/setor-da-conversa";
import { patchDaConversa } from "@/lib/conversations/patch-da-conversa";
import {
  CHAVE_DA_RETOMADA_DA_IA,
  lerMarcaDeRetomada,
  marcaDeRetomada,
  type MarcaDeRetomada,
  type QuemDevolveu,
} from "@/lib/routing/retomada-da-ia";
import { createAdminClient } from "@/lib/supabase/admin";
import { conversaSemMensagemDireta } from "@/lib/inbox/travas-do-composer";

import { lerContinuidadeHumana, type ContinuidadeHumana } from "./continuidade";

/**
 * Os campos que TODA devolução ao automático grava na conversa, num lugar só.
 *
 * #5568: a tela já escrevia `metadata.ia_retomada`; o caminho por token e o MCP
 * só limpavam `bot_silenced_until`, e a amostra do #4714 voltava a enxergar as
 * mensagens que causaram o silêncio. A função devolve os dois campos JUNTOS para
 * que cada caminho os ponha na sua própria update, sem copiar o merge do jsonb.
 */
export function camposDaRetomadaDaConversa(
  metadata: unknown,
  por: QuemDevolveu,
  agora: Date,
): { bot_silenced_until: null; metadata: Record<string, unknown> } {
  return {
    bot_silenced_until: null,
    metadata: {
      ...(metadata && typeof metadata === "object"
        ? (metadata as Record<string, unknown>)
        : {}),
      [CHAVE_DA_RETOMADA_DA_IA]: marcaDeRetomada(por, agora),
    },
  };
}

export interface RetomadaDeps {
  /** Admin client (service role) OU client do request — os dois filtram org aqui. */
  supabase: SupabaseClient;
  organizationId: string;
  actor: Actor;
  requestId: string;
  apiTokenId?: string | null;
}

export type RetomadaFalha =
  | "conversation_not_found"
  /** Alguém assumiu a conversa entre a leitura e a escrita. */
  | "assignment_conflict"
  /** O sinal de retomada do follow-up não foi emitido — ver comentário abaixo. */
  | "resume_signal_failed"
  /**
   * Contato marcado "sempre atendimento humano" (`contacts.ai_opt_out`,
   * migration 0624 / issue 2379). NÃO é falha técnica e NÃO é corrida: é o
   * estado que a operação pediu, então o chamador loga como recusa esperada
   * (cron `handoff-devolucao`) em vez de como erro.
   */
  | "contato_sempre_humano"
  /**
   * O titular recusou o atendimento automatizado (`contacts.consent.automated_service`).
   * Recusa esperada, como a de cima: a conversa continua com a equipe.
   */
  | typeof RECUSA_DO_ATENDIMENTO_AUTOMATIZADO
  /**
   * A leitura da marca permanente falhou. Fail-closed: sem ler `ai_opt_out` não
   * dá para provar que a devolução é segura, então nada é escrito — mesmo
   * custo de um defeito de banco, e nunca o de devolver um contato que pediu
   * para ficar com humano.
   */
  | "contact_state_unreadable"
  /**
   * Conversa sem mensagem direta — o comentário público do YouTube (#5756). A IA
   * não tem por onde responder ali: o turno gastaria o modelo e o envio seria
   * recusado no adapter. Recusa esperada, antes de qualquer escrita: a conversa
   * segue calada e nenhum `ai.handoff_resolved` é emitido.
   */
  | "conversa_sem_mensagem_direta";

/**
 * De onde veio a devolução. Ausente = alguém clicou (tela ou tool do agente).
 * `automatica` = o prazo de `settings.routing.handoff_return_after_minutes`
 * venceu sem sinal humano (cron `handoff-devolucao`) — o rastro tem de dizer
 * isso, senão a linha do tempo mostra "devolvido ao agente" sem ninguém ter
 * devolvido, e quem lê procura o colega que clicou.
 */
export type OrigemDaRetomada = {
  automatica: {
    minutos: number;
    /** A frase da linha do tempo quando a volta NÃO foi por prazo vencido (a cota do plano). */
    motivo?: string;
  };
};

export type RetomadaResultado =
  | {
      ok: true;
      conversationId: string;
      /** true = já estava com o agente; a operação é idempotente. */
      jaEstavaComOAgente: boolean;
      continuidade: ContinuidadeHumana;
    }
  | { ok: false; erro: RetomadaFalha; detalhe?: string };

/** Status em que faz sentido devolver o comando ao agente (encerrada, não). */
const STATUS_REATIVAVEIS = new Set(["open", "pending", "claimed", "ai_handling"]);

interface ConversaRow {
  id: string;
  contact_id: string | null;
  status: string | null;
  assigned_to_user_id: string | null;
  assignee_kind: string | null;
  bot_silenced_until: string | null;
  metadata?: unknown;
}

export async function devolverAtendimentoAoAgente(
  deps: RetomadaDeps,
  input: {
    conversationId: string;
    origem?: OrigemDaRetomada;
    /** Dono autorizado pela rota; ausente nos chamadores automáticos. null é uma precondição. */
    expectedAssignee?: string | null;
    /**
     * Uma PESSOA devolveu (botão, encerrar com devolução, tool chamada por gente,
     * `#on` do celular): o atendimento acabou, e o setor que a IA ou uma automação
     * escolheu para ele é limpo (`limparSetorDaIaNaDevolucao`). Ausente nos
     * caminhos automáticos — o cron e a reação à derivação técnica devolvem porque
     * ninguém atendeu, e ali a necessidade classificada continua valendo.
     */
    limparClassificacaoDaIa?: boolean;
    /**
     * Cron de prazo vencido: o corte (ISO) depois do qual um sinal humano —
     * passagem, "assumir" ou mensagem que saiu — desfaz a devolução. Conferido
     * na MESMA transação que solta o dono e devolve o comando, porque o cron
     * decidiu sobre uma leitura antiga e a pessoa pode ter respondido no meio —
     * ou estar com a resposta a caminho do canal, ainda sem carimbo na conversa.
     */
    semSinalHumanoDesde?: string;
  },
): Promise<RetomadaResultado> {
  const { supabase, organizationId } = deps;

  const { data: convData, error: convErr } = await supabase
    .from("conversations")
    .select("id, contact_id, status, assigned_to_user_id, assignee_kind, bot_silenced_until, metadata")
    .eq("id", input.conversationId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (convErr) return { ok: false, erro: "conversation_not_found", detalhe: convErr.message };
  if (!convData) return { ok: false, erro: "conversation_not_found" };
  const conv = convData as unknown as ConversaRow;
  // A autorização da rota não se transfere para quem assumiu depois dela.
  // Recusa antes da primeira escrita no contato, inclusive quando estava vaga.
  if (input.expectedAssignee !== undefined && conv.assigned_to_user_id !== input.expectedAssignee) {
    return { ok: false, erro: "assignment_conflict" };
  }
  if (conversaSemMensagemDireta({ metadata: conv.metadata as Record<string, unknown> | null })) {
    logger.info("[escalacao.retomada] devolução recusada: conversa sem mensagem direta", {
      conversation_id: input.conversationId,
      origem: input.origem ? "automatica" : "manual",
    });
    return { ok: false, erro: "conversa_sem_mensagem_direta" };
  }

  // (0) A TRAVA PERMANENTE (issue 2379) — ANTES de ler continuidade e, sobretudo,
  // antes de escrever qualquer coisa. `contacts.ai_opt_out` diz que este contato
  // é de atendimento humano para sempre, e a devolução é justamente o caminho
  // que antigamente desfazia a marca sem ninguém decidir (o cron automático
  // chama esta MESMA função). Nada aqui mexe em silêncio, dono, `force_human` nem
  // autorização: o estado volta intacto e quem chamou decide o que fazer com a
  // recusa. Fail-closed na leitura: erro de banco não pode virar devolução.
  let travaEstavaLigada = false;
  if (conv.contact_id !== null) {
    const { data: contatoData, error: contatoLeituraErr } = await supabase
      .from("contacts")
      .select("ai_opt_out, force_human, consent")
      .eq("id", conv.contact_id)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (contatoLeituraErr) {
      return { ok: false, erro: "contact_state_unreadable", detalhe: contatoLeituraErr.message };
    }
    const contato = contatoData as { ai_opt_out?: boolean; force_human?: boolean; consent?: unknown } | null;
    if (contato?.ai_opt_out === true) return recusarSempreHumano(input, conv.contact_id);
    // A RECUSA DO TITULAR vale para todo chamador, clicado ou automático: quem
    // disse não ao atendimento automatizado continua com a equipe. Mesmo ponto e
    // mesma razão da marca acima — antes de qualquer escrita.
    if (recusouAtendimentoAutomatizado(contato?.consent)) {
      return recusarPorRecusaDoTitular(input, conv.contact_id);
    }
    travaEstavaLigada = contato?.force_human === true;
  }

  // (0a) A MARCA ENTRA ANTES DA TRAVA (#6117).
  //
  // A devolução é o que tira a vez de um turno que já estava `running`: a guarda
  // `requireCurrentAutonomousTurn` recusa o turno quando `metadata.ia_retomada.em`
  // é posterior ao claim do job. Só que essa marca era escrita no FIM da
  // devolução e a soltura de `force_human` (passo 0b) vinha primeiro — entre as
  // duas, o contato já não estava marcado como "sempre humano" e a conversa ainda
  // não tinha a marca nova, então o turno antigo seguia autorizado a agir e podia
  // gravar `force_human = true` por cima da decisão de quem devolveu (issue
  // #6117).
  //
  // Ordem agora: a marca PRIMEIRO, a trava depois. Em nenhum instante posterior à
  // primeira escrita o turno antigo está solto — antes da marca ele é barrado por
  // `force_human`, depois dela pela guarda. O carimbo é o mesmo que o passo (2)
  // grava: `agora` é lido uma vez só e as duas escritas dizem a mesma hora.
  //
  // A escrita da marca falhando é fatal: soltar a trava sem a marca reabriria
  // justamente a janela que este passo fecha.
  //
  // Só a NOSSA chave é gravada (#6122): o objeto lido lá em cima pode estar velho
  // — o modo "IA com o dono", o setor ou a ouvidoria gravam no mesmo jsonb entre a
  // leitura e esta escrita, e regravar o objeto inteiro apagaria a chave deles.
  const por: QuemDevolveu = input.limparClassificacaoDaIa ? "pessoa" : "automatica";
  const agora = new Date();
  const marcaDaRetomada = marcaDeRetomada(por, agora);
  const marcou = await patchDaConversa(supabase, {
    organizationId,
    conversationId: input.conversationId,
    gravar: { [CHAVE_DA_RETOMADA_DA_IA]: marcaDaRetomada },
  });
  if (!marcou.ok) {
    const detalhe = marcou.motivo === "falha" ? marcou.mensagem : "Nenhuma linha foi atualizada.";
    logger.error("[escalacao.retomada] marca da retomada não foi gravada", {
      conversation_id: input.conversationId,
      error: detalhe,
    });
    return { ok: false, erro: "assignment_conflict", detalhe };
  }

  if (conv.contact_id !== null) {
    // (0b) A trava que ninguém soltava — e condicionada ao `ai_opt_out` no MESMO
    // comando.
    // Sem esta linha as outras não servem de nada: os três guards (worker nativo,
    // harness, before-send) leem `force_human`. `ai_opt_out` é NOT NULL, então
    // `= false` é o mesmo que `is not true`.
    const { data: liberado, error: contatoErr } = await supabase
      .from("contacts")
      .update({ force_human: false })
      .eq("id", conv.contact_id)
      .eq("organization_id", organizationId)
      .eq("ai_opt_out", false)
      .select("id, consent")
      .maybeSingle();
    if (contatoErr) {
      logger.error("[escalacao.retomada] force_human não foi limpo", {
        conversation_id: input.conversationId,
        error: contatoErr.message,
      });
      // A trava não saiu, então a devolução não aconteceu: a marca também volta.
      await restaurarMarcaDaRetomada(deps, conv, marcaDaRetomada);
      return { ok: false, erro: "assignment_conflict", detalhe: contatoErr.message };
    }
    // Zero linhas: a marca foi ligada depois da leitura acima. Nada mais é escrito.
    if (!liberado) {
      await restaurarMarcaDaRetomada(deps, conv, marcaDaRetomada);
      return recusarSempreHumano(input, conv.contact_id);
    }
    // A recusa pode ter sido registrada depois da leitura lá de cima. A linha que
    // a escrita devolve é a de AGORA: havendo recusa, a trava volta (quem registra
    // a recusa também a liga) e nada mais é escrito.
    if (recusouAtendimentoAutomatizado((liberado as { consent?: unknown }).consent)) {
      await restaurarTrava(deps, conv.contact_id, true);
      await restaurarMarcaDaRetomada(deps, conv, marcaDaRetomada);
      return recusarPorRecusaDoTitular(input, conv.contact_id);
    }
  }

  const jaEstavaComOAgente =
    conv.assigned_to_user_id === null &&
    conv.bot_silenced_until === null &&
    conv.assignee_kind !== "user";

  // A continuidade é lida ANTES de mexer em qualquer coisa: depois da devolução o
  // chamado pode ser fechado por outro caminho e o rastro do que a pessoa fez
  // ficaria mais pobre justamente no momento em que ele importa.
  const continuidade = await lerContinuidadeHumana(
    supabase,
    organizationId,
    input.conversationId,
  );

  // (1) Solta somente o dono que a rota autorizou. A RPC compara sob lock
  // da linha; perder a comparação retorna SETOF vazio, sem erro SQL. A ausência
  // desse recibo também recusa antes dos efeitos de retomada. Cron/tool sem
  // precondição explícita conservam o contrato de liberação anterior.
  const corte = input.semSinalHumanoDesde;
  if (corte !== undefined) {
    // Prazo vencido: os passos (1) e (2) numa transação só (migration 9698), com
    // dono, relógios e `messages` conferidos sob o lock da linha. `false` = a
    // conversa mudou depois da varredura, ou alguém está respondendo agora.
    const { data: devolveu, error: devolucaoErr } = await supabase.rpc("fn_conversation_return_to_ai", {
      p_organization_id: organizationId,
      p_conversation_id: input.conversationId,
      p_expected_assignee: conv.assigned_to_user_id,
      p_sem_sinal_humano_desde: corte,
      // A mesma marca do passo (0a): a função a regrava dentro da transação.
      p_retomada: marcaDaRetomada,
    });
    if (devolucaoErr || devolveu !== true) {
      await restaurarTrava(deps, conv.contact_id, travaEstavaLigada);
      await restaurarMarcaDaRetomada(deps, conv, marcaDaRetomada);
      return {
        ok: false,
        erro: "assignment_conflict",
        ...(devolucaoErr ? { detalhe: devolucaoErr.message } : {}),
      };
    }
  } else if (conv.assigned_to_user_id !== null) {
    const exigeDono = input.expectedAssignee !== undefined;
    const { data: liberadas, error: releaseErr } = await supabase.rpc("fn_conversation_assign", {
      p_organization_id: organizationId,
      p_conversation_id: input.conversationId,
      p_to_user_id: null,
      p_reason: "release",
      p_expected_assignee: exigeDono ? input.expectedAssignee : null,
      p_enforce_expected: exigeDono,
    });
    const recibo = Array.isArray(liberadas) && liberadas.length === 1 &&
      (liberadas[0] as { id?: unknown } | null)?.id === input.conversationId;
    if (releaseErr || (exigeDono && !recibo)) {
      await restaurarTrava(deps, conv.contact_id, travaEstavaLigada);
      await restaurarMarcaDaRetomada(deps, conv, marcaDaRetomada);
      return { ok: false, erro: "assignment_conflict", ...(releaseErr ? { detalhe: releaseErr.message } : {}) };
    }
  }

  // (2) Devolve o comando. `assignee_kind='ai'` exige `assigned_to_user_id is
  // null` (CHECK conversations_assignee_kind_coherence) — o filtro `.is(...)` é o
  // guarda otimista: se alguém assumiu entre o release e aqui, 0 linhas e a gente
  // reporta o conflito em vez de estourar a constraint.
  if (corte === undefined) {
    const proximoStatus = STATUS_REATIVAVEIS.has(conv.status ?? "")
      ? "ai_handling"
      : (conv.status ?? "open");
    // A marca que segura a distribuição automática enquanto a IA atende e a
    // conversa não passa para humano de novo (`lib/routing/retomada-da-ia.ts`).
    // Na MESMA escrita da devolução: gravada depois, um "oi" do cliente no meio
    // já pediria — e ganharia — a distribuição. `camposDaRetomadaDaConversa` é a
    // regra única que o token e o MCP também usam (#5568). Reusa o `por`/`agora`
    // do passo (0a) de propósito: a marca foi escrita lá, e uma segunda hora aqui
    // só faria a devolução dizer dois instantes diferentes (#6117).
    const camposDaRetomada = camposDaRetomadaDaConversa(conv.metadata, por, agora);
    const { data: atualizada, error: updErr } = await supabase
      .from("conversations")
      .update({
        ...camposDaRetomada,
        last_handoff_at: null,
        last_handoff_reason: null,
        assignee_kind: "ai",
        status: proximoStatus,
        status_changed_at: new Date().toISOString(),
      })
      .eq("id", input.conversationId)
      .eq("organization_id", organizationId)
      .is("assigned_to_user_id", null)
      .select("id")
      .maybeSingle();
    if (updErr || !atualizada) {
      await restaurarTrava(deps, conv.contact_id, travaEstavaLigada);
      await restaurarMarcaDaRetomada(deps, conv, marcaDaRetomada);
      return updErr
        ? { ok: false, erro: "assignment_conflict", detalhe: updErr.message }
        : { ok: false, erro: "assignment_conflict" };
    }
  }

  // (3b) ELEGIBILIDADE: devolver o atendimento à IA é uma decisão humana
  // explícita — no gate `allowlist`, é ela que RE-AUTORIZA o contato. Sem isto,
  // o botão "devolver ao automático" apagaria as três travas de handoff e a IA
  // continuaria muda, porque `contacts.ai_authorized_at` seguiria nulo/expirado.
  if (conv.contact_id !== null) {
    await autorizarContatoParaIA(supabase, {
      organizationId,
      contactId: conv.contact_id,
      // A automática entra como regra de automação — é o que ela é — e não
      // como "manual": `ai_authorized_reason` é lido por quem investiga por
      // que a IA voltou a falar com um contato.
      reason: input.origem ? "automacao:devolucao_apos_prazo" : "retomada_manual",
    });
  }

  // (3c) A PASSAGEM SE FECHA. O episódio acabou sem ninguém assumir — e é isso
  // que `reconhecido_em` preenchido COM `reconhecido_por` nulo significa.
  //
  // Sem esta chamada o dedup do aviso impede a PRÓXIMA passagem de nascer: o
  // aviso daquela conversa continua `open`, o motor o trata como episódio vivo,
  // e o cliente que pedir um atendente de novo não gera aviso nenhum.
  //
  // `fn_passagem_devolvida` e não um `update` daqui: a policy da tabela é `for
  // select` apenas, então o client de sessão não tem `update` — de propósito,
  // para que ninguém reescreva um fato. Falha aqui NÃO derruba a devolução: o
  // comando já voltou para a IA, e um aviso que sobra é recuperável pela tela.
  const { error: passagemErr } = await supabase.rpc("fn_passagem_devolvida", {
    p_organization_id: organizationId,
    p_conversation_id: input.conversationId,
  });
  if (passagemErr) {
    logger.warn("[escalacao.retomada] passagem não foi fechada", {
      conversation_id: input.conversationId,
      error: passagemErr.message,
    });
  }

  // (3d) A CLASSIFICAÇÃO DO ATENDIMENTO QUE ACABOU (só quando uma PESSOA devolve).
  // O setor que a IA/automação escolheu era da necessidade daquele atendimento; a
  // próxima passagem precisa ser classificada pelo assunto novo. Setor escolhido
  // por pessoa fica. A leitura do módulo vai pelo cliente de serviço
  // (`platform_config` só é legível por ele); a escrita na conversa, pelo cliente
  // de quem devolveu. Falha aqui NÃO derruba a devolução: o comando já voltou.
  if (input.limparClassificacaoDaIa) {
    try {
      const limpeza = await limparSetorDaIaNaDevolucao({
        db: supabase,
        admin: createAdminClient(),
        organizationId,
        conversationId: input.conversationId,
        ator: {
          tipo: deps.actor.type === "user" ? "user" : "automacao",
          userId: deps.actor.type === "user" ? deps.actor.id : null,
          apiTokenId: deps.apiTokenId ?? null,
        },
        requestId: deps.requestId,
      });
      if (!limpeza.limpou && limpeza.motivo === "falha") {
        logger.warn("[escalacao.retomada] setor da IA não foi limpo", {
          conversation_id: input.conversationId,
          detalhe: limpeza.mensagem,
        });
      }
    } catch (erro) {
      logger.warn("[escalacao.retomada] limpeza do setor da IA lançou", {
        conversation_id: input.conversationId,
        erro: erro instanceof Error ? erro.message : String(erro),
      });
    }
  }

  // (4) Sinal durável de fim do episódio. AWAITED, não fire-and-forget, pela
  // mesma razão que a rota original documentava: é o ÚNICO produtor do sinal que
  // retoma um follow-up pausado por passagem a humano (lib/followup/reactivity.ts).
  // Perder aqui órfã o enrollment para sempre.
  const { error: emitErr } = await supabase.rpc("emit_event", {
    p_event_type: "ai.handoff_resolved",
    p_entity_kind: "conversation",
    p_entity_id: input.conversationId,
    p_payload: {
      conversation_id: input.conversationId,
      contact_id: conv.contact_id,
      organization_id: organizationId,
    },
    p_metadata: { source: "escalacao.retomada", request_id: deps.requestId },
    p_organization_id: organizationId,
  });
  if (emitErr) {
    return { ok: false, erro: "resume_signal_failed", detalhe: emitErr.message };
  }

  // (5) O input estruturado que a IA lê para retomar (invariante 2 da doutrina).
  if (conv.contact_id !== null && continuidade.houveAtendimentoHumano) {
    // Pelo cliente de serviço: a memória durável do lead é escrita só pelo servidor.
    await gravarCheckpointDeRetomada(createAdminClient(), organizationId, conv.contact_id, continuidade);
  }

  // (6) Passagem de atendimento é evento de vida do negócio — a ida já emitia
  // `handoff_triggered` e a volta não emitia nada, então a linha do tempo mostrava
  // o cliente saindo para uma pessoa e nunca voltando.
  if (conv.contact_id !== null) {
    await emitirAtividadeDeRetomada(
      deps,
      conv.contact_id,
      input.conversationId,
      continuidade,
      input.origem,
    );
  }

  await audit({
    action: "ai.reactivated_by_agent",
    actorUserId: deps.actor.type === "user" ? deps.actor.id : null,
    actorApiTokenId: deps.apiTokenId ?? null,
    organizationId,
    resourceType: "conversation",
    resourceId: input.conversationId,
    requestId: deps.requestId,
    metadata: {
      actor_type: deps.actor.type,
      houve_atendimento_humano: continuidade.houveAtendimentoHumano,
      decisoes: continuidade.decisoes.length,
      notas: continuidade.notas.length,
      ...(input.origem ? { automatica: true, apos_minutos: input.origem.automatica.minutos } : {}),
    },
  });

  return { ok: true, conversationId: input.conversationId, jaEstavaComOAgente, continuidade };
}

function recusarSempreHumano(
  input: { conversationId: string; origem?: OrigemDaRetomada },
  contactId: string,
): RetomadaResultado {
  logger.info("[escalacao.retomada] devolução recusada: contato é sempre atendimento humano", {
    conversation_id: input.conversationId,
    contact_id: contactId,
    origem: input.origem ? "automatica" : "manual",
  });
  return { ok: false, erro: "contato_sempre_humano" };
}

function recusarPorRecusaDoTitular(
  input: { conversationId: string; origem?: OrigemDaRetomada },
  contactId: string,
): RetomadaResultado {
  logger.info("[escalacao.retomada] devolução recusada: o titular recusou o atendimento automatizado", {
    conversation_id: input.conversationId,
    contact_id: contactId,
    origem: input.origem ? "automatica" : "manual",
  });
  return { ok: false, erro: RECUSA_DO_ATENDIMENTO_AUTOMATIZADO };
}

/**
 * A devolução falhou depois de limpar `force_human`: a trava volta ao que era.
 * Devolver metade (conversa com humano e contato destravado) é pior que não
 * devolver. Falha aqui só loga — o erro original é o que o chamador precisa ver.
 */
async function restaurarTrava(
  deps: RetomadaDeps,
  contactId: string | null,
  estavaLigada: boolean,
): Promise<void> {
  if (contactId === null || !estavaLigada) return;
  const { error } = await deps.supabase
    .from("contacts")
    .update({ force_human: true })
    .eq("id", contactId)
    .eq("organization_id", deps.organizationId);
  if (error) {
    logger.error("[escalacao.retomada] force_human não foi restaurado após falha", {
      contact_id: contactId,
      error: error.message,
    });
  }
}

/**
 * O par da restauração acima para a marca do passo (0a) (#6117).
 *
 * A marca entra antes de soltar `force_human`, então TODA recusa posterior a ela
 * — `ai_opt_out` ligado na corrida, erro de banco, dono que não saiu — precisa
 * tirá-la: um `ia_retomada` de uma devolução que não aconteceu seguraria a
 * distribuição daquela conversa e revogaria turnos por um fato que não existiu.
 *
 * A escrita é da CHAVE, não do objeto (`patchDaConversa`, #6122): só
 * `ia_retomada` muda, e o que outros módulos gravaram no mesmo jsonb no meio da
 * corrida fica — o modo "IA com o dono" liga uma chave ali. Devolver o objeto
 * lido no começo apagaria a escritura alheia — foi o que `tests/invariants/
 * handoff-devolucao-confere-resposta-em-voo.test.ts` pegou.
 *
 * A trava contra desfazer a marca de OUTRA devolução é o `em` relido logo antes.
 */
async function restaurarMarcaDaRetomada(
  deps: RetomadaDeps,
  conv: ConversaRow,
  marca: MarcaDeRetomada,
): Promise<void> {
  const falhou = (error: { message: string }) =>
    logger.error("[escalacao.retomada] marca da retomada não foi desfeita após falha", {
      conversation_id: conv.id,
      error: error.message,
    });

  const { data: atual, error: leituraErr } = await deps.supabase
    .from("conversations")
    .select("metadata")
    .eq("id", conv.id)
    .eq("organization_id", deps.organizationId)
    .maybeSingle();
  if (leituraErr) return falhou(leituraErr);
  if (atual === null) return;

  if (lerMarcaDeRetomada((atual as { metadata?: unknown }).metadata)?.em !== marca.em) return;

  // Havia uma marca antes desta devolução? Ela volta — o estado é o de antes.
  const anterior = lerMarcaDeRetomada(conv.metadata);
  // ponytail: a conferência do `em` é a releitura acima, não o UPDATE — o
  // `exigir` de `fn_conversation_patch` só compara colunas, não chaves do jsonb.
  // Sobra a janela entre a releitura e esta escrita: uma devolução concorrente
  // que grave a marca dela ali tem a marca desfeita. Fechar pede um `exigir` por
  // chave do metadata na função, se a corrida aparecer medida.
  const desfeita = await patchDaConversa(deps.supabase, {
    organizationId: deps.organizationId,
    conversationId: conv.id,
    ...(anterior === null
      ? { remover: [CHAVE_DA_RETOMADA_DA_IA] }
      : { gravar: { [CHAVE_DA_RETOMADA_DA_IA]: anterior } }),
  });
  if (!desfeita.ok && desfeita.motivo === "falha") falhou({ message: desfeita.mensagem });
}

/**
 * O texto do que a pessoa fez entra na memória durável do lead.
 *
 * Escolhido em vez de uma tabela nova porque `lead_checkpoints` já É o lugar onde
 * o agente busca contexto na abertura de TODO turno (`latestCheckpoint` →
 * `ritualBlocks` → bloco "Resumo acumulado da conversa"). Criar uma superfície
 * paralela exigiria um leitor novo no motor, e uma peça que só o autor sabe
 * consultar é ilha — a doutrina do sistema vivo é exatamente contra isso.
 *
 * O resumo é ACRESCENTADO ao anterior, nunca substituído: sobrescrever apagaria o
 * histórico da conversa justamente para contar um pedaço dela.
 */
async function gravarCheckpointDeRetomada(
  supabase: SupabaseClient,
  organizationId: string,
  contactId: string,
  continuidade: ContinuidadeHumana,
): Promise<void> {
  const { data: anteriorData } = await supabase
    .from("lead_checkpoints")
    .select("commitments, objections, next_action, rolling_summary")
    .eq("organization_id", organizationId)
    .eq("contact_id", contactId)
    .order("seq", { ascending: false })
    .limit(1)
    .maybeSingle();
  const anterior = (anteriorData ?? null) as {
    commitments: unknown;
    objections: unknown;
    next_action: string | null;
    rolling_summary: string | null;
  } | null;

  const acumulado = (anterior?.rolling_summary ?? "").trim();
  const { error } = await supabase.from("lead_checkpoints").insert({
    organization_id: organizationId,
    contact_id: contactId,
    // Não nasceu de um run do agente — a pessoa é que devolveu o atendimento.
    job_id: null,
    commitments: anterior?.commitments ?? [],
    objections: anterior?.objections ?? [],
    next_action: continuidade.pendenciaComOCliente ?? anterior?.next_action ?? null,
    rolling_summary:
      acumulado === "" ? continuidade.resumo : `${acumulado}\n\n${continuidade.resumo}`,
  });
  if (error) {
    // Sem o checkpoint o agente volta CEGO — isso é degradação de verdade, e
    // silenciar aqui reproduziria o defeito que este arquivo conserta.
    logger.error("[escalacao.retomada] checkpoint de retomada não foi gravado", {
      contact_id: contactId,
      error: error.message,
    });
  }
}

/** A volta na linha do tempo do negócio. Fire-and-forget: timeline não derruba operação. */
async function emitirAtividadeDeRetomada(
  deps: RetomadaDeps,
  contactId: string,
  conversationId: string,
  continuidade: ContinuidadeHumana,
  origem?: OrigemDaRetomada,
): Promise<void> {
  const { data: leadsData } = await deps.supabase
    .from("crm_leads")
    .select("id, organization_id, pipeline_id, status, last_activity_at, created_at")
    .eq("organization_id", deps.organizationId)
    .eq("contact_id", contactId);
  const { data: defaultPipeline } = await deps.supabase
    .from("crm_pipelines")
    .select("id")
    .eq("organization_id", deps.organizationId)
    .eq("is_default", true)
    .eq("is_archived", false)
    .limit(1)
    .maybeSingle();

  const alvo = resolveActiveLeadForContact((leadsData ?? []) as LeadCandidate[], {
    defaultPipelineId: (defaultPipeline as { id: string } | null)?.id ?? null,
  });
  if (!alvo.routed) return;

  const resultado = await emitLeadActivity(deps.supabase, {
    organizationId: deps.organizationId,
    leadId: alvo.leadId,
    contactId,
    type: "handoff_resolved",
    sourceModule: "escalacao.retomada",
    sourceId: conversationId,
    actor: deps.actor,
    reason: origem
      ? (origem.automatica.motivo ??
        `Atendimento devolvido ao agente automaticamente após ${origem.automatica.minutos} min sem resposta da equipe`)
      : continuidade.houveAtendimentoHumano
        ? "Atendimento devolvido ao agente com o registro do que a equipe decidiu"
        : "Atendimento devolvido ao agente",
    payload: {
      conversation_id: conversationId,
      decisoes: continuidade.decisoes.length,
      notas: continuidade.notas.length,
      ...(origem ? { automatica: true, apos_minutos: origem.automatica.minutos } : {}),
    },
  });
  if (!resultado.ok) {
    logger.warn("[escalacao.retomada] atividade da volta não foi gravada", {
      conversation_id: conversationId,
      error: resultado.error,
    });
  }
}
