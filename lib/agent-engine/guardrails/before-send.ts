import { afirmaQueMarcouUk, anunciaVerificacaoDeAgendaUk } from './ucraniano';
import { comercialExigeHumano, contemAssuntoComercialNaSaida, restricaoComercialBarra, trechoComercialNaSaida } from '@/lib/escalacao/assunto-comercial';
import { assertAgentOperationPg, type AgentOperationContext } from '@/lib/ai/agents/operation';
import { assertApprovedReplyPg, type ApprovedReplyContext } from '@/lib/ai/replies/delivery';
import { assertMeetingDeliveryPg, type MeetingDeliveryContext } from '@/lib/agenda/meet-delivery';
/**
 * Cadeia de guardrails `before_send` (F2-13; edge-contract §2, blueprint 5.2) — o
 * seam determinístico entre a decisão do modelo (tool `send_message`) e o canal.
 * Estilo exit-2 do Claude Code: cada gate pode VETAR e a razão volta AO MODELO
 * como erro instrutivo (o modelo a vê no turno seguinte); só se TODOS passarem a
 * mensagem alcança o `ChannelAdapter` (e, por baixo, o sink idempotente F2-06).
 *
 * Ordem FINAL v6 (DECLARATIVA + VERSIONADA — `BEFORE_SEND_GATES`/`BEFORE_SEND_CHAIN_VERSION`,
 * F4-08/F4-09): (1) stop/opt-out — irrevogável; (2) lgpd — anonimização/base legal de
 * prospecção (F4-09); (3) anti-ban (janela/throttle/warm-up/caps — F2-11); (3.5) janela de
 * atendimento; (4) spinning (F2-12); (5) promise determinística (F4-01); (6) promise
 * semântica (F4-02); (6.5) case promise — anti-alucinação de casos humanos (spec 15 §10.2,
 * Wave 4); (6.7) internal_vocabulary — vazamento de vocabulário interno ao cliente
 * (`docs/doctrine/separacao-fala-e-operacao.md`); (6.93) horario_da_agenda — dia+horário
 * escrito ao cliente só sai se a agenda o devolveu neste turno (#3596); (6.95)
 * registro_sem_efeito — "já registrei seu interesse" só sai com a escrita de registro tendo
 * produzido efeito no turno (#3333);
 * (7) disclosure
 * (F4-05). A ordem é código-constante DE PROPÓSITO, não config de
 * runtime: "stop primeiro" é invariante de segurança (regra dura nº 2) e mudar a ordem sem
 * bumpar a versão quebra o CI — deixá-la mutável em disco seria um footgun.
 *
 * ⚠️ Nota de 2026-07-28: a frase acima descrevia um guarda que **não existia**. Medido —
 * `BEFORE_SEND_CHAIN_VERSION` e `BEFORE_SEND_GATES` só apareciam neste arquivo, e nenhum
 * teste os referenciava. Agora existe: `tests/unit/before-send-chain-shape.test.ts`, que
 * trava ordem, tamanho, versão e unicidade. Ao mudar a cadeia de propósito, ele vermelha
 * PRIMEIRO — é o sinal de que a mudança foi vista, e não presumida. Cada gate
 * AVALIADO por tentativa vira registro estruturado de auditoria (gate + veredito + código)
 * pelo logger de obs/ E linha durável em `before_send_traces` (exportável por run — o
 * comando `pnpm audit:run`, acceptance 3).
 *
 * SERIALIZAÇÃO por número (INBOX-008): o read-then-act (ler estado de pacing/copies
 * → decidir → enviar → registrar) roda sob `pg_advisory_xact_lock(hashtext(
 * channel_session_id))` numa transação dedicada. Dois workers no MESMO número não
 * leem cap-1 ambos e estouram o cap em 1 (nem enviam copy duplicada): o segundo
 * espera o lock, relê o estado JÁ com o envio do primeiro contabilizado e veta.
 * O `channel.send` (POST ao CRM) roda na sua PRÓPRIA conexão/tx — o advisory lock
 * do nosso client serializa os concorrentes enquanto ele acontece.
 * ponytail: o lock fica retido durante o POST ao CRM (bounded por CRM_MCP_TIMEOUT_MS)
 * — aceitável no volume do MVP (throttle já espaça o número); se um número virar
 * gargalo, o upgrade é reservar o slot antes do POST e reconciliar no watchdog.
 */
import type pg from 'pg';
import type { ChannelSendResult } from '../channel-adapter';

import type { Logger } from '../obs/logger';
import { emitVetoActivity } from '@/lib/leads/veto-activity';
import type { Queryable } from '../queue/queue';
import { decidePacing } from '../pacing/engine';
import type { PacingState } from '../pacing/engine';
import type { PacingKnobs } from '../pacing/defaults';
import { loadChannelKnobs, loadPacingState, recordSend } from '../pacing/store';
import { decideSpinning } from '../spinning/engine';
import type { RecentCopy } from '../spinning/engine';
import { loadRecentCopies, loadSpinningKnobs, recordCopy } from '../spinning/store';
import type { SpinningKnobs } from '../spinning/defaults';
import { decidePromise } from './promise/engine';
import { loadPromiseTable } from './promise/table';
import type { PromiseTable } from './promise/table';
import { renderSemanticPromiseVeto } from './promise/semantic';
import type { PromiseClassification } from './promise/semantic';
import {
  bodyContainsDisclosure,
  countPriorAcceptedSends,
  loadDisclosureTemplate,
  prependDisclosure,
} from './disclosure/template';
import type { DisclosureMode } from './disclosure/template';
import { escalateLgpdVeto, isLegalBasisValid } from './lgpd/legal-basis';
import type { LgpdInput } from './lgpd/legal-basis';
import { detectHumanHandoffPromise, detectHumanPromise } from './human-promise';
import { detectarPromessaDeRetornoDoAssistente } from './retorno-do-assistente';
import { detectarAfirmacaoDeRegistro } from './registro-sem-efeito';
import type { EfeitoDasEscrituras, LeituraDoEfeito } from '@/lib/ai/runtime/efeito-das-escritas';
import { detectarVazamentoInterno, renderVetoDeVazamento } from './vazamento-interno';
import { detectarAfirmacaoClinica, renderVetoDeAfirmacaoClinica } from './afirmacao-clinica';
// Teto de respostas automáticas por CONVERSA (#4590). Mora em `agent/` porque a
// conta é por atendimento, não por número: pacing e spinning já medem o número.
import {
  CODIGO_DO_TETO_DE_RESPOSTAS,
  carregarRespostasDaConversa,
  tetoDeRespostasGate,
} from '../agent/teto-de-respostas';
import type { RespostasDaConversa, TetoDeRespostasArmado } from '../agent/teto-de-respostas';
// Interlocutor automático (#4590, item 2): o outro lado é um robô. Mora em
// `agent/` pelo mesmo motivo do teto — a leitura é da CONVERSA, não do número.
import {
  CODIGO_DO_INTERLOCUTOR_AUTOMATICO,
  carregarQuadroDoInterlocutor,
  interlocutorAutomaticoGate,
} from '../agent/interlocutor-automatico';
import type { QuadroDoInterlocutor } from '../agent/interlocutor-automatico';
// Conversa sem propósito: a mensagem recebida não tem intenção real de atendimento.
// Mora em `agent/` pelo mesmo motivo das duas irmãs — a conta é da CONVERSA.
import {
  carregarSemPropositoDaConversa,
  semPropositoGate,
} from '../agent/conversa-sem-proposito';
import type { SemPropositoDaConversa } from '../agent/conversa-sem-proposito';
// Limite de resposta que a REDE impõe (A21, TikTok: 48 h, 10 mensagens, 2 para a
// equipe). Mora ao lado do teto vizinho, pelo mesmo motivo: a conta é da conversa.
import {
  carregarLimiteDaRede,
  limiteDaRedeGate,
  type LimiteDaRedeDoEnvio,
} from '../agent/limite-da-rede';
// Módulo PURO de propósito (`capabilities`, não `index`): o seam não arrasta o
// adapter — e com ele o cliente HTTP do canal — para dentro do worker.
import { capabilitiesOf, DEFAULT_CHANNEL_PROVIDER, notaDeVozDoCanal } from '@/lib/channels/capabilities';
import { isWindowOpen } from './messaging-window';
import type { ChannelProvider, NotaDeVoz } from '@/lib/channels/capabilities';
import { aplicarAjustesDeEstilo, lerAjustesDeEstiloDaOrg } from './ajustes-de-estilo-da-org';
import type { AjusteDeEstilo, LeituraDosAjustes } from './ajustes-de-estilo-da-org';
import { renderVetoDeAfirmacao, type ConferenciaDeFato } from './factual-claim';
// A régua de contato interno (#2353) na forma SQL — o `stop` deste arquivo é o
// segundo caminho de envio que não passa pelo gate de elegibilidade, e é ele que
// barra o texto FIXO do worker e o modelo aprovado.
import { sqlContatoInterno } from '@/lib/contacts/tags-internas';
import { avaliarHorarios, type HorariosDaAgenda } from './horario-da-agenda';
import { concessoesSemLastro, renderVetoDeConcessaoSemLastro, type LastroComercial } from './lastro-comercial';

/** O que os gates enxergam — carregado UMA vez sob o lock, por tentativa de envio. */
export interface GateContext {
  now: Date;
  /** corpo candidato (para o gate de spinning). */
  body: string;
  /**
   * A CHAVE da trava de repetição quando ela NÃO é o `body` (#5475).
   *
   * Presente = o passo sai como ÁUDIO: mensagem de VOZ, sem legenda, então o
   * `body` do passo não chega ao cliente e julgar por ele vetava o áudio por um
   * texto que ninguém recebeu. A chave passa a ser o ARQUIVO que sai
   * (`chaveDaCopia`, em `spinning/chave-da-copia.ts`): áudios diferentes com o
   * mesmo texto não colidem, e o MESMO áudio reenviado continua vetado. O
   * `body` segue sendo o corpo enviado e o insumo de TODOS os outros gates.
   *
   * Ausente = `body` — todos os caminhos de texto e os de mídia COM legenda
   * (imagem, vídeo, documento) ficam byte a byte como antes.
   */
  chaveDeRepeticao?: string;
  /**
   * STOP irrevogável: `contacts.is_blocked` OR `contacts.force_human`, lidos DIRETO da
   * fonte (mesmo banco pós-fusão — não existe mais cache) SOB o lock desta tentativa,
   * OR o sinal lido no `get_lead_context` deste turno.
   */
  optedOut: boolean;
  /**
   * POR QUE o `stop` vale, quando `optedOut` é true por leitura da FONTE (#2353):
   * `contato_bloqueado` (bloqueio/opt-out), `contato_interno` (o contato tem uma
   * etiqueta da lista interna da organização — o mesmo veto, e por isso o mesmo
   * gate, mas o motivo NÃO é opt-out e não pode sair rotulado como se fosse) ou
   * `atendimento_com_humano` (#3310: SÓ o `force_human` — a conversa foi passada
   * para a equipe, e o contato não pediu para sair). `undefined` = o chamador não disse (ctx montado à mão por teste e
   * preview, ou o opt-out veio de `optedOutThisTurn`): o veto sai com o código e o
   * texto de sempre.
   */
  motivoDoStop?: MotivoDoStop;
  /**
   * Canal desta tentativa. Nenhum gate pergunta QUEM é o provider (invariante 1
   * de `docs/doctrine/restricao-de-canal.md`) — só o entrega a `capabilitiesOf`
   * para perguntar o que o canal permite.
   */
  provider: ChannelProvider;
  /**
   * Insumo da janela de 24h. Guardamos o CARIMBO, não o veredito: a janela é
   * derivada (ver `messaging-window.ts`), e passar um booleano já decidido faria o
   * gate confiar numa conta feita em outro lugar, em outro instante.
   *
   * **OPCIONAL de propósito, diferente de `provider`** — e a razão não é conveniência.
   * Ausente vale `lastInboundAt: null`, que a janela lê como FECHADA: um chamador que
   * esqueça o campo produz VETOS visíveis, não envios errados silenciosos. `provider`
   * não tinha default seguro (qualquer escolha mente sobre metade dos canais), então
   * lá a obrigatoriedade se paga; aqui o default é a direção segura, e mantê-lo
   * opcional evita tocar num invariante congelado só para satisfazer o compilador.
   */
  messagingWindow?: {
    /** `conversations.last_inbound_at`. `null` = contato nunca escreveu. */
    lastInboundAt: Date | null;
    /**
     * Esta tentativa é um TEMPLATE aprovado? Fora da janela, template é
     * exatamente o que a plataforma permite — então o gate passa.
     *
     * Só ESTE gate muda; `stop`, `lgpd`, `pacing` e os demais continuam valendo.
     * Sem esta flag haveria só duas saídas, ambas erradas: o `send_template`
     * seria vetado pelo gate que ele existe para resolver, ou pularia a cadeia
     * inteira — e aí template viraria bypass de opt-out, LGPD e horário.
     */
    isTemplate?: boolean;
  };
  pacing: {
    knobs: PacingKnobs;
    state: PacingState;
    crmDailyLimit: number | null;
    rng?: () => number;
    /**
     * Este envio é RESPOSTA a uma mensagem recebida, ou disparo/retomada?
     *
     * ⚠️ OMITIDO = disparo (janela `window*`, 7h-22h). É o default que mantém
     * todo chamador que não conhece a 0495 no comportamento antigo, e é a
     * direção segura: quem esquece o campo continua preso ao horário comercial
     * em vez de abrir o número às 3h.
     *
     * O `inbound_turn` (cliente escreveu) e o `case_reply_turn` passam `true` e leem
     * `resposta*`. O disparo em massa NÃO passa por este gate — ele usa
     * `decidePacing` direto (`lib/prospecting/worker.ts`) — então o valor aqui
     * só distingue resposta de retomada por follow-up.
     */
    resposta?: boolean;
    /**
     * Este envio é a 1ª mensagem a uma pessoa nova (abordagem)? Só o canal com
     * `tetoSoAbordagem` ligado lê o campo (#3851): ligado, o teto conta e barra
     * a abordagem e deixa passar o follow-up de quem já foi abordado.
     *
     * Omitido = `true` (conservador) no motor. O runner declara só com a opção
     * ligada (consulta o `send_ledger` DESTE número) ou na resposta (`false`);
     * a ausência do dado nunca vira "pessoa já abordada" e abre o teto.
     */
    abordagem?: boolean;
  };
  spinning: {
    knobs: SpinningKnobs;
    window: RecentCopy[];
  };
  /**
   * Teto de respostas automáticas por CONVERSA numa janela (#4590) — o único
   * gate que conta QUANTAS respostas este atendimento já recebeu.
   *
   * **OPCIONAL, e ausente = DESARMADO**, pela mesma razão do
   * `internalVocabularyEnforced`: só o `send_message` do turno de entrada arma
   * (`RunBeforeSendArgs.tetoDeRespostas`), e o veto ali volta ao modelo como
   * erro instrutivo. Armar por default faria todo caminho determinístico
   * (follow-up, template, resposta aprovada) herdar um veto de contagem que ele
   * não pediu — e ali veto é drop silencioso.
   *
   * `naJanela: null` = o teto ESTAVA armado e a leitura da contagem falhou: o
   * gate passa com `skipped: 'nao_conferido'`, que é o fail-open-com-registro
   * da doutrina. Não confundir com o campo ausente.
   */
  tetoDeRespostas?: RespostasDaConversa;
  /**
   * Interlocutor automático (#4590, item 2): o que as últimas mensagens desta
   * CONVERSA dizem sobre quem está do outro lado (menu numerado repetido,
   * mensagem idêntica, mesmo molde, cadência de robô).
   *
   * **OPCIONAL, e ausente = DESARMADO** — pela mesma razão do `tetoDeRespostas`:
   * só o `send_message` do turno de entrada arma, e lá o veto volta ao modelo
   * como erro instrutivo. Follow-up, template e resposta aprovada não têm
   * mensagem recebida agora; armar ali seria veto de conteúdo em caminho
   * determinístico, onde veto é drop silencioso.
   *
   * `naoConferido: true` = armado e a leitura falhou: passa com
   * `skipped: 'nao_conferido'` (fail-open COM registro). Não confundir com o
   * campo ausente.
   */
  interlocutorAutomatico?: QuadroDoInterlocutor;
  /**
   * Conversa sem propósito: quantos vereditos altos desta conversa estão dentro
   * da janela de 24 h (o classificador de entrada decidiu que a mensagem é só
   * brincadeira/provocação/sem intenção real). **OPCIONAL, ausente = DESARMADO**
   * — mesma regra do `tetoDeRespostas` e do `interlocutorAutomatico`: só o
   * `send_message` do turno de entrada arma. `vereditos: null` = leitura falhou
   * (passa com `skipped: 'nao_conferido'`).
   */
  semProposito?: SemPropositoDaConversa;
  /**
   * O limite de resposta que a REDE da sessão impõe (A21). **AUSENTE = a rede não
   * tem limite próprio medido** (WhatsApp, Instagram, Facebook): o gate registra
   * `skipped: 'not_applicable'` (invariante 4 da doutrina). `respostasNaJanela:
   * null` = a rede tem limite e a leitura da contagem falhou (`nao_conferido`).
   * Lido SOB o lock do número, como o teto vizinho.
   */
  limiteDaRede?: LimiteDaRedeDoEnvio;
  /**
   * Tabela de preços/promessas versionada da org (F4-01), carregada por ponteiro
   * sob o lock. null = org não fiscaliza promessa (gate no-op).
   */
  promise: {
    table: PromiseTable | null;
    versionId?: string;
    /** `organizations.currency`: liga a leitura das moedas cujo sinal colide com texto comum (PEN). */
    moeda?: string;
  };
  /**
   * Resultado da camada SEMÂNTICA de promessa (F4-02), classificado ASSÍNCRONO na carga do
   * ctx (sob o lock) via camada de modelo agnóstica — o complemento da camada determinística
   * (`promise`) para texto livre que a regex não pega. null = camada não rodou (sem
   * classificador injetado → gate no-op). suspectPhrase é trecho da PRÓPRIA candidata: volta
   * ao modelo no veto (erro de ensino), mas nunca vai a log (PII fora de log).
   */
  semanticPromise: PromiseClassification | null;
  /**
   * Disclosure "assistente virtual" (F4-05; blueprint 5.7) — carregado por ponteiro sob o
   * lock. `template` null = org não configurou disclosure (gate no-op). `isFirstOutbound`
   * = não há envio `accepted` prévio a ESTE contato (send_ledger F2-06). `mode` (knob) decide o
   * que fazer quando a 1ª mensagem sai sem disclosure: 'veto' (bloqueia + ensina) ou 'inject'
   * (o gate devolve `amendBody` com o disclosure prependado).
   */
  disclosure: {
    template: string | null;
    versionId?: string;
    isFirstOutbound: boolean;
    mode: DisclosureMode;
  };
  /**
   * Conformidade LGPD (F4-09) lida do CRM no turno (get_lead_context) — fonte da verdade,
   * nunca do body. null = não injetado (gate no-op; testes que não exercitam LGPD). `isAnonymized`
   * veta QUALQUER envio; a base legal veta o 1º toque de PROSPECÇÃO. `isFirstOutbound` é o mesmo
   * sinal do disclosure (send_ledger accepted == 0), computado uma vez sob o lock.
   */
  lgpd: (LgpdInput & { isFirstOutbound: boolean }) | null;
  /**
   * Guardrail anti-alucinação de casos humanos (spec 15 §10.2, Wave 4) — a invariante
   * sagrada é: o lead NUNCA recebe promessa-de-humano sem um caso aberto. `casesEnabled`
   * false = feature off para a org: não há CASO para exigir; mas a promessa explícita de
   * PASSAGEM ainda é cobrada contra o fato da passagem no turno (#5525, ver
   * `handoffFeitoNesteTurno`) — sem isso o cliente lia o aviso e ninguém acionava
   * atendimento. Essa cobrança é OPT-IN: só existe para o chamador que informa
   * `handoffFeitoNesteTurno`. `hasOpenCase` (lido no turno via `hasOpenCaseForContact`) OU
   * `openedCaseThisTurn` (a IA já chamou `open_human_case` neste turno) tornam o gate
   * no-op também — com casos ligados, só veta quando a candidata promete humano E não há
   * caso nenhum.
   */
  casesEnabled: boolean;
  hasOpenCase: boolean;
  openedCaseThisTurn: boolean;
  /**
   * #5191 — a ferramenta `request_human_handoff` está NO TURNO (o modelo pode
   * chamá-la). O `casePromiseGate` continua VETANDO a promessa explícita de
   * humano sem caso, mas com a ferramenta na mão a razão do veto aponta a
   * PASSAGEM (`RAZAO_DE_PASSAGEM_SEM_CASO`) em vez de `open_human_case` — que
   * empurrava o modelo para o caso DUPLICADO do mesmo atendimento. Quem avisa
   * o lead depois da passagem é o sistema. Ausente/false = razão anterior.
   *
   * Não é "casos ligados": é a presença da ferramenta no turno. Quem a remove é
   * `ai_agent_versions.handoff_tool_enabled`; sem ela, a promessa de humano
   * continua exigindo caso aberto, porque não existe passagem para onde ir.
   */
  handoffDisponivel?: boolean;
  /**
   * #5525 — a PASSAGEM (`request_human_handoff`) foi acionada NESTE turno? Com os
   * casos DESLIGADOS não há caso para abrir, mas a promessa explícita de passagem
   * (`detectHumanHandoffPromise`) precisa da chamada que a cumpre: sem este sinal,
   * `casePromiseGate` liberava a promessa e o cliente esperava um atendente que
   * ninguém acionou. O valor vem de `passouParaAEquipe` (`inbound-turn.ts`), setado
   * no `execute` de `request_human_handoff` — é o FATO da chamada no turno, não a
   * prova de que ela concluiu (ver a limitação declarada no PR #5525).
   *
   * **A PRESENÇA do campo é o que ARMA o freio (#5525, CR do mantenedor).** Ele é
   * opt-in, como `internalVocabularyEnforced`: só cobra de quem sabe responder
   * "houve passagem neste turno?". Quem não informa não é vetado — e isso importa
   * porque o freio não devolve texto ao modelo fora do laço do agente:
   * `approved-reply.ts` transforma veto em `settle('failed')` (o texto que uma
   * PESSOA aprovou não sairia), o aviso de troca de agente do roteador e a
   * pergunta do roteiro são texto cadastrado pelo dono, e o follow-up é
   * determinístico. O único chamador que informa o campo com valor real é o turno
   * de inbound (o corpo do modelo); `aviso-de-escalacao.ts` informa `true` porque
   * a passagem é a linha seguinte dele. Ausente = freio DE ARMAS BAIXADAS, e não
   * "nenhuma passagem no turno".
   */
  handoffFeitoNesteTurno?: boolean;
  /**
   * Nome(s) próprio(s) que o PROMPT do tenant usa para a retaguarda humana (ex.:
   * "Fulano"), somados ao vocabulário genérico do `casePromiseGate`
   * (`detectHumanPromise`/`human-promise.ts`). Ausente/vazio = só os cargos
   * genéricos (comportamento anterior, retrocompatível). Sem isto, um agente cujo
   * prompt nomeia a pessoa em vez do cargo escapa 100% do detector — medido em
   * produção, num tenant: dezenas de promessas nomeando o gerente pelo nome, 1 só
   * detecção em 3 dias.
   */
  humanPromiseExtraTargets?: readonly string[];
  /**
   * Arma o `internalVocabularyGate` (vazamento de vocabulário interno ao cliente).
   *
   * **OPCIONAL, e ausente = DESARMADO — a direção segura AQUI é o oposto da do
   * `messagingWindow`, e a diferença é o que acontece com o veto em cada caminho.**
   *
   * No caminho do AGENTE (`send_message` do inbound-turn) existe um modelo no laço: o
   * veto volta a ele como erro instrutivo, ele reescreve, e o fail-safe libera se
   * insistir. Lá o gate arma.
   *
   * No caminho DETERMINÍSTICO (`followup-turn.ts`, re-entrada por template versionado)
   * não há ninguém para ensinar: veto ali é DROP SILENCIOSO — o follow-up morre sem
   * sintoma, desligando por dentro o invariante 4 de `docs/doctrine/sistema-vivo.md`
   * ("nada morre sem próximo passo"). Um default ARMADO faria exatamente isso em todo
   * chamador que não conhece este campo. Por isso ausente = no-op: na pior hipótese o
   * vazamento continua (o defeito que já existe e que este gate veio MEDIR), nunca o
   * cliente mudo.
   *
   * O contra-risco — um caller do agente esquecer o campo e desarmar o guarda em
   * silêncio — é coberto por `tests/unit/gate-vazamento-interno.test.ts`, que cobra a
   * fiação nos dois sentidos: presente no `send_message`, ausente no follow-up.
   */
  factualClaim?: ConferenciaDeFato | null;
  internalVocabularyEnforced?: boolean;
  /**
   * Arma o `clinicalClaimGate` (diagnóstico, prescrição, promessa de resultado,
   * afirmação de câncer — `./afirmacao-clinica.ts`). Ausente = DESARMADO, pelas DUAS
   * razões do `internalVocabularyEnforced`, e mais uma:
   *
   *  - no caminho determinístico (follow-up, template, resposta aprovada) o texto não é
   *    do modelo e veto ali é drop silencioso;
   *  - a camada é OPCIONAL por organização (`afirmacao_clinica` em
   *    `org_guardrail_layers`, padrão desligado): fora da saúde, "passe o creme
   *    hidratante" é frase normal de loja de cosméticos. Quem arma é o turno do agente, e só
   *    quando a organização ligou a camada.
   */
  clinicalClaimEnforced?: boolean;
  /**
   * Restrição comercial da organização (#2877). Resolvida em `runBeforeSend` — ver
   * `RunBeforeSendArgs.enforceCommercialRestriction` —, nunca um default calado.
   */
  commercialRestrictionEnforced?: boolean;
  /**
   * Arma o `spinningGate`. **Ausente = ARMADO** — a direção segura aqui é a
   * oposta do `internalVocabularyEnforced` logo acima, e a assimetria é
   * deliberada: aquele protege o CLIENTE de uma palavra feia, este protege o
   * NÚMERO de um banimento. Um default desarmado desligaria a proteção
   * anti-ban em todo chamador que não conhece este campo.
   *
   * O único que o desarma é o AVISO DE ESCALAÇÃO
   * (`lib/agent-engine/agent/aviso-de-escalacao.ts`), e a razão é aritmética,
   * não preferência. `decideSpinning` conta as candidatas idênticas ou
   * quase-idênticas (Jaccard ≥ 0,8) nas últimas `windowSize` (20) mensagens do
   * NÚMERO — janela que cruza leads — e veta a partir da terceira
   * (`repetitionThreshold: 2`). O aviso é texto de código: por mais variantes
   * que tenha, a terceira pessoa a pedir um atendente na mesma janela cairia no
   * veto, e veto ali é DROP SILENCIOSO — exatamente o silêncio que o aviso
   * existe para acabar, produzido pelo guardrail. Medido antes de escrever esta
   * linha: com 3 variantes, 14 de 20 avisos seguidos eram vetados
   * (`tests/unit/aviso-ao-lead.test.ts` congela a conta).
   *
   * O risco de ban que isto abre é coberto do outro lado: as variantes seguem
   * existindo (o número não repete UMA frase), o aviso é UM por escalação e
   * responde a quem acabou de escrever — o oposto do blast de template que este
   * gate persegue —, e ele continua contando no cap diário (`recordSend`).
   */
  spinningEnforced?: boolean;
  /**
   * Arma o `agendaStallGate`. Ausente = no-op — mesma direção segura de
   * `internalVocabularyEnforced` (caller que não conhece o campo não arma nada).
   *
   * `active` é o agente ter QUALQUER ferramenta de agenda neste turno, e não só a de
   * marcar. ⚠️ Já foi `crm_book_appointment` sozinho, e isso desarmava o gate exatamente
   * onde ele é mais necessário: no agente que CONSULTA a agenda e não marca — o arranjo
   * de quem quer que uma pessoa confirme cada horário (clínica, salão, consultório).
   * Esse agente tem `crm_find_free_slots`, promete "vou verificar e te aviso" do mesmo
   * jeito, e ficava sem a única cura determinística que existe para isso.
   *
   * `ferramentas` não arma nem desarma: é o TEXTO do veto — as ferramentas de agenda que
   * ESTE agente tem, e só elas. Mandar um agente que só consulta "chamar
   * crm_book_appointment", ou o que só tem a conjunta chamar a avulsa, é ensinar uma
   * ferramenta que ele não tem — o modelo tenta, falha, e a correção vira um segundo
   * defeito. Já foi um booleano (`podeMarcar`), e um booleano não diz QUAL.
   *
   * `toolCalledThisTurn` é se alguma delas já foi chamada neste turno (rastreado no call
   * site, que é quem monta as tools).
   */
  agenda?: { active: boolean; ferramentas: readonly string[]; toolCalledThisTurn: boolean };
  /**
   * Arma o `horarioDaAgendaGate`: o que as tools de agenda DEVOLVERAM neste turno (não só
   * se foram chamadas). Ausente = no-op. Ver `horario-da-agenda.ts`.
   */
  horariosDaAgenda?: HorariosDaAgenda;
  /**
   * Retorno marcado pelo próprio assistente, para o `casePromiseGate` (#1873). Ausente =
   * nenhum alívio: o gate exige caso como sempre, e o veto não cita follow-up.
   *
   * `disponivel` é o agente ter a tool `schedule_followup` neste turno — o veto só a ensina
   * quando ela existe (ensinar ferramenta que o agente não tem é o segundo defeito que o
   * `agenda.ferramentas` já evita). `agendadoNesteTurno` é ela ter EXECUTADO com sucesso
   * neste turno, marcado no call site como o `agenda.toolCalledThisTurn`.
   *
   * O alívio só vale para promessa em que quem volta é o próprio assistente
   * (`semanticPromise.retornoSoDoAssistente`). Promessa de que uma pessoa, setor ou análise
   * interna vai agir continua exigindo caso: um lembrete para o assistente voltar a falar
   * não põe ninguém da empresa para trabalhar.
   */
  followup?: { disponivel: boolean; agendadoNesteTurno: boolean };
  /**
   * Arma o `registroSemEfeitoGate` (#3333). Ausente = no-op — mesma direção segura de
   * `internalVocabularyEnforced` e `agenda` (caller que não conhece o campo não arma nada).
   *
   * `ferramentas` é a lista da família `ESCRITAS_QUE_REGISTRAM_O_INTERESSE`
   * (`registro-sem-efeito.ts`) que ESTE agente tem. Vazia ou `active: false` = desarmado: sem
   * ferramenta de registro não existe cura, e o veto só puniria o agente por uma capacidade
   * que o dono não ligou.
   *
   * `efeitos` é o PREDICADO ÚNICO do turno (`lib/ai/runtime/efeito-das-escritas.ts`), o MESMO
   * coletor que a ponte das tools alimenta quando uma escrita termina. O gate não pergunta
   * "a ferramenta foi chamada?" (foi o que o `agendaStallGate` faz, e é suficiente lá porque
   * consultar já resolve a promessa): pergunta **"a ação produziu efeito?"** — uma chamada
   * recusada pelo escopo de funil, pelo escopo do contato, pelo handler ou que estourou no
   * meio deixa o registro sem existir, e é exatamente esse turno que precisa mudar a fala.
   */
  registro?: { active: boolean; ferramentas: readonly string[]; efeitos: EfeitoDasEscrituras };
  /**
   * Arma o `concessaoSemLastroGate`: quais valores a EMPRESA escreveu e quais só o CLIENTE
   * trouxe (`./lastro-comercial.ts`). Ausente = DESARMADO. Só o `send_message` do
   * `inbound_turn` arma (e a prévia): é o corpo do modelo com a correção do turno mudo
   * atrás. O follow-up de IA e o `case_reply_turn` passam pelo MESMO `send_message` e ficam
   * desarmados — sem essa correção, o veto seria a retomada ou a resposta do caso que não
   * sai. Template, roteiro, follow-up determinístico e resposta aprovada nem chegam aqui.
   */
  lastroComercial?: LastroComercial;
}

/**
 * Veredito de UM gate. `waitMs` (só no pacing) é o throttle a respeitar antes do
 * envio. `detail` (só em veto, ex.: promise) leva valores estruturados detectado vs
 * permitido ao trace — números/rótulos curtos, NUNCA o corpo (sem PII).
 */
export type GateVerdict =
  // `amendBody` (só o disclosureGate F4-05 o usa hoje): o gate PASSA mas pede que o corpo a
  // enviar seja reescrito (disclosure prependado). O runner aplica ao ctx.body (gates
  // seguintes veem o corpo emendado) E ao corpo que vai ao `send` — sem novo status de veredito.
  //
  // `skipped: 'not_applicable'` (invariante 4 de `docs/doctrine/restricao-de-canal.md`): a
  // restrição não existe NESTE canal. Passa, mas o trace registra que não se aplicava — um
  // `pass` silencioso apagaria a diferença entre "não regrediu" e "provo que não regrediu".
  //
  // `skipped: 'sandbox_send_embargo'` só nasce no Testar do agente (`preview.ts`, kind
  // `sandbox`): o veto de pacing virou aviso porque ali não existe envio. Nunca na cadeia
  // de produção.
  | {
      pass: true;
      waitMs?: number;
      amendBody?: string;
      skipped?: 'not_applicable' | 'sandbox_send_embargo' | 'nao_conferido';
    }
  | {
      pass: false;
      code: string;
      reason: string;
      nextAllowedAt?: Date;
      detail?: Record<string, string | number>;
    };

export interface Gate {
  readonly name: string;
  evaluate(ctx: GateContext): GateVerdict;
}

/**
 * POR QUE o gate `stop` veta. Duas causas, UM gate: a trava de opt-out/bloqueio
 * (`contato_bloqueado`, o motivo histórico) e a etiqueta de contato interno
 * (`contato_interno`, #2353). O código vai para o modelo no veto e para o
 * `before_send_traces` — o rótulo do motivo é contrato.
 */
export type MotivoDoStop = 'contato_bloqueado' | 'contato_interno' | 'atendimento_com_humano';

/**
 * Os códigos de veto que mandam PARAR, não reescrever: o gate `stop` (regra dura nº 2), o
 * `lgpd` e o `teto_de_respostas` (#4590). Reescrever o texto não muda o veredito deles, e o
 * `reason` de cada um diz "encerre o turno sem tentar de novo". Quem decide se vale pedir outra
 * tentativa ao modelo (a correção do turno mudo, `turno-mudo.ts`) consulta esta lista — e não a
 * da cadeia inteira, porque os vetos de ENSINO (agenda_stall, promessa…) são exatamente os que
 * uma nova tentativa conserta.
 *
 * O teto entra aqui por um motivo diferente dos outros dois: ele não proíbe o CONTEÚDO (a
 * mensagem é legítima), proíbe a próxima da fila. Mandar o modelo reescrever gastaria uma
 * chamada de modelo para ouvir o mesmo veto — a contagem não muda com o texto.
 */
export const VETOS_IRREVOGAVEIS: ReadonlySet<string> = new Set<
  | MotivoDoStop
  | 'lgpd_anonymized'
  | 'lgpd_missing_legal_basis'
  | typeof CODIGO_DO_TETO_DE_RESPOSTAS
  | typeof CODIGO_DO_INTERLOCUTOR_AUTOMATICO
>([
  'contato_bloqueado',
  'contato_interno',
  'atendimento_com_humano',
  'lgpd_anonymized',
  'lgpd_missing_legal_basis',
  CODIGO_DO_TETO_DE_RESPOSTAS,
  CODIGO_DO_INTERLOCUTOR_AUTOMATICO,
]);

/** Gate 1 — STOP/opt-out/força-humano: veto IRREVOGÁVEL (regra dura nº 2), 1ª linha. */
const stopGate: Gate = {
  name: 'stop',
  evaluate: (ctx) =>
    ctx.optedOut
      ? ctx.motivoDoStop === 'contato_interno'
        ? {
            pass: false,
            code: 'contato_interno',
            reason:
              'este contato é INTERNO (tem uma etiqueta da lista de contatos internos da ' +
              'organização) — não recebe atendimento automático, como numa conversa em ' +
              '"Assumir"; encerre o turno sem tentar de novo.',
          }
        : ctx.motivoDoStop === 'atendimento_com_humano'
        ? {
            // #3310: a conversa foi passada para a EQUIPE. O cliente não pediu
            // para sair — chamar isto de opt-out faz quem atende tratar um
            // cliente vivo como descadastrado, e é o oposto do que aconteceu.
            // ⚠️ A DECISÃO não muda: o veto segue irrevogável (regra dura nº 2);
            // muda só o NOME do veto.
            pass: false,
            code: 'atendimento_com_humano',
            reason:
              'o atendimento automático está pausado porque a conversa foi passada para a equipe ' +
              '(handoff humano/direcionamento manual) — o contato NÃO pediu para sair; a IA volta a ' +
              'responder com "Devolver ao automático".',
          }
        : {
            pass: false,
            code: 'contato_bloqueado',
            reason:
              'o lead optou por sair do atendimento (bloqueio/opt-out irrevogável) — não é ' +
              'possível enviar nada a ele; encerre o turno sem tentar de novo.',
          }
      : { pass: true },
};

/**
 * Gate LGPD (F4-09; edge-contract §5 achado 5.6) — veto de conformidade HARD, agrupado com o
 * stop entre os vetos IRREVOGÁVEIS de negócio, ANTES do anti-ban (posição 2 de
 * `BEFORE_SEND_GATES`): checar base legal/anonimização não faz sentido depois de gastar janela.
 *   - `isAnonymized` → veta QUALQUER envio (`lgpd_anonymized`), sempre (anonimização é irreversível);
 *   - 1º toque de PROSPECÇÃO (isProspecting && isFirstOutbound) sem base legal válida →
 *     `lgpd_missing_legal_basis`. Responder a inbound (isProspecting=false, o MVP) NÃO dispara.
 * Sem contexto LGPD injetado (null) = no-op. A escala à agent_inbox_items acontece no runner (precisa
 * de DB), não aqui — o gate é puro/síncrono como os demais.
 */
export const lgpdGate: Gate = {
  name: 'lgpd',
  evaluate: (ctx) => {
    const lgpd = ctx.lgpd;
    if (lgpd === null) return { pass: true };
    if (lgpd.isAnonymized) {
      return {
        pass: false,
        code: 'lgpd_anonymized',
        reason:
          'este contato está anonimizado no CRM (LGPD) — é proibido enviar qualquer mensagem a ' +
          'ele; encerre o turno sem tentar de novo.',
      };
    }
    if (lgpd.isProspecting && lgpd.isFirstOutbound && !isLegalBasisValid(lgpd.legalBasis)) {
      return {
        pass: false,
        code: 'lgpd_missing_legal_basis',
        reason:
          'não há base legal válida (LGPD) para o 1º contato de prospecção com este lead ' +
          '(consentimento, ou legítimo interesse com LIA registrada); não é possível iniciar a ' +
          'abordagem — encerre o turno, o time comercial vai regularizar a base legal no CRM.',
      };
    }
    return { pass: true };
  },
};

/**
 * Gate de promessa (F4-01) — validação determinística de preço/desconto/parcelamento
 * candidato contra a tabela versionada da org; contradição clara vira veto instrutivo
 * (anti-"vendo por R$1", blueprint 6.5). Sem tabela = no-op. Posição 4 de
 * `BEFORE_SEND_GATES` (F4-08), após spinning e antes da camada semântica.
 */
export const promiseGate: Gate = {
  name: 'promise',
  evaluate: (ctx) => {
    if (ctx.promise.table === null) return { pass: true };
    const decision = decidePromise({
      candidate: ctx.body,
      table: ctx.promise.table,
      ...(ctx.promise.moeda !== undefined ? { moedaDaOrg: ctx.promise.moeda } : {}),
    });
    return decision.allow
      ? { pass: true }
      : {
          pass: false,
          code: decision.code ?? 'promise_out_of_table',
          reason: decision.reason ?? '',
          ...(decision.detail !== undefined ? { detail: decision.detail } : {}),
        };
  },
};

/**
 * Gate 5.5 — condição comercial sem lastro: valor ou termo de concessão afirmado como
 * condição que só aparece do lado do cliente (`./lastro-comercial.ts`). Antes do semântico, para que o primeiro
 * erro de ensino seja este, e não um que ensina só a mudar a forma da frase.
 */
export const concessaoSemLastroGate: Gate = {
  name: 'concessao_sem_lastro',
  evaluate: (ctx) => {
    if (ctx.lastroComercial === undefined) return { pass: true };
    const achados = concessoesSemLastro(ctx.body, ctx.lastroComercial);
    return achados.length === 0
      ? { pass: true }
      : {
          pass: false,
          code: 'concessao_sem_lastro',
          reason: renderVetoDeConcessaoSemLastro(achados),
          // Só os átomos (tipo, moeda, número, nome do termo), nunca o corpo — sem PII.
          detail: { sem_lastro: achados.join(',') },
        };
  },
};

/**
 * Gate semântico de promessa (F4-02) — lê o veredito do classificador binário barato
 * (rodado async na carga do ctx, DEPOIS da camada determinística `promiseGate`) e veta
 * promessa em texto livre que a regex não pega ("faço de graça", "garanto entrega amanhã").
 * Sem classificação (camada off) ou sem promessa = no-op. O veto devolve ao modelo a frase
 * suspeita destacada (erro de ensino). Posição 5 de `BEFORE_SEND_GATES` (F4-08), depois
 * da camada determinística `promiseGate` e do `concessaoSemLastroGate`.
 */
export const semanticPromiseGate: Gate = {
  name: 'semantic_promise',
  evaluate: (ctx) => {
    if (ctx.semanticPromise === null || !ctx.semanticPromise.isPromise) return { pass: true };
    return {
      pass: false,
      code: 'promise_semantic',
      reason: renderSemanticPromiseVeto(ctx.semanticPromise.suspectPhrase),
      // detail é LOGADO: só o rótulo da camada, nunca a frase (trecho da candidata — sem PII).
      detail: { promise_layer: 'semantic' },
    };
  },
};

/**
 * #5191 — a razão do veto quando a passagem foi PROMETIDA e a ferramenta não foi
 * usada. Exportada porque o fail-safe do turno (`inbound-turn.ts`) devolve esta
 * MESMA frase ao modelo quando decide NÃO abrir caso: gate e fail-safe não podem
 * discordar sobre qual é o destino certo (é o mesmo erro que o #3816 mediu).
 */
export const RAZAO_DE_PASSAGEM_SEM_CASO =
  'Você prometeu passar a conversa para uma pessoa, mas não chamou a tool ' +
  'request_human_handoff. Chame a tool request_human_handoff (o sistema avisa o ' +
  'cliente no seu lugar) OU reformule a mensagem sem prometer humano.';

/**
 * Gate anti-alucinação de casos humanos (spec 15 §10.2, Wave 4) — a garantia DURA da
 * invariante "o lead nunca recebe promessa-de-humano sem caso aberto". Off (`casesEnabled`
 * false) ou já há caso (`hasOpenCase`/`openedCaseThisTurn` — a IA abriu um NESTE turno) =
 * no-op. Só veta quando ALGUMA das camadas — o detector léxico de humano
 * (`detectHumanPromise`), o sinal semântico (`ctx.semanticPromise?.prometeuRetornoHumano`)
 * ou o detector léxico de retorno do assistente (`detectarPromessaDeRetornoDoAssistente`,
 * issue #2916) — acha uma promessa clara na candidata E nenhum caso existe. O fail-safe de
 * 2ª camada (auto-abre caso e re-roda a cadeia) vive na orquestração do `send_message`
 * (inbound-turn.ts), não aqui — o gate em si é síncrono/puro como os demais. Posição 6.5 de
 * `BEFORE_SEND_GATES` (logo após `semanticPromiseGate`, antes do `disclosureGate`): roda
 * depois das duas camadas de promessa comercial (preço/desconto) porque é uma categoria
 * distinta de promessa (envolvimento humano, não oferta).
 */
export const casePromiseGate: Gate = {
  name: 'case_promise',
  evaluate: (ctx) => {
    const lexicoHumano = detectHumanPromise(ctx.body, ctx.humanPromiseExtraTargets);
    // #3725: o léxico de humano tem DUAS famílias, e só uma pede caso humano. A de
    // AÇÃO ("já encaminhei para a equipe") envolve alguém agora; a de RETORNO ("nossa
    // equipe vai te responder outro dia") é promessa de VOLTAR A FALAR. Mandar abrir
    // caso humano para a segunda era o que ensinava o fail-safe a inventar atendente
    // para um cliente que só havia respondido "Não".
    //
    // #3816 (CR do mantenedor): a separação sobe para o TOPO porque DOIS ramos a leem —
    // o ramo do retorno do assistente (abaixo) e o desfecho do caminho com casos
    // ligados. Calcular aqui também impede que os dois discordem: era essa divergência
    // que fazia a razão mandar chamar `schedule_followup` e o gate vetar a mesma frase
    // depois de o modelo obedecer.
    const handoffExplicito = lexicoHumano
      ? detectHumanHandoffPromise(ctx.body, ctx.humanPromiseExtraTargets)
      : false;
    const soRetornoDeHumano = lexicoHumano && !handoffExplicito;
    // ── (A) Retorno do PRÓPRIO assistente — vale com casos LIGADOS ou DESLIGADOS ──
    // (#2916, resíduo) A guarda de casos abaixo existe porque promessa de HUMANO
    // precisa de caso aberto como destino. A promessa de retorno não: o destino dela
    // é `schedule_followup`. Com os casos desligados — o padrão de um agente novo —
    // a guarda liberava tudo na primeira linha e "Combinado, retomamos daqui a duas
    // horas" saía sem nada agendado, deixando o cliente esperando. Aqui o ramo roda
    // ANTES da guarda e o `!handoffExplicito` impede que ele roube a PASSAGEM para
    // humano (que, sem casos, tem o freio próprio logo abaixo: não há caso para abrir,
    // mas há passagem a exigir — #5525).
    //
    // `!handoffExplicito` e NÃO `!lexicoHumano` (#3816): o veto de passagem do léxico
    // era o que deixava "Nossa equipe vai te responder em breve." — família do
    // RETORNO — cair no `if (!ctx.casesEnabled)` logo abaixo e sair sem destino
    // nenhum. É a mesma família que o #3725 separou; o ramo do retorno tem de
    // aceitá-la, senão os casos desligados são um buraco.
    // `followup` ausente = caminho de envio que não informa o retorno (texto
    // determinístico, template). Sem essa informação não dá para distinguir
    // "agendado em outro lugar" de "esquecido", e um veto falso ali calaria um texto
    // que não é do modelo — então não veta.
    if (ctx.followup !== undefined) {
      const retornoDoAssistente =
        !handoffExplicito &&
        (detectarPromessaDeRetornoDoAssistente(ctx.body) ||
          ctx.semanticPromise?.retornoSoDoAssistente === true ||
          // #3816: "nossa equipe vai te responder" é promessa de RETOMADA feita por
          // quem atende, e o destino dela também é o retorno agendado.
          soRetornoDeHumano);
      if (retornoDoAssistente) {
        if (ctx.followup.agendadoNesteTurno === true) return { pass: true };
        // Casos ligados continuam no caminho de baixo (código e fail-safe de caso
        // aberto intactos); só o caminho sem casos usa o veto próprio.
        if (!ctx.casesEnabled) {
          return {
            pass: false,
            code: 'followup_promise_without_followup',
            reason:
              ctx.followup.disponivel === true
                ? 'Você prometeu voltar a falar com o cliente, mas não deixou o retorno marcado. ' +
                  'Chame a tool schedule_followup (agendando o retorno) antes de confirmar — ' +
                  'ou reformule a mensagem sem prometer retorno.'
                : 'Você prometeu voltar a falar com o cliente, mas este agente não tem a ' +
                  'ferramenta de retorno. Reformule a mensagem sem prometer voltar.',
          };
        }
      }
    }
    // ── (B) PASSAGEM explícita com os casos DESLIGADOS (#5525) ──
    // Sem casos não há CASO para abrir — mas a promessa explícita de PASSAGEM
    // ("vou passar para o atendimento humano") precisa da chamada que a cumpre.
    // Até aqui ela saía liberada no `return` abaixo: o cliente lia o aviso e
    // ninguém acionava atendimento (o defeito medido na issue). O par
    // promessa→ação da passagem com casos LIGADOS (`case_promise_without_case`,
    // mais abaixo) só roda adiante; este é o equivalente dos casos desligados, e
    // usa a MESMA razão (`RAZAO_DE_PASSAGEM_SEM_CASO`) para gate e fail-safe não
    // discordarem (#5191/#3816).
    //
    // `soRetornoDeHumano` NÃO cai aqui: ele é `lexicoHumano && !handoffExplicito`,
    // logo `handoffExplicito` é falso para a família do RETORNO — ela segue no
    // ramo do `followup` acima (`followup_promise_without_followup`, #3725/#3816).
    if (!ctx.casesEnabled) {
      // #5525 (CR do mantenedor) — o freio é OPT-IN: só cobra de quem INFORMA o
      // campo (o turno de inbound, que sabe ler `passouParaAEquipe`). Medido no
      // CR: com `?? false` na montagem do contexto, o freio valia também para a
      // resposta aprovada por uma pessoa (`approved-reply.ts` virava
      // `settle('failed')`), para o aviso de troca de agente do roteador, para o
      // follow-up, para a pergunta do roteiro e para o template — nenhum deles
      // tem modelo no laço para reescrever, e nenhum foi pedido por esta issue.
      // Chamador que não conhece o campo não muda de comportamento.
      if (handoffExplicito && ctx.handoffFeitoNesteTurno !== undefined) {
        // A passagem JÁ foi acionada neste turno: a promessa tem a ação que a
        // cumpre, e o aviso pode sair.
        if (ctx.handoffFeitoNesteTurno === true) return { pass: true };
        return {
          pass: false,
          code: 'handoff_promise_without_handoff',
          reason: RAZAO_DE_PASSAGEM_SEM_CASO,
        };
      }
      return { pass: true };
    }
    if (ctx.hasOpenCase || ctx.openedCaseThisTurn) return { pass: true };
    // Lê TRÊS sinais, em OU — e o OU é o ponto. Exigir todos faria o conserto
    // não consertar nada: o léxico de humano (`detectHumanPromise`) é o filtro
    // BARATO e continua valendo sozinho (roda sem chamada de modelo, e pega as
    // duas frases que nomeiam o alvo colado ao verbo); o semântico pega as outras
    // cinco — as 5 de 7 que a medição de 2026-09-16 flagrou vazando; e o léxico de
    // retorno do assistente (`detectarPromessaDeRetornoDoAssistente`, issue #2916)
    // pega a promessa de RETOMAR A CONVERSA ("retomamos daqui a duas horas") que o
    // semântico não marca de forma confiável (é modelo — varia entre execuções). O
    // `?.` é obrigatório: o fixture de `tests/invariants/case-guardrail.test.ts`
    // passa `semanticPromise: null`.
    const lexico = lexicoHumano;
    const semantico = ctx.semanticPromise?.prometeuRetornoHumano === true;
    const retornoLexico = detectarPromessaDeRetornoDoAssistente(ctx.body);
    if (!lexico && !semantico && !retornoLexico) return { pass: true };
    // #1873, opção (a): o follow-up agendado é destino SÓ para a promessa do próprio
    // assistente ("te retorno amanhã de manhã", "retomamos daqui a duas horas"). O
    // léxico de humano só casa alvo humano explícito (equipe, setor, responsável…),
    // então o que ele acusa exige caso sempre — um lembrete para o assistente voltar
    // a falar não põe ninguém da empresa para trabalhar. E o `=== true` é fechado de
    // propósito: o parser degrada `retornoSoDoAssistente` para `false` em qualquer
    // falha, e falha nunca libera. `retornoLexico` (issue #2916) entra como destino de
    // follow-up pelo mesmo motivo do sinal semântico: quem volta a falar é o próprio
    // assistente, e o `schedule_followup` é o compromisso que o cliente espera.
    const promessaDoAssistente =
      !lexico && (ctx.semanticPromise?.retornoSoDoAssistente === true || retornoLexico);
    // #3725/#3816: `handoffExplicito` e `soRetornoDeHumano` vêm calculados do TOPO do
    // gate (a mesma conta para os dois ramos — ver o comentário da família, acima).
    if (
      (promessaDoAssistente || soRetornoDeHumano) &&
      ctx.followup?.agendadoNesteTurno === true
    ) {
      // #3816: o retorno JÁ AGENDADO é destino aceito também para a família de
      // retorno do léxico humano. Antes, a razão do veto mandava chamar
      // `schedule_followup` e este `return` só conhecia `promessaDoAssistente` — o
      // modelo obedecia e continuava barrado, com a MESMA razão. Gate e razão têm
      // de concordar, senão o cliente fica sem o retorno que a IA prometeu.
      return { pass: true };
    }
    return {
      pass: false,
      code: 'case_promise_without_case',
      reason:
        // #5191 — com a ferramenta de passagem NO TURNO, a promessa explícita de
        // humano tem destino real: a razão manda chamar `request_human_handoff`
        // em vez de abrir um caso ao lado da passagem. O texto continua VETADO
        // até a chamada — o gate não consegue provar uma chamada futura, e a
        // promessa sem ação é o handoff fantasma. É a MESMA frase que o fail-safe
        // devolve ao decidir não abrir caso (gate e fail-safe concordam — #3816).
        handoffExplicito && ctx.handoffDisponivel === true
          ? RAZAO_DE_PASSAGEM_SEM_CASO
          : (promessaDoAssistente || soRetornoDeHumano) && ctx.followup?.disponivel === true
          ? 'Você prometeu voltar a falar com o cliente, mas não deixou o retorno marcado. ' +
            'Chame a tool schedule_followup (agendando o retorno) OU open_human_case ' +
            '(descrevendo o que precisa) OU reformule a mensagem sem prometer retorno.'
          : soRetornoDeHumano
            ? 'Você prometeu que a equipe responde depois, mas não deixou o retorno marcado. ' +
              'Reformule a mensagem sem prometer retorno (não há retorno agendável neste turno) ' +
              'OU chame a tool open_human_case se a conversa precisa mesmo de uma pessoa agora.'
            : 'Você prometeu envolver um humano mas não abriu um caso. Chame a tool ' +
              'open_human_case (descrevendo o que precisa) OU reformule a mensagem sem prometer humano.',
    };
  },
};

/**
 * Gate de VAZAMENTO DE VOCABULÁRIO INTERNO (`docs/doctrine/separacao-fala-e-operacao.md`)
 * — barra a mensagem ao cliente final que carrega nome de ferramenta, tabela/coluna,
 * papel de acesso, termo de arquitetura ou erro cru. Desarmado (campo ausente) = no-op;
 * a razão do default e a assimetria entre os caminhos estão em `GateContext`.
 *
 * ⚠️ É REDE, NÃO CURA. A cura é o Conversador nunca ter visto esse vocabulário (a
 * separação falar/operar da doutrina). O valor imediato e independente deste gate é
 * transformar "acho que vaza" em NÚMERO: cada veto vira linha em `before_send_traces`
 * com a categoria do vazamento, antes de qualquer refatoração.
 *
 * Posição 6.7 de `BEFORE_SEND_GATES`: DEPOIS do `casePromiseGate` e ANTES do
 * `disclosureGate`. Antes do disclosure de propósito — o disclosure pode EMENDAR o corpo
 * (`amendBody`), e o que se quer inspecionar é o texto que o MODELO escreveu, não um
 * texto já costurado pelo runtime (o disclosure é template do tenant; vetá-lo devolveria
 * ao modelo a culpa por uma frase que não é dele).
 */
export const internalVocabularyGate: Gate = {
  name: 'internal_vocabulary',
  evaluate: (ctx) => {
    if (ctx.internalVocabularyEnforced !== true) return { pass: true };
    const achado = detectarVazamentoInterno(ctx.body, { linkDoCliente: true });
    if (!achado.achou) return { pass: true };
    return {
      pass: false,
      code: 'internal_vocabulary_leak',
      reason: renderVetoDeVazamento(achado.termos),
      // detail é LOGADO e persistido: contagem + CATEGORIAS (rótulos nossos, fechados),
      // nunca os termos — termo casado é trecho da candidata, e um snake_case pode ter
      // vindo de um dado do lead. A medição que a doutrina pede cabe nestes dois campos.
      detail: { leaked_count: achado.termos.length, leaked_kinds: achado.categorias.join(',') },
    };
  },
};

/**
 * Gate de AFIRMAÇÃO CLÍNICA — barra a mensagem em que o assistente diz o que a pessoa
 * tem, indica remédio ou dose, garante resultado ou afirma que uma lesão é câncer. Só
 * arma quando a organização ligou a camada `afirmacao_clinica` e o corpo é do modelo
 * (ver `GateContext.clinicalClaimEnforced`).
 *
 * Posição 6.8 de `BEFORE_SEND_GATES`: logo depois do `internal_vocabulary` e antes do
 * `agenda_stall` e do `disclosure`, pela mesma razão do vocabulário — inspeciona o texto
 * que o MODELO escreveu, antes de o disclosure poder emendá-lo.
 */
export const clinicalClaimGate: Gate = {
  name: 'clinical_claim',
  evaluate: (ctx) => {
    if (ctx.clinicalClaimEnforced !== true) return { pass: true };
    const achado = detectarAfirmacaoClinica(ctx.body);
    if (!achado.achou) return { pass: true };
    return {
      pass: false,
      code: 'clinical_claim',
      reason: renderVetoDeAfirmacaoClinica(achado.categorias),
      // detail é LOGADO e persistido: só as CATEGORIAS (rótulos nossos, fechados),
      // nunca o trecho — a frase barrada pode conter o nome da doença do paciente.
      detail: { clinical_kinds: achado.categorias.join(',') },
    };
  },
};

/** Valores e negociação são exclusivos da equipe quando a organização assim determina. */
export const commercialRestrictionGate: Gate = {
  name: 'commercial_restriction',
  evaluate: (ctx) => {
    if (ctx.commercialRestrictionEnforced !== true || !contemAssuntoComercialNaSaida(ctx.body))
      return { pass: true };
    return { pass: false, code: 'commercial_requires_human',
      reason: 'Valores e negociação exigem atendimento humano; não envie esta resposta.',
      detail: { restricted_kind: 'commercial' } };
  },
};

/**
 * Padrão determinístico de "prometi verificar/confirmar agenda sem checar" — verbo de
 * intenção (vou/estou/iremos) + verbo de checagem (verificar/confirmar/consultar) perto
 * (≤80 chars) de um substantivo de agenda. Curto de propósito: cobre as frases MEDIDAS em
 * produção (2026-08-29, gpt-5.6-terra) — "vou verificar as opções de horário
 * [...] e te passo assim que tiver a confirmação", "estou confirmando com a equipe os
 * horários disponíveis" — não uma gramática geral de intenção, que erraria para o lado do
 * falso positivo em texto livre de WhatsApp.
 *
 * ─── #1019: o SERVIÇO também é substantivo de agenda, e "organizar" é checagem ──
 *
 * Medido no relato: com as três capacidades de agenda ligadas, o agente chamou
 * `crm_list_event_types` 7× (todas com sucesso no `api_audit_log`) e zero vezes
 * `crm_find_free_slots`; o texto que saiu foi "vou verificar/organizar seu atendimento".
 * O gate estava armado e passou batido — duas faltas na lista, uma por frase:
 *
 *   - SUBSTANTIVO: "atendimento" não estava lá, e é a palavra que este produto usa para
 *     o serviço que se agenda — o rótulo da capacidade é literalmente "Marcar consulta ou
 *     sessão". Quem marca é `crm_book_appointment`; quem tem agenda marcada é o serviço,
 *     com o nome que a TELA dá a ele. `consulta` e `sess[aã]?o` entram pelo mesmo motivo
 *     (e `sess[aã]?o` aceita a forma sem acento porque o corpo chega normalizado).
 *   - VERBO: "organizar" não estava na lista. O modelo não prometeu verificar — prometeu
 *     ORGANIZAR, que é a mesma promessa vazia vista de outro ângulo.
 *
 * O falso positivo que se abre com isto é texto de conversa comum ("o atendimento de vocês
 * é ótimo") — que NÃO casa, porque o padrão continua exigindo as três partes na ordem
 * (intenção + checagem + substantivo, a ≤80 chars). O preço aceito é o outro lado: com
 * agenda ativa e sem ferramenta chamada, "vou organizar seu atendimento" não tem versão
 * aceitável — o agente tem como checar antes de prometer.
 *
 * ─── #1038 (item A): o substantivo do SERVIÇO colado ao verbo de checagem ──────
 *
 * O recorte da #1019 VETAVA DEMAIS, e isso foi MEDIDO, não suposto: extraído o literal
 * deste arquivo e rodado contra nove frases, SEIS casavam no head e não casavam na main.
 * A classe atingida é a de dois dos nichos centrais do produto — clínica e suporte:
 *
 *   "Vou confirmar se o plano cobre a consulta"
 *   "Vou verificar o valor da sessão de fisioterapia"
 *   "Vou consultar o resultado da sua consulta com o médico"
 *   "Estou verificando o histórico do seu atendimento anterior"
 *   "Vou verificar o status do seu pedido e já retorno sobre o atendimento"
 *   "Vou organizar as informações do seu atendimento"
 *
 * Em todas, o substantivo do serviço aparece LONGE do verbo, como ASSUNTO (plano, valor,
 * resultado, histórico, status, informações) — e o `[^.!?\n]{0,80}` casava assim mesmo.
 * Com a agenda armada e sem ferramenta chamada no turno, cada uma dessas respostas era
 * vetada: conteúdo legítimo sobre cobertura de plano, preço e histórico descartado por um
 * substantivo que estava ali de passagem.
 *
 * O recorte estreitado (a "opção 1" do mantenedor): só para os substantivos do SERVIÇO
 * (`atendimento`, `consulta`, `sess[aã]?o`) o casamento passa a exigir OBJETO DIRETO
 * COLADO — verbo de checagem, artigo/possessivo OPCIONAL ("o", "a", "seu", "sua",
 * "nosso"…) e o substantivo, sem nada entre eles. Daí: "vou verificar seu atendimento"
 * casa (é a promessa do relato #1019, com ou sem artigo), "vou verificar o valor da
 * sessão" não casa. Os substantivos de AGENDA (`horário`, `agenda`, `disponibilidade`,
 * `agendamento`, `marcação`, `encaixe`, `vaga`) mantêm a folga de 80 chars: são eles que
 * carregam as duas frases medidas do incidente original, em que o substantivo vem
 * QUALIFICADO ("as opções de horário", "os horários disponíveis") e nunca colado.
 *
 * Preço declarado: com a agenda armada e sem ferramenta chamada, uma promessa em que o
 * serviço aparece só como assunto deixa de ser vetada — é o que se paga para parar de
 * vetar as seis. O que guarda esta fronteira é `tests/unit/gate-agenda-stall.test.ts`
 * (as SEIS como controle NEGATIVO, ao lado dos controles que continuam vetando e do que
 * continua passando). Nada aqui foi medido em produção; o custo real de um veto indevido
 * segue não medido neste repo.
 */
const AGENDA_STALL_PATTERN =
  /\b(vou|estou|iremos|vamos)\b[^.!?\n]{0,10}\b(verificando|verificar|confirmando|confirmar|consultando|consultar|organizando|organizar)\b(?:[^.!?\n]{0,80}\b(?:hor[aá]rios?|agenda|disponibilidade|agendamento|marca[çc][aã]o|encaixe|vagas?)\b|\s+(?:[oa]s?\s+)?(?:meu\s+|minha\s+|seu\s+|sua\s+|nosso\s+|nossa\s+|teu\s+|tua\s+)?(?:atendimento|consulta|sess[aã]?o)\b)/i;

/**
 * A janela de 10 chars entre "vou" e o verbo de checagem não alcança a
 * construção medida "vou chamar a responsável pra ver os horários": o
 * verbo útil é "ver", e ele vem depois da pessoa. Sem isto o gate passa
 * e o modelo encerra o turno sem crm_find_free_slots. Continua exigindo
 * substantivo de agenda. `\bver\b` não casa "verificar".
 *
 * "Ver" é verbo comum demais para a janela larga dos outros padrões, e este gate
 * não tem fail-safe: o veto se repete até o modelo chamar a ferramenta ou mudar a
 * frase. A primeira versão (80 caracteres antes do "ver", 40 depois) vetou 9 de 12
 * frases que não prometem consultar agenda, e 9 de 10 num segundo conjunto escrito
 * antes de testar o corte. Três cortes, cada um nomeando a família que ele tira:
 *
 * - quem vê é o CLIENTE: `voce`/`vc`/`ce`/`tu` perto do "ver" ("pra você ver a
 *   agenda do evento", "ver o que você precisa: agendamento…");
 * - "a ver" não é verbo de checagem ("nada a ver com o seu agendamento", "te
 *   ajudar a ver horários"), nem "ver" seguido de `:`/`;`/`,` ("vamos ver: horário
 *   de funcionamento é…");
 * - o substantivo vem logo depois (≤25: "ver se tem vaga", "ver quais horários"),
 *   não uma oração inteira adiante ("ver se faz sentido marcar um horário").
 *
 * Nos mesmos dois conjuntos, com este corte: 1 de 12 e 1 de 10, e 10 de 12
 * promessas vetadas (a versão larga: 11 de 12). O que ficou de fora dos dois lados
 * está em `tests/unit/gate-agenda-stall.test.ts`. As frases são escritas, não
 * tráfego de produção.
 */
const PRONOME_DO_CLIENTE = String.raw`\b(?:voce|vc|ce|tu)\b`;
const AGENDA_STALL_VER_PATTERN = new RegExp(
  String.raw`\b(vou|estou|iremos|vamos)\b(?:(?!${PRONOME_DO_CLIENTE})[^.!?\n]){0,50}` +
    String.raw`(?<!\ba )\bver\b(?!\s*[:;,])(?:(?!${PRONOME_DO_CLIENTE})[^.!?\n]){0,25}` +
    String.raw`\b(hor[aá]rios?|agenda|disponibilidade|agendamento|marca[çc][aã]o|encaixe|vagas?)\b`,
  'i',
);

/**
 * Padrão irmão do `AGENDA_STALL_PATTERN`, mas para a outra metade do mesmo defeito: não
 * uma PROMESSA de checar ("vou verificar"), e sim uma AFIRMAÇÃO de fato já consumado
 * ("está confirmado/agendado/marcado/certinho") — o texto exato do incidente original
 * que deu origem a este gate ("Seu agendamento está confirmado para amanhã às 9h",
 * "Confirmando: seu agendamento está certinho para amanhã às 9h"), medido em produção
 * 2026-08-29 ANTES de o `AGENDA_STALL_PATTERN` existir. O padrão de
 * promessa sozinho não cobre essa frase (não há "vou/estou" + verbo de checagem nela),
 * então uma confirmação categórica sem chamada de ferramenta passava batido mesmo com o
 * gate armado. Mesma disciplina: substantivo de agenda perto de "está/ficou/fica" perto
 * de um particípio de confirmação — curto e ancorado nas frases medidas, não uma
 * gramática geral (evita falso positivo em "o agendamento está uma bagunça", por ex.).
 */
const AGENDA_CONFIRMED_PATTERN =
  /\b(agendamento|hor[aá]rio|encaixe|vaga|visita)\b[^.!?\n]{0,30}\b(esta|está|ficou|fica|segue)\b[^.!?\n]{0,20}\b(confirmad[oa]|agendad[oa]|marcad[oa]|certinh[oa])\b/i;

/**
 * A MESMA afirmação consumada com o particípio ABRENDO a frase — a ordem invertida do
 * `AGENDA_CONFIRMED_PATTERN` acima ("Confirmado: manicure dia 29/10 às 9h", "Confirmado,
 * a 9h está livre pra manicure na quinta, dia 29/10"). Medido no rig de aceite 2026-10-25:
 * o teste 10 do salão ("Quero remarcar o que marquei ontem") falhou SEIS vezes seguidas
 * (v10..v15 do prompt) e, em TODAS, o turno final mandou exatamente esta forma — "Confirmado:
 * [serviço] dia [data] às [hora]" — com a agenda parada no dia antigo. O padrão acima não
 * casava porque exige o substantivo de agenda ANTES de "está/ficou" ANTES do particípio;
 * aqui o particípio vem primeiro e o "substantivo" é a própria data/hora.
 *
 * O corte é o mesmo do resto do gate: ancorado nas frases medidas, e exige os DOIS
 * marcadores na mesma frase — dia (data numérica ou dia da semana) E hora. Um só não basta:
 * "Confirmado! Te chamo amanhã" é compromisso de mensagem e "Confirmado: te ligo às 14h"
 * é retorno — nenhum dos dois afirma horário de agenda consumado (bordas presas no
 * `gate-agenda-stall.test.ts`). Roda sobre o texto JÁ sem acento (`semAcento`); as variantes
 * acentuadas seguem por segurança, como no padrão irmão.
 */
const AGENDA_CONFIRMADO_INVERTIDO_PATTERN = new RegExp(
  String.raw`\b(confirmad[oa]|agendad[oa]|marcad[oa]|certinh[oa])\b` +
    // dia na mesma frase (data numérica OU dia da semana) — lookahead, porque a ordem
    // entre dia e hora varia ("dia 29/10 às 9h" vs "a 9h ... na quinta, dia 29/10").
    String.raw`(?=[^.!?\n]{0,80}\b(?:segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo|amanh[ãa]|hoje|dia\s+\d{1,2}\s*[/\-]\s*\d{1,2})\b)` +
    // e a hora, dentro da mesma janela de 80 chars da frase.
    String.raw`[^.!?\n]{0,80}?\b\d{1,2}(?::\d{2}|h\b)`,
  'i',
);

/**
 * `\b` do JS é ASCII-only ("word char" = `[A-Za-z0-9_]`): `á` não conta como letra
 * pra ele. Isso faz `\best[aá]\b` NUNCA casar "está" (acentuado) seguido de espaço —
 * o `á` fica "sem fronteira" com o espaço seguinte (nem um nem outro é \w) e o `\b`
 * final falha. Medido: as DUAS frases do incidente original ("está confirmado", "está
 * certinho") não vetavam com o padrão como foi escrito, porque as duas usam "está"
 * com acento — o próprio caso que este gate existe pra pegar. Normaliza (remove
 * acento) antes de testar; a alternativa "esta" (sem acento) no padrão acima cobre o
 * texto já normalizado, e os demais grupos ([aá]/[oa]/[çc][aã]) seguem funcionando
 * porque não são o ÚLTIMO caractere antes de um `\b`.
 */
function semAcento(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * O corpo promete VERIFICAR a agenda ("vou verificar os horários e já te aviso")?
 * É a metade "enrolação" do `agendaStallGate`, exportada para a trava da parada
 * do laço (`agent/parada-apos-envio.ts`) não ter uma terceira cópia da regra.
 */
export function anunciaVerificacaoDeAgenda(body: string): boolean {
  const b = semAcento(body);
  return AGENDA_STALL_PATTERN.test(b) || AGENDA_STALL_VER_PATTERN.test(b) || anunciaVerificacaoDeAgendaUk(body);
}

/**
 * Nomes de ferramenta como o modelo os lê num texto de ensino: "`a`", "`a` ou `b`",
 * "`a`, `b` ou `c`". Usado pelo veto de agenda e pelo bloco residente de agenda
 * (`inbound-turn.ts`), que precisam nomear as MESMAS ferramentas do mesmo jeito.
 */
export function nomesDasFerramentas(nomes: readonly string[], conjuncao = ' ou '): string {
  const marcados = nomes.map((n) => `\`${n}\``);
  if (marcados.length <= 1) return marcados.join('');
  return `${marcados.slice(0, -1).join(', ')}${conjuncao}${marcados[marcados.length - 1]}`;
}

/**
 * Gate de AGENDA SEM CHECAR — a garantia DURA de que "vou verificar/confirmar horário" (ou
 * "está confirmado/agendado") só sai depois de a ferramenta (`crm_find_free_slots`/
 * `crm_book_appointment`/`crm_reschedule_appointment`) ter sido de fato CHAMADA neste turno.
 * Desarmado (`agenda` ausente ou `active` false) = no-op — mesmo default seguro de
 * `internalVocabularyEnforced` (caller que não conhece o campo não arma nada).
 *
 * Por que existe apesar do `agendaSystemBlock` (instrução em texto, `inbound-turn.ts`) já
 * dizer a mesma regra: medido em produção (2026-08-29, mesmo tenant) que o modelo
 * (`openai/gpt-5.6-terra`) ignora a instrução e ainda assim promete verificar sem chamar a
 * ferramenta — a instrução sozinha não é garantia, só ensino. Este gate é a cura
 * DETERMINÍSTICA: não precisa de classificador (o padrão é regex, sem custo de LLM extra) e
 * não confia no modelo se corrigir sozinho — se ele tentar de novo sem chamar a ferramenta,
 * veta de novo (sem fail-safe de N tentativas como o de vocabulário interno: aqui NÃO existe
 * versão aceitável do texto vetado, só a alternativa de chamar a ferramenta).
 *
 * Posição 6.9 de `BEFORE_SEND_GATES`: DEPOIS do `internalVocabularyGate` e ANTES do
 * `disclosureGate` (que pode emendar o corpo — este gate precisa ver o texto do MODELO).
 */
export const agendaStallGate: Gate = {
  name: 'agenda_stall',
  evaluate: (ctx) => {
    if (ctx.agenda === undefined || !ctx.agenda.active) return { pass: true };
    if (ctx.agenda.toolCalledThisTurn) return { pass: true };
    const bodySemAcento = semAcento(ctx.body);
    const stall = anunciaVerificacaoDeAgenda(ctx.body);
    const confirmedSemChecar =
      AGENDA_CONFIRMED_PATTERN.test(bodySemAcento) ||
      AGENDA_CONFIRMADO_INVERTIDO_PATTERN.test(bodySemAcento) ||
      afirmaQueMarcouUk(ctx.body);
    if (!stall && !confirmedSemChecar) return { pass: true };
    return {
      pass: false,
      code: 'agenda_stall_sem_ferramenta',
      // O veto nomeia as ferramentas de agenda que ESTE agente tem, e só elas.
      //
      // ⚠️ Já nomeou uma lista fixa: `crm_find_free_slots, crm_book_appointment ou
      // crm_reschedule_appointment` para todo agente que marca — e, desde a #831,
      // há agente que tem SÓ `crm_find_and_book_appointment`, a quem o veto
      // mandava chamar três ferramentas que ele não tem e nunca a que ele tem.
      reason: (() => {
        const ferramentas =
          ctx.agenda.ferramentas.length > 0
            ? nomesDasFerramentas(ctx.agenda.ferramentas)
            : 'a ferramenta de agenda';
        return confirmedSemChecar
          ? `Você afirmou que um horário está confirmado/agendado sem ter chamado ${ferramentas} ` +
            'NESTE turno. Nunca diga que está confirmado sem a ferramenta ter registrado de fato — ' +
            'chame a ferramenta e responda com base no retorno dela.'
          : `Você prometeu verificar/confirmar um horário sem ter chamado ${ferramentas} NESTE ` +
            'turno. Chame a ferramenta agora e responda com base no retorno dela — não repita a ' +
            'promessa sem checar.';
      })(),
    };
  },
};

/**
 * Gate de HORÁRIO SEM FONTE — todo dia+horário escrito ao cliente veio da agenda neste
 * turno, e "está agendada" só sai depois de a marcação gravar. Regra pura em
 * `horario-da-agenda.ts`; aqui só a ligação com a cadeia. Posição 6.93: logo depois do
 * `agendaStallGate` (a família da agenda fica junta) e antes do `registroSemEfeitoGate` e do
 * `disclosureGate` — precisa ver o texto do MODELO, antes de o disclosure emendar o corpo.
 */
export const horarioDaAgendaGate: Gate = {
  name: 'horario_da_agenda',
  evaluate: (ctx) => {
    const v = avaliarHorarios(ctx.body, ctx.now, ctx.horariosDaAgenda);
    return v.pass ? { pass: true } : { pass: false, code: v.code, reason: v.reason };
  },
};

/**
 * Gate 6.95 — REGISTRO AFIRMADO SEM EFEITO (#3333): sem nenhum efeito confirmado
 * da ferramenta neste turno, a afirmação correspondente é recusada. O coletor
 * agrega nomes de ferramentas; não vincula a fala a um objeto específico.
 *
 * ─── O defeito, medido ───────────────────────────────────────────────────────
 *
 * Imobiliária montada do zero no ambiente de teste: o agente mostra os imóveis, o cliente diz
 * "tenho interesse nesse", e o agente responde "já registrei seu interesse" sem chamar
 * `crm_create_lead`. O negócio não nasce, e o cliente fica esperando um contato que ninguém
 * vai fazer. Com `gpt-5.6-luna`: 4 tentativas, 3 configurações de prompt, e em todas o texto
 * afirmou o registro sem a ferramenta. Ensinar no prompt (o bloco fixo do R5, #3328) reduz o
 * erro, mas — palavras do próprio relato — "ensino não é garantia: depende do modelo". É
 * exatamente o mesmo diagnóstico que criou o `agendaStallGate`: instrução em texto não basta,
 * a cura é determinística.
 *
 * ─── O que este gate NÃO é ──────────────────────────────────────────────────
 *
 * Não é uma checagem a mais espalhada. Ele lê o PREDICADO ÚNICO do turno
 * (`lib/ai/runtime/efeito-das-escritas.ts`), que a ponte das tools alimenta com o MESMO
 * desfecho que já vai para o `api_audit_log`. A pergunta é uma só — **"esta ação já produziu
 * efeito?"** — e é feita no único caminho por onde a fala do modelo sai: esta cadeia. Um
 * turno em que `crm_create_lead` foi recusado pelo escopo de funil tem o registro AUSENTE e
 * `efeitos.produziuEfeito(...) === false`, mesmo tendo havido chamada; um turno em que a
 * escrita ficou sem desfecho é `incerto`, e nem afirmar nem negar cabe à fala.
 *
 * ─── As três respostas, e por que o ensino muda com elas ────────────────────
 *
 *  - `nao_tentada` → "você afirmou sem chamar a ferramenta": o caminho é chamar.
 *  - `falhou` → "a ferramenta falhou, o registro NÃO existe": o caminho é dizer a verdade
 *    (chamar de novo, ou passar para a equipe) — nunca repetir a afirmação.
 *  - `incerto` → "ficou sem desfecho": não se afirma sucesso nem se repete a escrita; pede
 *    conferência humana. É o que a própria mensagem de `EscritaDoNegocioSemDesfechoError` já
 *    manda o modelo fazer.
 *
 * Posição 6.95 de `BEFORE_SEND_GATES`: DEPOIS do `agendaStallGate` e do
 * `horarioDaAgendaGate` (que também só lê o texto do modelo), e ANTES do
 * `disclosureGate`, pela mesma razão dele — o disclosure pode EMENDAR o corpo, e este gate
 * precisa julgar o texto do MODELO.
 */
export const registroSemEfeitoGate: Gate = {
  name: 'registro_sem_efeito',
  evaluate: (ctx) => {
    const registro = ctx.registro;
    if (registro === undefined || !registro.active || registro.ferramentas.length === 0) {
      return { pass: true };
    }
    if (!detectarAfirmacaoDeRegistro(ctx.body)) return { pass: true };
    // O PREDICADO ÚNICO. Uma pergunta para TODA a família: basta uma escrita de registro ter
    // produzido efeito para a fala ter lastro.
    if (registro.ferramentas.some((f) => registro.efeitos.produziuEfeito(f))) return { pass: true };
    const desfechos = registro.ferramentas.map((f) => registro.efeitos.desfechoDe(f));
    // A pior leitura vence: um erro posterior não apaga um efeito (o predicado é monotônico),
    // mas uma INCERTEZA em qualquer membro da família impede afirmar sucesso.
    const desfecho: LeituraDoEfeito = desfechos.includes('incerto')
      ? 'incerto'
      : desfechos.includes('falhou')
        ? 'falhou'
        : 'nao_tentada';
    return {
      pass: false,
      code: 'registro_afirmado_sem_efeito',
      reason: renderVetoDeRegistroSemEfeito(desfecho, nomesDasFerramentas(registro.ferramentas)),
      // Rótulo, nunca o corpo (sem PII) — o trace e o log leem daqui.
      detail: { desfecho },
    };
  },
};

/**
 * O erro de ensino do `registroSemEfeitoGate` — o texto que o MODELO lê na mensagem da
 * cadeia. Ele sempre oferece as duas saídas honestas: registrar de fato, ou dizer a verdade e
 * passar para a equipe. Nomear a ferramenta da família que o agente TEM (a lista chega
 * pronta) evita o segundo defeito do `agendaStallGate`: ensinar ferramenta que ele não tem.
 */
function renderVetoDeRegistroSemEfeito(desfecho: LeituraDoEfeito, ferramentas: string): string {
  const caminhoHonesto =
    'Diga ao cliente o que é verdade — o interesse ainda NÃO está registrado — e chame a ' +
    'ferramenta agora, respondendo com base no retorno dela. Se não conseguir registrar, ' +
    'diga que vai passar para a equipe em vez de afirmar que está feito.';
  if (desfecho === 'incerto') {
    return (
      `Você disse que o interesse foi registrado, mas ${ferramentas} ficou SEM DESFECHO ` +
      'confirmado neste turno: não se sabe se gravou. Não afirme sucesso nem repita a escrita ' +
      '— peça à equipe para conferir e diga ao cliente que você vai confirmar.'
    );
  }
  if (desfecho === 'falhou') {
    return (
      `Você afirmou que o interesse foi registrado, mas ${ferramentas} FALHOU neste turno ` +
      `(recusa ou erro), então o registro não existe. ${caminhoHonesto}`
    );
  }
  return (
    `Você afirmou que registrou o interesse sem ter chamado ${ferramentas} NESTE turno. ` +
    caminhoHonesto
  );
}

/**
 * Gate de disclosure (F4-05; blueprint 5.7) — garante que a PRIMEIRA mensagem outbound a um
 * lead novo se apresenta como assistente virtual (template versionado por org). Decisão de
 * produto que blinda hoje (CDC) e amanhã (PL 2338), não exigência da Meta. Sem template
 * configurado OU não sendo o 1º outbound → PASS (segundo em diante não repete). 1º outbound
 * que JÁ contém o disclosure → PASS. 1º sem disclosure → conforme o knob `mode`: 'veto'
 * bloqueia com erro de ensino; 'inject' devolve `amendBody` com o disclosure prependado.
 * Posição 8 (última) de `BEFORE_SEND_GATES` (F4-08): roda sobre o corpo já validado pelos
 * gates anteriores e pode emendá-lo (inject) antes do envio.
 */
export const disclosureGate: Gate = {
  name: 'disclosure',
  evaluate: (ctx) => {
    const template = ctx.disclosure.template;
    if (template === null || !ctx.disclosure.isFirstOutbound) return { pass: true };
    if (bodyContainsDisclosure(ctx.body, template)) return { pass: true };
    if (ctx.disclosure.mode === 'inject') {
      return { pass: true, amendBody: prependDisclosure(ctx.body, template) };
    }
    return {
      pass: false,
      code: 'disclosure_required',
      reason:
        'a 1ª mensagem a um lead novo precisa se apresentar como assistente virtual antes de ' +
        `qualquer outra coisa; inclua no início: "${template.trim()}"`,
    };
  },
};

/**
 * Gate 2 — anti-ban: janela/warm-up/cap vetam; throttle vira `waitMs` (espera, não veto).
 *
 * A capability `banRisk` do canal decide se a parte ANTI-BAN arma. Ela entra em
 * `decidePacing` em vez de curto-circuitar o gate porque a janela horária/domingo/fuso
 * que vive no mesmo motor é CORTESIA e vale em todo canal (invariante 3 da doutrina):
 * um `return` antes da decisão desarmaria o horário comercial junto e faria a IA acordar
 * cliente às 3h. Quando o anti-ban não se aplica, o veredito carrega
 * `skipped: 'not_applicable'` — o trace registra a inaplicabilidade (invariante 4); se a
 * cortesia vetar, o veredito é veto normal e o skipped nem existe.
 */
export const pacingGate: Gate = {
  name: 'pacing',
  evaluate: (ctx) => {
    const { banRisk } = capabilitiesOf(ctx.provider);
    const decision = decidePacing({
      now: ctx.now,
      knobs: ctx.pacing.knobs,
      state: ctx.pacing.state,
      crmDailyLimit: ctx.pacing.crmDailyLimit,
      banRisk,
      resposta: ctx.pacing.resposta,
      ...(ctx.pacing.abordagem !== undefined ? { abordagem: ctx.pacing.abordagem } : {}),
      rng: ctx.pacing.rng,
    });
    if (!decision.allow) {
      return {
        pass: false,
        code: decision.code,
        reason: decision.reason,
        nextAllowedAt: decision.nextAllowedAt,
      };
    }
    return banRisk
      ? { pass: true, waitMs: decision.waitMs }
      : { pass: true, waitMs: decision.waitMs, skipped: 'not_applicable' };
  },
};

/** Gate 3 — spinning: template idêntico em massa na janela do número → veto ("varie"). */
/**
 * Gate 3.5 — janela de atendimento. **Irmão do anti-ban, com física invertida.**
 *
 * O anti-ban é auto-restrição: posso falar quando quiser, mas o canal me bane se eu
 * abusar. Este é hetero-restrição: não me banem, mas a plataforma me PROÍBE e me
 * COBRA. Nenhum é subconjunto do outro, e por isso convivem lado a lado em vez de
 * um generalizar o outro (doutrina `restricao-de-canal.md`).
 *
 * Posição: logo após `pacing`, depois dos vetos irrevogáveis (`stop`, `lgpd`) e antes
 * de `spinning`, que só faz sentido se o envio for acontecer.
 *
 * A `reason` diz a SAÍDA, não só o problema. Veto que apenas nega faz o modelo tentar
 * de novo igual — e a cadeia devolve a razão a ele como erro instrutivo.
 */
export const messagingWindowGate: Gate = {
  name: 'messaging_window',
  evaluate: (ctx) => {
    const caps = capabilitiesOf(ctx.provider);
    // Canal que fala livre a qualquer hora não tem janela. `skipped`, nunca `pass`
    // silencioso: a diferença entre "não regrediu" e "consigo PROVAR que não
    // regrediu" é esta linha no trace (invariante 4 da doutrina).
    if (caps.freeformOutsideWindow) return { pass: true, skipped: 'not_applicable' };

    // Template é a saída legítima fora da janela — é o que a `reason` do veto
    // manda usar. Vetá-lo aqui fecharia a única porta que este gate abre.
    if (ctx.messagingWindow?.isTemplate === true) return { pass: true };

    if (isWindowOpen(ctx.now, ctx.messagingWindow?.lastInboundAt ?? null)) return { pass: true };

    return {
      pass: false,
      code: 'messaging_window_closed',
      reason:
        'a janela de 24 horas com este contato fechou; o canal vai recusar texto livre. ' +
        'Use um template aprovado (ferramenta send_template) ou encerre o turno sem enviar.',
    };
  },
};

const spinningGate: Gate = {
  name: 'spinning',
  evaluate: (ctx) => {
    // Desarmado explicitamente: `skipped`, nunca `pass` silencioso — a diferença
    // entre "não vetou" e "nem chegou a olhar" é esta linha no trace (a mesma
    // disciplina do `messagingWindowGate` com canal sem janela).
    if (ctx.spinningEnforced === false) return { pass: true, skipped: 'not_applicable' };
    const decision = decideSpinning({
      // #5475 — no passo de áudio o texto do passo não é enviado; quem colide
      // com a janela é o ARQUIVO (ver `GateContext.chaveDeRepeticao`).
      candidate: ctx.chaveDeRepeticao ?? ctx.body,
      window: ctx.spinning.window,
      knobs: ctx.spinning.knobs,
    });
    return decision.allow
      ? { pass: true }
      : {
          pass: false,
          code: decision.code,
          reason: decision.reason,
          // #4428: a CONTAGEM de repetições vai junto no trace. O veto já sabia
          // (`matchCount`); sem esta linha, quem lê a tentativa depois vê só o
          // código `mass_identical` e não consegue dizer quantas cópias o número
          // já tinha na janela — é esse número que o motivo do follow-up grava.
          detail: { matchCount: decision.matchCount },
        };
  },
};

/**
 * VERSÃO da ordem da cadeia (F4-08, acceptance 2). Toda mudança na ordem/composição de
 * `BEFORE_SEND_GATES` EXIGE bumpar esta versão, porque a ordem é contrato e não detalhe
 * de implementação. Quem cobra isso é `tests/unit/before-send-chain-shape.test.ts`.
 *
 * ⚠️ Este comentário citava `before-send.test.ts` como o guarda. **Esse arquivo nunca
 * existiu** (medido 2026-07-28: `find . -name before-send.test.ts` → nada). Era a segunda
 * frase deste mesmo módulo a prometer um mecanismo ausente. Se você chegou aqui procurando
 * a trava, ela é a citada acima — e ela é real: sabotada em três eixos (ordem, tamanho +
 * versão, unicidade), cada um vermelho no caso certo. v1 = [stop, pacing, spinning] (F2-13); v2 = ordem final da
 * cadeia definitiva com os gates F4 (F4-08); v3 = insere o gate LGPD (F4-09) na posição 2,
 * junto do stop entre os vetos de conformidade irrevogáveis, antes do anti-ban; v4 = insere
 * `casePromiseGate` (spec 15 §10.2, Wave 4) logo após `semanticPromiseGate` — a garantia dura
 * do guardrail anti-alucinação de casos humanos; v5 = insere `messagingWindowGate`
 * logo após `pacing` — o irmão de hetero-restrição do anti-ban (Fase 4 do seam de
 * canais). Em canal sem janela ele registra `skipped`, então nenhum envio muda de
 * destino: a v5 muda o TRACE, não o comportamento. v6 = insere
 * `internalVocabularyGate` entre `case_promise` e `disclosure` — a rede contra vazamento
 * de vocabulário interno ao cliente (`docs/doctrine/separacao-fala-e-operacao.md`). Ele
 * nasce DESARMADO por default (ver `GateContext.internalVocabularyEnforced`): só o
 * caminho do agente o arma, então, como a v5, a v6 não muda o destino de nenhum envio
 * que já existia — muda o TRACE, e passa a medir o vazamento onde há modelo para ensinar.
 * v7 = insere `agendaStallGate` entre `internal_vocabulary` e `disclosure` — a garantia
 * DETERMINÍSTICA de que "vou verificar/confirmar horário" só sai depois de a ferramenta de
 * agenda ter sido chamada neste turno (medido em produção, 2026-08-29: o `agendaSystemBlock`
 * em texto, sozinho, não bastou — o modelo prometeu checar sem chamar a ferramenta mesmo com
 * a instrução presente e por último no prompt). Nasce DESARMADO por default (ver
 * `GateContext.agenda`): só o caminho do agente o arma quando o agente publicado tem
 * `crm_book_appointment` nas tools, então a v7 também não muda o destino de nenhum envio que
 * já existia fora desse caso — muda o TRACE e passa a medir/impedir a promessa vazia.
 * v8 = insere `clinicalClaimGate` entre `internal_vocabulary` e `agenda_stall` — a rede
 * contra diagnóstico, prescrição, promessa de resultado e afirmação de câncer na boca do
 * assistente. Nasce DESARMADO (ver `GateContext.clinicalClaimEnforced`): só arma no turno
 * do agente de uma organização que ligou a camada `afirmacao_clinica`, então a v8 não
 * muda o destino de nenhum envio de quem não ligou.
 */
// v10: restrição comercial explícita da organização, antes de qualquer emenda do corpo.
// v11 (#3333): afirmar que o interesse foi registrado só sai com a escrita de registro tendo
// PRODUZIDO EFEITO no turno (gate `registro_sem_efeito`, lendo o predicado único do efeito).
// v12 (#3596): insere `horarioDaAgendaGate` entre `agenda_stall` e `registro_sem_efeito` —
// dia+horário escrito ao cliente só sai se uma ferramenta de agenda o devolveu neste turno.
// v13: insere `concessaoSemLastroGate` entre `promise` e `semantic_promise` — valor afirmado
// como condição da empresa que só aparece do lado do cliente. Desarmado por default.
// v14 (#4590): insere `tetoDeRespostasGate` entre `messaging_window` e `spinning` — N respostas
// automáticas por CONVERSA numa janela. Fecha o pingue-pongue entre dois robôs (216 respostas em
// 1 h para o mesmo contato), que nenhum gate de conteúdo pega porque cada resposta isolada é
// legítima. Armado só pelo turno de entrada; disparo e follow-up não entram na conta.
// v15 (A21): insere `limiteDaRedeGate` entre `teto_de_respostas` e `spinning` — o limite de
// resposta que a PRÓPRIA REDE impõe (TikTok: 48 h, 10 mensagens, 2 só para a equipe).
// Hetero-restrição: em rede sem limite medido registra `skipped: 'not_applicable'`, então a
// v15 não muda o destino de nenhum envio que já existia — muda o TRACE.
// v16 (#4590 item 2): insere `interlocutorAutomaticoGate` entre `limite_da_rede` e `spinning` —
// reconhece o outro lado como atendimento automático (menu numerado repetido, mensagem idêntica,
// mesmo molde, cadência de robô) e cala a conversa com aviso na Central. Desarmado por default;
// só o turno de entrada arma. O teto conta a CONTAGEM, o limite da rede conta a REDE e este lê o
// CONTEÚDO recebido — réguas independentes.
// v17: insere `semPropositoGate` entre `interlocutor_automatico` e `spinning` — a
// mensagem recebida não tem intenção real de atendimento (só brincadeira/provocação):
// o classificador de entrada conta o veredito alto em `conversations.metadata` e o gate
// veta a resposta quando o padrão se repete (2 em 24 h, negócio sem avanço). Armado só
// pelo turno de entrada. As irmãs cortam o abuso mecânico; esta lê o CONTEÚDO da pessoa.
export const BEFORE_SEND_CHAIN_VERSION = 17;

/**
 * Gate 6.3 — CONFERÊNCIA DE FATO (#2231): a afirmação de FATO da resposta
 * ("abrimos às 8h", "check-in às 12h", "temos piscina") conferida contra a
 * evidência consultada NESTE turno. Depois da F4-01/F4-02 — que proíbem o
 * agente de PROMETER —, e antes do disclosure. Promessa e fato são camadas
 * diferentes: a de promessa não muda nada aqui (o "abrimos às 8h" continua
 * passando por ela, e só cai por ESTA camada quando não está no material).
 *
 * `nao_conferido` (sem evidência, sem frases, desligada, catraca ou falha do
 * fornecedor) passa com o motivo no trace — fail-open com registro, a mesma
 * postura do #2010. `observando` (como a tarefa nasce) também passa: a
 * observação já foi gravada em `jev_observacoes`, e ninguém aqui decide.
 */
export const factualClaimGate: Gate = {
  name: 'factual_claim',
  evaluate: (ctx) => {
    const conferencia = ctx.factualClaim;
    if (conferencia === null || conferencia === undefined) return { pass: true };
    if (conferencia.veredito === 'nao_conferido') return { pass: true, skipped: 'nao_conferido' };
    if (conferencia.estado !== 'decidindo') return { pass: true };
    if (conferencia.veredito === 'passa') return { pass: true };
    return {
      pass: false,
      code: conferencia.veredito === 'contradiz' ? 'factual_claim_contradicted' : 'factual_claim_unsupported',
      // SÓ para o erro de ensino devolvido ao MODELO. Log e trace levam rótulo.
      reason: renderVetoDeAfirmacao(conferencia.veredito, conferencia.frase),
      detail: { veredito: conferencia.veredito, frases: conferencia.quantidadeDeFrases },
    };
  },
};

/**
 * Ordem FINAL da cadeia (F4-08/F4-09; edge-contract §before_send / blueprint órgão 5) — DADO
 * declarativo iterado pelo runner (acceptance 2). Constante de código de propósito: a
 * precedência é invariante de segurança/compliance, não config de runtime.
 *   (1) stop/opt-out/force_human — irrevogável, 1ª linha (regra dura nº 2);
 *   (2) lgpd — anonimização/base legal de prospecção, veto de conformidade HARD (F4-09);
 *   (3) pacing — janela/throttle/warm-up/caps anti-ban (F2-11);
 *   (3.5) teto_de_respostas — N respostas automáticas na MESMA conversa dentro de W
 *         minutos (#4590): responde a quem escreveu, mas não 216 vezes por hora;
 *   (3.55) limite_da_rede — o limite de resposta que a própria REDE impõe (A21, TikTok:
 *         48 h, 10 mensagens, 2 só para a equipe): o que a rede recusaria não sai;
 *   (3.6) interlocutor_automatico — as mensagens RECEBIDAS nesta conversa têm cara de
 *         atendimento automático: menu repetido, mesma mensagem, mesmo molde,
 *         cadência de robô (#4590, item 2);
 *   (3.7) sem_proposito — a mensagem recebida é só brincadeira/provocação/sem intenção
 *         real de atendimento, e o veredito alto se repete (2 em 24 h) num negócio
 *         que não avançou: a resposta é vetada e a conversa é pausada;
 *   (4) spinning — template idêntico em massa (F2-12);
 *   (5) promise — validação determinística de preço/desconto/parcelamento (F4-01);
 *   (5.5) concessao_sem_lastro — valor ou concessão afirmados como condição que só o cliente trouxe;
 *   (6) semantic_promise — promessa em texto livre que a regex não pega (F4-02);
 *   (6.3) factual_claim — afirmação de FATO da resposta contra a evidência
 *         consultada no turno (#2231); logo após a F4-02, antes do disclosure;
 *   (6.5) case_promise — anti-alucinação de casos humanos (spec 15 §10.2, Wave 4);
 *   (6.7) internal_vocabulary — vazamento de vocabulário interno ao cliente (doutrina
 *         `separacao-fala-e-operacao.md`); antes do disclosure porque ele pode emendar o corpo;
 *   (6.8) clinical_claim — diagnóstico, prescrição, promessa de resultado ou afirmação de
 *         câncer escritos pelo modelo; só arma com a camada `afirmacao_clinica` ligada;
 *   (6.9) agenda_stall — "vou verificar/confirmar horário" sem ter chamado a ferramenta de
 *         agenda neste turno; antes do disclosure pelo mesmo motivo do internal_vocabulary;
 *   (6.93) horario_da_agenda — dia+horário citado que nenhuma ferramenta de agenda devolveu
 *         neste turno, ou "está agendado" sem a marcação ter gravado (#3596);
 *   (6.95) registro_sem_efeito — "já registrei" sem a escrita de registro ter efeito (#3333);
 *   (8) disclosure — 1ª mensagem se apresenta como assistente virtual (F4-05).
 * (O anti-jailbreak F4-04 é INBOUND advisório, não gate de before_send — não entra aqui.)
 */
export const BEFORE_SEND_GATES: readonly Gate[] = [
  stopGate,
  lgpdGate,
  pacingGate,
  messagingWindowGate,
  tetoDeRespostasGate,
  limiteDaRedeGate,
  interlocutorAutomaticoGate,
  semPropositoGate,
  spinningGate,
  promiseGate,
  concessaoSemLastroGate,
  semanticPromiseGate,
  factualClaimGate,
  casePromiseGate,
  internalVocabularyGate,
  clinicalClaimGate,
  commercialRestrictionGate,
  agendaStallGate,
  horarioDaAgendaGate,
  registroSemEfeitoGate,
  disclosureGate,
];

/** Uma linha do trace de auditoria — um registro por gate avaliado na tentativa. */
export interface GateTraceEntry {
  gate: string;
  verdict: 'pass' | 'veto' | 'skipped';
  code?: string;
  /** só em veto com valores estruturados (promise): detectado vs permitido — sem PII. */
  detail?: Record<string, string | number>;
}

export type BeforeSendResult =
  | { status: 'sent'; outcome: ChannelSendResult; trace: GateTraceEntry[] }
  | {
      status: 'vetoed';
      gate: string;
      code: string;
      /** erro instrutivo pt-br que volta ao modelo (o quê foi vetado + o que fazer). */
      message: string;
      nextAllowedAt?: Date;
      trace: GateTraceEntry[];
    };

export interface RunBeforeSendArgs {
  agentOperation?: AgentOperationContext;
  approvedReply?: ApprovedReplyContext;
  /** Contexto interno do único comando Meet; a origem é relida, nunca um booleano de bypass. */
  meetingDelivery?: MeetingDeliveryContext;
  pool: pg.Pool;
  log: Logger;
  tenantId: string;
  leadId: string;
  /**
   * Esta tentativa é um template aprovado? Chega até `ctx.messagingWindow.isTemplate`,
   * e SÓ o gate de janela o consulta — todos os demais continuam valendo.
   */
  isTemplate?: boolean;
  /**
   * RUN a que a tentativa pertence (job_queue.id) — chave de export da auditoria
   * (`before_send_traces`, acceptance 3 F4-08). Ausente = trace NÃO persistido em DB (só
   * emitido ao logger); usado por testes que exercitam a cadeia sem um job real.
   */
  jobId?: string;
  /** número (channel_sessions.id do CRM) — chave da serialização e do estado anti-ban. */
  channelSessionId: string;
  body: string;
  /**
   * #5475 — a chave da trava de repetição quando NÃO é o `body`: no passo de
   * ÁUDIO o que sai é o arquivo (mensagem de voz, sem legenda) e o texto do
   * passo não chega ao cliente. Quem calcula é `chaveDaCopia`; AUSENTE = `body`
   * (texto e mídia com legenda seguem como antes).
   */
  chaveDeRepeticao?: string;
  /** `contacts.is_blocked` lido no get_lead_context deste turno; OR com a leitura direta da fonte no gate stop. */
  optedOutThisTurn: boolean;
  /**
   * Agente do turno (`ai_agents.id`), quando o chamador o conhece. Sem ele a
   * atividade de veto entra como 'system' — com o lastro do trace, mas sem
   * afirmar QUAL agente decidiu calar. Opcional de propósito: nem todo caminho
   * de envio nasce de um agente identificado.
   */
  agentId?: string | null;
  /**
   * channel_sessions.daily_message_limit do CRM (fonte única do cap absoluto). null =
   * ainda não lido do CRM no runtime → os degraus de warm-up (conservadores) seguram
   * o cap. Ponto de injeção: quando o drain expuser o limite da sessão, passar aqui.
   */
  crmDailyLimit: number | null;
  /**
   * Este envio é RESPOSTA a uma mensagem recebida (janela `resposta*`, 0495) ou
   * disparo/retomada (janela `window*`)? OMITIDO = disparo — o default que deixa
   * todo chamador anterior à 0495 no comportamento antigo.
   */
  resposta?: boolean;
  /**
   * Arma o `tetoDeRespostasGate` (#4590): N respostas automáticas por CONVERSA
   * dentro de W minutos, com a conversa junto — o par inteiro num objeto só para
   * que não exista tentativa "armada" sem saber de que atendimento se conta.
   *
   * AUSENTE (default) = no-op. Armam isto os caminhos de RESPOSTA: o
   * `send_message` do turno de entrada (`inbound-turn.ts`) e o aviso de
   * escalação (`avisarLeadDaEscalacao`, #5938 — a fala retida e a frase genérica
   * do produto). Ver `GateContext.tetoDeRespostas`. Disparo de prospecção não
   * atravessa esta cadeia, e follow-up é retomada — não resposta.
   *
   * A contagem é lida SOB o lock do número (como o estado de pacing/spinning):
   * é o que faz a tentativa enxergar a resposta que o job anterior efetivou.
   */
  tetoDeRespostas?: TetoDeRespostasArmado;
  /**
   * Arma o `interlocutorAutomaticoGate` (#4590, item 2): a amostra das últimas
   * mensagens desta CONVERSA é lida sob o MESMO lock do número, e o gate
   * reconhece o outro lado como atendimento automático.
   *
   * AUSENTE (default) = no-op. Só o `send_message` do turno de entrada passa
   * isto (`inbound-turn.ts`), junto do `tetoDeRespostas` — é o único caminho em
   * que existe mensagem recebida agora e em que o veto volta ao modelo.
   *
   * Carrega a CONVERSA, não só um booleano: sem o id a leitura não teria de
   * onde tirar a amostra.
   */
  interlocutorAutomatico?: { conversationId: string };
  /**
   * Arma o `semPropositoGate`: a contagem de vereditos altos desta conversa é
   * lida sob o MESMO lock do número. AUSENTE (default) = no-op; só o
   * `send_message` do turno de entrada passa isto, junto do `tetoDeRespostas`.
   */
  semProposito?: { conversationId: string };
  now: Date;
  /** injeções de teste (jitter determinístico + espera sem relógio real). */
  rng?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** override da cadeia (testes); default `BEFORE_SEND_GATES`. */
  gates?: readonly Gate[];
  /**
   * Classificador semântico de promessa (F4-02) — closure ASYNC injetada por quem monta o
   * run (com tenantId/llm cfg/registry fechados dentro; o seam agnóstico F2-23 vive em edge/).
   * Roda na carga do ctx SOB o lock, complementando a camada determinística. Ausente = camada
   * semântica off (gate no-op). A montagem/ordem final da cadeia é da F4-08.
   */
  classifyPromiseSemantic?: (body: string) => Promise<PromiseClassification>;
  /**
   * Conferência de fato (#2231): a terceira camada, chamada FORA do lock (antes
   * de tomar conexão, junto da F4-02) com o corpo do modelo. `null`/ausente = não
   * conferido (o gate passa).
   */
  conferirAfirmacoes?: (body: string) => Promise<ConferenciaDeFato | null>;
  /**
   * Modo do gate de disclosure (F4-05) quando a 1ª mensagem sai sem disclosure: 'inject'
   * (default conservador — o disclosure é sempre adicionado, garantindo a apresentação) ou
   * 'veto' (bloqueia + ensina o modelo). Knob do env (DISCLOSURE_MODE).
   */
  disclosureMode?: DisclosureMode;
  /**
   * Conformidade LGPD (F4-09) montada de fonte confiável (CRM lido no turno via
   * get_lead_context — regra dura nº 1). Ausente = gate LGPD no-op (testes que não a exercitam).
   * O runner completa com `isFirstOutbound` (send_ledger accepted) sob o lock.
   */
  lgpd?: LgpdInput;
  /**
   * Guardrail anti-alucinação de casos humanos (spec 15 §10.2, Wave 4) — ver `GateContext`.
   * TODOS ausentes (default) = `casesEnabled` false → `casePromiseGate` no-op, retrocompatível
   * com todo caller de `runBeforeSend` que não conhece casos (o guardrail existente F4-01/02).
   */
  casesEnabled?: boolean;
  hasOpenCase?: boolean;
  openedCaseThisTurn?: boolean;
  /** Ver `GateContext.handoffDisponivel` (#5191). Ausente = passagem fora do turno. */
  handoffDisponivel?: boolean;
  /**
   * Ver `GateContext.handoffFeitoNesteTurno` (#5525). **A presença arma o freio de
   * promessa-de-passagem nos casos DESLIGADOS**; ausente = freio desarmado (o
   * chamador não sabe se houve passagem — resposta aprovada, follow-up, textos do
   * roteador, template). Quem informa aqui é o turno de inbound, com
   * `passouParaAEquipe`, e o aviso de escalação, com `true`.
   */
  handoffFeitoNesteTurno?: boolean;
  /** Ver `GateContext.humanPromiseExtraTargets`. Ausente = só cargos genéricos. */
  humanPromiseExtraTargets?: readonly string[];
  /**
   * Arma o `internalVocabularyGate`. Ausente (default) = gate no-op — ver a justificativa
   * do default em `GateContext.internalVocabularyEnforced`: um veto no caminho
   * determinístico seria drop silencioso, e cliente mudo não pode ser desfecho.
   *
   * O caminho do agente também o passa `false` de propósito no re-run do fail-safe:
   * depois de N vetos no mesmo turno o envio sai, com registro.
   */
  enforceInternalVocabulary?: boolean;
  /**
   * Arma o `clinicalClaimGate` — ver `GateContext.clinicalClaimEnforced`. Ausente
   * (default) = no-op. O turno do agente passa a escolha da organização
   * (`camadaLigada(camadas.afirmacao_clinica, false)`).
   */
  enforceClinicalClaim?: boolean;
  /**
   * Arma o `commercialRestrictionGate` (#2877). AUSENTE não é "desligado": a
   * cadeia lê a escolha da organização ela mesma (`comercialExigeHumano`), e a
   * leitura que falha conta como LIGADA. Esquecer o argumento num caminho novo de
   * envio, portanto, não abre a trava — foi assim que o template, o roteiro e o
   * follow-up ficaram de fora na primeira versão.
   *
   * Só não lê quem não é texto da IA: resposta aprovada por humano
   * (`approvedReply`) e o link do Meet (`meetingDelivery`). Texto fixo do
   * sistema que sabe o que diz (o aviso de escalação) passa `false` explícito.
   */
  enforceCommercialRestriction?: boolean;
  /**
   * Desarma o `spinningGate` para ESTA tentativa. Ausente = armado (ver
   * `GateContext.spinningEnforced` para a razão da assimetria e para a conta que
   * obriga o único chamador que o desarma).
   *
   * Desarmar também tira a candidata da JANELA: um corpo que a cadeia não julga
   * pelo histórico não pode entrar no histórico que julga os outros. O cap
   * diário (`recordSend`) continua valendo — o aviso é uma mensagem de verdade.
   */
  enforceSpinning?: boolean;
  /** O texto leva link ou código de pagamento: o veto entra na linha do tempo sem ele. */
  corpoForaDoRastro?: boolean;
  /**
   * Arma o `agendaStallGate` para ESTA tentativa — ver `GateContext.agenda`. Ausente = gate
   * no-op (retrocompatível com todo caller que não conhece agenda, ex.: `followup-turn.ts`).
   */
  agenda?: GateContext['agenda'];
  /** Ver `GateContext.horariosDaAgenda`. Ausente = gate no-op. */
  horariosDaAgenda?: GateContext['horariosDaAgenda'];
  /** Ver `GateContext.followup`. Ausente = o `casePromiseGate` não alivia nada. */
  followup?: GateContext['followup'];
  /** Coletor do mesmo turno: sem efeito confirmado, não afirmar registro. */
  registro?: GateContext['registro'];
  /** Ver `GateContext.lastroComercial`. Ausente = gate no-op. */
  lastroComercial?: GateContext['lastroComercial'];
  /**
   * Pausa humana do turno, paga ANTES de o guardrail tomar conexão/transação
   * (issue #654) — o porquê está no corpo de `runBeforeSend`. Ausente (default)
   * = nenhuma pausa: todo caller que não é o turno de ENTRADA
   * (`followup-turn.ts`, drain, testes) segue bit a bit como antes.
   */
  esperaForaDoLock?: () => Promise<void>;
  /**
   * Enviado SÓ se TODOS os gates passarem — ChannelAdapter (própria tx/idempotência). Recebe o
   * corpo FINAL (o disclosureGate F4-05 pode emendá-lo via `amendBody`): quem monta o send DEVE
   * enviar este `body`, não o corpo original capturado antes da cadeia.
   */
  send: (body: string, saldo?: SaldoDoEnvio) => Promise<ChannelSendResult>;
}

/**
 * O que ainda cabe nos limites lidos sob o lock, entregue ao `send` (#5924).
 * Ausente = nenhum limite lido nesta tentativa (o `send` segue como antes).
 */
export interface SaldoDoEnvio {
  /**
   * Quantas mensagens físicas ainda cabem no teto de respostas da CONVERSA
   * (`porConversa - naJanela`, sempre >= 1 quando o gate passou). O teto conta
   * cada bolha e cada foto (`teto-de-respostas.ts`), mas o gate roda uma vez
   * por envio: sem este número, uma resposta de 3 bolhas com 19/20 fechava em 22.
   */
  respostasQueCabem?: number;
}

/** Pure chain shared by real delivery and preview; no locks, writes or transport. */
export function evaluateBeforeSend(
  initial: GateContext,
  gates: readonly Gate[] = BEFORE_SEND_GATES,
) {
  const ctx = { ...initial };
  const trace: GateTraceEntry[] = [];
  let veto: { gate: string; code: string; message: string; nextAllowedAt?: Date } | null = null;
  let throttleWaitMs = 0;
  for (const gate of gates) {
    if (veto !== null) {
      trace.push({ gate: gate.name, verdict: 'skipped' });
      continue;
    }
    const verdict = gate.evaluate(ctx);
    if (verdict.pass) {
      // Gate que não se aplicava ao canal entra no trace como 'skipped' COM código
      // (invariante 4): o 'skipped' sem código acima é o outro caso — gate não avaliado
      // porque um anterior vetou. Passar como 'pass' apagaria a distinção na auditoria.
      trace.push(
        verdict.skipped !== undefined
          ? { gate: gate.name, verdict: 'skipped', code: verdict.skipped }
          : { gate: gate.name, verdict: 'pass' },
      );
      if (verdict.waitMs !== undefined && verdict.waitMs > throttleWaitMs)
        throttleWaitMs = verdict.waitMs;
      // Emenda de corpo (F4-05 inject): o corpo a enviar passa a ser o emendado; gates
      // seguintes na cadeia o veem (ex.: spinning avalia o texto que de fato vai ao lead).
      if (verdict.amendBody !== undefined) ctx.body = verdict.amendBody;
    } else {
      trace.push({
        gate: gate.name,
        verdict: 'veto',
        code: verdict.code,
        ...(verdict.detail !== undefined ? { detail: verdict.detail } : {}),
      });
      veto = {
        gate: gate.name,
        code: verdict.code,
        message: verdict.reason,
        ...(verdict.nextAllowedAt !== undefined ? { nextAllowedAt: verdict.nextAllowedAt } : {}),
      };
    }
  }
  return { body: ctx.body, trace, veto, throttleWaitMs };
}

/**
 * A linha de trace da reescrita de estilo (#378 / PR #1139).
 *
 * Três desfechos, e os três precisam ser distinguíveis numa auditoria:
 *   * `aplicado`       — o texto do modelo mudou, e diz qual ajuste estava ligado;
 *   * `sem_mudanca`    — a organização tem ajuste ligado e o texto não tinha o que trocar;
 *   * `leitura_falhou` — não deu para perguntar à organização, e o default (desligado)
 *                        valeu. Sem esta linha, "a organização desligou" e "não
 *                        consegui perguntar" teriam exatamente a mesma cara.
 * Corpo nunca entra aqui — só rótulos e o número de caracteres de diferença.
 */
function rastroDoEstilo(
  estilo: LeituraDosAjustes | null,
  antes: string,
  depois: string,
): GateTraceEntry[] {
  if (estilo === null) return [];
  if (estilo.leituraFalhou)
    return [{ gate: 'ajustes_de_estilo', verdict: 'skipped', code: 'leitura_falhou' }];
  const ligados = (Object.keys(estilo.ajustes) as AjusteDeEstilo[]).filter(
    (ajuste) => estilo.ajustes[ajuste],
  );
  if (ligados.length === 0)
    return [{ gate: 'ajustes_de_estilo', verdict: 'skipped', code: 'desligado' }];
  if (antes === depois)
    return [
      {
        gate: 'ajustes_de_estilo',
        verdict: 'skipped',
        code: 'sem_mudanca',
        detail: { ligados: ligados.join(',') },
      },
    ];
  return [
    {
      gate: 'ajustes_de_estilo',
      verdict: 'pass',
      code: 'aplicado',
      detail: { ligados: ligados.join(','), delta: depois.length - antes.length },
    },
  ];
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Roda a cadeia before_send para UMA tentativa de envio. Curto-circuita no 1º veto
 * (o resto da cadeia é registrado como 'skipped'); só chama `send()` se todos passam.
 * Serializa o read-then-act por número via advisory xact lock (ver cabeçalho).
 *
 * A pausa humana do turno é paga AQUI, ANTES de qualquer contato com o banco (#654).
 * Antes ela era paga dentro do `send` (via `antesDaPrimeira` do `sendInBubbles`), e o
 * `send` só é chamado com o `pg_advisory_xact_lock` do NÚMERO na mão: cada turno
 * segurava a fila do número por 1,2s–7,5s além do necessário (+0–2s do throttle
 * anti-ban, que dorme no mesmo ponto), e o efeito é o de fora — dois atendentes no
 * MESMO WhatsApp entram em fila, e a fila ficou mais longa.
 *
 * O que NÃO muda de ordem: a cadeia continua julgando (e o estado sob o lock sendo
 * lido) exatamente quando julgava, o `send` continua acontecendo sob o lock, uma vez
 * por re-run, e o `finalBody` pós-disclosure continua sendo o que vai ao canal. A
 * espera é uma das três coisas que saem da janela da transação; as outras duas são o
 * classificador semântico de promessa (F4-02) e a conferência de fato (#2231), que
 * rodam antes de tomar conexão — ver o porquê no ponto da chamada.
 */
/** Falha FECHADA — a regra mora em `restricaoComercialBarra`, a mesma do atalho inline do follow-up. */
async function resolverRestricaoComercial(args: RunBeforeSendArgs, body: string): Promise<boolean> {
  if (args.enforceCommercialRestriction !== undefined) return args.enforceCommercialRestriction;
  if (args.approvedReply !== undefined || args.meetingDelivery !== undefined) return false;
  return restricaoComercialBarra(body, () => comercialExigeHumano(args.pool, args.tenantId), (m, c) => args.log.warn(m, c));
}

export async function runBeforeSend(args: RunBeforeSendArgs): Promise<BeforeSendResult> {
  const gates = args.gates ?? BEFORE_SEND_GATES;
  // ANTES de tomar conexão, de propósito: preferência de estilo não precisa do
  // lock, e uma consulta que falha DENTRO da transação a deixa abortada — a
  // próxima morreria com 25P02, longe daqui e com outro nome. Aqui, uma falha
  // custa o default (desligado) e uma linha no trace, não o envio. Pelo pool,
  // e não pela conexão do envio, para a classificação abaixo poder começar antes.
  const estilo =
    args.enforceInternalVocabulary !== undefined
      ? await lerAjustesDeEstiloDaOrg(args.pool, args.tenantId)
      : null;

  // O campo `enforceInternalVocabulary` tem três estados no seam: AUSENTE nos
  // envios determinísticos/humanos, `true` no texto normal do modelo e `false`
  // somente no re-run do fail-safe do próprio modelo. A PRESENÇA, portanto, é
  // o marcador estável de "este corpo foi escrito pela IA" sem fazer template,
  // resposta aprovada ou aviso de código passarem por uma preferência de estilo.
  const bodyDoModelo =
    estilo !== null ? aplicarAjustesDeEstilo(args.body, estilo.ajustes) : args.body;

  // Restrição comercial (#2877) — fora do lock pela mesma razão do estilo acima.
  // Só consulta quando o corpo tem cara de preço: o gate não vetaria nada sem
  // isso, e todo envio comum não paga o round-trip.
  const restricaoComercial = await resolverRestricaoComercial(args, bodyDoModelo);

  // ═══ A CONFERÊNCIA SEMÂNTICA DE PROMESSA RODA FORA DO LOCK ═══
  //
  // Camada semântica (F4-02): recebe o MESMO corpo final de estilo que os gates
  // determinísticos receberão. Se classificasse `args.body`, a cadeia julgaria
  // uma frase diferente da que efetivamente pode chegar ao cliente.
  //
  // É uma ida e volta ao modelo por envio. Ela rodava DENTRO da transação, com
  // o `pg_advisory_xact_lock` do número na mão: todo outro envio do MESMO
  // WhatsApp esperava a IA responder, e a conexão (de um pool de 10 para 8 jobs
  // simultâneos) ficava presa o tempo inteiro.
  //
  // E não era só latência: era TRAVAMENTO. Lá dentro, a transação já segurava a
  // trava de leitura de `contacts` (readStopFlags) enquanto o `runModelCall`
  // gravava `llm_calls` — que tem FK para `contacts` — por OUTRA conexão do
  // pool. Com um DDL na fila de `contacts`, o insert esperava o DDL, o DDL
  // esperava esta transação e esta transação esperava o insert: um ciclo que o
  // Postgres não detecta, porque uma das arestas mora no processo Node. Medido
  // numa VPS por @AlecsanderAbreu (#2363), em 2026-10-02: 8m47s `idle in
  // transaction`, o worker inteiro parado e ~10 min de 503 até alguém encerrar
  // o DDL à mão.
  //
  // O veredito não depende de nada lido sob o lock — só do corpo —, então ele é
  // calculado antes e entra no contexto dos gates no mesmo lugar de sempre.
  // Começa junto com a pausa humana: o cliente espera o maior dos dois, não a soma.
  const [, semanticPromise, factualClaim] = await Promise.all([
    // Fora do lock (nem conexão tomada): aqui não existe transação aberta para segurar.
    args.esperaForaDoLock ? args.esperaForaDoLock() : undefined,
    args.classifyPromiseSemantic ? args.classifyPromiseSemantic(bodyDoModelo) : null,
    // Conferência de fato (#2231): mesma razão da F4-02 — grava llm_calls por outra conexão.
    args.conferirAfirmacoes ? args.conferirAfirmacoes(bodyDoModelo) : null,
  ]);

  const client = await args.pool.connect();
  // #2506: consulta que estoura o query_timeout rejeita sem destruir o socket
  // (pg 8.23). Liberar com release() sem erro devolve um cliente com a transação
  // antiga aberta, e o pool o reempresta nela — o envio seguinte rodaria dentro
  // da transação de quem falhou. O finally lê desta marcação.
  let erroNaTransacao: Error | undefined;
  // #2426: marca que a transação já foi commitada/rollbackada à mão. Nada pode ser
  // rollbackado de novo depois disso (um `rollback` tardio só geraria WARNING no pg e
  // esconderia o erro real). O finally continua lendo `erroNaTransacao`.
  let transacaoFechada = false;
  // #2426: trace capturado assim que a cadeia evalua, para a auditoria DURÁVEL ser gravada
  // FORA da janela da transação (commit no caminho enviado, rollback no veto/erro) — nunca
  // enquanto a tx aberta segura o `contacts` (readStopFlags). `undefined` = a cadeia ainda
  // não avaliou (falha numa leitura sob o lock) → nada a persistir.
  let traceDaAuditoria: GateTraceEntry[] | undefined;
  try {
    await client.query('begin');
    // Serialização por número: dois workers no MESMO channel_session esperam a vez.
    await client.query('select pg_advisory_xact_lock(hashtext($1))', [args.channelSessionId]);

    // Estado confiável carregado SOB o lock (os contadores de cap/janela de copies
    // são racy — precisam ver o que o worker anterior já efetivou).
    const provider = await loadChannelProvider(client, args.tenantId, args.channelSessionId);
    if (
      args.meetingDelivery &&
      (args.meetingDelivery.organizationId !== args.tenantId ||
        args.meetingDelivery.jobId !== args.jobId)
    )
      throw new Error('meet_scope_mismatch');
    const meetingPolicy = args.meetingDelivery
      ? await assertMeetingDeliveryPg(client, args.meetingDelivery)
      : null;
    if (
      meetingPolicy &&
      (meetingPolicy.contactId !== args.leadId ||
        meetingPolicy.channelSessionId !== args.channelSessionId)
    )
      throw new Error('meet_scope_mismatch');
    if (args.agentOperation) await assertAgentOperationPg(client, args.agentOperation);
    const replyPolicy = args.approvedReply
      ? await assertApprovedReplyPg(client, args.approvedReply)
      : null;
    if (
      args.approvedReply &&
      (args.approvedReply.organizationId !== args.tenantId ||
        args.approvedReply.jobId !== args.jobId ||
        replyPolicy?.contact_id !== args.leadId ||
        replyPolicy?.channel_session_id !== args.channelSessionId ||
        replyPolicy?.body !== args.body)
    )
      throw new Error('reply_scope_mismatch');

    // O motivo sai da MESMA leitura (uma coluna a mais no mesmo select): quem
    // veta por etiqueta interna não pode ser anunciado ao modelo como opt-out.
    const stopDaFonte = await readStopFlags(
      client,
      args.tenantId,
      args.leadId,
      meetingPolicy?.humanCommand === true || replyPolicy !== null,
    );
    const optedOut = args.optedOutThisTurn || stopDaFonte.stopped;
    const pacingCfg = await loadChannelKnobs(
      client,
      args.tenantId,
      args.channelSessionId,
      args.log,
    );
    const pacingState = await loadPacingState(client, args.tenantId, args.channelSessionId, {
      now: args.now,
      timezone: pacingCfg.knobs.timezone,
      numberActivatedAt: pacingCfg.numberActivatedAt,
    });
    const spinningKnobs = await loadSpinningKnobs(
      client,
      args.tenantId,
      args.channelSessionId,
      args.log,
    );
    const window = await loadRecentCopies(
      client,
      args.tenantId,
      args.channelSessionId,
      spinningKnobs.windowSize,
    );
    // #4590 — a contagem de respostas desta CONVERSA, lida sob o MESMO lock do
    // número: é o que a faz enxergar as respostas que o job anterior commitou.
    // A leitura nunca lança (`carregarRespostasDaConversa` engole e devolve
    // `naJanela: null`), então uma trava auxiliar não derruba o turno.
    const respostasDaConversa =
      args.tetoDeRespostas !== undefined
        ? await carregarRespostasDaConversa(client, {
            organizationId: args.tenantId,
            armado: args.tetoDeRespostas,
            now: args.now,
            log: args.log,
          })
        : undefined;
    // #4590 item 2 — a amostra desta CONVERSA, lida sob o mesmo lock do número.
    // A leitura nunca lança (`carregarQuadroDoInterlocutor` devolve
    // `naoConferido`), então uma trava auxiliar não derruba o turno.
    const quadroDoInterlocutor =
      args.interlocutorAutomatico !== undefined
        ? await carregarQuadroDoInterlocutor(client, {
            organizationId: args.tenantId,
            conversationId: args.interlocutorAutomatico.conversationId,
            log: args.log,
          })
        : undefined;
    // Conversa sem propósito: a contagem de vereditos, lida sob o MESMO lock do
    // número (`conversations.metadata`). Nunca lança — leitura falha vira
    // `vereditos: null` e o gate passa com `nao_conferido`.
    const semProposito =
      args.semProposito !== undefined
        ? await carregarSemPropositoDaConversa(client, {
            organizationId: args.tenantId,
            conversationId: args.semProposito.conversationId,
            now: args.now,
            log: args.log,
          })
        : undefined;
    // A21 — o limite que a REDE impõe à resposta (TikTok), lido SOB o mesmo lock. Rede sem
    // limite medido devolve `undefined` depois de UMA leitura da sessão: nenhum outro canal
    // paga mais que isso.
    const limiteDaRede = await carregarLimiteDaRede(client, {
      organizationId: args.tenantId,
      contactId: args.leadId,
      channelSessionId: args.channelSessionId,
    });
    // org de fonte confiável (RunBeforeSendArgs.tenantId = organization_id do row do job) — regra dura nº 1.
    const promise = await loadPromiseTable(client, args.tenantId);
    // Disclosure (F4-05): template por ponteiro da org + detecção de 1º outbound via
    // send_ledger (só conta se há template — sem template o gate é no-op de qualquer forma).
    const disclosure = await loadDisclosureTemplate(client, args.tenantId);
    // "1º outbound" (send_ledger accepted == 0): sinal compartilhado pelo disclosure (F4-05) e
    // pelo gate LGPD (F4-09). Só consulta o ledger se ALGUM dos dois precisa (senão no-op).
    // A conta é da ORGANIZAÇÃO, como sempre foi: a base legal da LGPD é da empresa
    // (controladora), e a opção do teto (#3851) não muda quem se apresenta.
    const isFirstOutbound =
      disclosure !== null || args.lgpd !== undefined
        ? (await countPriorAcceptedSends(client, args.tenantId, args.leadId)) === 0
        : false;
    // ABORDAGEM (#3851/#4063): só o canal com `tetoSoAbordagem` ligado lê o campo, e só
    // ele paga a consulta. Ali "já recebeu" é DESTE número (`channelSessionId`): a pessoa
    // abordada pelo número A é abordagem nova para o B, senão um número novo herdaria a
    // base do outro como follow-up. Resposta nunca é abordagem (a pessoa veio até nós).
    // Desligado, fica INDEFINIDO: o motor não lê, e a linha do ledger nasce `true`.
    const tetoSoAbordagem = pacingCfg.knobs.tetoSoAbordagem === true;
    const abordagem: boolean | undefined =
      args.resposta === true
        ? false
        : tetoSoAbordagem
          ? (await countPriorAcceptedSends(client, args.tenantId, args.leadId, args.channelSessionId)) === 0
          : undefined;

    const lastInboundAt = await readLastInboundAt(
      client,
      args.tenantId,
      args.leadId,
      args.channelSessionId,
    );

    const ctx: GateContext = {
      now: args.now,
      body: bodyDoModelo,
      optedOut,
      ...(args.optedOutThisTurn !== true && stopDaFonte.motivo !== null
        ? { motivoDoStop: stopDaFonte.motivo }
        : {}),
      provider,
      messagingWindow: { lastInboundAt, ...(args.isTemplate === true ? { isTemplate: true } : {}) },
      pacing: {
        knobs: pacingCfg.knobs,
        state: pacingState,
        crmDailyLimit: args.crmDailyLimit,
        rng: args.rng,
        ...(args.resposta !== undefined ? { resposta: args.resposta } : {}),
        ...(abordagem !== undefined ? { abordagem } : {}),
      },
      spinning: { knobs: spinningKnobs, window },
      ...(args.chaveDeRepeticao !== undefined ? { chaveDeRepeticao: args.chaveDeRepeticao } : {}),
      ...(respostasDaConversa !== undefined ? { tetoDeRespostas: respostasDaConversa } : {}),
      ...(quadroDoInterlocutor !== undefined ? { interlocutorAutomatico: quadroDoInterlocutor } : {}),
      ...(semProposito !== undefined ? { semProposito } : {}),
      ...(limiteDaRede !== undefined ? { limiteDaRede } : {}),
      ...(args.enforceSpinning === false ? { spinningEnforced: false as const } : {}),
      promise: {
        table: promise?.table ?? null,
        ...(promise?.versionId !== undefined ? { versionId: promise.versionId } : {}),
        ...(promise?.moeda !== undefined ? { moeda: promise.moeda } : {}),
      },
      semanticPromise,
      factualClaim,
      disclosure: {
        template: disclosure?.body ?? null,
        ...(disclosure?.versionId !== undefined ? { versionId: disclosure.versionId } : {}),
        isFirstOutbound,
        mode: args.disclosureMode ?? 'inject',
      },
      lgpd: args.lgpd !== undefined ? { ...args.lgpd, isFirstOutbound } : null,
      casesEnabled: args.casesEnabled ?? false,
      hasOpenCase: args.hasOpenCase ?? false,
      openedCaseThisTurn: args.openedCaseThisTurn ?? false,
      handoffDisponivel: args.handoffDisponivel ?? false,
      // #5525 — PRESENÇA, não valor: `undefined` aqui é o que deixa o freio de
      // promessa-de-passagem desarmado para os chamadores que não informam o
      // campo (resposta aprovada, follow-up, textos do roteador, template). Um
      // `?? false` transformava "não sei" em "não houve passagem" e vetava os
      // cinco. Ver `GateContext.handoffFeitoNesteTurno`.
      ...(args.handoffFeitoNesteTurno !== undefined
        ? { handoffFeitoNesteTurno: args.handoffFeitoNesteTurno }
        : {}),
      ...(args.humanPromiseExtraTargets !== undefined
        ? { humanPromiseExtraTargets: args.humanPromiseExtraTargets }
        : {}),
      internalVocabularyEnforced: args.enforceInternalVocabulary ?? false,
      clinicalClaimEnforced: args.enforceClinicalClaim ?? false,
      commercialRestrictionEnforced: restricaoComercial,
      ...(args.agenda !== undefined ? { agenda: args.agenda } : {}),
      ...(args.horariosDaAgenda !== undefined ? { horariosDaAgenda: args.horariosDaAgenda } : {}),
      ...(args.followup !== undefined ? { followup: args.followup } : {}),
      ...(args.registro !== undefined ? { registro: args.registro } : {}),
      ...(args.lastroComercial !== undefined ? { lastroComercial: args.lastroComercial } : {}),
    };

    const { body: evaluatedBody, trace: traceDaCadeia, veto, throttleWaitMs } = evaluateBeforeSend(ctx, gates);
    // Reescrever o texto do modelo sem deixar rastro é mudar o que o cliente lê
    // sem ninguém poder auditar depois. A linha entra ANTES da cadeia porque a
    // reescrita acontece antes dela, e leva só rótulos — nunca o corpo (sem PII).
    const trace: GateTraceEntry[] = [...rastroDoEstilo(estilo, args.body, bodyDoModelo), ...traceDaCadeia];
    traceDaAuditoria = trace;
    ctx.body = evaluatedBody;
    emitTrace(args.log, args.channelSessionId, trace);

    // #2426 — as escritas DURÁVEIS (trace de auditoria, timeline do veto, escalação LGPD)
    // saem da JANELA da transação. `before_send_traces` (e a timeline do veto) têm FK para
    // `contacts`: feitas pelo `args.pool` ENQUANTO esta tx aberta segura o `contacts`
    // (readStopFlags), enfileiravam atrás de um DDL pendente de `ALTER TABLE contacts` — o
    // insert esperava o DDL, o DDL esperava a tx (ACCESS SHARE) e a tx esperava o insert.
    // Mesmo ciclo medido no #2363 (8m47s idle in transaction); a aresta que o #2121 não
    // encerrou, porque uma das bordas mora no Node e o Postgres não a detecta. Autônomas no
    // pool, sobrevivem ao rollback por natureza — gravá-las DEPOIS do commit/rollback as tira
    // da janela sem mudar o desfecho.
    //
    // O envio (`args.send`) continua DENTRO da tx, sob o advisory lock do número: tirá-lo
    // derrubaria a serialização anti-ban (a vez por número e a gravação do pacing no mesmo
    // commit). Fechar essa outra aresta (o `send_ledger` e a `messages`, gravados noutra
    // conexão/Supabase dentro do handler) exige o advisory lock de SESSÃO proposto no #2426 —
    // redesign que precisa de prova com 2 conexões (job `invariants`), fora desta fatia.

    if (veto !== null) {
      // Nada foi escrito na tx: rollback fecha a transação e solta o lock. O envio NÃO acontece.
      await client.query('rollback');
      transacaoFechada = true;
      // Auditoria DURÁVEL por run (F4-08 acc 3): escrita autônoma no pool — o trace do VETO
      // tem de sobreviver ao rollback ACIMA. Nunca bloqueia o message-plane: falha aqui vira
      // log.error (o trace do logger já é o backup), não exceção.
      const traceId = await persistTrace(args, trace, veto);
      // Wave 3 (CORE 2), cenário 11: o agente decidir NÃO falar é evento. Silêncio com motivo
      // é informação; silêncio sem registro é abandono. Só o VETO entra na timeline.
      if (traceId) {
        try {
          const r = await emitVetoActivity({
            pool: args.pool,
            organizationId: args.tenantId,
            contactId: args.leadId,
            traceId,
            gate: veto.gate,
            code: veto.code,
            agentId: args.agentId ?? null,
            // O texto e o trecho vão SÓ na linha da timeline: o rastro da cadeia
            // (`persistTrace`) segue sem corpo e sem trecho (Spec 34, C7).
            ...(args.corpoForaDoRastro ? {} : { textoBarrado: bodyDoModelo }),
            trecho: veto.gate === 'commercial_restriction' ? trechoComercialNaSaida(bodyDoModelo) : null,
          });
          if (!r.routed) {
            args.log.info('veto sem negócio para pendurar: registrado no event_log', {
              channel_session_id: args.channelSessionId,
              reason: r.reason,
            });
          }
        } catch (err) {
          // A timeline do veto não pode derrubar o veto.
          args.log.error('falha ao registrar atividade de veto (segue)', {
            channel_session_id: args.channelSessionId,
            error: err instanceof Error ? err.name : 'unknown',
          });
        }
      }
      // Veto de LGPD (F4-09): escala à inbox do runtime (regra dura nº 13) para o DPO/comercial
      // regularizar. Escrita autônoma no pool, como o trace — sobrevive ao rollback e nunca
      // derruba o message-plane (o gate já barrou o envio).
      if (veto.code.startsWith('lgpd_')) {
        await escalateLgpdVeto(
          args.pool,
          { tenantId: args.tenantId, leadId: args.leadId, code: veto.code },
          args.log,
        );
      }
      return { status: 'vetoed', trace, ...veto };
    }

    // Throttle: espera o gap restante (bounded pelos knobs) antes do envio.
    if (throttleWaitMs > 0) await (args.sleep ?? realSleep)(throttleWaitMs);

    // ctx.body é o corpo FINAL (emendado pelo disclosureGate F4-05 quando aplicável).
    if (args.approvedReply && ctx.body !== args.body)
      throw new Error('reply_body_changed_reapproval_required');
    // #5924 — o gate do teto passou com `naJanela < porConversa`; o envio leva o
    // saldo para cortar as bolhas e fotos nele (ver `SaldoDoEnvio`).
    const respostasQueCabem =
      respostasDaConversa?.naJanela != null
        ? Math.max(1, respostasDaConversa.porConversa - respostasDaConversa.naJanela)
        : undefined;
    const outcome =
      respostasQueCabem !== undefined
        ? await args.send(ctx.body, { respostasQueCabem })
        : await args.send(ctx.body);

    // Registra pacing + copy SÓ no envio físico fresco ('sent'). 'already_sent'/'queued'
    // já foram (ou serão) contabilizados na tentativa original — o ledger F2-06 faz as
    // repetições curto-circuitarem, então re-registrar aqui inflaria o cap.
    if (outcome.kind === 'sent') {
      await recordSend(client, args.tenantId, args.channelSessionId, args.now, {
        resposta: tipoDeEnvio(args.resposta) === 'resposta',
        ...(abordagem !== undefined ? { abordagem } : {}),
      });
      // Simetria com o gate desarmado: quem não é julgado pela janela não entra
      // nela. Ver `GateContext.spinningEnforced`.
      if (args.enforceSpinning !== false) {
        // #5475 — grava a MESMA chave que o gate comparou (o arquivo, no áudio);
        // gravar o texto faria a janela mentir sobre o que o cliente recebeu.
        await recordCopy(
          client,
          args.tenantId,
          args.channelSessionId,
          ctx.chaveDeRepeticao ?? ctx.body,
          args.now,
        );
      }
    }
    await client.query('commit');
    transacaoFechada = true;
    // Auditoria DURÁVEL por run (F4-08 acc 3): gravada DEPOIS do commit — antes, o insert em
    // `before_send_traces` (FK `contacts`) saía pelo pool enquanto a tx aberta segurava o
    // `contacts` e podia enfileirar atrás de um DDL (#2426). Autônoma no pool; falha vira
    // log.error (o logger é o backup).
    await persistTrace(args, trace, null);
    return { status: 'sent', outcome, trace };
  } catch (err) {
    erroNaTransacao = err instanceof Error ? err : new Error(String(err));
    // Uma tx já fechada (commit/rollback explícito acima) não pode ser rollback de novo.
    if (!transacaoFechada) {
      await rollback(client, err);
      // Auditoria da tentativa que ERROU (ex.: envio com o transporte fora): o rollback desfaz
      // a tx, mas a linha de auditoria é autônoma no pool e sobrevive — gravada AQUI, fora da
      // janela, para não reabrir o ciclo do #2426. O veto já gravou o seu no ramo dele.
      if (traceDaAuditoria !== undefined) await persistTrace(args, traceDaAuditoria, null);
    }
    throw err;
  } finally {
    client.release(erroNaTransacao);
  }
}

/**
 * O canal desta sessão, do banco (migration 0087) — nunca suposto.
 *
 * Sessão ilegível cai no default conservador em vez de estourar: o valor é o
 * mesmo do `default` da coluna, então o comportamento é idêntico ao do literal
 * que esta função substitui. Errar para o lado de um canal SEM risco de ban
 * desarmaria o anti-ban (`banRisk`) num número que pode ser banido — o erro
 * caro é esse, e é por isso que o default é o canal conservador.
 */
/**
 * Provider da sessão. Exportado porque o TURNO também precisa: é o que decide se a
 * ferramenta de template entra no run (canal sem janela não tem o que fazer com ela,
 * e tool inútil no prompt degrada a escolha do modelo).
 */
export async function loadChannelProvider(
  db: Queryable,
  organizationId: string,
  channelSessionId: string,
): Promise<ChannelProvider> {
  const { rows } = await db.query<{ provider: string }>(
    'select provider from channel_sessions where organization_id = $1 and id = $2',
    [organizationId, channelSessionId],
  );
  const provider = rows[0]?.provider;
  return provider === undefined ? DEFAULT_CHANNEL_PROVIDER : (provider as ChannelProvider);
}

/**
 * A nota de voz que ESTE canal entrega — o provedor E a rede da sessão.
 *
 * `loadChannelProvider` sozinho não basta para a voz: o provedor das redes
 * sociais serve Instagram e Facebook, e só o Instagram aceita o nosso WAV
 * (medido; ver `NOTA_DE_VOZ_POR_REDE_SOCIAL`). A rede mora na própria sessão.
 * Sessão que não existe cai no provedor padrão, a mesma régua de lá.
 */
export async function loadNotaDeVozDoCanal(
  db: Queryable,
  organizationId: string,
  channelSessionId: string,
): Promise<NotaDeVoz> {
  const { rows } = await db.query<{ provider: string; rede_social: string | null }>(
    `select provider, metadata->>'social_platform' as rede_social from channel_sessions where organization_id = $1 and id = $2`,
    [organizationId, channelSessionId],
  );
  const linha = rows[0];
  if (!linha) return notaDeVozDoCanal(DEFAULT_CHANNEL_PROVIDER, null);
  return notaDeVozDoCanal(linha.provider, linha.rede_social ?? null);
}

/**
 * STOP direto da fonte (pós-fusão, mesmo banco): `contacts.is_blocked` OR
 * `contacts.force_human` OR `contacts.is_personal` OR `contacts.ai_opt_out` OR a
 * etiqueta de contato INTERNO (#2353), lidos sob o lock — não existe mais cache
 * no harness.
 *
 * `ai_opt_out` é a marca PERMANENTE "sempre atendimento humano" (issue 2379):
 * `force_human` é a trava de handoff, que a devolução limpa; esta é a que ela
 * não alcança, e por isso as duas estão no mesmo predicado.
 *
 * A etiqueta interna entra pela MESMA régua do gate de elegibilidade
 * (`lib/contacts/tags-internas.ts`), na forma SQL de lá — este é o segundo
 * caminho de envio que NÃO passa pelo gate de elegibilidade, e era por ele que o
 * texto FIXO do worker e o modelo aprovado continuavam saindo para quem ganhou a
 * etiqueta depois de o contato existir. O motivo devolvido separa as duas causas:
 * contato interno não é opt-out, e o veto não pode sair dizendo que é.
 *
 * ⚠️ O ramo do ENCONTRO (`humanMeetingCommand` — o comando de um humano) segue
 * com `is_blocked or is_personal`: a etiqueta interna NÃO cala o caminho manual,
 * que é o que a feature promete ("a conversa segue normal na Inbox, inclusive
 * para envio manual"). É o mesmo desenho do `ai_opt_out`, que também está só no
 * outro ramo.
 *
 * Exportada para a suíte de invariantes poder medir o predicado REAL contra
 * Postgres de verdade (`tests/invariants/contato-interno-barra-o-envio.test.ts`):
 * SQL transcrito dentro do teste mediria o teste contra ele mesmo.
 */
export async function readStopFlags(
  db: Queryable,
  organizationId: string,
  contactId: string,
  humanMeetingCommand = false,
): Promise<{ stopped: boolean; motivo: MotivoDoStop | null }> {
  // Pessoal não recebe nem via encontro (spec 21, etapa 11): o `or is_personal`
  // vale nos DOIS ramos — o veto segue o bloqueio até aqui.
  //
  // O `cross join lateral` avalia a régua da etiqueta UMA vez por linha e a
  // entrega nos dois lugares em que ela decide: o `stopped` e o motivo do veto.
  const { rows } = await db.query<{
    stopped: boolean;
    contato_interno: boolean;
    stop_por_handoff: boolean;
  }>(
    humanMeetingCommand
      ? 'select (is_blocked or is_personal) as stopped, false as contato_interno, false as stop_por_handoff from contacts where organization_id = $1 and id = $2'
      // `ai_opt_out` (issue 2379): a marca permanente "sempre atendimento
      // humano" entra no MESMO stop, e não numa nova consulta — o custo é
      // nulo e a garantia é que nenhum escritor futuro de `force_human` consegue
      // devolver a IA para um contato que a operação trancou.
      //
      // `stop_por_handoff` (#3310): `force_human` SOZINHO é a conversa passada
      // para a EQUIPE, não um pedido do contato para sair. `is_blocked`,
      // `is_personal` e `ai_opt_out` ficam fora dele: sobrevivem a "Devolver ao
      // automático" e, quando valem junto, vence o opt-out (a mesma ordem de
      // `lib/inbox/comando-da-conversa.ts`).
      : `select (is_blocked or force_human or is_personal or ai_opt_out or i.contato_interno) as stopped,
                i.contato_interno,
                (force_human and not (is_blocked or is_personal or ai_opt_out)) as stop_por_handoff
           from contacts
           cross join lateral (select (${sqlContatoInterno('contacts')}) as contato_interno) i
          where organization_id = $1 and id = $2`,
    [organizationId, contactId],
  );
  const linha = rows[0];
  if (linha?.stopped !== true) return { stopped: false, motivo: null };
  return {
    stopped: true,
    // Etiqueta interna vence o handoff: "Devolver ao automático" não a desfaz,
    // e a tela não pode prometer uma devolução que o gate recusaria.
    motivo:
      linha.contato_interno === true
        ? 'contato_interno'
        : linha.stop_por_handoff === true
          ? 'atendimento_com_humano'
          : 'contato_bloqueado',
  };
}

/**
 * `conversations.last_inbound_at` da conversa deste turno — o INSUMO da janela de 24h.
 *
 * Lê o carimbo, não o veredito: a janela é derivada (`messaging-window.ts`). Se a
 * conversa não existe (ou nunca teve inbound), devolve `null`, que o gate lê como
 * janela FECHADA — a direção segura.
 *
 * `channel_session_id` entra na chave porque o mesmo contato pode ter conversas em
 * números diferentes, e a janela é por conversa, não por pessoa: responder no número
 * A não abre licença para escrever pelo número B.
 */
async function readLastInboundAt(
  db: Queryable,
  organizationId: string,
  contactId: string,
  channelSessionId: string,
): Promise<Date | null> {
  const { rows } = await db.query<{ last_inbound_at: Date | null }>(
    `select last_inbound_at from conversations
      where organization_id = $1 and contact_id = $2 and channel_session_id = $3
      order by last_inbound_at desc nulls last
      limit 1`,
    [organizationId, contactId, channelSessionId],
  );
  return rows[0]?.last_inbound_at ?? null;
}

/** Trace estruturado: uma linha por gate avaliado (ids não são PII; corpo nunca é logado). */
function emitTrace(log: Logger, channelSessionId: string, trace: GateTraceEntry[]): void {
  for (const entry of trace) {
    log.info('before_send gate avaliado', {
      channel_session_id: channelSessionId,
      gate: entry.gate,
      verdict: entry.verdict,
      ...(entry.code !== undefined ? { code: entry.code } : {}),
      // detected vs allowed (só promise): números/rótulos, nunca o corpo (sem PII).
      ...(entry.detail ?? {}),
    });
  }
}

/**
 * O TIPO do envio que a tentativa representava — vocabulário fechado da coluna
 * `before_send_traces.tipo_envio` (migration 0535, #2112).
 *
 * A cadeia já SABIA o tipo (`RunBeforeSendArgs.resposta`, 0495): o que faltava
 * era gravá-lo. Sem ele, o aviso de retenção da conversa tratava TODO veto como
 * resposta e avaliava a janela errada para um disparo de follow-up — e o
 * histórico não tinha por onde responder "seguramos um DISPARO às 3h".
 */
export type TipoDeEnvio = 'resposta' | 'disparo';

/**
 * `resposta` verdadeiro vira `resposta`; TODO o resto (omitido = disparo, que é
 * o default da cadeia) vira `disparo`. O `true` explícito porque é a direção
 * que fecha: um valor inesperado não pode cair no lado que abre a janela de
 * resposta às 3h para quem não escreveu nada.
 */
export function tipoDeEnvio(resposta: boolean | undefined): TipoDeEnvio {
  return resposta === true ? 'resposta' : 'disparo';
}

/**
 * Persiste o trace da tentativa em `before_send_traces` para export por run (F4-08 acc 3).
 * Escrita autônoma no pool (não no client sob lock) para sobreviver ao rollback do veto.
 * Sem jobId = pula (testes sem job real). Falha de escrita → log.error + segue: a auditoria
 * durável é importante, mas não pode derrubar um envio legítimo (o trace do logger cobre).
 */
async function persistTrace(
  args: RunBeforeSendArgs,
  trace: GateTraceEntry[],
  veto: { gate: string; code: string } | null,
): Promise<string | null> {
  if (args.jobId === undefined) return null;
  try {
    const { rows } = await args.pool.query<{ id: string }>(
      `insert into before_send_traces
         (organization_id, job_id, contact_id, channel_session_id, trace, vetoed_gate, vetoed_code, tipo_envio)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       returning id`,
      [
        args.tenantId,
        args.jobId,
        args.leadId,
        args.channelSessionId,
        JSON.stringify(trace),
        veto?.gate ?? null,
        veto?.code ?? null,
        // #2112: o TIPO da tentativa vai junto com o veto — é o que permite ao
        // aviso de retenção avaliar a janela certa (resposta × disparo).
        tipoDeEnvio(args.resposta),
      ],
    );
    return rows[0]?.id ?? null;
  } catch (err) {
    args.log.error('falha ao persistir trace de auditoria before_send (segue: logger é backup)', {
      channel_session_id: args.channelSessionId,
      error: err instanceof Error ? err.name : 'unknown',
    });
    return null;
  }
}

async function rollback(client: pg.PoolClient, cause: unknown): Promise<void> {
  try {
    await client.query('rollback');
  } catch (rollbackErr) {
    throw new AggregateError(
      [cause, rollbackErr],
      'rollback falhou após erro na cadeia before_send',
    );
  }
}
