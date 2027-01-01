/**
 * O formato v1 do arquivo de recados e de cada recado (desenho: C1, C3 e D).
 *
 * Falha fechada em tudo: tipo desconhecido, campo `video`, validade ausente ou
 * acima de 90 dias, texto com caractere de controle e link fora da lista
 * descartam o recado — sozinho, sem derrubar os outros. Campo novo e desconhecido
 * é ignorado (o Zod descarta chave que não conhece): por isso um campo só nasce
 * opcional se, ignorado, mostrar o recado a MENOS gente, nunca a mais.
 */
import { z } from "zod";

import { destinoPermitido, type DestinoDeOportunidade } from "./destinos";

const NOVENTA_DIAS_MS = 90 * 24 * 60 * 60 * 1000;

/** Até 4 assinaturas: permite trocar de chave sem tirar a reserva da gaveta. */
export const EnvelopeSchema = z.object({
  assinaturas: z
    .array(
      z.object({
        chave: z.string().max(16),
        // Ed25519 tem 64 bytes: em base64 são sempre 86 caracteres e `==`.
        assinatura: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
      }),
    )
    .min(1)
    .max(4),
  conteudo: z.string(),
});

/** O conteúdo aberto. Os recados são validados um a um depois (passo 11). */
export const ArquivoSchema = z.object({
  formato: z.literal(1),
  emitido_em: z.iso.datetime(),
  chaves_revogadas: z.array(z.string().regex(/^[A-Z0-9]{1,8}$/)).max(16),
  recados: z.array(z.unknown()).max(30),
});

/**
 * Texto puro: sem caractere de controle (exceto `\n`), sem sobrescrita
 * bidirecional (U+202A–U+202E, U+2066–U+2069) e sem os invisíveis U+200B–U+200F,
 * que fazem um texto parecer outro na tela.
 */
const PROIBIDO_EM_TEXTO = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/;

const texto = (maximo: number) =>
  z
    .string()
    .min(1)
    .max(maximo)
    .refine((valor) => !PROIBIDO_EM_TEXTO.test(valor));

const campos = {
  id: z.string().regex(/^[a-z0-9-]{3,64}$/),
  titulo: texto(90),
  resumo: texto(200),
  corpo: texto(3000),
  acao: z.object({ rotulo: texto(40), url: z.string().max(2048) }).optional(),
  publicado_em: z.iso.datetime(),
  expira_em: z.iso.datetime(),
  // Recado não tem vídeo: o campo presente descarta o item.
  video: z.never().optional(),
};

/** Exportado para o conferidor de publicação dizer QUAL campo descartou um recado; quem lê é `lerRecado`. */
export const RecadoSchema = z.discriminatedUnion("tipo", [
  z.object({ ...campos, tipo: z.literal("aviso"), gravidade: z.enum(["normal", "critico"]) }),
  z.object({ ...campos, tipo: z.literal("oportunidade"), gravidade: z.never().optional() }),
]);

interface CamposDoRecado {
  readonly id: string;
  readonly titulo: string;
  readonly resumo: string;
  readonly corpo: string;
  /** `destino` é acrescentado pelo leitor: o hostname, ou o caminho da tela interna. */
  readonly acao?: { readonly rotulo: string; readonly url: string; readonly destino: string };
  readonly publicado_em: string;
  readonly expira_em: string;
}

export type Recado =
  | (CamposDoRecado & { readonly tipo: "aviso"; readonly gravidade: "normal" | "critico" })
  | (CamposDoRecado & { readonly tipo: "oportunidade" });

/** Um recado cru do arquivo → `Recado`, ou `null` se ele deve ser descartado. */
export function lerRecado(
  bruto: unknown,
  oportunidades?: readonly DestinoDeOportunidade[],
): Recado | null {
  const lido = RecadoSchema.safeParse(bruto);
  if (!lido.success) return null;
  const r = lido.data;

  const publicado = Date.parse(r.publicado_em);
  const expira = Date.parse(r.expira_em);
  if (!(expira > publicado) || expira - publicado > NOVENTA_DIAS_MS) return null;

  const gravidade = r.tipo === "aviso" ? r.gravidade : null;
  let acao: CamposDoRecado["acao"];
  if (r.acao) {
    const destino = destinoPermitido(r.tipo, gravidade, r.acao.url, oportunidades);
    if (destino === null) return null;
    acao = { rotulo: r.acao.rotulo, url: r.acao.url, destino };
  }

  const base: CamposDoRecado = {
    id: r.id,
    titulo: r.titulo,
    resumo: r.resumo,
    corpo: r.corpo,
    ...(acao ? { acao } : {}),
    publicado_em: r.publicado_em,
    expira_em: r.expira_em,
  };
  return r.tipo === "aviso"
    ? { ...base, tipo: "aviso", gravidade: r.gravidade }
    : { ...base, tipo: "oportunidade" };
}

/** Passo 11: cada item sozinho; o repetido fica o primeiro. */
export function lerRecados(
  brutos: readonly unknown[],
  oportunidades?: readonly DestinoDeOportunidade[],
): { recados: Recado[]; descartados: number } {
  const recados: Recado[] = [];
  const vistos = new Set<string>();
  let descartados = 0;
  for (const bruto of brutos) {
    const recado = lerRecado(bruto, oportunidades);
    if (recado === null || vistos.has(recado.id)) {
      descartados += 1;
      continue;
    }
    vistos.add(recado.id);
    recados.push(recado);
  }
  return { recados, descartados };
}
