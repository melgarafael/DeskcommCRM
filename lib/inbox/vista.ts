/**
 * VISTA SIMPLE / VISTA COMPLETA DO INBOX E DE MI DÍA (fork, dez/2026).
 *
 * As duas vistas têm o MESMO desenho; a simples só mostra menos de cada vez.
 * Nada some do produto: o que a vista simples esconde se alcança trocando para
 * a completa (interruptor no topo) ou se religa para a empresa inteira em
 * Configurações › Empresa › Inbox.
 *
 * ═══ ONDE MORA ═══
 *
 * - A ESCOLHA DA PESSOA fica no `raw_user_meta_data` dela (`inbox_vista`), a
 *   mesma casa da lateral (#3008) e das abas (#3313). Sem migration.
 * - O PADRÃO DA EMPRESA e o que a vista simples mostra moram em
 *   `organizations.interface_settings.vistaDoInbox` (o jsonb que já existe).
 *   Sem a chave, o padrão é a vista COMPLETA: quem não configura nada não vê
 *   diferença.
 *
 * Preferência de apresentação, nunca autorização: papel e RLS seguem decidindo
 * o que cada pessoa alcança.
 */

import { z } from "zod";

export const VISTAS = ["simples", "completa"] as const;
export type Vista = (typeof VISTAS)[number];

/**
 * As seções da ficha do cliente, na ordem em que o painel as desenha. Os quatro
 * primeiros são os desplegables da proposta; os três últimos agrupam os blocos
 * que a proposta não nomeava, para que nenhum fique sem lugar.
 */
export const SECOES_DA_FICHA = [
  "negocio",
  "notas",
  "tarefas",
  "etiquetas",
  "contato",
  "automacao",
  "historico",
] as const;
export type SecaoDaFicha = (typeof SECOES_DA_FICHA)[number];

/** O que a vista simples mostra quando a empresa não escolheu outra coisa. */
export const SECOES_DA_VISTA_SIMPLES: readonly SecaoDaFicha[] = ["negocio", "notas"];

export const CHAVE_DA_VISTA_DA_PESSOA = "inbox_vista";

/** O padrão desta instalação: as etiquetas `bc-*` do bot e a de contato novo. */
export const ETIQUETAS_INTERNAS_PADRAO = ["bc-*", "nuevo-contacto"] as const;

export const vistaDoInboxSchema = z
  .object({
    padrao: z.enum(VISTAS),
    /** Seções que a vista simples também mostra (religar o que ela esconde). */
    simplesMostra: z
      .array(z.enum(SECOES_DA_FICHA))
      .max(SECOES_DA_FICHA.length)
      .transform((v) => SECOES_DA_FICHA.filter((s) => v.includes(s))),
    /**
     * Etiquetas de uso interno do bot (ex.: `bc-saludo-enviado`) que a vista simples
     * tira das LISTAS. Uma entrada que termina em `*` casa por prefixo; as outras,
     * pelo nome inteiro. Só esconde na lista: a etiqueta segue na ficha e na vista
     * completa — nada é apagado nem desligado.
     */
    etiquetasInternas: z
      .array(z.string().trim().min(1).max(60))
      .max(30)
      // Opcional (e não `.default`): o `default` separa o tipo de entrada do de
      // saída e quebra o resolver dos formulários que reusam este schema.
      .optional(),
  })
  .strict();
export type VistaDoInbox = z.infer<typeof vistaDoInboxSchema>;
/** A vista JÁ lida: toda chave preenchida (a ausente recebe o padrão). */
export type VistaDaEmpresa = Required<VistaDoInbox>;

export const VISTA_DA_EMPRESA_PADRAO: VistaDaEmpresa = {
  padrao: "completa",
  simplesMostra: [...SECOES_DA_VISTA_SIMPLES],
  etiquetasInternas: [...ETIQUETAS_INTERNAS_PADRAO],
};

/** A etiqueta é de uso interno do bot, segundo a lista da empresa? */
export function ehEtiquetaInterna(tag: string, internas: readonly string[]): boolean {
  const t = tag.trim().toLowerCase();
  return internas.some((entrada) => {
    const e = entrada.trim().toLowerCase();
    return e.endsWith("*") ? t.startsWith(e.slice(0, -1)) : t === e;
  });
}

/** Leitura tolerante: valor torto vira o padrão, nunca derruba a tela. */
export function lerVistaDaEmpresa(raw: unknown): VistaDaEmpresa {
  const parsed = vistaDoInboxSchema.safeParse(raw);
  if (!parsed.success) return VISTA_DA_EMPRESA_PADRAO;
  return {
    ...parsed.data,
    etiquetasInternas: parsed.data.etiquetasInternas ?? [...ETIQUETAS_INTERNAS_PADRAO],
  };
}

/** A escolha da pessoa; sem ela, vale o padrão da empresa. */
export function vistaDaPessoa(metadata: unknown, empresa: VistaDaEmpresa): Vista {
  const bruto =
    typeof metadata === "object" && metadata !== null
      ? (metadata as Record<string, unknown>)[CHAVE_DA_VISTA_DA_PESSOA]
      : undefined;
  return bruto === "simples" || bruto === "completa" ? bruto : empresa.padrao;
}

/** Quais seções a vista desenha. A completa mostra todas. */
export function secoesDaVista(vista: Vista, empresa: VistaDaEmpresa): readonly SecaoDaFicha[] {
  if (vista === "completa") return SECOES_DA_FICHA;
  return SECOES_DA_FICHA.filter((s) => empresa.simplesMostra.includes(s));
}
