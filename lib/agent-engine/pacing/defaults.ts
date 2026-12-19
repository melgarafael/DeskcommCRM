/**
 * Defaults CONSERVADORES do motor anti-ban (F2-11) — a FONTE ÚNICA dos números
 * de pacing do daemon (blueprint 5.2: números anti-ban são fonte única e
 * inconsistente → knobs, nunca constantes). `scripts/lint-pacing.ts` reprova
 * literal de pacing em qualquer outro arquivo de daemon/src.
 *
 * Override por número/sessão: linha em `channel_knobs` (0010) — coluna NULL cai
 * aqui. O CAP DIÁRIO ABSOLUTO não mora aqui nem em channel_knobs: a fonte única
 * é `channel_sessions.daily_message_limit` (regra dura nº 3) — mesmo banco agora,
 * a cadeia de envio lê por query direta e injeta em `decidePacing` (`crmDailyLimit`).
 */

/** Degrau de warm-up: a partir de `minAgeDays` de idade do número vale `cap` envios/dia; `cap: null` = formado (sem cap de warm-up — resta só o limite do CRM). */
export interface WarmupStep {
  minAgeDays: number;
  cap: number | null;
}

/**
 * Horário de UM dia da semana, na convenção do pedido: `inicio` inclusive,
 * `fim` exclusivo, ambos em hora local do tenant (0..24).
 */
export interface HorarioDoDia {
  inicio: number;
  fim: number;
}

/**
 * Horário próprio por dia da semana (#5716): `{ 6: { inicio: 8, fim: 14 } }`
 * para o sábado. Dia AUSENTE = o par de sempre (`windowStartHour/windowEndHour`
 * no disparo, `janela.inicio/fim` na campanha) — é o que mantém o formato antigo
 * valendo igual, sem migração de dados.
 *
 * Só a janela de DISPARO lê isto (prospecção, massa, retomada e lembrete). A
 * janela de RESPOSTA (#0495) continua com um par único: são decisões separadas,
 * e mudar a resposta sem pedido mudaria comportamento que já existe.
 */
export type HorarioPorDia = Partial<Record<number, HorarioDoDia>>;

export interface PacingKnobs {
  /** Intervalo mínimo entre envios do MESMO número (ms). */
  throttleMs: number;
  /** Teto do jitter randômico somado ao throttle e ao next_allowed_at (ms) — intervalo fixo é assinatura de bot. */
  jitterMaxMs: number;
  /**
   * Parcela FIXA do atraso humano antes da 1ª bolha (ms): ver a notificação,
   * abrir a conversa, ler o que o cliente escreveu. Existe separada do termo
   * proporcional porque mesmo um "Sim!" tem esse custo (atraso-humano.ts).
   * NULL em channel_knobs = este default.
   */
  atrasoNotarMs: number;
  /** Taxa de digitação do atraso humano (ms por caractere) — default 22ms ≈ 45 c/s. NULL = default. */
  msPorCaractere: number;
  /** Piso do atraso humano (ms) — abaixo dele o atraso não significa nada. NULL = default. */
  atrasoMinimoMs: number;
  /** Teto do atraso humano (ms) — acima dele o silêncio lê como queda. NULL = default. */
  atrasoMaximoMs: number;
  /**
   * Janela horária de DISPARO [start, end) na hora local do tenant — vale para o
   * disparo em massa (`lib/prospecting/worker.ts`) e para a retomada de conversa
   * parada (`lib/automation/janela-do-canal.ts`).
   */
  windowStartHour: number;
  windowEndHour: number;
  /**
   * Janela horária da RESPOSTA do agente [start, end), na mesma hora local.
   *
   * ═══ Por que ela é separada ═══
   *
   * Responder e disparar são riscos diferentes. Disparar 50 mensagens de madrugada
   * banina o número; responder UMA pessoa que escreveu às 3h é o serviço, e é o
   * que o dono comprou. Com um knob só, abrir o atendimento para 24h abria
   * junto o disparo — e o dono pediu exatamente para que NÃO abrisse.
   *
   * Por isso o `PacingInput` do gate tem `resposta_*` em vez de mexer na janela
   * global: `insideWindow` do disparo continua lendo `window*`, e a RESPOSTA lê
   * estes dois. Um canal que nunca gravou as colunas novas (`null` no banco)
   * recebe `PACING_DEFAULTS.resposta*` — que espelham `window*` —, então nenhum
   * clone muda de comportamento por omissão.
   *
   * ⚠️ `allowSunday` NÃO tem par aqui de propósito: domingo liberado é o default
   * desde a 0010 e vale para as duas janelas. Se um dia domingo virar knob
   * separado, ele pertence aqui, não em `PacingInput`.
   */
  respostaStartHour: number;
  respostaEndHour: number;
  /**
   * Enviar aos domingos. **Ligado por default** — a janela horária cala à noite,
   * e o domingo inteiro mudo era cortesia demais: num CRM de atendimento, quem
   * escreve no domingo espera resposta no domingo.
   *
   * Vale para resposta, disparo em massa e retomada — mas NÃO para a
   * prospecção, que tem os dias próprios (`prospeccaoDias`, 0642). Desligar o
   * domingo aqui não cala a prospecção de domingo (e vice-versa).
   */
  allowSunday: boolean;
  /**
   * Dias da semana em que a PROSPECÇÃO pode abordar (0=domingo … 6=sábado,
   * convenção `getDay`). Só a prospecção lê isto (via `PacingInput.prospeccao`):
   * resposta, disparo em massa e retomada seguem `allowSunday`.
   *
   * ═══ Por que não é o `allowSunday` ═══
   *
   * O domingo único valia para as duas janelas: quem faz prospecção ativa e
   * desliga o domingo para não incomodar no fim de semana calava junto a
   * RESPOSTA de domingo — e quem escreve no domingo espera resposta no
   * domingo. Dias próprios desamarram as duas decisões; as HORAS da prospecção
   * continuam as de disparo (`window*`).
   */
  prospeccaoDias: number[];
  /**
   * Horário PRÓPRIO por dia da semana (#5716). Ausente/null = o par de sempre em
   * todos os dias — o formato antigo, sem migração. Dia sem entrada também cai
   * no par de sempre. Vale para o disparo (prospecção, massa, retomada e
   * lembrete); a janela de RESPOSTA segue com o par único dela.
   */
  horarioPorDia?: HorarioPorDia | null;
  /** IANA timezone do tenant — a janela é avaliada NELA. */
  timezone: string;
  /**
   * O teto diário conta SÓ a abordagem (1ª mensagem a pessoa nova)?
   *
   * Desligado (default) = a régua de sempre: o teto mede todo disparo —
   * abordagem e follow-up de quem já foi abordado. Ligado, o follow-up de quem
   * já foi abordado não gasta nem espera o teto; a abordagem continua contando
   * e sendo barrada. Em NENHUM dos dois casos a resposta a quem escreveu passa
   * pelo teto (9061), e em nenhum deles o throttle ou a janela horária mudam.
   *
   * É opção POR CANAL porque o número é quem é banido: uma empresa com dois
   * números pode querer o teto só na abordagem num deles e a régua cheia no
   * outro. O default `false` mantém byte a byte o comportamento de quem nunca
   * abrir a ficha.
   */
  tetoSoAbordagem: boolean;
  /**
   * TETO DIÁRIO PRÓPRIO DO FOLLOW-UP — o teto de SEGURANÇA de quem já foi
   * abordado (#3851/#4063).
   *
   * Sem ele, ligar `tetoSoAbordagem` abria um buraco: o follow-up deixava de gastar
   * e de esperar o teto de abordagem (que é o objetivo da opção), mas nada o
   * segurava — 200, 300, 400 follow-ups no mesmo dia saíam todos. O que leva a
   * banimento é o número falar em VOLUME, e follow-up é mensagem como qualquer
   * outra: a opção tira a régua errada, não a única.
   *
   * Conta os disparos do dia que NÃO são abordagem (`pacing_ledger.abordagem`) nem
   * resposta — a mesma conta que o estado já traz. É um teto SEPARADO do de
   * abordagem: um número pode bater o teto de abordagem (20) e continuar falando
   * com quem já conhece, mas não sem limite.
   *
   * Lido do mesmo lugar que os outros limites: os knobs do canal
   * (`channel_knobs.followup_daily_cap`; NULL = este default). Só arma com
   * `tetoSoAbordagem` ligado — desligado, a régua é a de sempre (todo disparo conta
   * no teto de abordagem/warm-up) e este número não é lido.
   */
  followupDailyCap: number;
  /** Degraus de warm-up ordenados por minAgeDays crescente (o primeiro cobre idade 0). */
  warmupDailyCaps: WarmupStep[];
}

/**
 * O RITMO DE CONVERSAS NOVAS — o único freio que fala com quem digita (#5893).
 *
 * ═══ Por que este número existe, e por que ele NÃO freia ═══
 *
 * Os outros limites deste arquivo medem DISPARO: O número que estoura o teto de
 * warm-up é o que manda 200 mensagens em laço. O risco medido na #5893 é outro:
 * uma equipe de 13 pessoas no mesmo número abriu **81 conversas novas num dia e
 * 29 numa hora**, quase todas iniciadas pela equipe, e o WhatsApp restringiu o
 * número sem ninguém ser avisado. Velocidade de digitação não é o problema —
 * VOLUME DE CONTATOS NOVOS é.
 *
 * Por isso este número ALERTA e nunca bloqueia: quem digita é uma pessoa
 * atendendo alguém, e um 429 aqui seria o sistema recusando o trabalho para
 * proteger um número que ninguém mandou proteger. O envio segue; o aviso é o
 * produto.
 *
 * ═══ Os dois degraus ═══
 *
 * A régua é a do aquecimento, não uma nova: número em aquecimento tem teto
 * baixo, número formado pode falar mais. "Aquecido" é `numeroJaAquecido`
 * (`lib/ai/pacing-knobs`), a MESMA conta que decide o teto diário do motor —
 * declarar "pular o aquecimento" na ficha move os dois de uma vez.
 *
 * Os valores são os do pedido (#5893): 5/h e 20/dia em aquecimento, 15/h e
 * 60/dia formado. Ficam AQUI, e não em `channel_knobs` só, porque são o default
 * de quem nunca abriu a ficha — a coluna da conexão (`conversas_novas_por_hora`,
 * `conversas_novas_por_dia`) só sobrepõe.
 *
 * `limiarDeAtencao` é a fração em que a faixa aparece: 80% do limite, como
 * pedido — avisar no limite exato avisaria depois de já ter passado.
 */
export interface LimitesDeConversasNovas {
  /** Conversas novas permitidas na última hora (janela MÓVEL de 60 min). */
  porHora: number;
  /** Conversas novas permitidas nas últimas 24h (janela MÓVEL de 24h). */
  porDia: number;
}

export const CONVERSAS_NOVAS: {
  emAquecimento: LimitesDeConversasNovas;
  aquecido: LimitesDeConversasNovas;
  /** Fração do limite a partir da qual a faixa de atenção aparece (0 < x <= 1). */
  limiarDeAtencao: number;
} = {
  emAquecimento: { porHora: 5, porDia: 20 },
  aquecido: { porHora: 15, porDia: 60 },
  limiarDeAtencao: 0.8,
};

/**
 * Limites de SANIDADE da edição de knobs no Console (FU-14) — validação de entrada do
 * operador, não defaults de comportamento. Moram aqui porque a doutrina proíbe número de
 * pacing fora deste módulo (scripts/lint-pacing.ts); o Console os importa em vez de
 * cravar literais.
 */
export const KNOB_BOUNDS = {
  /** teto de intervalo/jitter aceito na UI (ms). */
  intervalMaxMs: 600_000,
  /** teto de ms_por_caractere aceito na UI (ms) — 202ms ≈ 5 c/s é absurdamente lento; nada real precisa de mais. */
  msPorCaractereMax: 200,
  /** teto do atraso máximo aceito na UI (ms) — o piso é o default do anti-ban (1200). */
  atrasoMaximoMsMax: 60_000,
  /** maior hora aceita como INÍCIO de janela (fim vai até 24). */
  hourLastStart: 23,
  /** fim de janela é exclusivo e pode chegar à meia-noite seguinte. */
  hourEnd: 24,
} as const;

export const PACING_DEFAULTS: PacingKnobs = {
  throttleMs: 1200, // 1 msg / 1,2s
  jitterMaxMs: 800,
  // Números do atraso humano antes da 1ª bolha (atraso-humano.ts). Espelham os
  // valores que foram SEMPRE os literais do módulo — regressão zero para quem
  // nunca configurou. Coluna em channel_knobs NULL cai aqui.
  atrasoNotarMs: 900,
  msPorCaractere: 22,
  atrasoMinimoMs: 1200,
  atrasoMaximoMs: 7500,
  windowStartHour: 7, // janela 7h-22h
  windowEndHour: 22,
  // Espelha a janela de disparo: quem nunca gravou as colunas `resposta_*`
  // continua com o comportamento de sempre (a resposta espera fora da janela).
  // O dono que QUER 24h grava 0 e 24 no `channel_knobs` — não neste arquivo,
  // que é default de fallback, não configuração de instalação.
  respostaStartHour: 7,
  respostaEndHour: 22,
  allowSunday: true,
  // Todos os dias = o comportamento de antes (o default do `allowSunday` também
  // é ligado). Quem tinha `allow_sunday = false` recebe seg–sáb no backfill da
  // 0642, não aqui — default de fallback nunca reescreve escolha de ninguém.
  prospeccaoDias: [0, 1, 2, 3, 4, 5, 6],
  // Sem entrada por dia = o par `window*` vale para todos os dias, que é o
  // formato de antes da #5716. Presente aqui para que o caminho do banco (que
  // devolve `null` quando a coluna está vazia) e o de fallback devolvam a MESMA
  // forma de knob — as invariantes comparam o objeto inteiro.
  horarioPorDia: null,

  timezone: 'America/Sao_Paulo',
  // Desligado: o teto do dia mede todo disparo (abordagem + follow-up de quem já
  // foi abordado), como sempre mediu. Ligar é decisão do dono do canal, um por um.
  tetoSoAbordagem: false,
  // Teto de SEGURANÇA do follow-up (#4063): 200 disparos/dia que não são abordagem
  // nem resposta. Alto de propósito — o volume de retomada de uma operação real
  // cabe nele — e finito de propósito: com a opção ligada, o follow-up não tem
  // mais o teto de abordagem segurando, e sem um número aqui a única coisa entre
  // o número e um blast seria a janela horária.
  followupDailyCap: 200,
  // Número sem linha em channel_knobs é tratado como idade 0 (o degrau mais
  // conservador) até alguém registrar number_activated_at.
  warmupDailyCaps: [
    { minAgeDays: 0, cap: 20 },
    { minAgeDays: 4, cap: 50 },
    { minAgeDays: 8, cap: 100 },
    { minAgeDays: 15, cap: 200 },
    { minAgeDays: 31, cap: null },
  ],
};
