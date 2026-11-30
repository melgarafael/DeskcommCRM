/**
 * O TRANSPORTE dos identificadores escolhidos por etapa (#5391).
 *
 * A regra de cada etapa guarda a lista de identificadores que aquele envio
 * pede (coluna `identificadores`, jsonb, na fatia da configuração). Até aqui a
 * lista era só configuração: o `user_data` da Meta saía sempre com `ph` e o
 * Google sempre com o telefone, qualquer que fosse a escolha. Este módulo é a
 * ponte — recebe a lista e os dados do contato e devolve SÓ o que foi pedido,
 * no formato de cada provedor.
 *
 * ─── As regras que não são opinião ──────────────────────────────────────────
 *
 * 1. Dado pessoal vai em SHA-256 hexadecimal minúsculo, DEPOIS de normalizado:
 *    e-mail minúsculo, sem espaços nas pontas e SÓ com forma de e-mail (o
 *    torto devolve ausente e o campo não vai); telefone só dígitos com DDI;
 *    nome e sobrenome minúsculos, sem pontuação, com o ACENTO preservado e um
 *    espaço só entre as palavras (a régua da fatia 1, `normalizarNome`);
 *    nascimento `YYYYMMDD`;
 *    cidade/estado minúsculos e SÓ letras (o acento fica, como a fatia 1);
 *    CEP minúsculo e só letras/dígitos (`01.310-100` vira `01310100`); país
 *    ISO-2 minúsculo.
 *    A Meta e o Google casam pelo hash do valor normalizado — normalizar depois
 *    (ou nunca) produz hash diferente do que o pixel/navegador gravou, e o
 *    evento sai aceito e sem correspondência.
 *
 * 2. `client_ip_address`, `client_user_agent`, `fbc` e `fbp` NÃO vão em hash:
 *    são identificadores técnicos, e a Meta os compara como string. Hashear o
 *    IP o transforma em ruído.
 *
 * 3. Dado ausente NÃO vira hash de string vazia. `hash("")` é um valor válido
 *    de 64 caracteres que nunca casa com ninguém — e ainda ocupa o campo que
 *    poderia ser preenchido pelo identificador seguinte. O campo simplesmente
 *    não entra no payload.
 *
 * 4. Identificador fora da lista fechada é ignorado no envio. A ação que grava
 *    já recusa (fatia da configuração); aqui a segunda linha de defesa é o
 *    silêncio: um nome desconhecido nunca vira campo no fio.
 *
 * 5. Lista ausente (`undefined`) é o PADRÃO DE HOJE, não lista vazia. O deploy
 *    desta fatia não pode mudar o payload de quem nunca escolheu nada: Meta
 *    segue com `ph` (+ o `fbc`/`fbp` que a identidade de página já mandava) e o
 *    Google segue com o telefone, ainda sob o opt-in da conexão.
 */
import { createHash } from "node:crypto";

/** Os identificadores que o `user_data` da Meta aceita (fatia da configuração). */
export const IDENTIFICADORES_DA_META = [
  "ph",
  "em",
  "fn",
  "ln",
  "db",
  "ct",
  "st",
  "zp",
  "country",
  "external_id",
  "client_ip_address",
  "client_user_agent",
  "fbc",
  "fbp",
] as const;

export type IdentificadorDaMeta = (typeof IDENTIFICADORES_DA_META)[number];

/**
 * Os identificadores que o upload de clique do Google aceita como
 * `userIdentifiers`. Endereço fica de fora: o `userIdentifiers` do upload de
 * clique não tem campo de cidade, estado nem CEP — o contato pode ter os três
 * na base, mas aqui não há para onde ir.
 */
export const IDENTIFICADORES_DO_GOOGLE = ["ph", "em", "fn", "ln"] as const;

export type IdentificadorDoGoogle = (typeof IDENTIFICADORES_DO_GOOGLE)[number];

/** Vão como string, sem hash — a plataforma compara cru. */
const SEM_HASH = new Set(["client_ip_address", "client_user_agent", "fbc", "fbp"]);

/** O que vai ao provedor como identidade. Sempre dado já em claro. */
export interface DadosDoContato {
  /** E.164 com ou sem `+`; o normalizador tira o que não é dígito. */
  telefone?: string | null;
  email?: string | null;
  nome?: string | null;
  sobrenome?: string | null;
  /** `YYYY-MM-DD`, como a coluna `contacts.birthdate`. */
  nascimento?: string | null;
  cidade?: string | null;
  estado?: string | null;
  cep?: string | null;
  /** ISO-2 (`BR`, `PT`). */
  pais?: string | null;
  /** Id estável do contato no CRM — vira `external_id` (em hash). */
  idContato?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  fbc?: string | null;
  fbp?: string | null;
}

/**
 * A lista que chegou do banco, saneada: só nomes do vocabulário, sem repetição,
 * na ordem em que foram escolhidos. `undefined`/`null`/valor corrompido caem no
 * padrão do chamador — nunca em lista vazia, que desligaria o envio inteiro.
 */
export function normalizarEscolhidos(
  valor: unknown,
  permitidos: readonly string[],
  padrao: readonly string[],
): string[] {
  if (!Array.isArray(valor)) return [...padrao];
  const vistos = new Set<string>();
  for (const item of valor) {
    if (typeof item !== "string") continue;
    if (!permitidos.includes(item)) continue;
    vistos.add(item);
  }
  return [...vistos];
}

/**
 * O hash do dado pessoal, exportado porque o contrato da Meta o vigia. É o
 * MESMO de antes (`trim().toLowerCase()`); o que mudou é que agora ele é a única
 * implementação, e não uma cópia por transporte.
 */
export function hashDoValor(valor: string): string {
  return createHash("sha256").update(valor.trim().toLowerCase()).digest("hex");
}

const hash = hashDoValor;

/**
 * Nome ou sobrenome (`fn`/`ln`): minúsculas, sem pontuação, com UM espaço só
 * entre as palavras. Os acentos FICAM — a página da Meta pede UTF-8, não a-z.
 * `José de Souza Lima` → `josé` + `de souza lima`.
 *
 * Semântica EXATA de `normalizarNome` em `lib/plataformas-de-anuncio/
 * identificadores.ts` (#5495, fatia 1, lida no head `515e69ed4`, :110-118 com
 * o `texto()` NFC+aparado de :40-43): NFC + aparar, minúsculas, tira
 * `\p{P}`/`\p{S}`, colapsa espaço, null quando não sobra nada. A cópia existe
 * porque o módulo do #5495 ainda não está na
 * `main`, e a régua errada (tirar acento e espaço) produz hash que não casa
 * com o que a Meta calculou para o mesmo contato. Quando o #5495 entrar, esta
 * função vira `import` do módulo dele — declaração no corpo do PR — para não
 * haver duas réguas no repo.
 */
export function normalizarNomeDaMeta(bruto: unknown): string | null {
  if (typeof bruto !== "string") return null;
  const valor = bruto
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return valor || null;
}

/**
 * E-mail (`em`): sem espaços nas pontas, minúsculas, e SÓ com forma de e-mail.
 * O torto (`maria@maria`, `nao-tem-@`) devolve `null` — não vira hash e não
 * conta como presente no mínimo da etapa. `identificadorEmHash("em")` do #5495
 * devolve `null` exatamente assim (`normalizarEmail`, :94-96: NFC + aparar +
 * minúsculas + `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`). Copiado aqui pelo mesmo motivo
 * do nome: a régua vira import quando o #5495 entrar na `main`.
 */
export function normalizarEmailDaMeta(bruto: unknown): string | null {
  if (typeof bruto !== "string") return null;
  const valor = bruto.normalize("NFC").trim().toLowerCase();
  return valor && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valor) ? valor : null;
}

/**
 * Cidade e estado (`ct`/`st`): minúsculas e SÓ letras — sem espaço, número nem
 * pontuação. O acento FICA: `São Paulo` vira `sãopaulo`, e não `saopaulo`.
 *
 * É a régua da fatia 1 (`normalizarLocal` em `lib/plataformas-de-anuncio/
 * identificadores.ts`), que vira a implementação única quando entrar na `main`.
 * Divergir dela aqui daria hash diferente do que a página calculou para o mesmo
 * contato — evento aceito, sem correspondência.
 */
function localSoLetras(valor: string): string | null {
  const letras = valor
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}]/gu, "");
  return letras || null;
}

/**
 * CEP (`zp`): minúsculo e só letras/dígitos. `01310-100` e `01.310-100` viram
 * `01310100` — a página pede sem espaço e sem traço, e o ponto da escrita
 * brasileira sairia no hash e não casaria com nada.
 *
 * Mesma régua da fatia 1 (`normalizarCep`), sem o corte dos cinco dígitos: aqui
 * o contato não tem país, e o caso comum é o CEP brasileiro inteiro.
 */
function cepCompacto(valor: string): string | null {
  const compacto = valor
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
  return compacto.length >= 2 ? compacto : null;
}

/** Só dígitos, com DDI. Número curto/longo demais não é identificador. */
function digitosDoTelefone(valor: string | null | undefined): string | null {
  const digitos = (valor ?? "").replace(/\D/g, "");
  return digitos.length >= 8 && digitos.length <= 15 ? digitos : null;
}

/** `YYYY-MM-DD` (ou ISO completo) vira `YYYYMMDD`; o resto não vira nada. */
function nascimentoCompacto(valor: string | null | undefined): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec((valor ?? "").trim());
  return iso ? `${iso[1]}${iso[2]}${iso[3]}` : null;
}

/** Primeiro nome e sobrenome, quando o contato só tem o nome completo. */
function nomes(dados: DadosDoContato): { fn: string | null; ln: string | null } {
  const partes = (dados.nome ?? "").trim().split(/\s+/).filter(Boolean);
  const fn = partes[0] ?? null;
  const ln =
    (dados.sobrenome ?? "").trim() ||
    (partes.length > 1 ? partes.slice(1).join(" ") : "");
  return { fn, ln: ln || null };
}

/**
 * O `user_data` da Meta, com SÓ os identificadores pedidos.
 *
 * Hashable vai em ARRAY (o formato aceita vários valores por campo; string crua
 * é aceita com aviso e ignorada no casamento). Técnico vai como string.
 */
export function montarUserDataDaMeta(
  escolhidos: readonly string[],
  dados: DadosDoContato | undefined,
): Record<string, unknown> {
  const d = dados ?? {};
  const userData: Record<string, unknown> = {};
  for (const id of escolhidos) {
    if (SEM_HASH.has(id)) {
      const valor =
        id === "client_ip_address"
          ? d.ip
          : id === "client_user_agent"
            ? d.userAgent
            : id === "fbc"
              ? d.fbc
              : d.fbp;
      if (valor) userData[id] = valor;
      continue;
    }
    let normalizado: string | null = null;
    switch (id) {
      case "ph":
        normalizado = digitosDoTelefone(d.telefone);
        break;
      case "em":
        normalizado = normalizarEmailDaMeta(d.email);
        break;
      case "fn":
        normalizado = (() => {
          const { fn } = nomes(d);
          return fn ? normalizarNomeDaMeta(fn) : null;
        })();
        break;
      case "ln":
        normalizado = (() => {
          const { ln } = nomes(d);
          return ln ? normalizarNomeDaMeta(ln) : null;
        })();
        break;
      case "db":
        normalizado = nascimentoCompacto(d.nascimento);
        break;
      case "ct":
        normalizado = d.cidade ? localSoLetras(d.cidade) : null;
        break;
      case "st":
        normalizado = d.estado ? localSoLetras(d.estado) : null;
        break;
      case "zp":
        normalizado = d.cep ? cepCompacto(d.cep) : null;
        break;
      case "country":
        normalizado = d.pais?.trim().toLowerCase() || null;
        break;
      case "external_id":
        normalizado = d.idContato?.trim() || null;
        break;
      default:
        normalizado = null;
    }
    if (normalizado) userData[id] = [hash(normalizado)];
  }
  return userData;
}

/**
 * Os `userIdentifiers` do Google, com SÓ os identificadores pedidos.
 *
 * O telefone chega JÁ hasheado pelo transporte: ele sai do mesmo
 * `telefoneCriptografado` de hoje (E.164 com `+`), e trocar a régua aqui
 * mudaria o hash de um envio que já funciona. E-mail e nome seguem a
 * normalização da Meta, que é a mesma que o Google documenta.
 */
export function montarUserIdentifiersDoGoogle(
  escolhidos: readonly string[],
  dados: DadosDoContato | undefined,
  telefoneHasheado: string | null,
): Record<string, string>[] {
  const d = dados ?? {};
  const identificador: Record<string, string> = {};
  for (const id of escolhidos) {
    if (id === "ph") {
      if (telefoneHasheado) identificador.hashedPhoneNumber = telefoneHasheado;
      continue;
    }
    if (id === "em") {
      const email = normalizarEmailDaMeta(d.email);
      if (email) identificador.hashedEmail = hash(email);
      continue;
    }
    if (id === "fn") {
      const { fn } = nomes(d);
      if (fn) {
        const nome = normalizarNomeDaMeta(fn);
        if (nome) identificador.hashedFirstName = hash(nome);
      }
      continue;
    }
    if (id === "ln") {
      const { ln } = nomes(d);
      if (ln) {
        const sobrenome = normalizarNomeDaMeta(ln);
        if (sobrenome) identificador.hashedLastName = hash(sobrenome);
      }
    }
  }
  return Object.keys(identificador).length > 0 ? [identificador] : [];
}
