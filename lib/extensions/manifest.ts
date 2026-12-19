import { z } from "zod";

import { ehPermissaoDeArea } from "./areas";
import {
  EXTENSION_CAPABILITIES,
  EXTENSION_PERMISSIONS,
  permissaoDaCapacidade,
  type ExtensionCapability,
  type ExtensionPermission,
} from "./capacidades";

import { ExtensionError } from "./errors";
import { parseStrictJson } from "./strict-json";
import {
  esquemaDaContribuicaoDeLayout,
  LAYOUTS_DE_EXTENSAO,
  type LayoutDeExtensao,
} from "./layout";
import {
  esquemaDaContribuicaoDeTema,
  PALETAS_DE_TEMA,
  type PaletaDeTema,
  type TemaDeExtensao,
} from "./tema";

export const EXTENSION_LIMITS = {
  packageBytes: 64 * 1_024,
  catalogBytes: 512 * 1_024,
  jsonDepth: 12,
  jsonNodes: 20_000,
  objectProperties: 32,
  catalogEntries: 128,
  catalogRevision: 999_999_999,
  versionCharacters: 64,
  cards: 4,
  blocksPerCard: 8,
  titleCharacters: 100,
  descriptionCharacters: 400,
  bodyCharacters: 2_000,
} as const;

export type LocalizedText = { "pt-BR": string; es?: string };

export type ExtensionConfiguration = {
  density: "comfortable" | "compact";
  show_description: boolean;
  /** A paleta de tema escolhida (opcional) — o "qual paleta" da organização. */
  theme?: PaletaDeTema;
  /** A disposição de tela escolhida (opcional) — o "qual layout" da organização (#5977). */
  layout?: LayoutDeExtensao;
};

/** Um objeto que o módulo DECLARA. O host é quem compila isto em tabela (ADR-0005, D3). */
export type ObjetoDeclarado = {
  slug: string;
  rotulo: LocalizedText;
  campos: {
    slug: string;
    tipo: "texto" | "texto_longo" | "inteiro" | "booleano" | "data" | "data_hora" | "dinheiro";
    obrigatorio?: boolean;
  }[];
  refs?: { slug: string; entidade: "contato"; obrigatorio?: boolean; ao_apagar?: "cascata" }[];
};

export type ExtensionManifest = {
  format_version: 1;
  /**
   * `connected`: um serviço externo que lê/altera áreas do CRM (spec 33, F1). Não tem card nem
   * dados próprios, e só aceita permissão de área. O endereço do serviço não é deste manifesto.
   */
  profile: "declarative" | "data" | "connected";
  publisher: string;
  name: string;
  version: string;
  license: "MIT";
  host_api: { min: number; max: number };
  permissions: ExtensionPermission[];
  dependencies: [];
  /** `none` no perfil declarativo; no perfil `data`, os objetos que o host vai compilar. */
  data: { mode: "none" } | { mode: "declarado"; objetos: ObjetoDeclarado[] };
  display: {
    title: LocalizedText;
    summary: LocalizedText;
    category: "productivity" | "sales" | "service";
    icon: "ListChecks" | "BookOpen" | "Lightbulb";
  };
  /**
   * A configuração padrão da organização. O perfil de DADOS não tem card para configurar, então
   * vem vazia — e o tipo diz isso, em vez de o schema aceitar uma forma que o tipo nega. O par
   * perfil↔forma é amarrado no `superRefine` do schema.
   */
  configuration: ExtensionConfiguration | Record<string, never>;
  contributions: {
    crm_cards?: Array<{
      id: string;
      title: LocalizedText;
      description: LocalizedText;
      icon: "ListChecks" | "BookOpen" | "Lightbulb";
      blocks: Array<{ heading: LocalizedText; body: LocalizedText }>;
      action: { label: LocalizedText; capability: ExtensionCapability };
    }>;
    /** Um tema opcional que a organização pode escolher para pintar o produto. */
    theme?: TemaDeExtensao;
    /** Uma disposição opcional de tela, de lista fechada do host (#5977). */
    layout?: { id: LayoutDeExtensao };
  };
};

export type CatalogEntry = Pick<
  ExtensionManifest,
  "publisher" | "name" | "version" | "license" | "host_api" | "display" | "permissions"
> & { sha256: string; byte_length: number   /**
   * Metadado de LOJA. Mora aqui, e não no manifesto, por duas razões que se somam
   * (ADR-0003, D3): a spec recusa URL dentro do pacote — um endereço clicável vindo de
   * terceiro, renderizado na tela de quem instalou, é porta de engano —, e o manifesto é
   * validado por conjunto fechado no banco (migration 0271), onde cada campo novo seria
   * uma migration. O catálogo é o artefato que NÓS revisamos antes de publicar, então a
   * autoria passa a ser afirmada por quem revisou, não por quem enviou.
   *
   * Todos opcionais: um catálogo escrito antes destes campos continua válido.
   */
  publisher_label?: string;
  homepage?: string;
  repository?: string;
  tags?: string[];
  published_at?: string;
  /**
   * Endereço do SERVIÇO de um módulo conectado (spec 33, F1). Mora aqui, na entrada do catálogo
   * revisado, e nunca no pacote: o pacote não tem URL (ADR-0003, D3). Origem exata: `https`, sem
   * credencial, caminho, query ou fragmento. A admissão reaplica a regra de download
   * (`assertServiceOrigin`); o schema só garante a forma.
   */
  service_origin?: string;
};

export type ExtensionCatalog = {
  format_version: 1;
  origin: string;
  revision: number;
  entries: CatalogEntry[];
};

export type CompatibilityReason =
  | "format_version_unsupported"
  | "profile_unsupported"
  | "host_api_unsupported"
  | "permission_unsupported"
  | "dependency_unsupported"
  | "capability_unsupported";

export interface CompatibilityResult {
  compatible: boolean;
  reason: CompatibilityReason | null;
}

type CompatibilitySubject = Pick<ExtensionManifest, "host_api" | "permissions"> &
  Partial<Pick<ExtensionManifest, "format_version" | "profile" | "dependencies" | "contributions">>;

export const HOST_API_VERSION = 2;
const FORBIDDEN_SNAPSHOT_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const slugSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .min(2)
  .max(64);
const semverSchema = z
  .string()
  .max(EXTENSION_LIMITS.versionCharacters)
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
const iconSchema = z.enum(["ListChecks", "BookOpen", "Lightbulb"]);

/**
 * URL de loja: só aparece no CATÁLOGO revisado, nunca no pacote. `https` obrigatório,
 * sem credencial embutida e sem fragmento — o link vai para a tela de alguém, e um
 * `user:senha@` ali é phishing com a nossa cara.
 */
const httpsUrlSchema = z
  .string()
  .max(200)
  .refine((valor) => {
    let url: URL;
    try {
      url = new URL(valor);
    } catch {
      return false;
    }
    return (
      url.protocol === "https:" && url.username === "" && url.password === "" && url.hash === ""
    );
  }, "url de loja precisa ser https, sem credencial e sem fragmento");

function textSchema(maxCharacters: number) {
  return z.string().refine((text) => text.trim().length > 0 && [...text].length <= maxCharacters);
}

function localizedTextSchema(maxCharacters: number) {
  const text = textSchema(maxCharacters);
  return z.object({ "pt-BR": text, es: text.optional() }).strict();
}

const hostApiSchema = z
  .object({
    min: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    max: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  })
  .strict()
  .refine(({ min, max }) => min <= max);

const displaySchema = z
  .object({
    title: localizedTextSchema(EXTENSION_LIMITS.titleCharacters),
    summary: localizedTextSchema(EXTENSION_LIMITS.descriptionCharacters),
    category: z.enum(["productivity", "sales", "service"]),
    icon: iconSchema,
  })
  .strict();

export const configurationSchema = z
  .object({
    density: z.enum(["comfortable", "compact"]),
    show_description: z.boolean(),
    // A paleta escolhida pela organização. Ausente = quem nunca escolheu tema.
    theme: z.enum(PALETAS_DE_TEMA).optional(),
    // A disposição escolhida pela organização. Ausente = padrão do produto.
    layout: z.enum(LAYOUTS_DE_EXTENSAO).optional(),
  })
  .strict();

/**
 * Era uma tupla de um elemento. Virou lista para o pacote poder pedir mais de uma porta
 * (ADR-0003) — e continua fechada: `z.enum` recusa qualquer nome fora do vocabulário.
 * Sem repetição, porque a tela mostra estas linhas a quem vai aceitar a extensão, e um
 * item duplicado ali lê como duas permissões diferentes.
 */
const permissionsSchema = z
  .array(z.enum(EXTENSION_PERMISSIONS))
  .min(1)
  .max(EXTENSION_PERMISSIONS.length)
  .refine((lista) => new Set(lista).size === lista.length, {
    message: "permissao repetida",
  });
const dependenciesSchema: z.ZodType<[]> = z.tuple([]);

/** Os objetos declarados. O vocabulário de tipos é FECHADO e espelha o do compilador no banco:
 * `fn_modulo_dados_compilar` levanta `modulo_tipo_de_campo_desconhecido` para qualquer outro valor,
 * e um tipo que passasse aqui e morresse lá daria recibo de instalação sem tabela. */
const objetosDeclaradosSchema = z
  .object({
    mode: z.literal("declarado"),
    objetos: z
      .array(
        z
          .object({
            slug: slugSchema,
            rotulo: localizedTextSchema(EXTENSION_LIMITS.titleCharacters),
            campos: z
              .array(
                z
                  .object({
                    slug: slugSchema,
                    tipo: z.enum([
                      "texto",
                      "texto_longo",
                      "inteiro",
                      "booleano",
                      "data",
                      "data_hora",
                      "dinheiro",
                    ]),
                    obrigatorio: z.boolean().optional(),
                  })
                  .strict(),
              )
              .min(1)
              .max(50),
            refs: z
              .array(
                z
                  .object({
                    slug: slugSchema,
                    // Allowlist de entidades do núcleo, igual à do compilador.
                    entidade: z.literal("contato"),
                    obrigatorio: z.boolean().optional(),
                    // Onda 1a: só `cascata`. `anula` espera o `set null (coluna)` do compilador.
                    ao_apagar: z.literal("cascata").optional(),
                  })
                  .strict(),
              )
              .max(10)
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(10),
  })
  .strict();

const manifestSchema: z.ZodType<ExtensionManifest> = z
  .object({
    format_version: z.literal(1),
    profile: z.enum(["declarative", "data", "connected"]),
    publisher: slugSchema,
    name: slugSchema,
    version: semverSchema,
    license: z.literal("MIT"),
    host_api: hostApiSchema,
    permissions: permissionsSchema,
    dependencies: dependenciesSchema,
    data: z.union([objetosDeclaradosSchema, z.object({ mode: z.literal("none") }).strict()]),
    display: displaySchema,
    configuration: z.union([configurationSchema, z.object({}).strict()]),
    contributions: z
      .object({
        crm_cards: z
          .array(
            z
              .object({
                // O id vai para a URL do guia (`?card=`) e para o data-testid: mesma forma de
                // slug do publicador e do nome, e não texto livre.
                id: slugSchema,
                title: localizedTextSchema(EXTENSION_LIMITS.titleCharacters),
                description: localizedTextSchema(EXTENSION_LIMITS.descriptionCharacters),
                icon: iconSchema,
                blocks: z
                  .array(
                    z
                      .object({
                        heading: localizedTextSchema(EXTENSION_LIMITS.titleCharacters),
                        body: localizedTextSchema(EXTENSION_LIMITS.bodyCharacters),
                      })
                      .strict(),
                  )
                  .max(EXTENSION_LIMITS.blocksPerCard),
                action: z
                  .object({
                    label: localizedTextSchema(EXTENSION_LIMITS.titleCharacters),
                    capability: z.enum(EXTENSION_CAPABILITIES),
                  })
                  .strict(),
              })
              .strict(),
          )
          .max(EXTENSION_LIMITS.cards)
          // Dois cards com o mesmo id dariam dois links idênticos e um destino ambíguo.
          .superRefine((cards, ctx) => {
            if (new Set(cards.map((card) => card.id)).size !== cards.length) {
              ctx.addIssue({ code: "custom", message: "id de card repetido" });
            }
          })
          // Opcional no SCHEMA, exigido por PERFIL no refine abaixo: um módulo de dados não
          // contribui card nenhum, e um declarativo sem card não teria o que mostrar.
          .optional(),
        theme: esquemaDaContribuicaoDeTema.optional(),
        layout: esquemaDaContribuicaoDeLayout.optional(),
      })
      .strict(),
  })
  .strict()
  // A COERÊNCIA entre perfil e forma. As uniões acima abrem duas formas para `data` e para
  // `configuration`; sem este amarrado, elas afrouxariam OS DOIS perfis — um pacote declarativo
  // poderia vir sem configuração, e um de dados poderia vir com `{"mode":"none"}` e nenhum objeto,
  // instalando um módulo de dados que não guarda nada. É o mesmo par de regras que o banco confere
  // em `fn_extensions_finish_install`, e os dois lados precisam dizer a mesma coisa.
  .superRefine((manifest, context) => {
    // Permissão de área (spec 33) é do perfil conectado e de mais nenhum: um guia ou um pacote de
    // dados que a declarasse ganharia uma porta de leitura do CRM que o perfil não justifica.
    if (manifest.profile === "connected") {
      if (!manifest.permissions.every(ehPermissaoDeArea)) {
        context.addIssue({
          code: "custom",
          message: "perfil conectado só declara permissão de área",
        });
      }
      if (manifest.data.mode !== "none") {
        context.addIssue({ code: "custom", message: "perfil conectado não declara dados" });
      }
      if ("density" in manifest.configuration) {
        context.addIssue({
          code: "custom",
          message: "perfil conectado não tem configuração de card",
        });
      }
      if (
        manifest.contributions.crm_cards !== undefined ||
        manifest.contributions.theme !== undefined ||
        manifest.contributions.layout !== undefined
      ) {
        context.addIssue({
          code: "custom",
          message: "perfil conectado não contribui card, tema nem layout",
        });
      }
      return;
    }
    if (manifest.permissions.some(ehPermissaoDeArea)) {
      context.addIssue({
        code: "custom",
        message: "permissão de área só existe no perfil conectado",
      });
    }
    if (manifest.profile === "declarative") {
      if (manifest.data.mode !== "none") {
        context.addIssue({ code: "custom", message: "perfil declarativo não declara dados" });
      }
      if (!("density" in manifest.configuration)) {
        context.addIssue({ code: "custom", message: "perfil declarativo exige configuração" });
      }
      if (manifest.contributions.crm_cards === undefined) {
        context.addIssue({ code: "custom", message: "perfil declarativo contribui cards" });
      }
      return;
    }
    if (manifest.contributions.crm_cards !== undefined) {
      context.addIssue({ code: "custom", message: "perfil de dados não contribui card" });
    }
    if (manifest.data.mode !== "declarado") {
      context.addIssue({ code: "custom", message: "perfil de dados declara objetos" });
    }
    if ("density" in manifest.configuration) {
      context.addIssue({ code: "custom", message: "perfil de dados não tem configuração de card" });
    }
  });

function isExactOrigin(value: string) {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === "" &&
      url.origin === value
    );
  } catch {
    return false;
  }
}

const catalogEntrySchema: z.ZodType<CatalogEntry> = z
  .object({
    publisher: slugSchema,
    name: slugSchema,
    version: semverSchema,
    license: z.literal("MIT"),
    host_api: hostApiSchema,
    display: displaySchema,
    permissions: permissionsSchema,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    byte_length: z.number().int().positive().max(EXTENSION_LIMITS.packageBytes),
    publisher_label: z.string().min(2).max(64).optional(),
    homepage: httpsUrlSchema.optional(),
    repository: httpsUrlSchema.optional(),
    tags: z.array(slugSchema).max(8).optional(),
    published_at: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    service_origin: z.string().refine(isExactOrigin).optional(),
  })
  .strict();

const catalogSchema: z.ZodType<ExtensionCatalog> = z
  .object({
    format_version: z.literal(1),
    origin: z.string().refine(isExactOrigin),
    revision: z.number().int().positive().max(EXTENSION_LIMITS.catalogRevision),
    entries: z.array(catalogEntrySchema).max(EXTENSION_LIMITS.catalogEntries),
  })
  .strict()
  .superRefine(({ entries }, context) => {
    const identities = new Set<string>();
    for (const entry of entries) {
      const identity = `${entry.publisher}\0${entry.name}\0${entry.version}`;
      if (identities.has(identity)) {
        context.addIssue({ code: "custom", message: "duplicate_catalog_identity" });
        return;
      }
      identities.add(identity);
    }
  });

function parseWithSchema<T>(bytes: Uint8Array, maxBytes: number, schema: z.ZodType<T>): T {
  const raw = parseStrictJson(bytes, {
    maxBytes,
    maxDepth: EXTENSION_LIMITS.jsonDepth,
    maxNodes: EXTENSION_LIMITS.jsonNodes,
    maxPropertiesPerObject: EXTENSION_LIMITS.objectProperties,
  });
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ExtensionError("extension_invalid_package");
  return parsed.data;
}

function isJsonbSafeString(value: string) {
  if (value.includes("\0")) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * JSONB já perdeu os bytes e a notação numérica do documento admitido. Esta validação
 * conserva os limites estruturais do parser externo sem fabricar um novo teto de transporte
 * a partir de `JSON.stringify`.
 */
function validateSnapshotStructure(root: unknown) {
  const pending: Array<{ value: unknown; containerDepth: number }> = [
    { value: root, containerDepth: 0 },
  ];
  const visited = new WeakSet<object>();
  let nodes = 0;

  while (pending.length > 0) {
    const current = pending.pop()!;
    const value = current.value;
    nodes += 1;
    if (nodes > EXTENSION_LIMITS.jsonNodes) {
      throw new ExtensionError("extension_payload_too_large");
    }

    if (value === null || typeof value === "boolean" || typeof value === "number") continue;
    if (typeof value === "string") {
      if (!isJsonbSafeString(value)) throw new ExtensionError("extension_invalid_package");
      continue;
    }
    if (typeof value !== "object" || visited.has(value)) {
      throw new ExtensionError("extension_invalid_package");
    }
    visited.add(value);

    const depth = current.containerDepth + 1;
    if (depth > EXTENSION_LIMITS.jsonDepth) {
      throw new ExtensionError("extension_payload_too_large");
    }
    if (Array.isArray(value)) {
      if (value.length > EXTENSION_LIMITS.jsonNodes - nodes) {
        throw new ExtensionError("extension_payload_too_large");
      }
      for (let index = value.length - 1; index >= 0; index -= 1) {
        pending.push({ value: value[index], containerDepth: depth });
      }
      continue;
    }

    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    ) {
      throw new ExtensionError("extension_invalid_package");
    }
    const keys = Reflect.ownKeys(value);
    if (
      keys.length > EXTENSION_LIMITS.objectProperties ||
      keys.some((key) => typeof key !== "string" || FORBIDDEN_SNAPSHOT_KEYS.has(key))
    ) {
      throw new ExtensionError(
        keys.length > EXTENSION_LIMITS.objectProperties
          ? "extension_payload_too_large"
          : "extension_invalid_package",
      );
    }
    nodes += keys.length;
    if (nodes > EXTENSION_LIMITS.jsonNodes) {
      throw new ExtensionError("extension_payload_too_large");
    }
    for (const key of keys) {
      if (typeof key !== "string") continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new ExtensionError("extension_invalid_package");
      }
      pending.push({ value: descriptor.value, containerDepth: depth });
    }
  }
}

/**
 * O manifesto tem configuração de CARD, ou veio vazio (perfil de dados)?
 *
 * Existe como type guard, e não como `"density" in configuration` no ponto de uso, porque
 * `Record<string, never>` tem índice genérico: o `in` casa com qualquer chave e o TypeScript NÃO
 * estreita a união. O primeiro conserto que eu tentei fazia exatamente isso e o `tsc` continuou
 * reprovando — com a mensagem igual, no mesmo lugar, o que é a assinatura de conserto que não tocou
 * a causa.
 */
export function temConfiguracaoDeCard(
  configuration: ExtensionManifest["configuration"],
): configuration is ExtensionConfiguration {
  return "density" in configuration && typeof configuration.density === "string";
}

export function parseManifest(bytes: Uint8Array): ExtensionManifest {
  return parseWithSchema(bytes, EXTENSION_LIMITS.packageBytes, manifestSchema);
}

export function parseCatalog(bytes: Uint8Array): ExtensionCatalog {
  return parseWithSchema(bytes, EXTENSION_LIMITS.catalogBytes, catalogSchema);
}

export function validateCatalogSnapshot(value: unknown): ExtensionCatalog {
  try {
    validateSnapshotStructure(value);
    const parsed = catalogSchema.safeParse(value);
    if (!parsed.success) throw new ExtensionError("extension_invalid_package");
    return parsed.data;
  } catch (error) {
    if (error instanceof ExtensionError) throw error;
    throw new ExtensionError("extension_invalid_package", { cause: error });
  }
}

export function checkCompatibility(subject: CompatibilitySubject): CompatibilityResult {
  if (subject.format_version !== undefined && subject.format_version !== 1) {
    return incompatible("format_version_unsupported");
  }
  if (
    subject.profile !== undefined &&
    !["declarative", "data", "connected"].includes(subject.profile)
  ) {
    return incompatible("profile_unsupported");
  }
  if (subject.host_api.min > HOST_API_VERSION || subject.host_api.max < HOST_API_VERSION) {
    return incompatible("host_api_unsupported");
  }
  if (
    subject.permissions.length === 0 ||
    subject.permissions.some((permissao) => !EXTENSION_PERMISSIONS.includes(permissao))
  ) {
    return incompatible("permission_unsupported");
  }
  if (subject.dependencies !== undefined && subject.dependencies.length !== 0) {
    return incompatible("dependency_unsupported");
  }
  const capacidades = subject.contributions?.crm_cards?.map((card) => card.action.capability) ?? [];
  if (capacidades.some((capacidade) => !EXTENSION_CAPABILITIES.includes(capacidade))) {
    return incompatible("capability_unsupported");
  }
  // Cobertura: usar uma porta sem tê-la declarado esconderia de quem aceita a extensão
  // exatamente a informação que a tela existe para mostrar.
  const declaradas = new Set<ExtensionPermission>(subject.permissions);
  if (capacidades.some((capacidade) => !declaradas.has(permissaoDaCapacidade(capacidade)))) {
    return incompatible("permission_unsupported");
  }
  // Um tema declarado sem a permissão que o anuncia fica invisível para quem vai aceitar a
  // extensão — a mesma regra de cobertura dos cards, para a contribuição de tema.
  if (
    subject.contributions?.theme !== undefined &&
    !declaradas.has("theme.apply")
  ) {
    return incompatible("permission_unsupported");
  }
  // Mesma cobertura para o layout: declarar disposição sem a permissão que a
  // anuncia esconderia da tela de aceite o que a extensão muda.
  if (
    subject.contributions?.layout !== undefined &&
    !declaradas.has("layout.apply")
  ) {
    return incompatible("permission_unsupported");
  }
  return { compatible: true, reason: null };
}

function incompatible(reason: CompatibilityReason): CompatibilityResult {
  return { compatible: false, reason };
}

export function localize(text: LocalizedText, locale: string): { text: string; fallback: boolean } {
  if (locale.toLowerCase().split("-")[0] === "es" && text.es !== undefined) {
    return { text: text.es, fallback: false };
  }
  return { text: text["pt-BR"], fallback: locale.toLowerCase() !== "pt-br" };
}

async function sha256(bytes: Uint8Array) {
  const stableBytes = Uint8Array.from(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", stableBytes.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function mirrorsCatalog(manifest: ExtensionManifest, entry: CatalogEntry) {
  return (
    manifest.publisher === entry.publisher &&
    manifest.name === entry.name &&
    manifest.version === entry.version &&
    manifest.license === entry.license &&
    manifest.host_api.min === entry.host_api.min &&
    manifest.host_api.max === entry.host_api.max &&
    manifest.permissions.length === entry.permissions.length &&
    manifest.permissions.every((permission, index) => permission === entry.permissions[index]) &&
    manifest.display.title["pt-BR"] === entry.display.title["pt-BR"] &&
    manifest.display.title.es === entry.display.title.es &&
    manifest.display.summary["pt-BR"] === entry.display.summary["pt-BR"] &&
    manifest.display.summary.es === entry.display.summary.es &&
    manifest.display.category === entry.display.category &&
    manifest.display.icon === entry.display.icon
  );
}

export async function validateArtifact(
  bytes: Uint8Array,
  entry: CatalogEntry,
): Promise<ExtensionManifest> {
  if (bytes.byteLength !== entry.byte_length || bytes.byteLength > EXTENSION_LIMITS.packageBytes) {
    throw new ExtensionError("extension_invalid_package");
  }
  if ((await sha256(bytes)) !== entry.sha256) {
    throw new ExtensionError("extension_digest_mismatch");
  }

  const manifest = parseManifest(bytes);
  if (!mirrorsCatalog(manifest, entry)) throw new ExtensionError("extension_invalid_package");
  if (!checkCompatibility(manifest).compatible) {
    throw new ExtensionError("extension_incompatible");
  }
  return manifest;
}
