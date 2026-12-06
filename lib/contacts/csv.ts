import { perfilDoPais, type DocumentoDoTitular } from "@/lib/legal/perfil-do-pais";
import { type CodigoDoPais, normalizePhone } from "@/lib/channels/phone-variants";
import { normalizarTags } from "@/lib/contacts/tag-normalizada";
import { decodificarBytesDeTexto, parseCsvComLinhas } from "@/lib/csv/texto";

export {
  CSV_MAX_BYTES,
  CSV_MAX_DATA_ROWS,
  decodificarBytesDeTexto,
  parseCsvComLinhas,
  type BytesDecodificados,
} from "@/lib/csv/texto";

/**
 * Parser de CSV para importação de contatos — RFC 4180, zero dependências.
 *
 * Por que não `papaparse`/`xlsx`: o repo não tinha NENhuma lib de planilha e a
 * importação é de CSV mesmo (XLSX exigiria SheetJS inteiro por um recurso que
 * todo Excel exporta como CSV). Parser próprio, pequeno e testado, evita
 * dependência transitiva nova numa instalação self-host.
 *
 * Escopo deliberado: só CSV. XLSX é recusado na borda (rota) com mensagem que
 * ensina a exportar como CSV — recusa abata melhor que meia-parse.
 */

/**
 * O mesmo, com a frase da tela de importação de planilha.
 *
 * A decisão não mora aqui: este é o CSV sobre a regra acima — a leitura que as
 * rotas de contatos, leads e produtos chamam. Ele continua sendo o nome público
 * que o #483 deixou; a regra é que passou a ter nome de gente.
 */
export function decodificarCsv(
  bytes: ArrayBuffer | Uint8Array,
): { texto: string } | { erro: string } {
  const decodificado = decodificarBytesDeTexto(bytes);
  if ("binario" in decodificado) {
    return {
      erro: "Este arquivo não parece ser um CSV de texto. No Excel use “Salvar como” → “CSV UTF-8 (delimitado por vírgulas)”.",
    };
  }
  return decodificado;
}

/**
 * Parseia CSV RFC 4180: campos entre aspas com vírgula/quebra dentro, aspas
 * escapadas como "", separadores CRLF, CR ou LF. BOM UTF-8 é removido.
 * Delimitador detectado na primeira linha (fora de aspas) entre vírgula,
 * ponto-e-vírgula e tabulação — Excel pt-BR exporta com ";".
 */
export function parseCsv(raw: string): string[][] {
  return parseCsvComLinhas(raw).map((linha) => linha.cells);
}

// ---------------------------------------------------------------------------
// Cabeçalho → campo canônico
// ---------------------------------------------------------------------------

/**
 * Aceita apelidos pt-BR/en/es porque a planilha é feita por humano: quem importa
 * tem "Telefone" (ou "Teléfono") no Excel, não "phone_number". Acento/caixa/
 * separador são normalizados ("Data de Nascimento" → data_de_nascimento,
 * "Fecha de nacimiento" → fecha_de_nacimiento). Os de espanhol cumprem o que a
 * tela de importação promete a quem a usa nesse idioma.
 */
const HEADER_ALIASES: Record<string, readonly string[]> = {
  name: ["name", "nome", "cliente", "nombre"],
  display_name: ["display_name", "apelido", "nome_de_exibicao", "apodo", "nombre_para_mostrar"],
  email: ["email", "e_mail", "correo", "correo_electronico"],
  phone_number: ["phone_number", "telefone", "whatsapp", "celular", "fone", "telefono", "movil"],
  cpf: ["cpf"],
  birthdate: [
    "birthdate",
    "nascimento",
    "data_de_nascimento",
    "aniversario",
    "nacimiento",
    "fecha_de_nacimiento",
    "cumpleanos",
  ],
  tags: ["tags", "etiquetas", "grupos"],
  /**
   * Endereço (#3494). Quem importa traz a planilha do cliente, não o nosso
   * vocabulário: os apelidos são os que aparecem no Excel em português e em
   * espanhol, e o NOME do campo continua o da coluna do banco.
   */
  zip_code: ["zip_code", "cep", "codigo_postal", "codigo_postal_cep", "postal_code", "zip"],
  street: ["street", "rua", "logradouro", "endereco", "calle", "direccion"],
  number: ["number", "numero", "num"],
  complement: ["complement", "complemento", "apto", "apartamento"],
  district: ["district", "bairro", "barrio", "neighborhood", "colonia"],
  city: ["city", "cidade", "ciudad", "municipio"],
  state: ["state", "uf", "estado", "provincia"],
};

function normalizaHeader(h: string): string {
  return h
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/**
 * Mapeia a linha de cabeçalho para os índices dos campos canônicos.
 * Retorna null com o motivo quando o cabeçalho não traz NENHUM identificador
 * (telefone/e-mail) — sem isso nada importável existe, e falhar aberto é
 * melhor que criar 300 contatos vazios.
 *
 * `documento` é o documento do TITULAR no país da organização
 * (`lib/legal/perfil-do-pais.ts`): quem importa no Brasil tem "CPF" no Excel, e
 * no país do perfil tem o nome local ("Bilhete de Identidade", "Documento"). A
 * coluna do banco continua `cpf` em todos os casos — o vocabulário de TELA
 * muda, o schema não. Ausente, vale o perfil brasileiro (o de antes).
 */
export function mapHeader(
  header: string[],
  t?: (text: string) => string,
  documento?: DocumentoDoTitular,
): { indices: Record<string, number>; motivo: string | null } {
  const _t = t || ((x) => x);
  const doc = documento ?? perfilDoPais(null).documento;
  const aliases: Record<string, readonly string[]> = {
    ...HEADER_ALIASES,
    cpf: [...(HEADER_ALIASES.cpf ?? []), ...doc.apelidosDoCabecalho],
  };
  const indices: Record<string, number> = {};
  header.forEach((rawCell, idx) => {
    const cell = normalizaHeader(rawCell);
    for (const [campo, lista] of Object.entries(aliases)) {
      if (lista.includes(cell) && indices[campo] === undefined) {
        indices[campo] = idx;
        break;
      }
    }
  });
  const temIdentificador = indices.phone_number !== undefined || indices.email !== undefined;
  return {
    indices,
    motivo: temIdentificador ? null : _t("cabeçalho sem coluna de telefone nem e-mail"),
  };
}

// ---------------------------------------------------------------------------
// Normalização de valor por campo
// ---------------------------------------------------------------------------

export interface LinhaNormalizada {
  name?: string;
  display_name?: string;
  email?: string;
  phone_number?: string;
  cpf?: string;
  birthdate?: string;
  tags?: string[];
  /** Endereço (#3494) — os MESMOS nomes das colunas de `contacts`/`companies`. */
  zip_code?: string;
  street?: string;
  number?: string;
  complement?: string;
  district?: string;
  city?: string;
  state?: string;
}

/**
 * Telephone → E.164 **assumindo Brasil quando não há DDI**.
 *
 * A regra NÃO mora aqui: é `normalizePhone` (`lib/channels/phone-variants.ts`), a
 * mesma que a ingestão de webhook usa desde sempre. Reusar em vez de reescrever
 * é o ponto — a versão anterior deste arquivo tinha uma TERCEIRA regra, e ela
 * produzia número quebrado: `"(11) 99999-8888"` virava `+11999998888`, em que o
 * `11` (que é DDD) ocupava o lugar do DDI. Um `+11` é os Estados Unidos, e o
 * resto do número não existe lá — mensagem para pessoa errada, ou para ninguém.
 *
 * O que a regra da casa faz: 10 ou 11 dígitos sem `+` são DDD + número e ganham
 * `+55`; 12 ou 13 dígitos precisam começar com `55`; quem já vem com `+` é
 * respeitado como está (internacional continua possível, é só escrever o DDI).
 *
 * Decisão do dono do produto, 2026-08-24: o público é brasileiro, então assumir
 * `+55` é a leitura certa de uma planilha sem DDI — e é o que a ingestão já fazia.
 *
 * O país é o argumento `pais` (padrão: Brasil). Quem importa uma planilha de outro país
 * o escolhe na importação, ou herda o padrão do telefone da organização: o resto da regra
 * é a mesma (`normalizePhone`).
 */
export function normalizaTelefone(raw: string, pais?: CodigoDoPais): string | null {
  return normalizePhone(raw, pais);
}

/**
 * Data → ISO `YYYY-MM-DD`. Aceita ISO nativo e BR `DD/MM/YYYY` (o do Excel).
 *
 * A data é VALIDADA de verdade, não só casada por formato: `31/02/1990` tem a
 * forma certa e o dia não existe. Sem a conferência ele virava `1990-02-31` e
 * chegava ao Postgres, que recusa a linha inteira com erro cru — a planilha
 * falhava com uma mensagem de banco em vez de "dia inválido nesta linha", que é
 * o que a tela promete ao dizer "desfecho por linha".
 */
function ehDataReal(ano: number, mes: number, dia: number): boolean {
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

export function normalizaData(raw: string): string | null {
  const t = raw.trim();
  if (t === "") return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (iso) return ehDataReal(+iso[1]!, +iso[2]!, +iso[3]!) ? t : null;
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t);
  if (br) {
    return ehDataReal(+br[3]!, +br[2]!, +br[1]!) ? `${br[3]}-${br[2]}-${br[1]}` : null;
  }
  return null;
}

/**
 * Converte UMA linha de dados (já mapeada pelo mapHeader) nos campos de contato.
 * Campos ausentes ficam undefined; valores inválidos geram erro nominal — a linha
 * é pulada, as demais seguem. `linha` é 1-based já contando o cabeçalho, para
 * bater com o que o usuário vê no editor.
 */
export function mapLinha(
  cells: string[],
  indices: Record<string, number>,
  t?: (text: string) => string,
  documento?: DocumentoDoTitular,
  /** O exemplo de telefone do PAÍS da organização; sem ele, a mensagem de erro
   *  ensinava o DDI brasileiro a quem importa uma planilha de Lisboa. */
  telefoneExemplo?: string,
  /** O país com que um número SEM DDI da planilha é lido; sem ele, Brasil. */
  paisDoTelefone?: CodigoDoPais,
): { contato: LinhaNormalizada; motivo: string | null } {
  const _t = t || ((x) => x);
  const doc = documento ?? perfilDoPais(null).documento;
  const exemploDeTelefone = telefoneExemplo ?? perfilDoPais(null).telefoneExemplo;
  const get = (campo: string): string => {
    const idx = indices[campo];
    return idx === undefined ? "" : (cells[idx] ?? "").trim();
  };

  const contato: LinhaNormalizada = {};

  const name = get("name");
  if (name !== "") contato.name = name.slice(0, 200);
  const displayName = get("display_name");
  if (displayName !== "") contato.display_name = displayName.slice(0, 200);

  const email = get("email");
  if (email !== "") {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { contato: {}, motivo: _t("e-mail inválido: ") + `"${email}"` };
    }
    contato.email = email;
  }

  const phoneRaw = get("phone_number");
  if (phoneRaw !== "") {
    const phone = normalizaTelefone(phoneRaw, paisDoTelefone);
    if (phone === null) {
      return {
        contato: {},
        motivo:
          _t("telefone inválido: ") +
          `"${phoneRaw}"` +
          _t(" (use o número com o código do país, por exemplo ") +
          `${exemploDeTelefone})`,
      };
    }
    contato.phone_number = phone;
  }

  if (contato.phone_number === undefined && contato.email === undefined) {
    return { contato: {}, motivo: _t("linha sem telefone nem e-mail") };
  }

  // O documento é normalizado pelo PERFIL do país, e não por `replace(/\D/g,"")`:
  // no Brasil a regra é manter os 11 dígitos (o mod-11 confere depois), mas o
  // documento de outro país pode ter LETRA no meio — o `\D` apagava a letra e
  // gravava um valor que não é o documento de ninguém (medido na issue #1033:
  // `003862011LA042` virava `003862011042`). O perfil sabe o que preservar.
  const cpf = doc.normaliza(get("cpf"));
  if (cpf !== "") contato.cpf = cpf;

  const birthdateRaw = get("birthdate");
  if (birthdateRaw !== "") {
    const birthdate = normalizaData(birthdateRaw);
    if (birthdate === null) {
      return {
        contato: {},
        motivo: `data de nascimento inválida: "${birthdateRaw}" (use AAAA-MM-DD ou DD/MM/AAAA)`,
      };
    }
    contato.birthdate = birthdate;
  }

  const tagsRaw = get("tags");
  if (tagsRaw !== "") {
    // Caixa baixa e sem repetição pela MESMA regra da ficha e da API, para o
    // filtro casar; o teto de 20 marcadores segue aqui (issue #1224).
    const tags = normalizarTags(tagsRaw.split(/[;|]/)).slice(0, 20);
    if (tags.length > 0) contato.tags = tags;
  }

  // ─── ENDEREÇO (#3494) ────────────────────────────────────────────────────
  //
  // Sem validação de formato, de propósito: as colunas são texto livre desde a
  // 9041 (o produto atende fora do Brasil, e o CEP não é o único código
  // postal). O corte de 200 é o mesmo das colunas de nome da ficha; o `state`
  // cabe em 2 letras no Brasil, mas o import não impõe tamanho — quem importa
  // um endereço de Portugal não deve ter a linha recusada.
  const endereco = [
    "zip_code",
    "street",
    "number",
    "complement",
    "district",
    "city",
    "state",
  ] as const;
  for (const campo of endereco) {
    const valor = get(campo);
    if (valor !== "") contato[campo] = valor.slice(0, 200);
  }

  return { contato, motivo: null };
}
