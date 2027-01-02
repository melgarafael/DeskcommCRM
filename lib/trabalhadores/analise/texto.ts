import { duracaoCurta } from "@/lib/operacao/regras";

import type { RetratoDeMetrica } from "../contratos";

const MARCADOR = /\{\{metrica:([0-9a-f-]{36})\}\}/gi;
const NUMERO = /\d+(?:[.,:/]\d+)*/g;
const POR_EXTENSO =
  /(?<!\p{L})(dois|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzent[oa]s|trezent[oa]s|quinhent[oa]s|mil|milh(?:ão|ões)|metade|maioria|minoria|dobro|dobrou|triplo|triplicou|por cento)(?!\p{L})/giu;

const E_MAIL_OU_TELEFONE = [/\S+@\S+\.\S+/, /(?:\d[\s().+-]{0,2}){8,}/];
/** Contato direto não entra em achado, nem copiado da conversa. */
const DADO_DE_CONTATO = [...E_MAIL_OU_TELEFONE, /https?:\/\/|www\./i];

/** O que a pessoa escreve vai para as próximas análises. Endereço de site pode: costuma ser o da própria empresa. */
export const temEmailOuTelefone = (texto: string): boolean => E_MAIL_OU_TELEFONE.some((r) => r.test(texto));

export const metricasCitadas = (texto: string): string[] => [...texto.matchAll(MARCADOR)].map((m) => m[1]!.toLowerCase());

/**
 * Número só sai de retrato do servidor (`{{metrica:<id>}}`) ou da fala citada como prova ("custa 300").
 * Devolve o código do problema, ou `null`.
 */
export function problemaDoTexto(texto: string, falaCitada: string): "dado_de_contato" | "numero_sem_medida" | null {
  const limpo = texto.replace(MARCADOR, " ");
  if (DADO_DE_CONTATO.some((r) => r.test(limpo))) return "dado_de_contato";
  const numerosDaFala = new Set(falaCitada.match(NUMERO) ?? []);
  const extensoDaFala = new Set((falaCitada.match(POR_EXTENSO) ?? []).map((n) => n.toLowerCase()));
  if ((limpo.match(NUMERO) ?? []).some((n) => !numerosDaFala.has(n))) return "numero_sem_medida";
  if ((limpo.match(POR_EXTENSO) ?? []).some((n) => !extensoDaFala.has(n.toLowerCase()))) return "numero_sem_medida";
  if (limpo.includes("%") && !falaCitada.includes("%")) return "numero_sem_medida";
  return null;
}

/** `null` é "não medido", nunca zero. */
export function valorPorExtenso({ valor, unidade }: Pick<RetratoDeMetrica, "valor" | "unidade">): string {
  if (valor === null) return "não medido";
  if (unidade === "segundos") return duracaoCurta(Math.floor(valor / 60));
  return new Intl.NumberFormat("pt-BR", unidade === "proporcao" ? { style: "percent", maximumFractionDigits: 1 } : {}).format(valor);
}

export const comValores = (texto: string, retratos: ReadonlyMap<string, Pick<RetratoDeMetrica, "valor" | "unidade">>): string =>
  texto.replace(MARCADOR, (_, id: string) => {
    const retrato = retratos.get(id.toLowerCase());
    if (!retrato) throw new Error("marcador sem retrato");
    return valorPorExtenso(retrato);
  });
