/**
 * Os FILTROS DA LISTA da campanha: recortes da lista de empresas que a busca
 * trouxe, para a pessoa escolher quem abordar.
 *
 * Função pura sobre o `data` do candidato, sem rede: a tela filtra o que já
 * está carregado. Nada aqui muda a fila, a seleção ou o banco. Filtrar só
 * esconde da vista, e marcar ou desmarcar continua sendo gesto da pessoa.
 *
 * As réguas reaproveitam as que a Prospecção já tem:
 *
 * - `whatsapp`: o veredito gravado pela conferência (`lib/prospecting/whatsapp.ts`).
 *   Só conta o `existe: true`. Telefone ainda não conferido não passa, porque
 *   o filtro promete WhatsApp confirmado, não telefone com cara de celular.
 * - `sem_site` e `so_rede_social`: a mesma leitura do `website` que vira link na
 *   ficha do contato (`linksDoCandidato`). O `website` da busca vem poluído:
 *   Instagram ou agregador no lugar do site. Para quem filtra "sem site", uma
 *   empresa cujo "site" é o Instagram não tem site próprio.
 * - `com_email`: algum e-mail achado pela busca ou pela visita ao site.
 *
 * Vários filtros juntos se SOMAM (todos precisam valer): "tem WhatsApp" e
 * "sem site" são as empresas com WhatsApp confirmado e sem site próprio.
 */
import { linksDoCandidato } from "./links-do-candidato";
import { DOMINIOS_DE_REDE } from "./site-classify";
import type { Prospect } from "./schema";

export const FILTROS_DA_LISTA = ["whatsapp", "sem_site", "so_rede_social", "com_email"] as const;
export type FiltroDaLista = (typeof FILTROS_DA_LISTA)[number];

/** O pedaço do candidato que os filtros leem. Qualquer campo pode faltar. */
export type DadosDoFiltro =
  | Partial<Pick<Prospect, "website" | "socials" | "maps_url" | "emails" | "whatsapp">>
  | null
  | undefined;

const REDES = DOMINIOS_DE_REDE.map(([, rede]) => rede);

function temSiteProprio(data: DadosDoFiltro): boolean {
  return !!linksDoCandidato(data).site;
}

function temRedeSocial(data: DadosDoFiltro): boolean {
  const links = linksDoCandidato(data);
  return REDES.some((rede) => !!links[rede]);
}

/** O candidato passa neste filtro? Nunca lança: dado ausente ou torto não passa. */
export function atendeAoFiltro(data: DadosDoFiltro, filtro: FiltroDaLista): boolean {
  switch (filtro) {
    case "whatsapp":
      return data?.whatsapp?.existe === true;
    case "sem_site":
      return !temSiteProprio(data);
    case "so_rede_social":
      return !temSiteProprio(data) && temRedeSocial(data);
    case "com_email":
      return Array.isArray(data?.emails) && data.emails.some((e) => typeof e === "string" && !!e.trim());
  }
}

/** Os candidatos que passam em TODOS os filtros ligados. Sem filtro ligado, a lista inteira. */
export function filtrarCandidatos<T extends { data: DadosDoFiltro }>(
  candidatos: readonly T[],
  filtros: ReadonlySet<FiltroDaLista>,
): T[] {
  if (!filtros.size) return [...candidatos];
  return candidatos.filter((c) => [...filtros].every((f) => atendeAoFiltro(c.data, f)));
}

/** Quantos candidatos passam em cada filtro, sozinho. É o número ao lado de cada botão. */
export function contagemPorFiltro(
  candidatos: readonly { data: DadosDoFiltro }[],
): Record<FiltroDaLista, number> {
  const contagem = Object.fromEntries(FILTROS_DA_LISTA.map((f) => [f, 0])) as Record<
    FiltroDaLista,
    number
  >;
  for (const c of candidatos)
    for (const f of FILTROS_DA_LISTA) if (atendeAoFiltro(c.data, f)) contagem[f] += 1;
  return contagem;
}
