/**
 * A AMOSTRA capturada de uma propriedade (`hotelaria_propriedades.amostra`) é a
 * entrega crua que o PMS mandou enquanto o administrador montava o tradutor.
 * Pode trazer um hóspede. A anonimização a apaga (`fn_hotelaria_redigir_titular`,
 * migration 9636); o que se apaga a pedido do titular se entrega a pedido dele
 * (Art. 18 II, cerca `tests/unit/lgpd-exporta-o-que-redige.test.ts`).
 *
 * Mas a amostra é da ORGANIZAÇÃO, não do titular: entregar todas seria mandar a
 * ele o dado de outro hóspede. Então ela só entra na cópia quando o próprio
 * titular aparece nela: um valor igual ao e-mail dele, ou um número que é o
 * telefone dele (com ou sem DDI, com ou sem o nono dígito).
 */
import { phoneLookupVariants } from "@/lib/channels/phone-variants";
import { lerCaminho } from "@/lib/hotelaria/mapeamento";

export interface IdentificacaoDoTitular {
  emails: readonly string[];
  telefones: readonly string[];
}

/** Menor número que ainda identifica alguém sem DDI: DDD + 8 dígitos. */
const MINIMO_SEM_DDI = 10;

/** Um número escrito como telefone: dígitos com espaço, ponto, hífen e parênteses no meio. */
const NUMERO_NO_TEXTO = /\d[\d\s().-]*\d/g;

function digitos(valor: string): string {
  return valor.replace(/\D/g, "");
}

function folhas(valor: unknown, saida: string[], profundidade = 0): void {
  if (profundidade > 32) return;
  if (typeof valor === "string") saida.push(valor);
  else if (typeof valor === "number" && Number.isFinite(valor)) saida.push(String(valor));
  else if (Array.isArray(valor)) for (const v of valor) folhas(v, saida, profundidade + 1);
  else if (valor !== null && typeof valor === "object") {
    for (const v of Object.values(valor as Record<string, unknown>)) folhas(v, saida, profundidade + 1);
  }
}

export function amostraMencionaTitular(amostra: unknown, titular: IdentificacaoDoTitular): boolean {
  const emails = titular.emails.map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@"));
  const telefones = [
    ...new Set(titular.telefones.flatMap((t) => phoneLookupVariants(t)).map(digitos)),
  ].filter((t) => t.length >= MINIMO_SEM_DDI);
  if (emails.length === 0 && telefones.length === 0) return false;

  const valores: string[] = [];
  folhas(amostra, valores);
  return valores.some((bruto) => {
    const texto = bruto.toLowerCase();
    if (emails.some((e) => texto.includes(e))) return true;
    // Cada número do texto por si: somar todos os dígitos do campo perdia o
    // telefone numa observação ("reserva 4471: ligar para (31) 9…").
    return (bruto.match(NUMERO_NO_TEXTO) ?? []).some((trecho) => {
      const d = digitos(trecho);
      return d.length >= MINIMO_SEM_DDI && telefones.some((t) => t === d || t.endsWith(d));
    });
  });
}

/**
 * Só o pedaço da amostra que é do titular. Uma entrega do PMS pode trazer
 * várias reservas, de vários hóspedes: entregar a amostra inteira mandaria a
 * ele o dado dos outros (aviso 2 do veredito da T1).
 *
 * - Com o tradutor já dizendo onde está a lista (`mapeamento.lista`), saem só
 *   as reservas da lista que o mencionam.
 * - Sem isso (a captura vem ANTES do tradutor pronto), toda lista no caminho
 *   até a menção fica só com os itens que o mencionam, inteiros; lista vizinha
 *   que não o menciona sai; o resto (dados da entrega, do hotel) fica.
 *
 * `null` quando ele não aparece.
 */
export function trechoDaAmostraDoTitular(
  amostra: unknown,
  titular: IdentificacaoDoTitular,
  lista?: string,
): unknown {
  if (!amostraMencionaTitular(amostra, titular)) return null;
  const menciona = (v: unknown) => amostraMencionaTitular(v, titular);

  if (lista !== undefined) {
    const itens = lerCaminho(amostra, lista);
    if (Array.isArray(itens)) return itens.filter(menciona);
  }

  const podar = (valor: unknown, profundidade: number): unknown => {
    if (profundidade > 32) return null;
    if (Array.isArray(valor)) return valor.filter(menciona);
    if (valor === null || typeof valor !== "object") return valor;
    const saida: Record<string, unknown> = {};
    for (const [chave, v] of Object.entries(valor as Record<string, unknown>)) {
      if (Array.isArray(v) || (v !== null && typeof v === "object")) {
        if (menciona(v)) saida[chave] = podar(v, profundidade + 1);
        else if (!Array.isArray(v) && !temLista(v, 0)) saida[chave] = v;
      } else {
        saida[chave] = v;
      }
    }
    return saida;
  };
  return podar(amostra, 0);
}

function temLista(valor: unknown, profundidade: number): boolean {
  if (profundidade > 32) return false;
  if (Array.isArray(valor)) return true;
  if (valor === null || typeof valor !== "object") return false;
  return Object.values(valor as Record<string, unknown>).some((v) => temLista(v, profundidade + 1));
}
