import { getCountries, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";

/**
 * Nono dígito brasileiro: a mesma pessoa chega com 12 ou 13 dígitos.
 *
 * ─── O problema, medido contra a WABA real em 2026-07-29 ─────────────────────
 *   envio (funcionou)        5531998966398   13 dígitos
 *   `wa_id` do inbound        553198966398   12 dígitos, sem o nono
 *
 * Sem tratar, o contato que recebe e o que responde viram DOIS — conversa
 * partida, histórico fragmentado, e silencioso.
 *
 * ─── O que o CRM guarda e mostra ────────────────────────────────────────────
 * Celular BR é sempre a forma COM o nono (`+5532984793302`). É o que o
 * brasileiro espera ler e copiar. Fixo (local 2–5) e número de outro país
 * ficam como chegaram — inventar um 9 num fixo fundiria duas pessoas.
 *
 * ─── O que o WhatsApp/WAHA aceitam ──────────────────────────────────────────
 * O wa_id registrado pode omitir o 9. A busca usa as DUAS grafias
 * (`phoneLookupVariants`); o envio pergunta ao transporte (`check-exists`)
 * qual delas existe, em `lib/waha/resolve-contact-whatsapp-id.ts`. Não
 * adivinhar o formato de envio a partir do cadastro.
 */

/** Só dígitos, sem `+`. */
function digitsOf(raw: string): string {
  return raw.replace(/\D/g, "");
}

/**
 * Formas pelas quais este número pode estar gravado. A primeira é sempre a original;
 * a segunda (quando existe) é a contraparte com/sem o nono dígito.
 *
 * Devolve E.164 **com `+`**, que é como `contacts.phone_number` guarda.
 */
export function phoneLookupVariants(raw: string): string[] {
  const d = digitsOf(raw);
  if (d.length === 0) return [];

  const original = `+${d}`;
  // Fora do Brasil o nono dígito não existe — variante única, sem inventar regra.
  if (!d.startsWith("55")) return [original];

  const ddd = d.slice(2, 4);
  const local = d.slice(4);
  // DDD brasileiro válido começa em 1 (11..99). Fora disso não arriscamos nada.
  if (ddd.length !== 2 || !/^[1-9][0-9]$/.test(ddd)) return [original];

  // 12 dígitos: 55 + DDD + 8 locais. Celular antigo perdeu o 9 → a variante o devolve.
  // Só quando o local começa em 6-9, que é a faixa de celular; 2-5 é fixo e fica fora.
  if (local.length === 8) {
    if (!/^[6-9]/.test(local)) return [original];
    return [original, `+55${ddd}9${local}`];
  }

  // 13 dígitos: 55 + DDD + 9 locais começando em 9 → a variante remove o nono.
  //
  // A checagem do que SOBRA é o que torna esta direção tão prudente quanto a outra.
  // Sem ela, um `9` grudado num número de fixo (5531 9 3234-5678) geraria a variante
  // 553132345678 — que é o fixo REAL de outra pessoa. Regra generosa na volta desfaz
  // a cautela da ida, e a fusão de dois contatos não tem retorno.
  if (local.length === 9 && local.startsWith("9") && /^[6-9]/.test(local.slice(1))) {
    return [original, `+55${ddd}${local.slice(1)}`];
  }

  return [original];
}

/**
 * Forma canônica de CRM: celular BR sempre COM o nono dígito.
 *
 * Entre as variantes de busca, a mais longa é a que tem o 9. Fixo e estrangeiro
 * só têm uma variante — devolvem o próprio número.
 */
export function canonicalPhoneBR(raw: string): string {
  const variants = phoneLookupVariants(raw);
  if (variants.length === 0) return raw.trim();
  return variants.reduce((a, b) => (digitsOf(a).length >= digitsOf(b).length ? a : b));
}

/** Exibição: mesma regra da gravação. Vazio continua vazio. */
export function phoneForDisplay(raw: string | null | undefined): string {
  if (raw == null || !raw.trim()) return "";
  return canonicalPhoneBR(raw);
}

/**
 * Os dois números são a MESMA pessoa, considerando o nono dígito?
 *
 * Útil para asserção e para decidir merge.
 */
export function samePhone(a: string, b: string): boolean {
  const va = new Set(phoneLookupVariants(a));
  return phoneLookupVariants(b).some((v) => va.has(v));
}

/** O número da lista que é o mesmo telefone de `numero`, considerando o nono dígito. */
export function mesmoTelefoneNaLista(
  numeros: ReadonlyArray<string | null | undefined>,
  numero: string,
): string | undefined {
  return numeros.find((n): n is string => Boolean(n) && samePhone(n as string, numero));
}

/** Código de país ISO-3166 alfa-2 (`BR`, `PY`, `US`…). */
export type CodigoDoPais = CountryCode;

/** País padrão do produto: quem não escolheu nada continua lendo número como brasileiro. */
export const PAIS_PADRAO_DO_TELEFONE: CodigoDoPais = "BR";

/** `true` quando é um país que a biblioteca de numeração conhece (ISO-2, maiúsculo). */
export function ehCodigoDePais(valor: unknown): valor is CodigoDoPais {
  return typeof valor === "string" && /^[A-Z]{2}$/.test(valor) && getCountries().includes(valor as CountryCode);
}

/**
 * Resolve o país padrão dos números sem DDI. Ordem do produto:
 * país explícito → padrão da fonte/importação → padrão da organização → `BR`.
 * Valor ausente, vazio ou que não é um país conhecido é PULADO, nunca vira erro.
 */
export function resolverPaisPadraoDoTelefone(
  ...candidatos: ReadonlyArray<string | null | undefined>
): CodigoDoPais {
  for (const c of candidatos) {
    const iso = typeof c === "string" ? c.trim().toUpperCase() : "";
    if (ehCodigoDePais(iso)) return iso;
  }
  return PAIS_PADRAO_DO_TELEFONE;
}

/**
 * Normaliza telefone para E.164, lendo número SEM DDI como do `defaultCountry`.
 *
 * Brasil (padrão): ramos históricos, intactos — 10 a 11 dígitos viram `+55`; 12 a 13 só
 * passam se já começam por 55; o resto é `null`. Qualquer outro país usa a biblioteca,
 * que conhece o zero de tronco (`0981…` no Paraguai) e o tamanho de cada plano de numeração.
 * O resultado passa por `canonicalPhoneBR`, que só mexe em número +55.
 */
export function normalizePhone(
  raw: unknown,
  defaultCountry: CodigoDoPais = PAIS_PADRAO_DO_TELEFONE,
): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const texto = raw.trim();
  const digits = texto.replace(/\D/g, "");
  let e164: string | null = null;
  if (texto.startsWith("+")) {
    e164 = /^\d{8,15}$/.test(digits) ? `+${digits}` : null;
  } else if (/^00\d{8,15}$/.test(digits) && /^[\d\s().-]*$/.test(texto)) {
    // Prefixo internacional de discagem: `00595…` é `+595…`.
    e164 = `+${digits.slice(2)}`;
  } else if (defaultCountry === PAIS_PADRAO_DO_TELEFONE) {
    if (digits.length === 12 || digits.length === 13) {
      e164 = digits.startsWith("55") ? `+${digits}` : null;
    } else if (digits.length === 10 || digits.length === 11) {
      e164 = `+55${digits}`;
    }
  } else {
    const nacional = parsePhoneNumberFromString(texto, defaultCountry);
    if (nacional?.isValid()) {
      e164 = nacional.number;
    } else {
      // Quem colou o DDI sem o `+` (`595981123456`).
      const comDdi = parsePhoneNumberFromString(`+${digits}`);
      if (comDdi?.isValid()) e164 = comDdi.number;
    }
  }
  return e164 ? canonicalPhoneBR(e164) : null;
}

/** Normaliza telefone BR para E.164 com o nono dígito no celular. Alias de `normalizePhone(raw, "BR")`. */
export function normalizePhoneBR(raw: unknown): string | null {
  return normalizePhone(raw, "BR");
}
