/**
 * O TRADUTOR do adaptador universal: diz, campo a campo, onde está no JSON do
 * PMS cada campo do contrato (`lib/hotelaria/contrato.ts`) e em que formato ele
 * vem. Montado na tela pela agência, guardado em `hotelaria_propriedades.mapeamento`.
 * Puro: sem banco, sem relógio, sem rede.
 *
 * Mapeamento vazio (`{}`) = o PMS já manda no formato do contrato. Campo não
 * mapeado é lido no próprio nome do contrato (`hospede.nome`), então o mapa só
 * precisa dizer o que é diferente.
 *
 * Plano: T2 de docs/superpowers/plans/2026-12-03-hotelaria.md ("Regras de tradução").
 */
import { z } from "zod";

import { normalizePhoneBR } from "@/lib/channels/phone-variants";
import {
  CAMPOS_CANONICOS,
  E164,
  MOEDA,
  STATUS_CANONICOS,
  dataExiste,
  validarReserva,
  type AvisoDeCampo,
  type CampoCanonico,
  type ErroDeCampo,
  type ReservaCanonica,
  type StatusCanonico,
} from "@/lib/hotelaria/contrato";

export const FORMATOS = ["texto", "numero", "data_iso", "data_br", "dinheiro_decimal", "telefone_br"] as const;
export type Formato = (typeof FORMATOS)[number];

/** Uma entrega com mais reservas que isto é recusada inteira (o PMS deve paginar). */
export const MAXIMO_DE_RESERVAS_POR_ENTREGA = 1000;

/** `$` é a raiz: o PMS manda a lista solta, sem objeto em volta. */
export const RAIZ = "$";

/** Segmento: nome (sem ponto nem colchete) seguido de zero ou mais `[n]`; ou só `[n]`. */
const CAMINHO = /^(?:[^.[\]\s][^.[\]]*|(?=\[))(?:\[\d{1,6}\])*(?:\.[^.[\]\s][^.[\]]*(?:\[\d{1,6}\])*)*$/;

const caminhoSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((c) => c === RAIZ || CAMINHO.test(c), "caminho inválido (use ponto e índice: guest.phones[0])");

export const mapeamentoSchema = z.object({
  campos: z
    .partialRecord(
      z.enum(CAMPOS_CANONICOS),
      z.object({ caminho: caminhoSchema, formato: z.enum(FORMATOS).optional() }),
    )
    .optional(),
  status: z.record(z.string().trim().min(1).max(100), z.enum(STATUS_CANONICOS)).optional(),
  lista: caminhoSchema.optional(),
  fixos: z.object({ moeda: z.string().regex(MOEDA).optional() }).optional(),
});
export type Mapeamento = z.infer<typeof mapeamentoSchema>;

export type ResultadoDaTraducao =
  | { ok: true; reservas: ReservaCanonica[]; avisos: AvisoDeCampo[] }
  | { ok: false; erros: ErroDeCampo[] };

function segmentos(caminho: string): (string | number)[] | null {
  if (caminho === RAIZ) return [];
  if (!CAMINHO.test(caminho)) return null;
  const saida: (string | number)[] = [];
  for (const parte of caminho.split(".")) {
    const nome = /^[^[]*/.exec(parte)![0];
    if (nome) saida.push(nome);
    for (const m of parte.matchAll(/\[(\d+)\]/g)) saida.push(Number(m[1]));
  }
  return saida;
}

/**
 * Lê `guest.phones[0]` de dentro do JSON. Caminho inválido, inexistente ou
 * que atravessa algo que não é objeto/lista → `undefined`. Só lê chave PRÓPRIA
 * (`__proto__`, `constructor` não sobem pelo protótipo).
 */
export function lerCaminho(raiz: unknown, caminho: string): unknown {
  const partes = segmentos(caminho.trim());
  if (!partes) return undefined;
  let atual = raiz;
  for (const parte of partes) {
    if (typeof parte === "number") {
      if (!Array.isArray(atual) || parte >= atual.length) return undefined;
      atual = atual[parte];
    } else {
      if (atual === null || typeof atual !== "object" || Array.isArray(atual)) return undefined;
      if (!Object.hasOwn(atual, parte)) return undefined;
      atual = (atual as Record<string, unknown>)[parte];
    }
  }
  return atual;
}

type ResultadoDoFormato = { ok: true; valor: unknown } | { ok: false; motivo: string };

function comoTexto(valor: unknown): string | null {
  if (typeof valor === "string") return valor.trim();
  if (typeof valor === "number" && Number.isFinite(valor)) return String(valor);
  return null;
}

const DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;
const DATA_BR = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/;

function iso(ano: number, mes: number, dia: number): ResultadoDoFormato {
  if (!dataExiste(ano, mes, dia)) return { ok: false, motivo: "data inexistente" };
  return { ok: true, valor: `${String(ano).padStart(4, "0")}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}` };
}

/**
 * Texto de dinheiro em centavos. O último `,` ou `.` seguido de 1–2 dígitos no
 * fim é o separador decimal; os outros separadores são de milhar e caem.
 * Aceita sinal e símbolo de moeda na frente (`R$ 99,90`, `-R$ 50,00`, `USD 10`).
 */
function centavosDoTexto(bruto: string): number | null {
  let s = bruto.replace(/\s+/g, "");
  let negativo = false;
  if (s.startsWith("-")) {
    negativo = true;
    s = s.slice(1);
  }
  s = s.replace(/^(?:R\$|US\$|\$|€|£|[A-Z]{3})/i, "");
  if (s.startsWith("-") && !negativo) {
    negativo = true;
    s = s.slice(1);
  }
  if (!/^\d[\d.,]*$/.test(s) || /[.,]$/.test(s)) return null;
  const decimal = /[.,](\d{1,2})$/.exec(s);
  const inteira = (decimal ? s.slice(0, decimal.index) : s).replace(/[.,]/g, "");
  const fracao = (decimal?.[1] ?? "").padEnd(2, "0");
  const total = Number(inteira) * 100 + Number(fracao);
  if (!Number.isSafeInteger(total)) return null;
  return negativo ? -total : total;
}

export function aplicarFormato(valor: unknown, formato: Formato): ResultadoDoFormato {
  switch (formato) {
    case "texto": {
      const t = comoTexto(valor) ?? (typeof valor === "boolean" ? String(valor) : null);
      return t === null ? { ok: false, motivo: "não é texto" } : { ok: true, valor: t };
    }
    case "numero": {
      if (typeof valor === "number" && Number.isFinite(valor)) return { ok: true, valor };
      const t = typeof valor === "string" ? valor.trim() : "";
      if (!/^-?\d+(?:[.,]\d+)?$/.test(t)) return { ok: false, motivo: "não é um número" };
      return { ok: true, valor: Number(t.replace(",", ".")) };
    }
    case "data_iso": {
      const m = typeof valor === "string" ? DATA_ISO.exec(valor.trim()) : null;
      if (!m) return { ok: false, motivo: "data em formato inválido (esperado AAAA-MM-DD)" };
      // A data fica como está escrita, no fuso do próprio texto: o dia da
      // estadia é o do hotel, não o de Greenwich.
      return iso(Number(m[1]), Number(m[2]), Number(m[3]));
    }
    case "data_br": {
      const m = typeof valor === "string" ? DATA_BR.exec(valor.trim()) : null;
      if (!m) return { ok: false, motivo: "data em formato inválido (esperado DD/MM/AAAA)" };
      return iso(Number(m[3]), Number(m[2]), Number(m[1]));
    }
    case "dinheiro_decimal": {
      if (typeof valor === "number") {
        const c = Number.isFinite(valor) ? Math.round(valor * 100) : NaN;
        return Number.isSafeInteger(c) ? { ok: true, valor: c } : { ok: false, motivo: "valor em dinheiro inválido" };
      }
      const c = typeof valor === "string" ? centavosDoTexto(valor) : null;
      return c === null ? { ok: false, motivo: "valor em dinheiro inválido" } : { ok: true, valor: c };
    }
    case "telefone_br": {
      const t = comoTexto(valor);
      const e164 = t === null ? null : normalizePhoneBR(t);
      return e164 ? { ok: true, valor: e164 } : { ok: false, motivo: "telefone não reconhecido, ignorado" };
    }
  }
}

/** Grava `valor` em `alvo` no caminho do campo do contrato (`hospede.nome` → `alvo.hospede.nome`). */
function gravar(alvo: Record<string, unknown>, campo: CampoCanonico, valor: unknown): void {
  const [a = campo, b] = campo.split(".");
  if (b === undefined) {
    alvo[a] = valor;
    return;
  }
  const filho = alvo[a];
  const objeto = filho !== null && typeof filho === "object" && !Array.isArray(filho) ? (filho as Record<string, unknown>) : {};
  objeto[b] = valor;
  alvo[a] = objeto;
}

function vazio(valor: unknown): boolean {
  return valor === undefined || valor === null || (typeof valor === "string" && valor.trim() === "");
}

function normalizarStatus(s: string): string {
  return s.trim().toLowerCase();
}

/** O status bruto do PMS no vocabulário do contrato, pelo mapa (sem caixa, sem espaço nas pontas). */
function traduzirStatus(bruto: unknown, mapa: Mapeamento["status"]): StatusCanonico | null {
  const t = comoTexto(bruto);
  if (t === null) return null;
  const chave = normalizarStatus(t);
  for (const [de, para] of Object.entries(mapa ?? {})) {
    if (normalizarStatus(de) === chave) return para;
  }
  return (STATUS_CANONICOS as readonly string[]).includes(chave) ? (chave as StatusCanonico) : null;
}

function traduzirItem(
  item: unknown,
  mapeamento: Mapeamento,
  indice: number,
): { ok: true; reserva: ReservaCanonica; avisos: AvisoDeCampo[] } | { ok: false; erros: ErroDeCampo[] } {
  const erros: ErroDeCampo[] = [];
  const avisos: AvisoDeCampo[] = [];
  const bruta: Record<string, unknown> = {};

  for (const campo of CAMPOS_CANONICOS) {
    const regra = mapeamento.campos?.[campo];
    let valor = lerCaminho(item, regra?.caminho ?? campo);
    if (vazio(valor)) continue;

    if (regra?.formato) {
      const r = aplicarFormato(valor, regra.formato);
      if (!r.ok) {
        // Telefone e e-mail sujos não derrubam a reserva: o campo cai e a
        // resposta avisa (decisão L5). O resto é erro.
        if (campo === "hospede.telefone" || campo === "hospede.email") avisos.push({ indice, campo, motivo: r.motivo });
        else erros.push({ indice, campo, motivo: r.motivo });
        continue;
      }
      valor = r.valor;
    }

    if (campo === "status") {
      const s = traduzirStatus(valor, mapeamento.status);
      if (!s) {
        erros.push({ indice, campo, motivo: "valor sem correspondência — mapeie na aba Tradutor" });
        continue;
      }
      valor = s;
    } else if (campo === "moeda" && typeof valor === "string") {
      valor = valor.trim().toUpperCase();
    } else if (campo === "hospede.telefone") {
      // Sem formato, o telefone já deve vir no padrão internacional.
      const t = comoTexto(valor);
      if (t === null || !E164.test(t)) {
        avisos.push({ indice, campo, motivo: "telefone não reconhecido, ignorado" });
        continue;
      }
      valor = t;
    } else if (campo === "hospede.email") {
      const t = comoTexto(valor);
      if (t === null || !z.email().max(320).safeParse(t).success) {
        avisos.push({ indice, campo, motivo: "e-mail inválido, ignorado" });
        continue;
      }
      valor = t;
    }
    gravar(bruta, campo, valor);
  }

  if (bruta.moeda === undefined && mapeamento.fixos?.moeda) bruta.moeda = mapeamento.fixos.moeda;

  const r = validarReserva(bruta, indice);
  if (!r.ok) {
    // O erro do formato já disse o que houve; o contrato não repete "obrigatório" para ele.
    const jaDito = new Set(erros.map((e) => e.campo));
    erros.push(...r.erros.filter((e) => !jaDito.has(e.campo)));
  }
  if (erros.length > 0 || !r.ok) return { ok: false, erros };
  return { ok: true, reserva: r.reserva, avisos };
}

/**
 * Traduz a entrega do PMS em reservas do contrato. Nunca lança. Com `lista`,
 * cada item é uma reserva e `indice` é a posição dele; sem `lista`, a entrega
 * é uma reserva (`indice` 0). Um erro em qualquer reserva recusa a entrega
 * inteira, com todos os erros de todas — quem configura vê tudo de uma vez.
 */
export function traduzir(payload: unknown, mapeamento: Mapeamento): ResultadoDaTraducao {
  let itens: unknown[];
  if (mapeamento.lista !== undefined) {
    const lista = lerCaminho(payload, mapeamento.lista);
    if (!Array.isArray(lista)) {
      return { ok: false, erros: [{ indice: 0, campo: "lista", motivo: "o caminho da lista não aponta para uma lista" }] };
    }
    if (lista.length > MAXIMO_DE_RESERVAS_POR_ENTREGA) {
      return {
        ok: false,
        erros: [{ indice: 0, campo: "lista", motivo: `mais de ${MAXIMO_DE_RESERVAS_POR_ENTREGA} reservas numa entrega` }],
      };
    }
    itens = lista;
  } else {
    itens = [payload];
  }

  const reservas: ReservaCanonica[] = [];
  const avisos: AvisoDeCampo[] = [];
  const erros: ErroDeCampo[] = [];
  itens.forEach((item, indice) => {
    const r = traduzirItem(item, mapeamento, indice);
    if (r.ok) {
      reservas.push(r.reserva);
      avisos.push(...r.avisos);
    } else {
      erros.push(...r.erros);
    }
  });
  return erros.length > 0 ? { ok: false, erros } : { ok: true, reservas, avisos };
}
