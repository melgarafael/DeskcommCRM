/**
 * Elegibilidade de atendente para roteamento (spec 13 §5).
 *
 * Elegível = disponível ∧ dentro do horário (schedule tz-aware) ∧ abaixo da
 * capacidade. Lógica PURA e testável — o worker de G5-02 (cron TS) importa daqui
 * e passa o `now` + a carga atual (conversas abertas atribuídas). Sem acesso a
 * DB, sem relógio implícito: o `now` é sempre injetado (teste usa clock mockado).
 *
 * ⚠️ NÃO HÁ MAIS AUTO-OFFLINE POR PRESENÇA, e a remoção é o conserto.
 *
 * Havia aqui um `HEARTBEAT_TIMEOUT_MINUTES = 15` e um `isHeartbeatStale`, que
 * o cron `/api/v1/cron/attendant-heartbeat` usava para gravar
 * `is_available = false` em quem não desse sinal de vida. **O sinal nunca
 * existiu**: varredura do repositório inteiro em 2026-09-11 não achou emissor
 * nenhum — nem hook, nem `setInterval`, nem `beforeunload`. O único escritor de
 * `last_heartbeat_at` era o próprio botão, no clique.
 *
 * Então a varredura derrubava TODO atendente ~15 min depois de ele se declarar
 * de plantão, em toda instalação, sempre. E nada o religava: a jornada
 * publicada só sabe RESTRINGIR (`isWithinSchedule`), nunca ACENDER.
 *
 * A causa raiz era de modelagem: `is_available` carregava duas coisas na mesma
 * coluna — "eu me declarei de plantão" (decisão, que dura) e "meu navegador
 * está vivo agora" (presença, que expira). A varredura de presença escrevia por
 * cima da decisão.
 *
 * Agora `is_available` é só a decisão, e quem manda no dia a dia é a jornada,
 * CALCULADA a cada leitura (`estaDePlantao`). Calcular em vez de gravar é o que
 * faz o "religa sozinho" existir: não há o que religar, porque nada foi
 * desligado — e é o anti-pattern 5 da doutrina ao contrário (campo sincronizado
 * por cron que devia ser derivado).
 */
import type { AvailabilitySchedule } from "@/lib/schemas/routing";

/**
 * Status de conversa que contam como "carga" do atendente (aberta atribuída);
 * resolved/closed/archived não. Fonte única: o worker de roteamento (elegibilidade
 * por capacidade) e o painel de atendimento (carga exibida) leem daqui — o número
 * que o manager vê é o mesmo que o router usa.
 */
export const OPEN_LOAD_STATUSES = ["open", "pending", "claimed", "ai_handling"] as const;

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * Momento local (dow 0-6 + "HH:MM") de `now` no timezone dado. tz-aware via
 * Intl (stdlib, sem dependência) — respeita DST do fuso.
 *
 * EXPORTADA porque a agenda (`lib/agenda/fuso.ts`) faz a MESMA pergunta — em que
 * dia da semana cai este instante, no fuso da jornada — e escrever uma segunda
 * versão dela seria a duplicação que já custou um bug de fuso a esta base. O
 * corpo não mudou; só deixou de ser privado ao módulo.
 */
export function localMoment(now: Date, timezone: string): { dow: number; hhmm: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const dow = WEEKDAY_INDEX[get("weekday")] ?? 0;
  const hhmm = `${get("hour")}:${get("minute")}`;
  return { dow, hhmm };
}

/** "HH:MM" → minuto do dia (0–1440). */
function minutoDoDia(hhmm: string): number {
  const [h, m] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
}

/**
 * O minuto em que a janela FECHA (exclusivo). `24:00` e `23:59` valem 1440, a
 * meia-noite seguinte (#6584).
 *
 * `24:00` é a forma explícita, que a API aceita. `23:59` é a que a tela grava:
 * o `<input type="time">` não escreve 24:00, então "o dia inteiro" chega aqui
 * como 00:00–23:59. Lido ao pé da letra, com fim exclusivo, isso tirava do
 * plantão e do roteamento, entre 23:59:00 e 23:59:59, quem atende o dia todo —
 * e abria esse buraco em todo turno noturno dividido (22:00–23:59 + 00:00–06:00).
 *
 * Ler `23:59` como fim do dia conserta quem JÁ salvou assim sem pedir que edite
 * nada. O custo é um minuto: uma janela 08:00–23:59 passa a cobrir também o
 * último minuto do dia. Qualquer outro fim continua exclusivo — 18:00 fecha às
 * 18:00. A agenda lê pela MESMA regra (`horariosLivres` e, no banco,
 * `fn_calendar_service_person_available`), senão o selo e a agenda diriam
 * coisas diferentes da mesma jornada.
 */
export function minutoDoFimDaJanela(fim: string): number {
  return fim === "23:59" ? 1440 : minutoDoDia(fim);
}

/**
 * `now` cai dentro de alguma janela do schedule?
 * `windows` vazio (default do DB `{}`) = sem restrição de horário ⇒ true (24/7);
 * janelas existem para RESTRINGIR, não para habilitar.
 */
export function isWithinSchedule(
  schedule: Pick<AvailabilitySchedule, "timezone" | "windows"> | null | undefined,
  now: Date,
): boolean {
  const windows = schedule?.windows ?? [];
  if (windows.length === 0) return true;
  const timezone = schedule?.timezone || "America/Sao_Paulo";
  const { dow, hhmm } = localMoment(now, timezone);
  const minuto = minutoDoDia(hhmm);
  return windows.some(
    (w) => w.dow === dow && minuto >= minutoDoDia(w.start) && minuto < minutoDoFimDaJanela(w.end),
  );
}

/**
 * O atendente está de plantão NESTE instante?
 *
 * A regra inteira, e ela é a que o dono do produto enuncia:
 *
 * | chave | jornada publicada | agora |
 * |-------|-------------------|-------|
 * | desligada | qualquer | **off** — decisão de gente vence tudo |
 * | ligada | nenhuma | **on 24/7** |
 * | ligada | tem | **on dentro dela, off fora** — e volta sozinho |
 *
 * DERIVADA, nunca gravada. É o que torna "religa sozinho" verdade sem cron
 * nenhum: às 18h01 a conta dá `false`, às 08h00 do dia seguinte dá `true`, e
 * ninguém escreveu nada no banco no meio. Gravar exigiria uma rodada periódica
 * para reacender — que é o anti-pattern 5 da doutrina, e foi o que estava aqui.
 *
 * Esta é a MESMA conta que `isAttendantEligible` faz (sem a capacidade): a tela
 * e o roteador têm de dizer a mesma coisa sobre a mesma pessoa. Antes não
 * diziam — a tela lia presença e o roteador lia a jornada.
 */
export function estaDePlantao(
  input: {
    isAvailable: boolean;
    schedule?: Pick<AvailabilitySchedule, "timezone" | "windows"> | null;
    /** `true` = recebe conversa online a qualquer hora (A29, parte 2): a jornada não vale. */
    onlineAnyTime?: boolean;
  },
  now: Date,
): boolean {
  return input.isAvailable && (input.onlineAnyTime === true || isWithinSchedule(input.schedule ?? null, now));
}

/**
 * A JORNADA **ABRIU AGORA**? — a porta 3 do roteamento (#3916).
 *
 * ─── O defeito que esta pergunta existe para consertar ──────────────────────
 *
 * A jornada é DERIVADA na leitura (`estaDePlantao`): ninguém escreve nada quando
 * a janela vira, e por isso ninguém AVISA o roteamento de que ela virou. Uma
 * conversa que não achou elegível volta para o `event_log` com backoff
 * (`requeued_no_eligible`) e só é tentada de novo quando o backoff vence (até
 * 15 minutos, ou mais com `backoff_seconds` alto). Numa fila que ABRIU agora
 * não chega evento nenhum: o atendente entra de plantão, a conversa espera a
 * próxima tentativa, e a tela mostra os dois disponíveis.
 *
 * A conta é a mesma de `isWithinSchedule`, feita nos DOIS instantes que
 * interessam: o de um `janelaMs` atrás e o de agora. "Estava fora e passou para
 * dentro" é a abertura.
 *
 * ─── Por que ela é idempotente SEM coluna de estado ─────────────────────────
 *
 * Não existe "já avisei" gravado em lugar nenhum — e não precisa: passado o
 * primeiro tick dentro da janela, o instante de trás também está dentro e a
 * resposta é `false` por CONSTRUÇÃO. Gravar a abertura exigiria uma coluna, uma
 * migration e um cron para limpá-la; a derivação não tem estado para divergir.
 *
 * A `janelaMs` é a cadência de quem pergunta (o `routing-worker` roda `* * * * *`,
 * então 60 s): com ela, exatamente UM tick por abertura responde `true`. Janela
 * maior daria dois acordes na virada de um minuto para o outro; menor perderia a
 * abertura quando o tick atrasa — e o atraso de um tick é o normal de um crond.
 *
 * `windows` vazio (24/7) NUNCA abre: sem restrição não há virada a avisar, e
 * `isWithinSchedule` já responde `true` nos dois lados da conta.
 */
export function abriuOHorario(
  schedule: Pick<AvailabilitySchedule, "timezone" | "windows"> | null | undefined,
  agora: Date,
  janelaMs: number,
): boolean {
  const antes = new Date(agora.getTime() - janelaMs);
  return !isWithinSchedule(schedule, antes) && isWithinSchedule(schedule, agora);
}

export interface AttendantEligibilityInput {
  isAvailable: boolean;
  capacity: number;
  /**
   * `true` = sem limite de conversas abertas (A29): a conta de folga não vale.
   * Ausente/`false` é o comportamento de sempre (carga < capacidade). Existe para
   * quem vende com ciclo de meses ou anos (imóveis, consultoria, advocacia) e
   * carrega centenas de clientes em atendimento ao mesmo tempo.
   */
  capacityUnlimited?: boolean;
  /** Conversas abertas atribuídas ao atendente (carga atual). */
  currentLoad: number;
  /**
   * `true` = recebe conversa online a qualquer hora (A29, parte 2): a jornada
   * publicada serve à Agenda (visitas) e NÃO restringe o roteamento desta pessoa.
   * Ausente/`false` é o de sempre (a jornada restringe). A chave `isAvailable`
   * continua mandando.
   */
  onlineAnyTime?: boolean;
  schedule?: Pick<AvailabilitySchedule, "timezone" | "windows"> | null;
}

/** disponível ∧ com folga (carga < capacidade, ou sem limite) ∧ dentro do horário (§5), ou a qualquer hora se a pessoa optou. */
export function isAttendantEligible(input: AttendantEligibilityInput, now: Date): boolean {
  return (
    input.isAvailable &&
    (input.capacityUnlimited === true || input.currentLoad < input.capacity) &&
    (input.onlineAnyTime === true || isWithinSchedule(input.schedule ?? null, now))
  );
}
