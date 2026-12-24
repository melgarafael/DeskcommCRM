/**
 * Os detectores léxicos da cadeia, em UCRANIANO. Cada função é a metade
 * ucraniana de um detector pt/es, que a chama; a régua (o que veta e o que deixa
 * passar) é a do original, e o corpus vive em `tests/unit/guardrails-ucraniano.test.ts`.
 */
import { normalizarUk, uk } from "@/lib/texto/ucraniano";

// —— promessa de humano (`human-promise.ts`) ——

const ALVOS =
  "менеджер§|оператор§|команд§|відділ§|керівник§|керівництв§|спеціаліст§|фахівц§|фахівець|адміністратор§|колег§|співробітник§|відповідальн§|жив(?:у|ій|ою) людин§";

/** Nome próprio do tenant, tolerando a declinação (Олена → Олені, Оленою). */
function alvo(nomes: readonly string[] | undefined): string {
  const extras = (nomes ?? [])
    .map((n) => normalizarUk(n).trim())
    .filter((n) => /^[а-щьюяєіїґ']{3,}$/u.test(n))
    .map((n) => `${n.replace(/[аяоіий]$/u, "")}§`);
  return `(?:${[ALVOS, ...extras].join("|")})`;
}

const ENCAMINHAR =
  "(?:передам|передаю|передамо|переадресую|перенаправлю|перенаправляю|переведу|переводжу|перемикаю|перемкну|покличу|кличу|покличемо|підключу|підключаю|залучу|залучаю|ескалую)";
const CONSULTAR =
  "(?:уточню|перевірю|пораджуся|обговорю|узгоджу|запитаю|спитаю|дізнаюся|дізнаюсь|проконсультуюся)";
const PASSAGEM =
  "(?:зв'яж(?:еться|уться)|підключ(?:иться|аться|ається)|приєдна(?:ється|ються)|візьм(?:е|уть)|зателефону(?:є|ють)|передзвон(?:ить|ять)|продовж(?:ить|ать))";
const RETORNO =
  "(?:відповість|відповідять|напише|напишуть|відпише|відпишуть|повернеться|повернуться|повідомить|повідомлять|розгляне|розглянуть|вирішить|вирішать|допоможе|допоможуть)";

function daAcao(a: string): RegExp[] {
  return [
    uk(`«${ENCAMINHAR}»…«${a}»`),
    uk(`«${CONSULTAR}»…«(?:з|із|зі|у|в)» (?:наш§ |моїм§ |моє§ )?${a}»`),
    uk(`«${a}»…«${PASSAGEM}»`),
    uk(`«(?:рішення|питання)»…«(?:приймає|вирішує|погоджує)» (?:наш§ )?${a}»`),
    // alegação de repasse sem objeto, frase inteira: "Вже передала!"
    uk(
      `(?:^|[.!?\\n]\\s*)(?:(?:все|добре|готово)[,!]? )?(?:я )?(?:вже )?(?:передав|передала|передано|переадресував|переадресувала)(?: вже)?\\s*(?:[.!]|$)`,
    ),
  ];
}

function doRetorno(a: string): RegExp[] {
  return [
    uk(`«${a}»…«${RETORNO}»`),
    uk(
      `«(?:як тільки|щойно|коли)»…«(?:підтверд|погод|відповід|перевір|дозвол)§(?:ять|уть|ять)»…«(?:повідомлю|напишу|відпишу|скажу)»`,
    ),
  ];
}

/** "Хочете, щоб я передав менеджеру?" é oferta: isenta só se a mensagem INTEIRA for pergunta. */
function soPedeConsentimento(t: string): boolean {
  const frases = t
    .split(/(?<=[.!?\n])/)
    .map((f) => f.trim())
    .filter(Boolean);
  if (
    frases.length > 1 &&
    uk(`^(?:зрозуміло|зрозумів|зрозуміла|добре|гаразд|ок)[.!]?$`).test(frases[0]!)
  )
    frases.shift();
  return (
    frases.length > 0 &&
    frases.every(
      (f) => f.endsWith("?") && uk(`^(?:чи )?(?:хочете|бажаєте|можу|можна|мені)»`).test(f),
    )
  );
}

function promete(body: string, padroes: RegExp[]): boolean {
  const t = normalizarUk(body);
  return !soPedeConsentimento(t) && padroes.some((re) => re.test(t));
}

export function prometeHumanoUk(body: string, nomes?: readonly string[]): boolean {
  const a = alvo(nomes);
  return promete(body, [...daAcao(a), ...doRetorno(a)]);
}

export function prometePassagemUk(body: string, nomes?: readonly string[]): boolean {
  return promete(body, daAcao(alvo(nomes)));
}

// —— retorno do próprio assistente (`retorno-do-assistente.ts`) ——

const VOLTAR =
  "(?:напишу|передзвоню|зателефоную|зв'яжуся|зв'яжусь|повернуся|повернусь|повідомлю|нагадаю|відпишу|відпишемо|напишемо|передзвонимо|зателефонуємо|зв'яжемося|повернемося|повідомимо|нагадаємо)";
const A_VOCE = "(?:вам|вас|тобі|тебе|з вами|до вас)";

const RETOMADA: readonly RegExp[] = [
  uk(`«${VOLTAR}»…«${A_VOCE}»`),
  uk(`«${A_VOCE}»…«${VOLTAR}»`),
  uk(`«${VOLTAR}» (?:завтра|пізніше|згодом|увечері|вранці)»`),
  uk(
    `«(?:команд|менеджер|оператор|спеціаліст|фахів|адміністратор|колег)§»…«(?:відповість|відповідять|напише|напишуть|передзвонить|зателефонує|зв'яжеться|зв'яжуться)»`,
  ),
];

export function prometeRetornoUk(body: string): boolean {
  const t = normalizarUk(body);
  return RETOMADA.some((re) => re.test(t));
}

// —— agenda (`horario-da-agenda.ts` e `agendaStallGate`) ——

const EVENTO = "(?:запис|візит|бронюванн§|бронь|консультаці§|зустріч)";
const FEITO = "(?:підтверджен|заброньован|оформлен|створен|призначен)§";
const MARCADO: readonly RegExp[] = [
  uk(`«(?:вас|тебе)» (?:вже |успішно )?записан§`),
  uk(`«записано (?:вас|тебе)»`),
  uk(`«(?:записав|записала|записали)» (?:вас|тебе)»`),
  uk(`«${EVENTO}» (?:(?:ваш§|на [\\p{L}\\p{N}':]+) )?(?:вже |успішно )?${FEITO}»`),
  uk(`«(?:ваш§ )?${EVENTO}» (?:вже |успішно )?(?:записан|призначен)§`),
  uk(`«підтверджу(?:ю|ємо)» ваш§ ${EVENTO}»`),
];

/** Pergunta, oferta e condição ("щоб я записала", "якщо вас записано") não afirmam nada. */
const HIPOTESE = uk("«(?:щоб|якщо|чи)»");

export function afirmaQueMarcouUk(corpo: string): boolean {
  return normalizarUk(corpo)
    .split(/(?<=[.!?\n])/)
    .filter((f) => !f.trim().endsWith("?") && !HIPOTESE.test(f))
    .some((f) => MARCADO.some((re) => re.test(f)));
}

const VERIFICAR = uk(
  `«(?:перевірю|перевіряю|уточню|уточнюю|подивлюся|подивлюсь|гляну|з'ясую)»…«(?:вільн§|розклад§|графік§|годин§|віконц§|вікна|запис§|час|часу)»`,
);

export function anunciaVerificacaoDeAgendaUk(body: string): boolean {
  return VERIFICAR.test(normalizarUk(body));
}

// —— registro sem efeito (`registro-sem-efeito.ts`) ——

const OBJETO = "(?:запит§|заявк§|замовленн§|дані|даних|інтерес§|побажанн§|контакт§|звернення)";
const REGISTREI =
  "(?:зареєстрував|зареєструвала|зафіксував|зафіксувала|записав|записала|зберіг|зберегла|вніс|внесла)";
const REGISTRADO = "(?:зареєстрован|зафіксован|записан|збережен|внесен)§";
// A negação e o futuro colados no verbo desarmam ("ще не зареєстрував", "буде зареєстровано").
const NAO = "(?<!(?<![\\p{L}])(?:не|ще не|буде|будуть) )";

const REGISTRO: readonly RegExp[] = [
  uk(`${NAO}«${REGISTREI}»…«${OBJETO}»`),
  uk(`«${OBJETO}»…${NAO}«(?:${REGISTREI}|${REGISTRADO})»`),
];

export function afirmaRegistroUk(body: string): boolean {
  const t = normalizarUk(body);
  return REGISTRO.some((re) => re.test(t));
}

// —— urgência (`sinal-de-urgencia.ts`) ——

const URGENCIA = uk(
  "«(?:термінов§|пожеж§|горить|загорі§|дим|задимлен§|запах§ (?:газу|горілого)|витік§ газу|не диха§|знепритомн§|непритомн§|кровотеч§|кровить|іскрить|коротке замикання|б'є струмом|вдарило струмом|гальма не працюють|небезпечно|небезпека|рятуйте|швидку)»",
);

export function temUrgenciaUk(body: string): boolean {
  return URGENCIA.test(normalizarUk(body));
}
