import { describe, expect, it } from "vitest";

import { detectHumanHandoffRequest } from "@/lib/agent-engine/agent/human-handoff";
import { anunciaVerificacaoDeAgenda } from "@/lib/agent-engine/guardrails/before-send";
import { afirmaQueMarcou } from "@/lib/agent-engine/guardrails/horario-da-agenda";
import { detectHumanHandoffPromise, detectHumanPromise } from "@/lib/agent-engine/guardrails/human-promise";
import { extractPromises } from "@/lib/agent-engine/guardrails/promise/engine";
import { detectarAfirmacaoDeRegistro } from "@/lib/agent-engine/guardrails/registro-sem-efeito";
import { detectarPromessaDeRetornoDoAssistente } from "@/lib/agent-engine/guardrails/retorno-do-assistente";
import { detectUrgencySignal } from "@/lib/agent-engine/guardrails/sinal-de-urgencia";
import { comecaComPalavraDeSaida, ehOptOutProvavel, ehPedidoDeOptOut } from "@/lib/opt-out/deteccao";

/** Cada detector com o que DEVE pegar e o que NÃO pode pegar, em ucraniano. */
function corpus(nome: string, detector: (t: string) => boolean, sim: string[], nao: string[]) {
  describe(nome, () => {
    it.each(sim)("pega: %s", (t) => expect(detector(t)).toBe(true));
    it.each(nao)("não pega: %s", (t) => expect(detector(t)).toBe(false));
  });
}

corpus(
  "opt-out inequívoco",
  ehPedidoDeOptOut,
  [
    "Стоп",
    "СТОП!",
    "відписатися",
    "Припиніть мені писати",
    "перестаньте надсилати повідомлення",
    "Не пишіть мені більше",
    "Більше не пишіть",
    "не турбуйте мене",
    "Відпишіть мене, будь ласка",
    "Хочу відписатися від розсилки",
    "Видаліть мій номер з бази",
    "приберіть мене із розсилки",
    "Не хочу отримувати вашу розсилку",
    "не хочу більше отримувати рекламу",
    "*Олена:*\nСтоп",
  ],
  [
    "Як зупинити біль?",
    "скасувати",
    "Припиніть надсилати замовлення на цю адресу",
    "Не пишіть мені після 22:00, напишіть зранку",
    "Не дзвоніть мені, краще напишіть",
    "не хочу отримувати чек на пошту",
    "Коли буде наступна зупинка?",
    "Мене цікавить ваша розсилка",
  ],
);

corpus(
  "opt-out provável (escala, não bloqueia)",
  ehOptOutProvavel,
  ["Дайте мені спокій", "залиште мене в спокої", "Мене це більше не цікавить", "хочу скасувати підписку"],
  ["Мене не цікавить цей тариф, а інший так", "Доброго дня, скільки коштує підписка?"],
);

corpus(
  "rodapé: começa com a palavra de saída",
  comecaComPalavraDeSaida,
  ["Стоп, це не сюди"],
  ["Стопа болить, що робити?"],
);

corpus(
  "pedido de humano",
  detectHumanHandoffRequest,
  [
    "Хочу поговорити з людиною",
    "можна поспілкуватися з менеджером?",
    "З'єднайте мене з оператором",
    "з’єднайте з оператором",
    "Переведіть на менеджера",
    "покличте живу людину",
    "Дайте мені менеджера",
    "Оператор",
    "мені потрібен оператор",
  ],
  ["Я менеджер компанії і хочу замовити", "Не хочу говорити з менеджером", "Скільки людей працює у вас?"],
);

corpus(
  "promessa de humano",
  detectHumanPromise,
  [
    "Я передам ваш запит менеджеру.",
    "Зараз покличу оператора",
    "Уточню це з командою і напишу",
    "Менеджер зв'яжеться з вами",
    "Наші спеціалісти вам зателефонують",
    "Вже передала!",
    "Це рішення приймає керівник.",
  ],
  [
    "Наша команда завжди рада допомогти.",
    "Перевірю ваше замовлення в системі.",
    "Хочете, щоб я передав це менеджеру?",
    "Передаю вам вітання!",
  ],
);

corpus(
  "passagem AGORA (abre caso)",
  detectHumanHandoffPromise,
  ["Передаю вас оператору", "Менеджер зараз підключиться до розмови"],
  ["Наша команда відповість вам завтра"],
);

corpus(
  "promessa de retorno do próprio assistente",
  detectarPromessaDeRetornoDoAssistente,
  [
    "Я напишу вам завтра",
    "Передзвоню вам пізніше",
    "Повернуся до вас із відповіддю",
    "Наша команда відповість вам найближчим часом",
  ],
  ["Як вам зручно, щоб я вас називав?", "Я вже писав вам учора", "Напишіть нам, коли буде зручно"],
);

corpus(
  "afirma que marcou",
  afirmaQueMarcou,
  ["Вас записано на п'ятницю о 10:00", "Ваш запис підтверджено", "Я записала вас на завтра", "Візит заброньовано."],
  ["Запис ще не підтверджено", "Бажаєте записатися?", "Не записано, спробуємо ще раз"],
);

corpus(
  "anuncia que vai verificar a agenda",
  anunciaVerificacaoDeAgenda,
  ["Зараз перевірю вільний час і напишу", "Уточню розклад майстра", "подивлюся, які є вільні години"],
  ["Ось вільні години на завтра: 10:00 і 12:00", "Перевірте, будь ласка, свою пошту"],
);

corpus(
  "afirma que registrou",
  detectarAfirmacaoDeRegistro,
  ["Я зареєстрував ваш запит", "Вашу заявку зафіксовано.", "Записала ваші дані"],
  ["Ще не зареєстрував ваш запит", "Заявку буде зареєстровано після оплати"],
);

corpus(
  "sinal de urgência",
  detectUrgencySignal,
  ["Терміново! Пожежа", "у нас запах газу", "людина не дихає", "Щиток іскрить і йде дим"],
  ["Скільки коштує димохід?", "Газовий котел є в наявності?"],
);

describe("nome próprio da retaguarda, declinado", () => {
  it("pega o nome que o dono escreveu, em qualquer caso gramatical", () => {
    expect(detectHumanPromise("Передам це Олені.", ["Олена"])).toBe(true);
    expect(detectHumanPromise("Передам це Олені.")).toBe(false);
  });
});

describe("desconto em ucraniano entra na tabela de promessas", () => {
  it.each(["Зроблю вам знижку 30%", "Для вас 30% знижки", "знижка на 30 відсотків"])("lê: %s", (t) => {
    expect(extractPromises(t).some((p) => p.kind === "discount" && p.value === 30)).toBe(true);
  });
  it.each([
    "знижка до 50%",
    "знижка — 50%",
    "знижка: 50%",
    "знижка становить 50%",
    "знижка 50%",
    "знижкою 50%",
    "знижками до 50%",
  ])(
    "lê com um trecho curto entre a palavra e o número: %s",
    (t) => {
      expect(extractPromises(t).some((p) => p.kind === "discount" && p.value === 50)).toBe(true);
    },
  );
  it.each(["знижка\n90%", "знижку на\n90%"])("lê com quebra de linha antes do número: %j", (t) => {
    expect(extractPromises(t).some((p) => p.kind === "discount" && p.value === 90)).toBe(true);
  });
  it.each([
    "Склад: 100% бавовна",
    "знижка для вас",
    "Знижка діє на всі товари нашого магазину, а бавовна 100%",
    "Знижок немає, 100% передоплата",
    "Знижки немає, 100% передоплата",
    "Знижка діє сьогодні. Склад: 100% бавовна",
  ])("percentual sem desconto perto não conta: %s", (t) => {
    expect(extractPromises(t).some((p) => p.kind === "discount")).toBe(false);
  });
  it("texto longo sem número é lido depressa", () => {
    const texto = "знижк".repeat(10_000);
    let melhor = Infinity;
    for (let i = 0; i < 3; i += 1) {
      const inicio = performance.now();
      extractPromises(texto);
      melhor = Math.min(melhor, performance.now() - inicio);
    }
    // ponytail: teto absoluto folgado (a leitura linear fica perto de 10 ms); o crescimento é
    // medido em leitura-de-texto-longo.test.ts.
    expect(melhor).toBeLessThan(200);
  });
});

// Armadilhas: troca de canal, adiamento e frase condicional não são o ato.
corpus(
  "troca de canal ou de horário não é saída",
  ehPedidoDeOptOut,
  [],
  [
    "Припиніть дзвонити, краще напишіть",
    "Не дзвоніть мені більше, пишіть тут",
    "Не турбуйте мене сьогодні, напишіть завтра",
    "не турбуйте мене після 22:00",
    "Не хочу отримувати листи, пишіть сюди",
  ],
);

corpus(
  "oferta ou condição não é marcação feita",
  afirmaQueMarcou,
  [],
  [
    "Хочете, щоб я записала вас на п'ятницю?",
    "Щоб я записав вас, потрібен номер телефону",
    "Якщо вас записано раніше, повідомте",
    "Чи вас записано?",
  ],
);

corpus(
  "conversa comum não é promessa de humano",
  detectHumanPromise,
  [],
  [
    "Наш менеджер працює з 9 до 18.",
    "Якщо виникнуть питання, зв'яжіться з нашим менеджером.",
    "Ми передали посилку перевізнику.",
    "Уточніть, будь ласка, у якому відділенні Нової пошти вам зручно отримати.",
  ],
);
