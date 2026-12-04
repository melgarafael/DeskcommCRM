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
 * 1. Dado pessoal vai em SHA-256 hexadecimal minúsculo, DEPOIS de normalizado
 *    pela régua do módulo único (#5391 fatia 1, `lib/plataformas-de-anuncio/
 *    identificadores.ts`): e-mail minúsculo, sem espaços nas pontas e SÓ com
 *    forma de e-mail (o torto devolve ausente e o campo não vai); telefone só
 *    dígitos com DDI; nome e sobrenome minúsculos, sem pontuação, com o
 *    ACENTO preservado e um espaço só entre as palavras; nascimento
 *    `YYYYMMDD`; cidade/estado minúsculos e SÓ letras (o acento fica); CEP
 *    minúsculo e só letras/dígitos (`01.310-100` vira `01310100`); país ISO-2
 *    minúsculo. Este módulo NÃO tem cópia dessa régua: chama
 *    `identificadorEmHash`, e o que fica local é só o que é do transporte — o
 *    split de `fn`/`ln` e a montagem do payload. A Meta e o Google casam pelo
 *    hash do valor normalizado — normalizar de outro jeito (ou nunca) produz
 *    hash diferente do que o pixel/navegador gravou, e o evento sai aceito e
 *    sem correspondência.
 *
 * 2. `client_ip_address`, `client_user_agent`, `fbc` e `fbp` NÃO vão em hash:
 *    são identificadores técnicos, e a Meta os compara como string. Hashear o
 *    IP o transforma em ruído.
 *
 * 3. Dado ausente NÃO vira hash de string vazia. `sha256("")` é um valor
 *    válido de 64 caracteres que nunca casa com ninguém — e ainda ocupa o
 *    campo que poderia ser preenchido pelo identificador seguinte. O campo
 *    simplesmente não entra no payload, porque `identificadorEmHash` devolve
 *    `null` e nada é escrito.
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
import {
  IDENTIFICADORES_COM_HASH,
  identificadorEmHash,
  type IdentificadorComHash,
} from "@/lib/plataformas-de-anuncio/identificadores";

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

/**
 * O identificador da Meta que viaja em hash. O vocabulário do transporte é um
 * superconjunto do módulo (tem IP, navegador, `fbc`, `fbp`), então a checagem é
 * em tempo de execução: `identificadorEmHash` só aceita o tipo fechado, e
 * passar um nome de fora daria `undefined` em vez de campo ausente.
 */
function viajaEmHash(id: string): id is IdentificadorComHash {
  return (IDENTIFICADORES_COM_HASH as readonly string[]).includes(id);
}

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
 * é aceita com aviso e ignorada no casamento). Técnico vai como string. O
 * preparo e o hash de cada campo são do módulo único (`identificadorEmHash`);
 * aqui só se escolhe o valor cru e o formato do fio.
 */
export function montarUserDataDaMeta(
  escolhidos: readonly string[],
  dados: DadosDoContato | undefined,
): Record<string, unknown> {
  const d = dados ?? {};
  const userData: Record<string, unknown> = {};
  const { fn, ln } = nomes(d);
  // O valor cru de cada identificador, como está no contato. `fn`/`ln` saem do
  // split acima: separar nome completo é do transporte, não do módulo.
  const crus: Record<IdentificadorComHash, unknown> = {
    ph: d.telefone,
    em: d.email,
    fn,
    ln,
    db: d.nascimento,
    ct: d.cidade,
    st: d.estado,
    zp: d.cep,
    country: d.pais,
    external_id: d.idContato,
  };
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
    // Nome fora da lista fechada nunca vira campo — nem hash de string vazia.
    if (!viajaEmHash(id)) continue;
    // O contexto só importa ao CEP (o corte de cinco dígitos é dos EUA); para
    // os demais é ignorado pelo módulo.
    const hash = identificadorEmHash(id, crus[id], { pais: d.pais });
    if (hash) userData[id] = [hash];
  }
  return userData;
}

/**
 * Os `userIdentifiers` do Google, com SÓ os identificadores pedidos.
 *
 * O telefone chega JÁ hasheado pelo transporte: ele sai do mesmo
 * `telefoneCriptografado` de hoje (E.164 com `+`), e trocar a régua aqui
 * mudaria o hash de um envio que já funciona — o módulo tem a régua da Meta
 * (`telefoneSoDigitos`, sem `+`), que é outra de propósito. E-mail e nome
 * seguem `identificadorEmHash`, a mesma régua da Meta, que é a que o Google
 * documenta.
 */
export function montarUserIdentifiersDoGoogle(
  escolhidos: readonly string[],
  dados: DadosDoContato | undefined,
  telefoneHasheado: string | null,
): Record<string, string>[] {
  const d = dados ?? {};
  const { fn, ln } = nomes(d);
  const identificador: Record<string, string> = {};
  for (const id of escolhidos) {
    if (id === "ph") {
      if (telefoneHasheado) identificador.hashedPhoneNumber = telefoneHasheado;
      continue;
    }
    if (id === "em") {
      const email = identificadorEmHash("em", d.email);
      if (email) identificador.hashedEmail = email;
      continue;
    }
    if (id === "fn") {
      const nome = identificadorEmHash("fn", fn);
      if (nome) identificador.hashedFirstName = nome;
      continue;
    }
    if (id === "ln") {
      const sobrenome = identificadorEmHash("ln", ln);
      if (sobrenome) identificador.hashedLastName = sobrenome;
    }
  }
  return Object.keys(identificador).length > 0 ? [identificador] : [];
}
