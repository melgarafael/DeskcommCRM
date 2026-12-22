/**
 * Contratos de entrada da ferramenta externa HTTP (#2486).
 *
 * Lugar único da validação: a rota de cadastro e a leitura do banco (definição
 * vinda de fora) usam o mesmo vocabulário. O ponto sensível é o `url_template`:
 * ele é de quem administra, mas só pode virar chamada para destino público —
 * `assertSafeOutboundUrl` recusa esquema fora de http(s), literal privado,
 * loopback e metadata de nuvem; o placeholder só pode ficar no caminho/consulta
 * (host NUNCA vem do modelo) e todo `{nome}` precisa existir em `params`.
 */
import { z } from "zod";

import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";

import type { DefinicaoFerramentaHttp, MetodoHttp, ParametroHttp } from "./tipos";

export const METODOS_HTTP = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export const TIPOS_DE_PARAMETRO_HTTP = ["string", "number", "boolean"] as const;
export const LOCAIS_DE_PARAMETRO_HTTP = ["path", "query", "body"] as const;
export const AUTH_HTTP = ["none", "bearer", "api_key"] as const;
export const CATEGORIAS_HTTP = ["read", "write"] as const;

export const SLUG_HTTP_RX = /^[a-z][a-z0-9_]{1,47}$/;
export const NOME_PARAMETRO_HTTP_RX = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;
const CABECALHO_RX = /^[A-Za-z0-9-]{1,64}$/;

/** Cabeçalhos que o executor controla — o cadastro não pode sobrescrever. */
const CABECALHOS_RESERVADOS = new Set([
  "host",
  "content-type",
  "content-length",
  "transfer-encoding",
  "connection",
  "cookie",
  "set-cookie",
]);

const parametroSchema = z
  .object({
    nome: z.string().regex(NOME_PARAMETRO_HTTP_RX, "nome de parâmetro inválido"),
    tipo: z.enum(TIPOS_DE_PARAMETRO_HTTP).default("string"),
    obrigatorio: z.boolean().default(false),
    local: z.enum(LOCAIS_DE_PARAMETRO_HTTP).default("query"),
  })
  .strict();

export type ParametroHttpEntrada = z.infer<typeof parametroSchema>;

/** A mesma lista que o banco guarda em `params` (jsonb), validada de novo ao ler. */
export const parametrosHttpSchema = z.array(parametroSchema).max(20);

export const criarFerramentaHttpSchema = z
  .object({
    slug: z.string().trim().regex(SLUG_HTTP_RX, "slug inválido (use minúsculas, dígitos e _; comece por letra)"),
    description: z.string().trim().min(3).max(500),
    method: z.enum(METODOS_HTTP).default("GET"),
    url_template: z.string().trim().min(1).max(1000),
    params: parametrosHttpSchema.default([]),
    auth_type: z.enum(AUTH_HTTP).default("none"),
    auth_header: z.string().trim().regex(CABECALHO_RX, "cabeçalho inválido").nullable().optional(),
    secret: z.string().min(1).max(4096).nullable().optional(),
    category: z.enum(CATEGORIAS_HTTP).default("read"),
    enabled: z.boolean().default(true),
    timeout_ms: z.number().int().min(1000).max(30000).default(10000),
  })
  .strict()
  .superRefine((v, ctx) => {
    const problemas = problemasDaDefinicaoHttp(v);
    for (const p of problemas) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: p.path, message: p.message });
    }
  });

export interface ProblemaDaDefinicaoHttp {
  path: Array<string | number>;
  message: string;
}

/**
 * Coleta os problemas ESTRUTURAIS de uma definição (schema + template + auth).
 * Exportada para a leitura do banco validar a linha com a mesma régua do POST.
 */
export function problemasDaDefinicaoHttp(v: {
  method: string;
  url_template: string;
  params: readonly (Pick<ParametroHttp, "nome" | "local"> & { nome: string; local: string })[];
  auth_type: string;
  auth_header?: string | null;
  secret?: string | null;
}): ProblemaDaDefinicaoHttp[] {
  const problemas: ProblemaDaDefinicaoHttp[] = [];
  const add = (path: Array<string | number>, message: string) => problemas.push({ path, message });

  if (/\s/.test(v.url_template) || /[\u0000-\u001f]/.test(v.url_template)) {
    add(["url_template"], "url_template não pode conter espaço nem caractere de controle");
  }

  const semEsquema = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)/.exec(v.url_template);
  if (!semEsquema) {
    add(["url_template"], "url_template precisa ser uma URL http(s) absoluta");
  } else if (semEsquema[2]!.includes("{") || semEsquema[2]!.includes("}")) {
    // Host é fixo do cadastro: variável no host deixaria o modelo escolher o destino.
    add(["url_template"], "url_template não pode ter variável no host");
  } else {
    const amostra = v.url_template.replace(/\{[^{}]*\}/g, "x");
    let parsed: URL | null = null;
    try {
      parsed = new URL(amostra);
    } catch {
      add(["url_template"], "url_template não é uma URL válida");
    }
    if (parsed) {
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        add(["url_template"], "url_template só aceita http ou https");
      }
      if (parsed.username !== "" || parsed.password !== "") {
        add(["url_template"], "url_template não pode carregar usuário/senha na URL");
      }
      try {
        assertSafeOutboundUrl(amostra);
      } catch {
        add(["url_template"], "url_template não é um destino permitido pela política de rede");
      }
    }
  }

  const porNome = new Map<string, { local: string }>();
  const vistos = new Set<string>();
  for (const [i, p] of v.params.entries()) {
    if (vistos.has(p.nome)) add(["params", i, "nome"], `parâmetro repetido: ${p.nome}`);
    vistos.add(p.nome);
    porNome.set(p.nome, { local: p.local });
    if (p.local === "body" && (v.method === "GET" || v.method === "DELETE")) {
      add(["params", i, "local"], "GET/DELETE não aceita parâmetro no corpo");
    }
  }

  const [antesDaConsulta = "", depoisDaConsulta = ""] = v.url_template.split("?", 2);
  const parteCaminho = antesDaConsulta.split("#", 1)[0] ?? "";
  const parteConsulta = depoisDaConsulta.split("#", 1)[0] ?? "";

  for (const m of v.url_template.matchAll(/\{([^{}]*)\}/g)) {
    const nome = m[1] ?? "";
    if (!NOME_PARAMETRO_HTTP_RX.test(nome)) {
      add(["url_template"], `placeholder inválido: {${nome}}`);
      continue;
    }
    const param = porNome.get(nome);
    if (!param) {
      add(["url_template"], `placeholder {${nome}} não declarado em params`);
      continue;
    }
    const noCaminho = parteCaminho.includes(`{${nome}}`);
    const naConsulta = parteConsulta.includes(`{${nome}}`);
    if (noCaminho && param.local !== "path") {
      add(["params"], `{${nome}} está no caminho; o parâmetro precisa ter local "path"`);
    }
    if (naConsulta && param.local !== "query") {
      add(["params"], `{${nome}} está na consulta; o parâmetro precisa ter local "query"`);
    }
    if (!noCaminho && !naConsulta) {
      add(["url_template"], `{${nome}} precisa ficar no caminho ou na consulta`);
    }
  }

  for (const [i, p] of v.params.entries()) {
    if (p.local === "path" && !parteCaminho.includes(`{${p.nome}}`)) {
      add(["params", i, "nome"], `parâmetro de caminho ${p.nome} precisa aparecer como {${p.nome}} na URL`);
    }
  }

  const header = v.auth_header ?? null;
  if (v.auth_type === "none") {
    if (header !== null) add(["auth_header"], "auth_header só vale para auth_type api_key");
    if (v.secret !== undefined && v.secret !== null) {
      add(["secret"], "secret não é aceito quando auth_type é none");
    }
  } else if (v.auth_type === "bearer") {
    if (!v.secret) add(["secret"], "secret é obrigatório para auth_type bearer");
    if (header !== null) add(["auth_header"], "auth_header só vale para auth_type api_key");
  } else if (v.auth_type === "api_key") {
    if (!v.secret) add(["secret"], "secret é obrigatório para auth_type api_key");
    if (!header) {
      add(["auth_header"], "auth_header é obrigatório para auth_type api_key");
    } else if (CABECALHOS_RESERVADOS.has(header.toLowerCase())) {
      add(["auth_header"], "auth_header não pode ser um cabeçalho reservado");
    }
  }

  return problemas;
}

/** Valida a linha lida do banco; `null` quando a forma guardada é inválida. */
export function paramsDaLinhaHttp(bruto: unknown): ParametroHttp[] | null {
  const parsed = parametrosHttpSchema.safeParse(bruto);
  if (!parsed.success) return null;
  return parsed.data.map((p) => ({
    nome: p.nome,
    tipo: p.tipo,
    obrigatorio: p.obrigatorio,
    local: p.local,
  }));
}

export function metodoDaLinhaHttp(bruto: unknown): MetodoHttp | null {
  const parsed = z.enum(METODOS_HTTP).safeParse(bruto);
  return parsed.success ? parsed.data : null;
}

export type DefinicaoValidada = Pick<
  DefinicaoFerramentaHttp,
  "slug" | "description" | "method" | "urlTemplate" | "params" | "authType" | "authHeader" | "category" | "timeoutMs" | "segredo"
>;
