/**
 * Países do seletor de telefone (DDI).
 *
 * A lista NÃO é escrita à mão: vem da biblioteca de numeração (`getCountries`,
 * `getCountryCallingCode`), e o nome do país vem do navegador/Node
 * (`Intl.DisplayNames`) no idioma da interface. Um país que a biblioteca
 * conhece aparece no combo sem ninguém lembrar de acrescentá-lo — e nenhum
 * caminho do produto trata um país como especial: `PAISES_FIXADOS` só decide
 * quem fica NO TOPO, não como o número é lido.
 *
 * Sem emoji de bandeira: o Windows não renderiza. A tela mostra o ISO ao lado
 * do DDI (`PY +595`).
 */
import {
  type CountryCode,
  getCountries,
  getCountryCallingCode,
  getExampleNumber,
} from "libphonenumber-js/min";
import examples from "libphonenumber-js/examples.mobile.json";

export interface PaisDoTelefone {
  iso: CountryCode;
  /** Só dígitos, sem `+` (`"595"`). */
  ddi: string;
  nome: string;
}

/** Fixados no topo do combo, depois do padrão da organização. Uso real do produto: Brasil e Paraguai. */
export const PAISES_FIXADOS: readonly CountryCode[] = ["BR", "PY"];

/** Sem acento e em minúsculas — a busca "para" acha "Paraguai", e "paraguay" acha "Paraguay". */
export function semAcento(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim();
}

function nomeDoPais(iso: CountryCode, nomes: Intl.DisplayNames | null): string {
  try {
    return nomes?.of(iso) ?? iso;
  } catch {
    return iso;
  }
}

const cache = new Map<string, readonly PaisDoTelefone[]>();

/** Todos os países, ordenados pelo nome no `idioma`, sem fixar ninguém. */
function todosOsPaises(idioma: string): readonly PaisDoTelefone[] {
  const guardado = cache.get(idioma);
  if (guardado) return guardado;
  let nomes: Intl.DisplayNames | null = null;
  try {
    nomes = new Intl.DisplayNames([idioma], { type: "region" });
  } catch {
    nomes = null;
  }
  const lista = getCountries()
    .map((iso) => ({ iso, ddi: getCountryCallingCode(iso), nome: nomeDoPais(iso, nomes) }))
    .sort((a, b) => a.nome.localeCompare(b.nome, idioma));
  cache.set(idioma, lista);
  return lista;
}

/**
 * Países na ordem do combo: o padrão da organização, os fixados, e o resto em
 * ordem alfabética do nome. Sem repetir ninguém.
 */
export function listarPaises(
  idioma = "pt-BR",
  paisPadrao?: CountryCode | null,
  fixados: readonly CountryCode[] = PAISES_FIXADOS,
): PaisDoTelefone[] {
  const todos = todosOsPaises(idioma);
  const topo: CountryCode[] = [];
  for (const iso of [paisPadrao, ...fixados]) {
    if (iso && !topo.includes(iso)) topo.push(iso);
  }
  const doTopo = topo
    .map((iso) => todos.find((p) => p.iso === iso))
    .filter((p): p is PaisDoTelefone => p !== undefined);
  const iso = new Set(doTopo.map((p) => p.iso));
  return [...doTopo, ...todos.filter((p) => !iso.has(p.iso))];
}

/** Um país pelo ISO, ou `undefined` se a biblioteca não o conhece. */
export function paisPorIso(iso: string | null | undefined, idioma = "pt-BR"): PaisDoTelefone | undefined {
  const chave = (iso ?? "").trim().toUpperCase();
  return todosOsPaises(idioma).find((p) => p.iso === chave);
}

/**
 * Filtra por nome, ISO ou DDI. Aceita "595" e "+595"; mantém a ordem recebida,
 * então o padrão e os fixados continuam à frente entre os que casam.
 */
export function buscarPaises(lista: readonly PaisDoTelefone[], termo: string): PaisDoTelefone[] {
  const t = semAcento(termo);
  if (!t) return [...lista];
  const ddi = t.replace(/^\+/, "").replace(/\s+/g, "");
  const soDigitos = /^\d+$/.test(ddi);
  return lista.filter((p) => {
    if (soDigitos && p.ddi.startsWith(ddi)) return true;
    return semAcento(p.nome).includes(t) || p.iso.toLowerCase() === t || p.iso.toLowerCase().startsWith(t);
  });
}

/** Exemplo de celular do país, em formato nacional (`"981 123456"`), ou `null` se a biblioteca não tem um. */
export function exemploDeCelular(iso: CountryCode): string | null {
  try {
    return getExampleNumber(iso, examples)?.formatNational() ?? null;
  } catch {
    return null;
  }
}

/** O mesmo exemplo em E.164 (`"+595981123456"`), para mensagem de API. */
export function exemploDeCelularE164(iso: CountryCode): string | null {
  try {
    return getExampleNumber(iso, examples)?.number ?? null;
  } catch {
    return null;
  }
}
