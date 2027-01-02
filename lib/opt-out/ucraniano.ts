/**
 * Pedido de saída em UCRANIANO. A régua é a de `deteccao.ts`: inequívoco só a
 * palavra sozinha ou frase cujo objeto é a COMUNICAÇÃO; o duvidoso escala.
 * "скасувати" sozinho fica de fora pela mesma razão do `cancelar` (#4579).
 */
import { normalizarUk, uk } from "@/lib/texto/ucraniano";

const PALAVRAS = new Set(["стоп", "відписатися", "відписатись", "відписка", "відпишіть"]);

const VERBOS =
  "(?:писати|пишіть|надсилати|надсилайте|присилати|присилайте|слати|шліть|дзвонити|дзвоніть|телефонувати|телефонуйте|турбувати|турбуйте)";
/** O que se manda ou não se quer receber SEM ser pedido de saída: coisa da compra. */
const COISAS = "(?:чек§|замовленн§|посилк§|товар§|квитанці§|рахун§|накладн§|документ§)";
const ENVIOS = "(?:розсилк§|повідомленн§|реклам§|спам§|смс|sms|листи|листів)";

const FRASES: readonly RegExp[] = [
  uk(
    `«(?:припиніть|припини|перестаньте|перестань|досить|годі)» (?:мені |нам )?${VERBOS}»(?! (?:мені )?(?:ваш§ |мої§ |це |цей )?${COISAS})`,
  ),
  // "не пишіть мені більше" / "більше не пишіть": o "більше" é o que separa de
  // "не пишіть мені після 22:00".
  uk(`«не ${VERBOS}»(?: мені| нам| сюди)? більше»`),
  uk(`«більше (?:мені |нам |сюди )?не ${VERBOS}»`),
  // adiar não é sair: "не турбуйте мене сьогодні / після 22:00".
  uk(
    `«не турбуйте (?:мене|нас)»(?! (?:сьогодні|зараз|завтра|після|до|вночі|зранку|ввечері|увечері|у вихідні)»)`,
  ),
  uk(`«(?:відпишіть|відписати) (?:мене|нас)»`),
  uk(`«(?:хочу|прошу) (?:мене )?відписати(?:ся|сь)?»`),
  uk(
    `«(?:видаліть|приберіть|виключіть|вилучіть)»…«(?:з|із|зі)» (?:вашої |цієї )?(?:розсилк§|баз§|списк§)`,
  ),
  uk(`«не (?:хочу|бажаю)» (?:більше )?отримувати»(?: більше)?(?: ваш§)? ${ENVIOS}`),
  uk(`«не (?:надсилайте|присилайте|шліть)» (?:мені |нам )?${ENVIOS}`),
];

const AMBIGUAS: readonly RegExp[] = [
  uk(`«(?:дайте|дай) (?:мені |нам )?спокій»`),
  uk(`«(?:залиште|залиш) (?:мене|нас) (?:в|у) спокої»`),
  uk(`«(?:більше не цікавить|не цікавить більше)»`),
  uk(`«скасувати (?:мою )?підписк§`),
  uk(`«вже (?:казав|казала|писав|писала)»…«не (?:хочу|цікавить)»`),
];

/** Quem pede "пишіть сюди" troca de canal: quer continuar a conversa. */
const PEDE_PARA_ESCREVER = uk("(?<!(?<![\\p{L}])не )«(?:напишіть|пишіть|напиши)»");

export function ehPedidoDeOptOutUk(texto: string): boolean {
  const t = normalizarUk(texto.trim());
  if (PALAVRAS.has(t.replace(/[^\p{L}']/gu, ""))) return true;
  return !PEDE_PARA_ESCREVER.test(t) && FRASES.some((re) => re.test(t));
}

export function ehSinalAmbiguoUk(texto: string): boolean {
  const t = normalizarUk(texto);
  return AMBIGUAS.some((re) => re.test(t));
}

/** "Стоп, це не сюди" — só o início conta, como em `comecaComPalavraDeSaida`. */
export function comecaComSaidaUk(texto: string): boolean {
  return uk(`^[^\\p{L}]*стоп»`).test(normalizarUk(texto));
}
