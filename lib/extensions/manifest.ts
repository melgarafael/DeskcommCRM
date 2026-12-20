import { z } from "zod";

import { ehPermissaoDeArea } from "./areas";
import {
  CAPACIDADES_DE_PORTA,
  EXTENSION_PERMISSIONS,
  ehCapacidadeDePorta,
  permissaoDaCapacidade,
  type CapacidadeDePorta,
  type ExtensionPermission,
} from "./capacidades";

import { PERMISSOES_DE_TURNO, permissoesDoFluxo } from "./aceite-do-turno";
import { ExtensionError } from "./errors";
import { fluxoDoTurnoSchema, type FluxoDoTurno } from "./fluxo-do-turno";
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
      // A ação de um card é navegação: só capacidade de PORTA. As de efeito (`turn.*`) não têm
      // destino, e um card com uma delas viraria um botão morto na tela de socorro.
      action: { label: LocalizedText; capability: CapacidadeDePorta };
    }>;
    /** Um tema opcional que a organização pode escolher para pintar o produto. */
    theme?: TemaDeExtensao;
    /**
     * O fluxo que a extensão dirige DENTRO do turno do agente (#3076). O vocabulário é próprio
     * (`lib/extensions/fluxo-do-turno.ts`) e traz os idiomas que ele cobre — inglês e híndi
     * inclusive —, em vez de esticar o `LocalizedText` do manifesto, que é o texto da VITRINE.
     *
     * Declarar isto exige `turn.send` e `turn.handoff` (quando o desfecho passa para humano):
     * é a permissão nomeada que o #3456 não tinha, e sem ela o manifesto é incompatível.
     */
    turn_flow?: FluxoDoTurno;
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

// A API do host é um contrato do pacote, separado da versão do CRM. A atual é a 3: o fluxo do
// turno (#3076) é o enum novo que só um leitor API3 entende. Preservar a API2 permite continuar
// usando os artefatos publicados com faixa fechada 2–2 (spec 33, decisão 9: quem trouxer o turno
// sobe do número que encontrar).
export const HOST_API_VERSION = 3;
export const SUPPORTED_HOST_API_VERSIONS = [2, HOST_API_VERSION] as const;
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
                    capability: z.enum(CAPACIDADES_DE_PORTA),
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
        // O fluxo do turno. O schema é o do vocabulário, e não uma cópia: uma cópia aqui
        // aceitaria um campo que o host recusa na hora de dirigir a conversa.
        turn_flow: fluxoDoTurnoSchema.optional(),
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
    if (turnoPrometeApiAntiga(manifest)) {
      context.addIssue({ code: "custom", path: ["host_api"], message: "turno exige API3 sem anunciar API2" });
    }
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
      if (manifest.contributions.turn_flow !== undefined) {
        context.addIssue({ code: "custom", message: "perfil conectado não dirige o turno" });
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
      // Um declarativo contribui ALGUMA coisa visível: cards de orientação ou um fluxo de turno.
      // Antes isto exigia `crm_cards`; um pacote que só dirige o turno não tem card — e exigir um
      // card inútil só para caber na validação seria o mesmo erro que a ADR-0005 D4 recusou para
      // os módulos de dados.
      if (
        manifest.contributions.crm_cards === undefined &&
        manifest.contributions.turn_flow === undefined
      ) {
        context.addIssue({ code: "custom", message: "perfil declarativo contribui cards" });
      }
      return;
    }
    if (manifest.contributions.crm_cards !== undefined) {
      context.addIssue({ code: "custom", message: "perfil de dados não contribui card" });
    }
    if (manifest.contributions.turn_flow !== undefined) {
      context.addIssue({ code: "custom", message: "perfil de dados não dirige o turno" });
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
  .strict()
  .superRefine((entry, context) => {
    if (turnoPrometeApiAntiga(entry)) {
      context.addIssue({ code: "custom", path: ["host_api"], message: "turno exige API3 sem anunciar API2" });
    }
  });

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

/**
 * O PACOTE NÃO PODE DECLARAR O EFEITO SEM A PERMISSÃO NOMEADA.
 *
 * O #3456 fechou porque `manifest.ts` aceitava `contributions.turn_flow` sem permissão nova:
 * o fluxo existia no contrato, mas não existia concessão. A regra tem de morrer no PARSE, e
 * não só no `checkCompatibility`, porque o parse é o único caminho por onde todo manifesto
 * entra — catálogo, instalação, atualização, revalidação do gravado. Um check a jusante pode
 * ser esquecido por um chamador novo; o parse, não.
 *
 * A permissão é DERIVADA do desfecho (`permissoesDoFluxo`): um pacote que declare "só uso
 * `turn.send`" e tenha desfecho de passagem continua tendo o efeito largo, e por isso é
 * recusado pelo que o fluxo FAZ, não pelo que ele diz.
 */
function exigirPermissoesDoFluxo(manifest: ExtensionManifest): void {
  const fluxo = manifest.contributions.turn_flow;
  if (fluxo === undefined) return;
  const faltando = permissoesDoFluxo(fluxo).filter(
    (permissao) => !manifest.permissions.includes(permissao),
  );
  if (faltando.length > 0) {
    throw new ExtensionError("extension_invalid_package", {
      cause: new Error(`turn_flow exige permissão não declarada: ${faltando.join(", ")}`),
    });
  }
}

export function parseManifest(bytes: Uint8Array): ExtensionManifest {
  const manifest = parseWithSchema(bytes, EXTENSION_LIMITS.packageBytes, manifestSchema);
  exigirPermissoesDoFluxo(manifest);
  return manifest;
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
  if (
    turnoPrometeApiAntiga(subject) ||
    !SUPPORTED_HOST_API_VERSIONS.some(api => subject.host_api.min <= api && subject.host_api.max >= api)
  ) {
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
  // Card só navega: capacidade de efeito (`turn.*`) aqui é recusada mesmo que a permissão dela
  // esteja declarada, porque o card não teria para onde ir.
  if (capacidades.some((capacidade) => !ehCapacidadeDePorta(capacidade))) {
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
  // ─── O FLUXO DO TURNO (#3076) ──────────────────────────────────────────────
  //
  // É A REGRA QUE FALTAVA NO #3456: `contributions.turn_flow` entrava no manifesto sem permissão
  // nova, e a ativação genérica — feita para abrir Tarefas — passava a autorizar a extensão a
  // responder ao cliente e a entregar a conversa a uma pessoa. Duas direções, as duas fechadas:
  //
  //   - o fluxo usa capacidades (`turn.respond`, e `turn.handoff` quando passa para humano), e
  //     CADA capacidade tem permissão nomeada; elas precisam estar declaradas;
  //   - declarar permissão de turno sem fluxo é anunciar ao dono da organização uma concessão
  //     que o pacote não usa — a mesma mentira que a ADR-0005 D4 recusou para `dados.proprios`.
  //
  // A permissão é DERIVADA do desfecho (`permissoesDoFluxo`), nunca lida de um campo paralelo: um
  // pacote que declarasse "só uso `turn.send`" e tivesse desfecho de passagem ficaria com a
  // permissão estreita e o efeito largo.
  // O segundo ramo só vale quando `contributions` veio junto (manifesto inteiro). O `entry` do
  // catálogo não carrega contribuições, e a pré-checagem de instalação passa um sujeito parcial:
  // ali a ausência de fluxo é ausência de INFORMAÇÃO, não de contribuição.
  const fluxo = subject.contributions?.turn_flow;
  if (fluxo !== undefined) {
    if (permissoesDoFluxo(fluxo).some((permissao) => !declaradas.has(permissao))) {
      return incompatible("permission_unsupported");
    }
  } else if (
    subject.contributions !== undefined &&
    PERMISSOES_DE_TURNO.some((permissao) => declaradas.has(permissao))
  ) {
    return incompatible("permission_unsupported");
  }
  return { compatible: true, reason: null };
}

/** Enum novo não pode prometer um leitor API2 que nem sabe interpretá-lo. */
function turnoPrometeApiAntiga(subject: CompatibilitySubject): boolean {
  const usaTurno = subject.permissions.some(permissao => PERMISSOES_DE_TURNO.some(turno => turno === permissao))
    || subject.contributions?.turn_flow !== undefined;
  return usaTurno && subject.host_api.min < 3;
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
