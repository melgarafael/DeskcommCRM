/**
 * A lógica do campo de telefone com país — pura, sem React.
 *
 * O componente (`components/ui/phone-input.tsx`) é só a pele; tudo o que decide
 * o que a pessoa vê e o que sai para o formulário mora aqui, onde se testa sem
 * montar tela.
 *
 * O formato que SAI é sempre E.164 (`+595981123456`) ou `""`. O que fica no
 * campo é o número NACIONAL, formatado enquanto se digita, e o país é do combo.
 */
import {
  AsYouType,
  type CountryCode,
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
} from "libphonenumber-js/min";

import { normalizePhone } from "@/lib/channels/phone-variants";

export interface LeituraDoCampo {
  pais: CountryCode;
  /** Só os dígitos do número nacional, como a pessoa os digitou (com o zero de tronco, se digitou). */
  digitos: string;
  /** E.164, ou `""` enquanto incompleto/inválido. */
  e164: string;
  /**
   * Texto internacional (`+`, `00`) cujo DDI ainda não fechou. O campo o mostra
   * CRU até fechar: sem isto, digitar `+` e depois `5` apagaria o `+` e a
   * pessoa nunca conseguiria escrever `+595…`.
   */
  pendente?: string;
}

/** O que a pessoa vê no campo: os dígitos nacionais formatados para o país. */
export function formatarNacional(digitos: string, pais: CountryCode): string {
  if (!digitos) return "";
  return new AsYouType(pais).input(digitos);
}

/**
 * O E.164 do número NACIONAL no país escolhido, ou `""`.
 *
 * Aqui NÃO vale a tentativa de "quem colou o DDI sem o `+`" do `normalizePhone`:
 * a pessoa escolheu o país no combo, então um número que não fecha naquele país
 * está errado — e não é de outro. Quem cola `595981123456` já sai pelo ramo do
 * `+`/`00` de `interpretarDigitacao`, ou pelo combo.
 */
export function e164DoNacional(digitos: string, pais: CountryCode): string {
  if (!digitos) return "";
  if (pais === "BR") return normalizePhone(digitos, "BR") ?? "";
  const lido = parsePhoneNumberFromString(digitos, pais);
  return lido?.isValid() ? lido.number : "";
}

function paisesDoDdi(ddi: string): CountryCode[] {
  return getCountries().filter((c) => getCountryCallingCode(c) === ddi);
}

/**
 * Quem digita (ou cola) começando por `+` ou `00` está dizendo o país. Devolve
 * o país identificado e o número SEM o DDI — ou `null` quando o texto não é
 * internacional (o campo segue no país do combo).
 *
 * DDI compartilhado (+1, +7) não identifica o país: fica o que a pessoa já tinha
 * escolhido, se ele usa aquele DDI; senão o primeiro que a biblioteca resolver
 * pelo número, e por último o primeiro da lista do DDI.
 */
export function pareceInternacional(texto: string): boolean {
  const limpo = texto.trim();
  return limpo.startsWith("+") || /^00\d/.test(limpo.replace(/[\s().-]/g, ""));
}

export function lerInternacional(
  texto: string,
  paisAtual: CountryCode,
): { pais: CountryCode; digitos: string } | null {
  if (!pareceInternacional(texto)) return null;
  const limpo = texto.trim();
  const soDigitos = limpo.replace(/\D/g, "");
  const comMais = limpo.startsWith("+") ? soDigitos : soDigitos.replace(/^00/, "");
  if (!comMais) return null;

  const lido = new AsYouType();
  lido.input(`+${comMais}`);
  const ddi = lido.getCallingCode();
  if (!ddi) return null; // DDI ainda incompleto: o campo espera mais dígitos

  const candidatos = paisesDoDdi(ddi);
  if (candidatos.length === 0) return null;
  const pais = candidatos.includes(paisAtual)
    ? paisAtual
    : (lido.getCountry() ?? candidatos[0]!);
  return { pais, digitos: comMais.slice(ddi.length) };
}

/** Um toque no campo: o texto novo, o país atual → o que o campo passa a mostrar e emitir. */
export function interpretarDigitacao(texto: string, paisAtual: CountryCode): LeituraDoCampo {
  const internacional = lerInternacional(texto, paisAtual);
  if (!internacional && pareceInternacional(texto)) {
    return { pais: paisAtual, digitos: "", e164: "", pendente: texto };
  }
  const pais = internacional?.pais ?? paisAtual;
  const digitos = internacional ? internacional.digitos : texto.replace(/\D/g, "");
  return { pais, digitos, e164: e164DoNacional(digitos, pais) };
}

/**
 * O valor que chegou de fora (E.164 já gravado) → país e dígitos nacionais.
 * `""` mantém o país escolhido. Valor que a biblioteca não lê vira dígitos
 * puros no país atual — mostrar errado é melhor que apagar o que está gravado.
 */
export function lerValorGravado(
  valor: string,
  paisAtual: CountryCode,
  paisPadrao: CountryCode,
): { pais: CountryCode; digitos: string } {
  if (!valor.trim()) return { pais: paisAtual, digitos: "" };
  // Gravado sem `+` (dado antigo, escrito à mão): é número nacional do país padrão
  // — `(19) 99876-5432` não é o DDI 19. Só se não fechar assim vale como `+dígitos`.
  const lido = valor.trim().startsWith("+")
    ? parsePhoneNumberFromString(valor)
    : (parsePhoneNumberFromString(valor, paisPadrao) ?? parsePhoneNumberFromString(`+${valor.replace(/\D/g, "")}`));
  if (!lido) return { pais: paisAtual, digitos: valor.replace(/\D/g, "") };
  const candidatos = paisesDoDdi(lido.countryCallingCode);
  const pais = candidatos.includes(paisAtual)
    ? paisAtual
    : candidatos.includes(paisPadrao)
      ? paisPadrao
      : (lido.country ?? candidatos[0] ?? paisAtual);
  return { pais, digitos: lido.nationalNumber };
}
