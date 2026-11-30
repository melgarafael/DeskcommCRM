/**
 * QUAIS identificadores do contato cada regra de conversão manda (#5391).
 *
 * A issue #5391 pede que o evento não chegue à Meta só com o telefone em hash.
 * O CRM tem e-mail, nome, sobrenome, nascimento, cidade/estado/CEP, país, o id
 * do contato e — no clique do anúncio — IP, navegador e `fbc`/`fbp`. Este
 * arquivo é o VOCABULÁRIO desses identificadores: o que existe, com que nome
 * vai para a plataforma e o que a regra de cada etapa pode pedir.
 *
 * Três regras que este módulo existe para não deixar espalhar:
 *
 *  1. Nome fora desta lista é RECUSADO, nunca ignorado: mandar `email` em vez
 *     de `em` seria um evento que a Meta descarta campo a campo, sem erro, e a
 *     pessoa acharia que estava enviando e-mail.
 *  2. O padrão de quem não mexer é o payload de HOJE — Meta: só `ph`; Google:
 *     nada (lá quem decide é `google_send_hashed_phone` na conexão). Dado novo
 *     nasce desligado, pelo mesmo princípio de `google_send_hashed_phone`.
 *  3. A lista é a fonte; o CHECK das tabelas repete os valores como segunda
 *     linha de defesa. Uma cópia só aqui evita tela, action e banco divergirem.
 *
 * Nada aqui faz hash nem decide consentimento: isso é do transporte. Este
 * módulo só responde "quais identificadores a regra pediu" e "o pedido é
 * válido".
 */

export type PlataformaDeConversao = "meta" | "google";

export interface IdentificadorDaConversao {
  /** O nome que vai para a plataforma (`em`, `ph`, `client_ip_address`...). */
  valor: string;
  /** O que a pessoa lê na tela. É também a chave do dicionário de espanhol. */
  rotulo: string;
  /**
   * Dado que hoje NÃO sai no evento. Todos nascem desligados: a regra que
   * existia antes da #5391 continua mandando exatamente o que mandava.
   */
  dadoNovo: boolean;
}

/**
 * `em`, `fn`, `ln`, `db`, `ct`, `st`, `zp`, `country`, `external_id`,
 * `client_ip_address` e `client_user_agent` são os parâmetros de cliente da
 * Conversions API; `fbc`/`fbp` são os cookies do Pixel. Os que NÃO levam hash
 * (`client_ip_address`, `client_user_agent`, `fbc`, `fbp`) estão marcados como
 * tais no transporte — aqui só se decide se vão.
 */
export const IDENTIFICADORES_DA_META: readonly IdentificadorDaConversao[] = [
  { valor: "ph", rotulo: "Telefone do contato", dadoNovo: false },
  { valor: "em", rotulo: "E-mail do contato", dadoNovo: true },
  { valor: "fn", rotulo: "Nome do contato", dadoNovo: true },
  { valor: "ln", rotulo: "Sobrenome do contato", dadoNovo: true },
  { valor: "db", rotulo: "Data de nascimento do contato", dadoNovo: true },
  { valor: "ct", rotulo: "Cidade do contato", dadoNovo: true },
  { valor: "st", rotulo: "Estado do contato", dadoNovo: true },
  { valor: "zp", rotulo: "CEP do contato", dadoNovo: true },
  { valor: "country", rotulo: "País do contato", dadoNovo: true },
  { valor: "external_id", rotulo: "Id do contato no CRM", dadoNovo: true },
  { valor: "client_ip_address", rotulo: "IP do clique", dadoNovo: true },
  { valor: "client_user_agent", rotulo: "Navegador do clique", dadoNovo: true },
  { valor: "fbc", rotulo: "Cookie _fbc do clique", dadoNovo: true },
  { valor: "fbp", rotulo: "Cookie _fbp do navegador", dadoNovo: true },
] as const;

/**
 * O Google Ads não tem `fbc`/`fbp` nem aceita data de nascimento como
 * identificador de usuário; o resto do que o CRM guarda vale. O telefone
 * continua dependendo de `google_send_hashed_phone` na conexão — a lista
 * começa vazia para o payload de hoje não mudar.
 */
export const IDENTIFICADORES_DO_GOOGLE: readonly IdentificadorDaConversao[] = [
  { valor: "ph", rotulo: "Telefone do contato", dadoNovo: false },
  { valor: "em", rotulo: "E-mail do contato", dadoNovo: true },
  { valor: "fn", rotulo: "Nome do contato", dadoNovo: true },
  { valor: "ln", rotulo: "Sobrenome do contato", dadoNovo: true },
  { valor: "ct", rotulo: "Cidade do contato", dadoNovo: true },
  { valor: "st", rotulo: "Estado do contato", dadoNovo: true },
  { valor: "zp", rotulo: "CEP do contato", dadoNovo: true },
  { valor: "country", rotulo: "País do contato", dadoNovo: true },
  { valor: "external_id", rotulo: "Id do contato no CRM", dadoNovo: true },
  { valor: "client_ip_address", rotulo: "IP do clique", dadoNovo: true },
  { valor: "client_user_agent", rotulo: "Navegador do clique", dadoNovo: true },
] as const;

const POR_PLATAFORMA: Record<PlataformaDeConversao, readonly IdentificadorDaConversao[]> = {
  meta: IDENTIFICADORES_DA_META,
  google: IDENTIFICADORES_DO_GOOGLE,
};

const PADRAO: Record<PlataformaDeConversao, readonly string[]> = {
  meta: ["ph"],
  google: [],
};

export function identificadoresDaPlataforma(
  plataforma: PlataformaDeConversao,
): readonly IdentificadorDaConversao[] {
  return POR_PLATAFORMA[plataforma];
}

export function valoresDosIdentificadores(plataforma: PlataformaDeConversao): readonly string[] {
  return POR_PLATAFORMA[plataforma].map((i) => i.valor);
}

export function rotuloDoIdentificador(
  plataforma: PlataformaDeConversao,
  valor: string,
): string {
  return POR_PLATAFORMA[plataforma].find((i) => i.valor === valor)?.rotulo ?? valor;
}

/** O que a regra manda quando ninguém escolheu nada — o payload de hoje. */
export function identificadoresPadrao(plataforma: PlataformaDeConversao): string[] {
  return [...PADRAO[plataforma]];
}

export type ResultadoDosIdentificadores =
  | { ok: true; identificadores: string[] }
  | { ok: false; motivo: "nao_e_lista" | "valor_desconhecido"; invalidos: string[] };

/**
 * Valida e normaliza o pedido de uma regra.
 *
 * - fora da lista: recusa com os valores recusados à vista (o erro que a tela
 *   mostra precisa dizer QUAL nome está errado, não "inválido");
 * - repetido: não é erro, é o mesmo pedido duas vezes — vale uma;
 * - ausente (`null`/`undefined`): é o padrão da plataforma, que é como a regra
 *   gravada antes da #5391 continua valendo.
 */
export function normalizarIdentificadores(
  plataforma: PlataformaDeConversao,
  entrada: unknown,
): ResultadoDosIdentificadores {
  if (entrada === null || entrada === undefined) {
    return { ok: true, identificadores: identificadoresPadrao(plataforma) };
  }
  if (!Array.isArray(entrada)) {
    return { ok: false, motivo: "nao_e_lista", invalidos: [] };
  }
  const conhecidos = new Set(valoresDosIdentificadores(plataforma));
  const invalidos: string[] = [];
  for (const bruto of entrada as unknown[]) {
    if (typeof bruto === "string" && conhecidos.has(bruto)) continue;
    const texto = typeof bruto === "string" ? bruto : String(bruto);
    if (!invalidos.includes(texto)) invalidos.push(texto);
  }
  if (invalidos.length > 0) {
    return { ok: false, motivo: "valor_desconhecido", invalidos };
  }
  const identificadores: string[] = [];
  for (const valor of entrada as string[]) {
    if (!identificadores.includes(valor)) identificadores.push(valor);
  }
  return { ok: true, identificadores };
}

/** A lista como o banco guarda (jsonb): só valores conhecidos, sem repetição. */
export function identificadoresDaColuna(
  plataforma: PlataformaDeConversao,
  coluna: unknown,
): string[] {
  const resultado = normalizarIdentificadores(plataforma, coluna);
  // Linha de versão futura ou corrompida não pode derrubar a leitura: cai no
  // padrão, que é o payload de hoje (mesmo tratamento do evento desconhecido
  // em `regras-meta.ts`).
  return resultado.ok ? resultado.identificadores : identificadoresPadrao(plataforma);
}

/**
 * A mensagem de erro que a tela mostra quando o nome não existe. Uma frase
 * por motivo, porque a ação da pessoa é diferente: nome errado se conserta na
 * escolha; lista que não é lista é defeito de quem chamou.
 */
export const ERRO_IDENTIFICADOR_DESCONHECIDO = "Identificador de conversão desconhecido";
export const ERRO_IDENTIFICADORES_NAO_E_LISTA =
  "A lista de identificadores da conversão precisa ser uma lista";
