/**
 * O formato das novidades de versão: o que o corte de release grava em
 * `lib/novidades/novidades.json` e o que o app lê para mostrar, uma vez, o que
 * mudou depois de uma atualização.
 *
 * Fonte única do formato. Quem escreve é `scripts/cortar-release.ts` (via
 * `lib/release/montar-novidades.ts`); quem lê é `lib/novidades/selecionar.ts`.
 * Os dois passam por este schema, então um arquivo torto reprova no corte e
 * não chega à tela de quem usa.
 *
 * Módulo PURO: sem disco, sem rede.
 */
import { z } from "zod";

/** Versão do FORMATO do arquivo, não do produto. Muda só se o desenho mudar. */
export const FORMATO_DAS_NOVIDADES = 1;

/** Quantas releases o arquivo guarda: o suficiente para quem pulou várias. */
export const MAXIMO_DE_RELEASES = 20;

export const MINIMO_DO_TEXTO = 15;
export const MAXIMO_DO_TEXTO = 140;

/**
 * Conta PONTOS DE CÓDIGO, como o fragmento (`validarFraseDaNovidade`): o `length`
 * do Zod conta unidades UTF-16, e um emoji (dois deles) passaria ou reprovaria
 * aqui de forma diferente de como passou ou reprovou no corte.
 */
const pontosDeCodigo = (s: string): number => [...s].length;

const Texto = z
  .string()
  .refine((s) => pontosDeCodigo(s) >= MINIMO_DO_TEXTO, {
    message: `o texto tem menos de ${MINIMO_DO_TEXTO} caracteres`,
  })
  .refine((s) => pontosDeCodigo(s) <= MAXIMO_DO_TEXTO, {
    message: `o texto tem mais de ${MAXIMO_DO_TEXTO} caracteres`,
  });

/** `AAAA-MM-DD` que existe no calendário: `2026-02-31` não passa. */
function dataExiste(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

export const ItemDeNovidade = z.object({
  /** pt-BR: o texto de referência, que sempre existe. */
  texto: Texto,
  es: Texto.optional(),
  en: Texto.optional(),
  /** A rota `/app/...` que o item abre. */
  tela: z.string().regex(/^\/app\/[^\s]*$/, "a tela é uma rota `/app/...`"),
});
export type ItemDeNovidade = z.infer<typeof ItemDeNovidade>;

export const ReleaseDeNovidades = z.object({
  versao: z.string().regex(/^\d+\.\d+\.\d+$/, "a versão é X.Y.Z"),
  /** Data do corte, `AAAA-MM-DD`. Serve à janela de 14 dias de quem nunca abriu. */
  data: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "a data é AAAA-MM-DD")
    .refine(dataExiste, "a data não existe no calendário"),
  itens: z.array(ItemDeNovidade).min(1),
});
export type ReleaseDeNovidades = z.infer<typeof ReleaseDeNovidades>;

export const ArquivoDeNovidades = z.object({
  formato: z.literal(FORMATO_DAS_NOVIDADES),
  /** Mais recente primeiro, sem versão repetida. */
  releases: z.array(ReleaseDeNovidades).max(MAXIMO_DE_RELEASES),
});
export type ArquivoDeNovidades = z.infer<typeof ArquivoDeNovidades>;

export const ARQUIVO_VAZIO: ArquivoDeNovidades = { formato: FORMATO_DAS_NOVIDADES, releases: [] };

/** `1.10.0` → `[1, 10, 0]`; o que não for `X.Y.Z` de inteiros, `null`. */
export function numerosDaVersaoCompleta(
  versao: string | null | undefined,
): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i.exec((versao ?? "").trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Negativo se `a < b`, zero se iguais, positivo se `a > b`. Ilegível vira `NaN`. */
export function compararVersoes(a: string, b: string): number {
  const A = numerosDaVersaoCompleta(a);
  const B = numerosDaVersaoCompleta(b);
  if (!A || !B) return Number.NaN;
  return A[0] - B[0] || A[1] - B[1] || A[2] - B[2];
}

/** Lê o arquivo (já com `JSON.parse` feito) ou lança com a causa legível. */
export function lerArquivoDeNovidades(cru: unknown): ArquivoDeNovidades {
  const r = ArquivoDeNovidades.safeParse(cru);
  if (!r.success) {
    const detalhe = r.error.issues
      .map((i) => `${i.path.join(".") || "(raiz)"}: ${i.message}`)
      .join("; ");
    throw new Error(`novidades.json inválido → ${detalhe}`);
  }
  const versoes = r.data.releases.map((rel) => rel.versao);
  if (new Set(versoes).size !== versoes.length) {
    throw new Error("novidades.json inválido → versão repetida");
  }
  return r.data;
}

/**
 * Para quem LÊ em produção: arquivo ilegível vira "sem novidades", nunca uma
 * exceção na casca do aplicativo. Quem barra o arquivo torto é o corte de
 * release e o teste do acervo, antes de ele chegar à imagem.
 */
export function lerArquivoDeNovidadesOuVazio(cru: unknown): ArquivoDeNovidades {
  try {
    return lerArquivoDeNovidades(cru);
  } catch {
    return ARQUIVO_VAZIO;
  }
}
