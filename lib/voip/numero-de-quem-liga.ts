/**
 * O NÚMERO DE QUEM LIGA, em E.164 — e o que fazer quando o DDI não veio.
 *
 * Tronco e PABX brasileiros costumam entregar o caller ID em formato NACIONAL
 * (`11999990000`, às vezes `011999990000`). Tratar isso como E.164 gravava
 * `+11999990000`: o DDD no lugar do código do país. O contato de WhatsApp, que é
 * `+5511999990000`, não era encontrado; nascia uma segunda ficha, com outro
 * negócio, e o bloqueio da ficha verdadeira não valia para a ligação.
 *
 * ─── Presumir +55 é uma LEITURA, não um fato ─────────────────────────────────
 *
 * O número não diz o país. Por isso a leitura só acontece quando duas coisas
 * concordam, e quem chama fica sabendo que foi presunção:
 *
 *  1. a linha que RECEBEU a ligação é brasileira — o tronco entrega o formato
 *     nacional do país dele (`linhaEhBrasileira`);
 *  2. os dígitos têm a forma de um telefone brasileiro: DDD que existe, celular
 *     com 9 na terceira posição, ou 8 dígitos (fixo, e celular sem o nono).
 *
 * A segunda condição separa sozinha o caso mais comum de estrangeiro sem `+`:
 * `1` + número dos EUA tem 11 dígitos, mas código de área norte-americano nunca
 * tem 9 no meio, então nunca passa por celular brasileiro. Outros países podem
 * coincidir (`34 912345678` cabe em DDD 34 + celular). Para esses, a leitura
 * literal vai em `alternativa`, e a busca do contato tenta as duas
 * (`resolve-caller.ts`).
 *
 * Fora dessas condições nada é presumido: vale o número como chegou, que é o
 * comportamento anterior.
 */
import { canonicalPhoneBR } from "@/lib/channels/phone-variants";

export interface NumeroDeQuemLiga {
  /** A leitura principal, em E.164 (celular BR com o nono dígito). */
  telefone: string;
  /**
   * A grafia que o CRM gravava antes desta leitura (`+` + os dígitos como
   * vieram). É a segunda chance de achar a ficha: a do estrangeiro já
   * cadastrado e a ficha antiga, com o bloqueio dela.
   */
  alternativa: string | null;
  /** O +55 foi presumido por nós, e não informado pelo tronco. */
  ddiPresumido: boolean;
}

/** Os DDDs em uso (plano de numeração da Anatel). `20`, `23`, `90`… não existem. */
const DDDS = new Set(
  (
    "11 12 13 14 15 16 17 18 19 21 22 24 27 28 31 32 33 34 35 37 38 41 42 43 44 45 46 47 48 49 " +
    "51 53 54 55 61 62 63 64 65 66 67 68 69 71 73 74 75 77 79 81 82 83 84 85 86 87 88 89 " +
    "91 92 93 94 95 96 97 98 99"
  ).split(" "),
);

/** DDD + número, sem DDI: celular (com ou sem o nono dígito) ou fixo. */
function ehNacionalBR(digitos: string): boolean {
  if (!DDDS.has(digitos.slice(0, 2))) return false;
  const local = digitos.slice(2);
  return /^9\d{8}$/.test(local) || /^[2-9]\d{7}$/.test(local);
}

/**
 * Tira o prefixo de discagem interurbana: `0` + DDD + número, ou `0` + operadora
 * (dois dígitos) + DDD + número. Sem prefixo, devolve o próprio número.
 */
function semPrefixoInterurbano(digitos: string): string {
  if (!digitos.startsWith("0")) return digitos;
  const semZero = digitos.slice(1);
  if (ehNacionalBR(semZero)) return semZero;
  const semOperadora = semZero.slice(2);
  return ehNacionalBR(semOperadora) ? semOperadora : digitos;
}

/**
 * A linha que recebeu a ligação é brasileira?
 *
 * `true`/`false` quando o próprio número responde; `null` quando ele foi
 * cadastrado sem DDI — o cadastro tem de ser idêntico ao que o tronco envia,
 * então `1131350000` é um DID legítimo. Aí quem decide é o país da organização.
 */
export function linhaEhBrasileira(did: string | null | undefined): boolean | null {
  const bruto = (did ?? "").trim();
  const digitos = bruto.replace(/\D/g, "");
  if (digitos.startsWith("55") && ehNacionalBR(digitos.slice(2))) return true;
  return bruto.startsWith("+") ? false : null;
}

/**
 * Lê o caller ID. `null` quando não há número (`unknown`, `anonymous`, vazio).
 *
 * `linhaBrasileira` é o país da linha que RECEBEU a ligação, já resolvido.
 */
export function lerNumeroDeQuemLiga(bruto: string, linhaBrasileira: boolean): NumeroDeQuemLiga | null {
  const texto = bruto.trim();
  const digitos = texto.replace(/\D/g, "");
  if (digitos === "") return null;

  const comoChegou = canonicalPhoneBR(texto);
  const semPresumir = { telefone: comoChegou, alternativa: null, ddiPresumido: false };

  // `+` diz que o DDI está ali: respeitado, seja de que país for.
  if (texto.startsWith("+")) return semPresumir;

  // `00` é o prefixo internacional: o que vem depois já é E.164. A ficha que
  // chamadas antigas gravaram como `+00…` continua sendo consultada.
  if (/^00[1-9]\d{7,14}$/.test(digitos)) {
    return {
      telefone: canonicalPhoneBR(digitos.slice(2)),
      alternativa: comoChegou,
      ddiPresumido: false,
    };
  }

  if (!linhaBrasileira) return semPresumir;

  // `55` + nacional completo (12 ou 13 dígitos) não chega aqui como nacional: o
  // nacional tem 10 ou 11. `55999990000` (11) é o DDD 55, de Santa Maria.
  const nacional = semPrefixoInterurbano(digitos);
  if (!ehNacionalBR(nacional)) return semPresumir;

  return {
    telefone: canonicalPhoneBR(`55${nacional}`),
    alternativa: `+${digitos}`,
    ddiPresumido: true,
  };
}
