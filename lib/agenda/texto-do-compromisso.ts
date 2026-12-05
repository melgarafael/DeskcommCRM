import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { aplicarMolde } from "@/lib/agenda/molde";

/** Por que esta entrega está saindo. Viaja no `payload` do job. */
export type MotivoDaEntrega = "primeiro_envio" | "remarcado";

/**
 * O texto do compromisso que chega ao cliente.
 *
 * Nasce do molde que já existia (`meetingDeliveryBody`) e mantém as duas coisas
 * que ele acertava e que costumam dar errado: formata no fuso do COMPROMISSO —
 * não no do servidor — e traduz para o idioma do CONTATO, não o de quem marcou.
 *
 * O que ele acrescenta são duas coisas:
 *
 *   1. aceitar **compromisso sem link** — visita e ligação não têm sala, e
 *      prometer uma porta que não existe é pior que não dizer nada;
 *   2. uma frase própria para a **remarcação**. Mandar "está marcado para…"
 *      duas vezes, com datas diferentes e sem explicação, é pior que o silêncio:
 *      a pessoa não sabe qual das duas vale, e a segunda parece erro do sistema.
 *
 * ⚠️ Há UMA régua para este texto, e é esta função. `meetingDeliveryBody`
 * continua exportada (há teste em cima dela) mas passou a DELEGAR: duas réguas
 * para o mesmo texto divergem na primeira mudança, e foi o que já aconteceu com
 * a régua das regras de isolamento.
 *
 * ─── E o texto pode ser do TIPO de agendamento ───────────────────────────
 *
 * Quem atende "diagnóstico rápido" não pode receber "Sua reunião está marcada
 * para": a frase automática contradiz o vocabulário que o agente acabou de usar
 * na conversa. O tipo de agendamento guarda a frase dele em
 * `meeting_delivery_body` (primeiro envio) e `meeting_rescheduled_body`
 * (remarcação), com as variáveis `{{data}}`, `{{hora}}`, `{{dia_da_semana}}`,
 * `{{quando}}`, `{{link}}` e `{{fuso}}`.
 *
 * Vazio/NULL = a frase de fábrica abaixo, palavra por palavra. É o contrato com
 * toda instalação que já roda: nenhuma delas configura o campo, e nenhuma pode
 * notar a mudança.
 *
 * Recorte do PR #803, de @paulolimajr77.
 */
export function textoDoCompromisso({
  motivo = "primeiro_envio",
  startsAt,
  timeZone,
  url,
  idioma,
  molde,
}: {
  /** Ausente = primeiro envio, que é o comportamento de quem não declara nada. */
  motivo?: MotivoDaEntrega;
  startsAt: string;
  timeZone: string;
  /** `null` = compromisso sem reunião online (presencial, telefone). */
  url: string | null;
  idioma: Idioma;
  /**
   * Texto próprio do tipo de agendamento. Vazio/NULL = a frase de fábrica,
   * que é o comportamento de quem nunca configurou nada.
   */
  molde?: string | null;
}): string {
  const quando = new Intl.DateTimeFormat(tagDeIdioma(idioma), {
    dateStyle: "short",
    timeStyle: "short",
    timeZone,
  }).format(new Date(startsAt));

  const abertura =
    motivo === "remarcado"
      ? url
        ? traduzir("O horário da sua reunião mudou. Agora é", idioma)
        : traduzir("O horário do seu compromisso mudou. Agora é", idioma)
      : url
        ? traduzir("Sua reunião está marcada para", idioma)
        : traduzir("Seu compromisso está marcado para", idioma);
  const link = url ? ` ${traduzir("Link do Google Meet:", idioma)} ${url}` : "";
  const fraseDeFabrica = `${abertura} ${quando} (${timeZone}).${link}`;

  const textoDoTipo = molde?.trim();
  if (!textoDoTipo) return fraseDeFabrica;

  // As peças do molde saem do MESMO compromisso e do MESMO fuso da frase de
  // fábrica. `{{quando}}` repete a formatação dela de propósito: quem escreve
  // "é {{quando}}" recebe exatamente o que receberia sem molde.
  const etiqueta = tagDeIdioma(idioma);
  const instante = new Date(startsAt);
  const data = new Intl.DateTimeFormat(etiqueta, { dateStyle: "short", timeZone }).format(instante);
  const hora = new Intl.DateTimeFormat(etiqueta, { timeStyle: "short", timeZone }).format(instante);
  const diaDaSemana = new Intl.DateTimeFormat(etiqueta, {
    weekday: "long",
    timeZone,
  }).format(instante);

  const texto = aplicarMolde(textoDoTipo, {
    data,
    hora,
    dia_da_semana: diaDaSemana,
    quando,
    link: url ?? "",
    fuso: timeZone,
  });

  // Com link pronto, ele SEMPRE vai — inclusive quando o texto do tipo não usa
  // `{{link}}`. É a mesma regra do lembrete (`agenda-reminder`): um texto
  // escrito sem a variável não pode fazer o cliente receber a entrega de uma
  // reunião online sem como entrar nela.
  const usouOLink = /\{\{\s*link\s*\}\}/i.test(textoDoTipo);
  return url && !usouOLink ? `${texto}\n${traduzir("Link do Google Meet:", idioma)} ${url}` : texto;
}
