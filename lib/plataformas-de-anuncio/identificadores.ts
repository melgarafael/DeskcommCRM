/**
 * Os identificadores do CONTATO que uma conversão leva à plataforma de anúncio:
 * como cada um é normalizado e como vira hash (#5391, fatia 1).
 *
 * ─── Por que um módulo só ───────────────────────────────────────────────────
 *
 * Até aqui havia dois SHA-256 no eixo de anúncio, cada um com a sua regra de
 * preparo: o `hash()` privado de `meta/conversions.ts` (apara e põe em
 * minúsculas) e `google/telefone.ts` (E.164 com `+`). Com um identificador só,
 * o telefone, dava para viver assim. A #5391 pede e-mail, nome, nascimento e
 * endereço, e a plataforma casa o hash com o hash que ELA calculou do mesmo
 * dado: uma letra maiúscula, um espaço ou um traço a mais produz outro hash, o
 * evento é aceito com 200 e não casa com ninguém. Não há erro para ler. Por
 * isso a regra de preparo mora num lugar só, com teste de valor conhecido.
 *
 * ─── De onde vêm as regras ──────────────────────────────────────────────────
 *
 * Da página "Customer Information Parameters" da Conversions API da Meta e do
 * `utils.js` do SDK oficial dela (`facebook-nodejs-business-sdk`), lidos em
 * novembro de 2026. Onde os dois divergem, vale a página, e a divergência está
 * dita na função.
 *
 * ─── O que este módulo NÃO faz ──────────────────────────────────────────────
 *
 * Não decide QUAIS identificadores vão (isso é da regra da etapa), não olha
 * consentimento e não lê contato: recebe um valor cru e devolve o valor
 * preparado, o hash, ou `null`. `null` quer dizer "não há dado utilizável", e
 * quem chama não manda o campo. Dado ausente nunca vira hash de texto vazio.
 *
 * IP, navegador, `fbc` e `fbp` não passam por aqui: a plataforma os quer SEM
 * hash (o `fbc` tem módulo próprio, `meta/fbc.ts`).
 */
import { createHash } from "node:crypto";

/** SHA-256 em hexadecimal minúsculo. Não apara nem muda a caixa: quem chama prepara. */
export function sha256Hex(valor: string): string {
  return createHash("sha256").update(valor).digest("hex");
}

function texto(bruto: unknown): string | null {
  if (typeof bruto !== "string") return null;
  const aparado = bruto.normalize("NFC").trim();
  return aparado === "" ? null : aparado;
}

const TELEFONE_MINIMO = 8;
const TELEFONE_MAXIMO = 15;

/**
 * O telefone como a Meta casa (`ph`): só dígitos, com o código do país, sem
 * zeros à esquerda. `+55 (11) 98888-7777` vira `5511988887777`.
 *
 * Entre 8 e 15 dígitos, que é o que um número internacional pode ter; fora
 * disso não é telefone e não vira identificador. É a mesma régua de
 * `telefoneE164`, de propósito: um contato não pode ter telefone válido para
 * uma plataforma e inválido para a outra.
 */
export function telefoneSoDigitos(bruto: unknown): string | null {
  const digitos = (typeof bruto === "string" ? bruto : "").replace(/\D/g, "").replace(/^0+/, "");
  if (digitos.length < TELEFONE_MINIMO || digitos.length > TELEFONE_MAXIMO) return null;
  return digitos;
}

/**
 * O telefone como o Google casa: E.164, com `+` e só dígitos.
 *
 * Veio de `google/telefone.ts` sem mudar uma linha de comportamento: não tira
 * zero à esquerda, porque o número chega de `contacts.phone_number`, que já é
 * internacional.
 */
export function telefoneE164(telefone: string | null | undefined): string | null {
  const digitos = (telefone ?? "").replace(/\D/g, "");
  if (digitos.length < TELEFONE_MINIMO || digitos.length > TELEFONE_MAXIMO) return null;
  return `+${digitos}`;
}

/**
 * E-mail (`em`): sem espaços nas pontas, em minúsculas. O que não tem forma de
 * e-mail não vira identificador — o SDK da Meta recusa com exceção; aqui é
 * `null`, porque um contato com e-mail torto não pode derrubar o envio.
 */
export function normalizarEmail(bruto: unknown): string | null {
  const valor = texto(bruto)?.toLowerCase() ?? null;
  return valor && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valor) ? valor : null;
}

/**
 * Nome ou sobrenome (`fn`, `ln`): minúsculas, sem pontuação, com um espaço só
 * entre as palavras. Os acentos FICAM — a página pede UTF-8, não a-z.
 *
 * Divergência conhecida: o SDK da Meta só apara e põe em minúsculas, mantendo
 * a pontuação; a página diz "no punctuation". Vale a página. A diferença só
 * aparece em nome com pontuação (`D'Ávila`, `Maria-Clara`).
 *
 * Separar um nome completo em nome e sobrenome não é daqui: é de quem lê o
 * contato.
 */
export function normalizarNome(bruto: unknown): string | null {
  const valor = texto(bruto)
    ?.toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return valor ? valor : null;
}

/**
 * Cidade e estado (`ct`, `st`): minúsculas, só letras — sem espaço, número ou
 * pontuação. `São Paulo` vira `sãopaulo`; `SP` vira `sp`.
 */
export function normalizarLocal(bruto: unknown): string | null {
  const valor = texto(bruto)
    ?.toLowerCase()
    .replace(/[^\p{L}]/gu, "");
  return valor ? valor : null;
}

/**
 * CEP (`zp`): minúsculas, sem espaço e sem traço. `01310-100` vira `01310100`.
 *
 * Divergência conhecida: o SDK da Meta corta no primeiro traço, o que é a
 * regra do ZIP+4 americano e deixaria um CEP brasileiro com cinco dígitos. A
 * página só pede os cinco primeiros para os Estados Unidos; para os outros
 * países, o código inteiro sem espaço nem traço.
 */
export function normalizarCep(bruto: unknown): string | null {
  const valor = texto(bruto)?.toLowerCase().replace(/[\s-]/g, "");
  return valor && valor.length >= 2 ? valor : null;
}

/** País (`country`): as duas letras da ISO 3166-1, em minúsculas. `BR` vira `br`. */
export function normalizarPais(bruto: unknown): string | null {
  const valor = texto(bruto)?.toLowerCase() ?? null;
  return valor && /^[a-z]{2}$/.test(valor) ? valor : null;
}

/**
 * Nascimento (`db`): `AAAAMMDD`.
 *
 * Aceita só o que não tem dupla leitura: a data do banco (`AAAA-MM-DD`, com ou
 * sem hora depois) e o próprio `AAAAMMDD`. `03/04/1990` não entra — pode ser 3
 * de abril ou 4 de março, e chutar gravaria o nascimento de outra pessoa. O dia
 * tem de existir no calendário e o ano fica entre 1900 e o ano corrente.
 */
export function normalizarNascimento(bruto: unknown, agora: Date = new Date()): string | null {
  const valor = texto(bruto);
  if (!valor) return null;
  const partes =
    /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(valor) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(valor);
  if (!partes) return null;
  const [, a, m, d] = partes;
  const ano = Number(a);
  const mes = Number(m);
  const dia = Number(d);
  if (ano < 1900 || ano > agora.getUTCFullYear()) return null;
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  if (data.getUTCFullYear() !== ano || data.getUTCMonth() !== mes - 1 || data.getUTCDate() !== dia)
    return null;
  return `${a}${m}${d}`;
}

/** Id do contato no CRM (`external_id`): aparado e em minúsculas, como o SDK faz. */
export function normalizarIdExterno(bruto: unknown): string | null {
  return texto(bruto)?.toLowerCase() ?? null;
}

/**
 * Os identificadores que viajam em HASH. Lista fechada: é por ela que o tipo
 * garante que ninguém pede o hash de um campo que a plataforma quer em claro.
 */
export const IDENTIFICADORES_COM_HASH = [
  "ph",
  "em",
  "fn",
  "ln",
  "db",
  "ct",
  "st",
  "zp",
  "country",
  "external_id",
] as const;

export type IdentificadorComHash = (typeof IDENTIFICADORES_COM_HASH)[number];

const NORMALIZADORES: Record<IdentificadorComHash, (bruto: unknown) => string | null> = {
  ph: telefoneSoDigitos,
  em: normalizarEmail,
  fn: normalizarNome,
  ln: normalizarNome,
  db: normalizarNascimento,
  ct: normalizarLocal,
  st: normalizarLocal,
  zp: normalizarCep,
  country: normalizarPais,
  external_id: normalizarIdExterno,
};

/** O valor preparado como a plataforma o espera ANTES do hash, ou `null`. */
export function normalizarIdentificador(tipo: IdentificadorComHash, bruto: unknown): string | null {
  return NORMALIZADORES[tipo](bruto);
}

/**
 * O identificador pronto para o `user_data`: preparado e em SHA-256. `null`
 * quando não há dado utilizável — e aí o campo não vai.
 */
export function identificadorEmHash(tipo: IdentificadorComHash, bruto: unknown): string | null {
  const valor = normalizarIdentificador(tipo, bruto);
  return valor === null ? null : sha256Hex(valor);
}
