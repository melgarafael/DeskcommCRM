/**
 * Scraper: a régua pura de uma busca de empresas.
 *
 * Quem busca é o programa que roda na máquina da empresa (`scripts/scraper-ponte.ts`); o CRM só
 * guarda o pedido e o resultado. Aqui ficam a quantidade, o que é "site" e quem são os melhores.
 */
import { z } from "zod";

import { normalizarTag } from "@/lib/contacts/tag-normalizada";

export const QUANTIDADES_DA_BUSCA = [20, 60, 120, 200] as const;
export type QuantidadeDaBusca = (typeof QUANTIDADES_DA_BUSCA)[number];

/** O que cada quantidade pede ao programa: rolagem da lista e teto de tempo, em segundos. */
export const ALCANCE_DA_QUANTIDADE: Record<QuantidadeDaBusca, { profundidade: number; tempoMaximo: number }> = {
  20: { profundidade: 2, tempoMaximo: 600 },
  60: { profundidade: 5, tempoMaximo: 1200 },
  120: { profundidade: 10, tempoMaximo: 1800 },
  200: { profundidade: 18, tempoMaximo: 3600 },
};

/** Tempo aproximado de cada quantidade, em minutos: é o que a tela promete. */
export const MINUTOS_ESTIMADOS: Record<QuantidadeDaBusca, number> = { 20: 1, 60: 3, 120: 6, 200: 10 };

export const RAIO_MINIMO_KM = 1;
export const RAIO_MAXIMO_KM = 50;
export const LIMITES_DE_TEMPO_EM_MINUTOS = [5, 10, 20, 30, 60] as const;

/** O zoom do Google Maps que cobre o raio pedido. */
export function zoomDoRaio(km: number): number {
  if (km <= 1) return 15;
  if (km <= 2) return 14;
  if (km <= 5) return 13;
  if (km <= 10) return 12;
  if (km <= 25) return 11;
  return 10;
}

/** Distância em km entre dois pontos na superfície da Terra. */
export function distanciaKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = (g: number) => (g * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Empresa sem posição fica: faltar coordenada não é estar longe. */
export function dentroDoRaio<T extends { latitude: number; longitude: number }>(
  empresas: T[],
  centro: { lat: number; lon: number },
  km: number,
): T[] {
  return empresas.filter(
    (e) => (e.latitude === 0 && e.longitude === 0) || distanciaKm(centro, { lat: e.latitude, lon: e.longitude }) <= km,
  );
}

export const SITUACOES_DA_BUSCA = ["na_fila", "buscando", "concluida", "falhou"] as const;
export type SituacaoDaBusca = (typeof SITUACOES_DA_BUSCA)[number];

/** Buscas na fila ou em andamento por empresa: volume alto faz o Google pedir captcha. */
export const LIMITE_DE_BUSCAS_ATIVAS = 3;

/** Sem a ponte responder por este tempo, a tela avisa em vez de deixar a busca parada em silêncio. */
export const FILA_PARADA_MS = 2 * 60_000;

export const novaBuscaSchema = z.object({
  nicho: z.string().trim().min(2).max(120),
  local: z.string().trim().min(2).max(160),
  quantidade: z.union([z.literal(20), z.literal(60), z.literal(120), z.literal(200)]),
  /** `email` é o Scraper Mail: só ficam as empresas em que a ponte achou e-mail. */
  modo: z.enum(["normal", "email"]).default("normal"),
  /** O centro vem do mapa. Local que o mapa não reconheceu segue sem centro e sem raio. */
  lat: z.number().min(-90).max(90).nullable().default(null),
  lon: z.number().min(-180).max(180).nullable().default(null),
  raio_km: z.number().int().min(RAIO_MINIMO_KM).max(RAIO_MAXIMO_KM).default(5),
  idioma: z.enum(["pt", "en", "es"]).default("pt"),
  limite_minutos: z.number().int().min(1).max(120).nullable().default(null),
});

const empresaSchema = z.object({
  title: z.string().catch(""),
  address: z.string().catch(""),
  link: z.string().catch(""),
  category: z.string().catch(""),
  phone: z.string().catch(""),
  website: z.string().catch(""),
  review_rating: z.number().catch(0),
  review_count: z.number().catch(0),
  emails: z.string().catch(""),
  borough: z.string().catch(""),
  city: z.string().catch(""),
  /** Os perfis achados no site da empresa. Busca antiga não tem. */
  redes: z.array(z.string()).catch([]),
  /** Posição para o pino do mapa. Busca antiga não tem e fica em 0. */
  latitude: z.number().catch(0),
  longitude: z.number().catch(0),
  /** WhatsApp confirmado pelo próprio WhatsApp (busca nova). Busca antiga não tem: vale o palpite do número. */
  whatsapp: z.boolean().optional().catch(undefined),
});
export type EmpresaEncontrada = z.infer<typeof empresaSchema>;

/** O que veio do programa não é confiável: empresa sem nome não entra. */
export function lerEmpresas(bruto: unknown): EmpresaEncontrada[] {
  if (!Array.isArray(bruto)) return [];
  return bruto.flatMap((item) => {
    const lida = empresaSchema.safeParse(item);
    return lida.success && lida.data.title.trim() ? [lida.data] : [];
  });
}

/** CSV (RFC 4180: aspas, vírgula e quebra de linha dentro de campo) em linhas de células. */
function linhasDoCsv(csv: string): string[][] {
  const linhas: string[][] = [];
  let linha: string[] = [];
  let campo = "";
  let aspas = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i]!;
    if (aspas) {
      if (c === '"') {
        if (csv[i + 1] === '"') {
          campo += '"';
          i++;
        } else aspas = false;
      } else campo += c;
      continue;
    }
    if (c === '"') aspas = true;
    else if (c === ",") {
      linha.push(campo);
      campo = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && csv[i + 1] === "\n") i++;
      linha.push(campo);
      campo = "";
      if (linha.some((x) => x !== "")) linhas.push(linha);
      linha = [];
    } else campo += c;
  }
  if (campo !== "" || linha.length) {
    linha.push(campo);
    if (linha.some((x) => x !== "")) linhas.push(linha);
  }
  return linhas;
}

/**
 * As empresas do CSV de resultados do programa de busca (`/api/v1/jobs/:id/download`).
 * A versão nova do programa não tem mais o `/places` em JSON; o CSV existe em todas.
 */
export function lerEmpresasDoCsv(csv: string): EmpresaEncontrada[] {
  const [cabecalho, ...linhas] = linhasDoCsv(csv);
  if (!cabecalho) return [];
  const col = (nome: string) => cabecalho.indexOf(nome);
  const numero = (v: string | undefined) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const objetos = linhas.map((cel) => {
    const v = (nome: string) => (col(nome) >= 0 ? (cel[col(nome)] ?? "") : "");
    let bairro = "";
    let cidade = "";
    try {
      const end = JSON.parse(v("complete_address") || "{}") as { borough?: string; city?: string };
      bairro = end.borough ?? "";
      cidade = end.city ?? "";
    } catch {
      /* endereço sem detalhe */
    }
    let emails = v("emails").trim();
    if (emails.startsWith("[")) {
      try {
        emails = (JSON.parse(emails) as string[]).filter(Boolean).join(", ");
      } catch {
        /* fica como veio */
      }
    }
    return {
      title: v("title"),
      address: v("address"),
      link: v("link"),
      category: v("category"),
      phone: v("phone"),
      website: v("website"),
      review_rating: numero(v("review_rating")),
      review_count: numero(v("review_count")),
      emails,
      borough: bairro,
      city: cidade,
      latitude: numero(v("latitude")),
      longitude: numero(v("longitude")),
    };
  });
  return lerEmpresas(objetos);
}

export type PresencaOnline = "sem_site" | "rede_social" | "site";

const REDES_SOCIAIS = /(^|\.|\/\/)(instagram|facebook|fb|tiktok|linktr|wa|whatsapp|api\.whatsapp)\.(com|ee|me)\b/i;

export function presencaOnline(website: string): PresencaOnline {
  const site = website.trim();
  if (!site) return "sem_site";
  return REDES_SOCIAIS.test(site) ? "rede_social" : "site";
}

/** A empresa tem WhatsApp: confirmado na busca, ou (busca antiga) pelo formato do número. */
export function temWhatsapp(empresa: { phone: string; whatsapp?: boolean }): boolean {
  return empresa.whatsapp ?? temCaraDeWhatsapp(empresa.phone);
}

/** Celular brasileiro: DDD e nono dígito. É o único tipo de número que costuma ter WhatsApp. */
export function temCaraDeWhatsapp(telefone: string): boolean {
  let digitos = telefone.replace(/\D/g, "");
  if (digitos.length === 13 && digitos.startsWith("55")) digitos = digitos.slice(2);
  return digitos.length === 11 && digitos[2] === "9";
}

/**
 * Quem vale ligar primeiro, de 0 a 100. Sem telefone é zero: não há por onde abordar. O resto
 * pesa dor (não tem site) e prova de que a empresa está viva (nota e avaliações).
 */
export function pontuacaoDoLead(empresa: EmpresaEncontrada): number {
  if (!empresa.phone.trim()) return 0;
  let pontos = temWhatsapp(empresa) ? 40 : 15;
  const presenca = presencaOnline(empresa.website);
  if (presenca === "sem_site") pontos += 30;
  else if (presenca === "rede_social") pontos += 20;
  if (empresa.review_rating >= 4) pontos += 15;
  else if (empresa.review_rating >= 3) pontos += 5;
  if (empresa.review_count >= 50) pontos += 15;
  else if (empresa.review_count >= 10) pontos += 10;
  else if (empresa.review_count >= 1) pontos += 5;
  return pontos;
}

/** Os melhores primeiro, e quem não tem telefone fora da conta. */
export function melhoresLeads(empresas: EmpresaEncontrada[], quantos: number): EmpresaEncontrada[] {
  return [...empresas]
    .filter((empresa) => pontuacaoDoLead(empresa) > 0)
    .sort((a, b) => pontuacaoDoLead(b) - pontuacaoDoLead(a) || b.review_count - a.review_count)
    .slice(0, quantos);
}

/** A busca como o programa entende. */
export function termoDaBusca(nicho: string, local: string): string {
  return `${nicho.trim()} em ${local.trim()}`;
}

/** A etiqueta do lead é o nicho da busca: "Psicologia" vira "psicologia". */
export function etiquetaDoNicho(nicho: string): string {
  return normalizarTag(nicho);
}

const FORMATO_DE_EMAIL = /^[^\s@<>()[\]\,;:"]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

/** E-mail achado num site: minúsculo, sem espaço e com forma de endereço; senão `null`. */
export function normalizarEmail(bruto: string): string | null {
  const e = bruto.trim().toLowerCase();
  return e.length <= 254 && FORMATO_DE_EMAIL.test(e) ? e : null;
}
