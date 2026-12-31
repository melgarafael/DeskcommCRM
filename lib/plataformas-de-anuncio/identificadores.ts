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
 *
 * LIGADA AO ENVIO DA META desde o #5494: o transporte passa o `ph` por
 * `identificadorEmHash`, e o telefone chega de dois jeitos. Etapa e venda vêm
 * só com dígitos (`lerAtribuicao` tira o `+` que o banco guarda), e para elas
 * nada mudou. Os dois `LeadSubmitted` vêm com o `+`, e passaram a sair com o
 * hash dos dígitos, que é o que a página pede — e, pela mesma régua, número
 * com zero à esquerda perde o zero e número fora de 8–15 dígitos não sai.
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
 *
 * É a régua da Meta. A do Google pede um passo a mais, só para `gmail.com` e
 * `googlemail.com`: tirar os pontos e o sufixo `+algo` do que vem antes do `@`.
 * Esta função NÃO faz isso, porque mudaria o hash que a Meta espera. Quem levar
 * e-mail ao Google aplica esse passo no caminho de lá.
 */
export function normalizarEmail(bruto: unknown): string | null {
  const valor = texto(bruto)?.toLowerCase() ?? null;
  // No domínio, o ponto lido é o primeiro depois do caractere inicial.
  return valor && /^[^\s@]+@[^\s@][^\s@.]*\.[^\s@]+$/.test(valor) ? valor : null;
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
 * CEP (`zp`): minúsculas, só letras e dígitos. `01310-100` vira `01310100`.
 *
 * A página pede "sem espaço e sem traço". O ponto e o resto da pontuação saem
 * junto: `01.310-100` é escrita comum por aqui, e com o ponto dentro o hash não
 * casaria com nada.
 *
 * A página dá uma regra por país: nos Estados Unidos vão só os cinco primeiros
 * dígitos (`90210-1234` vira `90210`); nos outros, o código inteiro. Por isso a
 * função recebe o país. Sem país conhecido vai o código inteiro: é o caso comum
 * aqui, e cortar um CEP brasileiro em cinco dígitos o estragaria. Nos Estados
 * Unidos, o que não começa por cinco dígitos não é ZIP e não vira identificador;
 * nos outros países o tamanho não é conferido, porque há código postal de três
 * dígitos.
 *
 * Divergência conhecida: o SDK da Meta corta no primeiro traço para qualquer
 * país, o que deixaria `01310-100` como `01310`. Vale a página.
 */
export function normalizarCep(bruto: unknown, pais?: unknown): string | null {
  const valor = texto(bruto)
    ?.toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
  if (!valor || valor.length < 2) return null;
  if (normalizarPais(pais) !== "us") return valor;
  return /^\d{5}/.test(valor) ? valor.slice(0, 5) : null;
}

/** País (`country`): as duas letras da ISO 3166-1, em minúsculas. `BR` vira `br`. */
export function normalizarPais(bruto: unknown): string | null {
  const valor = texto(bruto)?.toLowerCase() ?? null;
  return valor && /^[a-z]{2}$/.test(valor) ? valor : null;
}

/** UTC+14 (Kiritimati): o lugar onde o dia de hoje começa primeiro. */
const FUSO_MAIS_ADIANTADO_MS = 14 * 60 * 60 * 1000;

/**
 * Nascimento (`db`): `AAAAMMDD`.
 *
 * Aceita só o que não tem dupla leitura: a data do banco (`AAAA-MM-DD`, com ou
 * sem hora depois) e o próprio `AAAAMMDD`. `03/04/1990` não entra — pode ser 3
 * de abril ou 4 de março, e chutar gravaria o nascimento de outra pessoa. O dia
 * tem de existir no calendário, o ano não pode ser anterior a 1900 e a data não
 * pode estar no futuro.
 *
 * "Futuro" é medido no fuso mais adiantado do mundo (UTC+14): a data do banco
 * não tem fuso, e sem essa folga quem nasceu hoje do outro lado da linha de
 * data seria recusado.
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
  if (ano < 1900) return null;
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  if (data.getUTCFullYear() !== ano || data.getUTCMonth() !== mes - 1 || data.getUTCDate() !== dia)
    return null;
  if (data.getTime() > agora.getTime() + FUSO_MAIS_ADIANTADO_MS) return null;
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

/**
 * O que uma regra pode precisar saber além do próprio valor. Hoje é só o país
 * do contato, e só o CEP olha para ele.
 */
export interface ContextoDoIdentificador {
  pais?: unknown;
}

type Normalizador = (bruto: unknown, contexto?: ContextoDoIdentificador) => string | null;

// `db` e `zp` vão embrulhados de propósito: o segundo parâmetro de cada função
// é outra coisa (o relógio, o país), e o contexto não pode cair nele por posição.
const NORMALIZADORES: Record<IdentificadorComHash, Normalizador> = {
  ph: telefoneSoDigitos,
  em: normalizarEmail,
  fn: normalizarNome,
  ln: normalizarNome,
  db: (bruto) => normalizarNascimento(bruto),
  ct: normalizarLocal,
  st: normalizarLocal,
  zp: (bruto, contexto) => normalizarCep(bruto, contexto?.pais),
  country: normalizarPais,
  external_id: normalizarIdExterno,
};

/** O valor preparado como a plataforma o espera ANTES do hash, ou `null`. */
export function normalizarIdentificador(
  tipo: IdentificadorComHash,
  bruto: unknown,
  contexto?: ContextoDoIdentificador,
): string | null {
  return NORMALIZADORES[tipo](bruto, contexto);
}

/**
 * O identificador pronto para o `user_data`: preparado e em SHA-256. `null`
 * quando não há dado utilizável — e aí o campo não vai.
 */
export function identificadorEmHash(
  tipo: IdentificadorComHash,
  bruto: unknown,
  contexto?: ContextoDoIdentificador,
): string | null {
  const valor = normalizarIdentificador(tipo, bruto, contexto);
  return valor === null ? null : sha256Hex(valor);
}
