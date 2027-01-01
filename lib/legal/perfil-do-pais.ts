/**
 * O PERFIL DO PAÍS DA ORGANIZAÇÃO — o documento do titular, a lei citada, o
 * calendário do prazo e os padrões de dado pessoal que o anonimizador redige.
 *
 * ─── Por que por ORGANIZAÇÃO, e não por instalação ─────────────────────────
 *
 * Duas organizações no mesmo banco podem estar em países diferentes, e cada
 * uma vê o documento, a lei e o prazo do país DELA. Um `.env` (`APP_COUNTRY`)
 * não sabe disso: ele responde por processo, e o processo serve todas as
 * organizações. A coluna `organizations.country` (ISO-3166 alpha-2, `null` =
 * Brasil) é a resposta; este módulo é quem a lê.
 *
 * ─── Por que uma função, e não `select` inline em cada rota ───────────────
 *
 * Mesmo motivo escrito no cabeçalho de `lib/catalogo/moeda-da-org.ts`: são
 * vários consumidores (validador do contato, importação por planilha,
 * anonimizador, PDF de acesso, página de privacidade, prazo do SLA) e duas
 * leituras inline divergem no dia em que uma ganhar fallback e a outra não.
 * A divergência aqui seria pior do que no catálogo: um documento afirmaria a
 * lei de um país e o prazo seria contado pelo calendário de outro.
 *
 * ─── A régua para um país ENTRAR (lida da issue #1033) ────────────────────
 *
 * "País entra na lista com a citação revisada, ou não entra." O PDF de acesso
 * responde a um direito legal do titular, e citar a lei errada — ou o artigo
 * errado — é pior do que não citar artigo nenhum. Por isso:
 *
 *   • `lei.revisada === false` (ou `lei === null`) faz o documento NÃO citar
 *     lei nenhuma. Não há fallback para a lei brasileira: afirmar a LGPD para
 *     um titular em Angola é exatamente a citação errada;
 *   • `paisesOferecidos()` — a lista que o seletor de Configurações mostra —
 *     só inclui país com citação revisada, exceto o perfil genérico "Outro
 *     país", que não cita lei nenhuma e por isso não precisa de revisão. O
 *     registro pode conhecer mais países do que a lista oferece; é o que
 *     permite preparar o trabalho sem publicar o que ninguém revisou.
 *
 * ─── Portugal: revisão feita por IA, por delegação do dono (doc 88) ───────
 *
 * Em 2026-10-05 a citação `RGPD art. 15.º (Regulamento (UE) 2016/679)` foi
 * conferida por revisão AUTOMATIZADA, feita por IA por delegação do dono do
 * produto (doc 88 das decisões; issues #1033 e #1946). NÃO é parecer jurídico
 * e não houve advogado em Portugal. Fontes conferidas: o RGPD em português no
 * JO L 119 de 4.5.2016 (repositório de publicações da UE, com as retificações
 * do JO L 127/2018 e do JO L 74/2021, que não tocam os arts. 12.º, 15.º, 17.º
 * e 20.º) e a reprodução da PGR Lisboa; a Lei n.º 58/2019 (nada nela muda o
 * art. 15.º); as Guidelines 01/2022 do EDPB. O prazo do produto (7 e 15 dias
 * úteis, calendário português) foi simulado de 2026 a 2030 e nunca passa do
 * mês do art. 12.º, n.º 3.
 *
 * Por isso o perfil leva `revisadaPorIa` — a tela declara a natureza da
 * revisão a quem responde pelo documento — e `rotuloNoDocumento: "Direito
 * exercido"`: no RGPD, "base legal" é o art. 6.º (licitude), e o art. 15.º é
 * o direito que o titular exerceu.
 *
 * Ressalva da Nuvemshop, reconferida em 2026-10-05: a Nuvemshop não abre loja
 * em Portugal, e os 3 webhooks dela são o único caminho que cria pedido de
 * titular (vigiado por `tests/unit/so-a-nuvemshop-cria-pedido-de-titular`).
 * Uma organização portuguesa com loja Nuvemshop BRASILEIRA alcança o fluxo; aí
 * o titular é brasileiro e as duas leis podem valer — citar o RGPD não é
 * falso, mas é incompleto.
 *
 * ─── A separação documento × forma (regra adotada do #928) ────────────────
 *
 * Não se inventa dígito verificador. País com checksum público documentado
 * (Brasil) mantém o mod-11 de hoje, sem regressão; país sem checksum valida
 * FORMA e a `regra` do perfil diz isso com todas as letras, para que a
 * mensagem de erro não prometa uma garantia que o validador não dá.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { isValidEdrpou, isValidRnokpp, normalizaNumeroUa } from "@/lib/legal/documentos-ua";
import { HOLIDAYS_BR_ISO } from "@/lib/lgpd/holidays-br";
import { HOLIDAYS_PT_ISO } from "@/lib/lgpd/holidays-pt";

/** ISO-3166 alpha-2, em maiúsculas. `null`/vazio na coluna significa Brasil. */
export type CodigoDePais = string;

/**
 * Um padrão de dado pessoal que ESTE país redige antes de a conversa ir para o
 * modelo de IA.
 *
 * `fonte` é a regex em texto, e não um `RegExp` montado: quem consome precisa
 * de instância nova por chamada — o `lastIndex` do `/g` atravessa `.test()` e
 * corrompe a guarda de vazamento (mesma razão anotada em
 * `lib/ai/anonymize/index.ts`).
 */
export interface PadraoDePiiDoPais {
  /** Rótulo do tipo, o mesmo que aparece no marcador: `[CPF]`, `[BI]`. */
  tipo: string;
  /** Marcador que substitui o dado no texto anonimizado, com colchetes. */
  marcador: string;
  /** A regex, em texto, sem as flags. Cada consumidor cria a instância. */
  fonte: string;
  /**
   * O que este padrão **não** cobre. A issue #1033 exige a declaração: um
   * padrão largo demais redige número de pedido e cria ruído no RAG; largo de
   * menos deixa o documento chegar ao modelo — e os dois defeitos são
   * silenciosos sem esta linha escrita.
   */
  naoCobre: string;
}

export interface DocumentoDoTitular {
  /** O rótulo da tela: "CPF", "Documento". */
  rotulo: string;
  /** Exemplo mostrado no formulário e nas mensagens. */
  exemplo: string;
  /** O que a validação GARANTE. Vai para a mensagem de erro. */
  regra: string;
  /**
   * A mensagem de erro pronta, por país. É texto de produto, e não remendo de
   * `regra`: país sem checksum público precisa DIZER que a validação é de
   * forma (a issue exige), e o texto brasileiro continua `CPF inválido`, o de
   * sempre, para não mexer no que quem já usa conhece.
   */
  mensagemInvalido: string;
  /**
   * O aviso do 409 de documento repetido, pronto, como `mensagemInvalido`.
   * Ausente = "Já existe um contato com este documento." (o perfil genérico
   * não tem CPF, e o aviso não pode dizer que tem).
   */
  mensagemRepetido?: string;
  /** `true` quando o validador confere dígito verificador, e não só a forma. */
  confereDigito: boolean;
  /**
   * Cabeçalhos de planilha que apontam para este documento, JÁ normalizados
   * como `normalizaHeader` de `lib/contacts/csv.ts` os entrega (sem acento, em
   * minúsculas, separador `_`): quem importa tem "CPF" no Excel brasileiro e
   * "Bilhete de Identidade" no angolano. A coluna do banco continua `cpf` — o
   * vocabulário de TELA muda, o schema não (decisão escrita na issue #1033).
   */
  apelidosDoCabecalho: readonly string[];
  /** Valida o valor como o usuário digitou. */
  valida(valor: string): boolean;
  /** Como o valor é GRAVADO (a planilha não decide o formato do banco). */
  normaliza(valor: string): string;
}

/**
 * Os rótulos da tela da ORGANIZAÇÃO — o nome legal da empresa e o número que a
 * identifica (`legal_name` e `cnpj` no schema de Configurações).
 *
 * Mesma razão de `DocumentoDoTitular.rotulo`: o vocabulário de TELA é
 * propriedade do país, e não do componente. Enquanto
 * `app/app/settings/tenant/_form.tsx` escrevia "Razão social" e "CNPJ" em
 * duro, uma organização portuguesa via o Brasil na própria tela de
 * Configurações (issue #1946, item 4) — o mesmo defeito que o #1945 corrigiu
 * nos diálogos de negócio e de contato.
 *
 * A coluna continua `cnpj` e o schema não muda: muda só o que se lê na tela,
 * a mesma régua de `apelidosDoCabecalho` (o vocabulário de tela muda, o dado não).
 */
export interface EmpresaDoPais {
  /** O rótulo da tela do nome legal: "Razão social", "Denominação social". */
  rotuloNomeLegal: string;
  /** O rótulo da tela do número da empresa: "CNPJ", "NIPC". */
  rotuloNumero: string;
  /**
   * Presente quando o número da empresa do CLIENTE (tela Empresas) não é CNPJ:
   * o cadastro passa a pedir o tipo de empresa, confere o documento do tipo e
   * não consulta a BrasilAPI. Ausente = o caminho de sempre.
   */
  registro?: RegistroDeEmpresaDoPais;
}

export const TIPOS_DE_EMPRESA = ["legal_entity", "individual", "sole_proprietor"] as const;
export type TipoDeEmpresa = (typeof TIPOS_DE_EMPRESA)[number];

/**
 * O tipo gravado em `companies.legal_nature`. A coluna é texto livre (no Brasil,
 * a natureza jurídica que a BrasilAPI devolve): o que não é um dos tipos é `null`.
 */
export function tipoDeEmpresa(valor: unknown): TipoDeEmpresa | null {
  return TIPOS_DE_EMPRESA.find((tipo) => tipo === valor) ?? null;
}

/** O nome de cada tipo na tela (chave de tradução). */
export const ROTULO_DO_TIPO_DE_EMPRESA: Record<TipoDeEmpresa, string> = {
  legal_entity: "Pessoa jurídica",
  individual: "Pessoa física",
  sole_proprietor: "Empresário individual (ФОП)",
};

/** O rótulo do tipo gravado, ou o travessão quando não há tipo. */
export function rotuloDoTipoGravado(valor: unknown): string {
  const tipo = tipoDeEmpresa(valor);
  return tipo ? ROTULO_DO_TIPO_DE_EMPRESA[tipo] : "—";
}

export interface RegistroDeEmpresaDoPais {
  /** `tipo` nulo (importação, API antiga): vale qualquer documento do país. */
  valida(valor: string, tipo: TipoDeEmpresa | null): boolean;
  normaliza(valor: string): string;
  mensagemInvalido(tipo: TipoDeEmpresa | null): string;
  /** Exemplo do campo, conforme o tipo escolhido. */
  exemplo(tipo: TipoDeEmpresa): string;
  rotuloCodigoPostal: string;
}

/**
 * Os campos FIXOS do formulário de contato que variam de país para país.
 *
 * O Brasil tem CEP e UF; Portugal usa CEP e UF no formulário atual; um país
 * genérico (ou outro país sem esses campos) esconde os dois. A omissão de
 * `formulario` no perfil cai no padrão histórico: Brasil e Portugal mostram
 * CEP e UF; os demais perfis, não.
 */
export interface FormularioDoPais {
  /** Mostra o campo de CEP e liga a consulta de CEP? */
  usaCep?: boolean;
  /** Mostra o campo de UF? */
  usaUf?: boolean;
}

export interface CamposDoFormularioDoPais {
  usaCep: boolean;
  usaUf: boolean;
}

export interface LeiCitada {
  /** Sigla pela qual a lei é conhecida: "LGPD", "GDPR". */
  nome: string;
  /** Número e data, como se cita em documento: "Lei nº 13.709/2018". */
  numero: string;
  /** O dispositivo do direito de acesso: "Art. 18, II". */
  artigo: string;
  /**
   * Revisão jurídica local feita por quem pode revisar. Enquanto for `false`,
   * o documento não cita esta lei (ver cabeçalho).
   */
  revisada: boolean;
  /**
   * A revisão foi feita por IA, sem advogado local. A tela de Configurações
   * declara isso a quem responde pelo documento (ver o cabeçalho).
   */
  revisadaPorIa?: true;
  /**
   * Como o documento de acesso rotula a citação.
   *
   * O Brasil DECLARA desde a issue #2344: "Base legal" era impreciso ali — o
   * art. 18 da LGPD é um DIREITO do titular, e a base legal fica nos arts. 7 e
   * 11. Portugal já usava "Direito exercido" (doc 88), e o rótulo brasileiro
   * passa a ser o mesmo. Ausente = o renderizador cai no rótulo do perfil
   * padrão, e país sem lei revisada não chega aqui (a citação é `null`).
   */
  rotuloNoDocumento?: string;
}

/**
 * Os papéis legais como o PAÍS os chama — o rótulo do rodapé do relatório e do
 * documento de acesso.
 *
 * "Controlador" e "Encarregado (DPO)" são os termos da LGPD brasileira. No
 * RGPD em português de Portugal os mesmos papéis são "Responsável pelo
 * tratamento" (art. 4.º, n.º 7) e "Encarregado da proteção de dados" (art.
 * 37.º) — e uma organização portuguesa lia os dois termos brasileiros no PDF
 * que o próprio sistema gerava para o titular dela (issue #2344).
 *
 * Mesma razão de `empresa` e `documento`: o vocabulário legal é propriedade do
 * país, e não do componente. Os valores brasileiros são o PADRÃO do produto —
 * quem renderiza sem perfil (payload de teste, país sem registro) usa os dele.
 */
export interface PapeisDoPais {
  /** O responsável pelos dados: "Controlador" (BR), "Responsável pelo tratamento" (PT). */
  controlador: string;
  /** O contato do titular: "Encarregado (DPO)" (BR), "Encarregado da proteção de dados" (PT). */
  encarregado: string;
}

/**
 * A autoridade de supervisão do país — a alínea f) do art. 15.º, n.º 1.
 *
 * Mora no PERFIL, e não no módulo do art. 15.º, porque é propriedade do país:
 * trocar de país troca a autoridade junto com a lei e com o calendário (mesma
 * razão de `lei`, `calendario` e `padroesDePii`). Um país sem autoridade
 * revisada não declara o campo, e o relatório não emite a alínea f) — a mesma
 * régua de `lei.revisada`: a lei errada, ou a autoridade errada, é pior do que
 * não citar.
 */
export interface AutoridadeDeSupervisao {
  /** Como a autoridade é conhecida, já com a sigla: "Comissão Nacional de Proteção de Dados (CNPD)". */
  nome: string;
  /** Onde o titular reclama. Site oficial, não buscado em runtime. */
  site: string;
}

export interface CalendarioDeDiasUteis {
  /** Datas `YYYY-MM-DD` dos feriados nacionais, no formato de `holidays-br.ts`. */
  feriados: readonly string[];
  /** Como o calendário se apresenta ao operador: "feriados nacionais brasileiros". */
  rotulo: string;
}

export interface PerfilDoPais {
  /** ISO-3166 alpha-2, maiúsculas. */
  codigo: CodigoDePais;
  /** Nome do país como o operador o lê. */
  nome: string;
  /**
   * Perfil genérico ("Outro país"), sem lei revisada: é oferecido no seletor
   * mesmo sem `lei.revisada` porque não cita lei nenhuma nem confere dígito.
   * Países reais sem citação revisada continuam fora da lista.
   */
  generico?: true;
  documento: DocumentoDoTitular;
  /**
   * Os rótulos da tela da ORGANIZAÇÃO — nome legal e número da empresa.
   *
   * Vêm do país junto com `documento`, porque a mesma troca de país na tela de
   * Configurações troca os dois: o rótulo não é do componente.
   */
  empresa: EmpresaDoPais;
  /**
   * Os campos fixos do formulário de contato (CEP/UF) que este país usa.
   * Omitido = Brasil e Portugal mostram CEP e UF; os demais escondem.
   */
  formulario?: FormularioDoPais;
  /**
   * Um telefone DESTE país em E.164, para o exemplo dos formulários.
   *
   * Mora aqui porque o campo é o mesmo em toda tela e o exemplo não é: o
   * `+5511999998888` escrito em duro em `NewContactDialog` ensinava DDI
   * brasileiro a quem cadastra cliente em Lisboa. País novo declara o seu.
   */
  telefoneExemplo: string;
  /**
   * A LÍNGUA dos destinatários deste país, em BCP-47 (`pt-BR`, `pt-PT`).
   *
   * Decide o `lang` do HTML e a língua dos textos que saem do produto para quem
   * está no país — o alarme ao encarregado (`lib/lgpd/sla-alarm.ts`) é o
   * primeiro consumidor (issue #2347, item 2). NÃO é a língua da INTERFACE
   * (`lib/i18n/idiomas`): a interface segue quem opera, e um país pode falar uma
   * variante que o seletor de idioma não oferece (`pt-PT`). Obrigatória de
   * propósito, pela mesma razão de `empresa`: país novo declara a sua, e o
   * esquecimento vira erro de tipo em vez de texto em português calado.
   */
  idioma: string;
  /**
   * O FUSO SUGERIDO ao escolher este país no seletor (issue #2347, item 4).
   *
   * Não é o fuso GRAVADO nem o `FUSO_PADRAO` do produto: uma organização de
   * Portugal que nunca trocou o fuso continua com `America/Sao_Paulo` (o
   * DEFAULT da coluna) e mandava ao titular datas em GMT-3. O seletor de país
   * oferece este valor, e quem escolhe ainda pode recusá-lo trocando o fuso.
   */
  fusoDoSugerido: string;
  /** `null` quando o país ainda não tem lei revisada para citar. */
  lei: LeiCitada | null;
  /**
   * Os papéis do documento, no vocabulário do país (issue #2344).
   *
   * Vêm do perfil junto com `lei`, porque a mesma troca de país troca os dois:
   * o rodapé do relatório que o titular recebe num país não pode chamar o
   * responsável pelos dados por um nome que a lei daquele país não usa.
   */
  papel: PapeisDoPais;
  /**
   * A autoridade a quem o titular reclama (art. 15.º, n.º 1, al. f)). Ausente
   * em países cuja citação não foi revisada — e o Brasil, cujo documento segue
   * a LGPD (art. 18, II) e não a lista do RGPD, não declara este campo: a
   * regra byte a byte do doc 88 (`tests/fixtures/lgpd-brasil-antes-do-doc88/`)
   * é o que trava o PDF brasileiro.
   */
  autoridadeDeSupervisao?: AutoridadeDeSupervisao;
  calendario: CalendarioDeDiasUteis;
  /** Padrões PRÓPRIOS do país; e-mail/telefone são universais e moram fora. */
  padroesDePii: readonly PadraoDePiiDoPais[];
}

/** Brasil é o país de quem já instalou: `null` na coluna vale este perfil. */
export const PAIS_PADRAO: CodigoDePais = "BR";

/**
 * O mod-11 da Receita Federal — a regra brasileira, e a única do repositório
 * que confere dígito verificador. Mora aqui porque é o PERFIL que valida; quem
 * importava de `lib/schemas/contacts` continua importando (re-export).
 */
export function isValidCpf(raw: string): boolean {
  const s = raw.replace(/\D/g, "");
  if (!/^\d{11}$/.test(s) || /^(\d)\1{10}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += parseInt(s[i]!, 10) * (10 - i);
  let d1 = (sum * 10) % 11;
  if (d1 === 10) d1 = 0;
  if (d1 !== parseInt(s[9]!, 10)) return false;
  sum = 0;
  for (let i = 0; i < 10; i++) sum += parseInt(s[i]!, 10) * (11 - i);
  let d2 = (sum * 10) % 11;
  if (d2 === 10) d2 = 0;
  return d2 === parseInt(s[10]!, 10);
}

/**
 * O mod-11 do NIF português — o dígito de controlo da Autoridade Tributária,
 * algoritmo público (não é checksum inventado; respeita a régua do #928).
 *
 * Para os oito primeiros dígitos valem os pesos 9..2 (da esquerda para a
 * direita); o resto da soma módulo 11 decide o dígito: resto 0 ou 1 → `0`,
 * senão `11 - resto`. O nono dígito tem de bater com esse cálculo.
 */
export function isValidNif(raw: string): boolean {
  const s = raw.replace(/\D/g, "");
  if (!/^\d{9}$/.test(s) || /^(\d)\1{8}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += parseInt(s[i]!, 10) * (9 - i);
  const resto = sum % 11;
  const digito = resto < 2 ? 0 : 11 - resto;
  return digito === parseInt(s[8]!, 10);
}

const DOCUMENTO_BR: DocumentoDoTitular = {
  rotulo: "CPF",
  exemplo: "000.000.000-00",
  regra: "dígito verificador (mod-11 da Receita Federal)",
  mensagemInvalido: "CPF inválido",
  mensagemRepetido: "Já existe um contato com este CPF.",
  confereDigito: true,
  apelidosDoCabecalho: ["cpf"],
  valida: isValidCpf,
  normaliza: (valor) => valor.replace(/\D/g, ""),
};

const PERFIL_BR: PerfilDoPais = {
  codigo: "BR",
  nome: "Brasil",
  documento: DOCUMENTO_BR,
  // O par que a tela da organização mostra no Brasil (issue #1946, item 4).
  empresa: {
    rotuloNomeLegal: "Razão social",
    rotuloNumero: "CNPJ",
  },
  telefoneExemplo: "+5511999998888",
  idioma: "pt-BR",
  fusoDoSugerido: "America/Sao_Paulo",
  lei: {
    nome: "LGPD",
    numero: "Lei nº 13.709/2018",
    artigo: "Art. 18, II",
    revisada: true,
    // O art. 18 da LGPD é um DIREITO do titular (o art. 18, II, o de acesso),
    // e não uma base legal — esta fica nos arts. 7 e 11. Portugal já rotulava
    // "Direito exercido" (doc 88); o Brasil passa a rotular igual (issue #2344).
    // O `data.json` brasileiro NÃO ganha chave nova: `foraDoBrasil` continua
    // devolvendo `{}` para o padrão, e o rótulo sai do PERFIL no renderizador.
    rotuloNoDocumento: "Direito exercido",
  },
  // Os papéis como a LGPD os chama — e o padrão do produto: quem renderiza
  // sem perfil usa estes (issue #2344).
  papel: {
    controlador: "Controlador",
    encarregado: "Encarregado (DPO)",
  },
  calendario: {
    feriados: HOLIDAYS_BR_ISO,
    rotulo: "feriados nacionais brasileiros",
  },
  padroesDePii: [
    {
      tipo: "cpf",
      marcador: "[CPF]",
      fonte: "\\b\\d{3}\\.?\\d{3}\\.?\\d{3}-?\\d{2}\\b",
      naoCobre:
        "documento de outro país (o BI angolano `003862011LA042` não tem esta forma) nem CPF sem os 11 dígitos",
    },
    {
      tipo: "cep",
      marcador: "[CEP]",
      fonte: "\\b\\d{5}-?\\d{3}\\b",
      naoCobre: "código postal com letra (Canadá, Reino Unido) e CEP solto com menos de 8 dígitos",
    },
  ],
};

const DOCUMENTO_PT: DocumentoDoTitular = {
  rotulo: "NIF",
  exemplo: "123 456 789",
  regra: "dígito de controlo (mod-11 da Autoridade Tributária)",
  mensagemInvalido: "NIF inválido",
  mensagemRepetido: "Já existe um contato com este NIF.",
  confereDigito: true,
  apelidosDoCabecalho: ["nif", "contribuinte"],
  valida: isValidNif,
  normaliza: (valor) => valor.replace(/\D/g, ""),
};

const PERFIL_PT: PerfilDoPais = {
  codigo: "PT",
  nome: "Portugal",
  documento: DOCUMENTO_PT,
  // Como Portugal chama o mesmo par (issue #1946, item 4): `Denominação social`
  // é a designação legal da firma, e `NIPC` o Número de Identificação de
  // Pessoas Coletivas — o análogo do CNPJ, e não um NIF de titular.
  empresa: {
    rotuloNomeLegal: "Denominação social",
    rotuloNumero: "NIPC",
  },
  telefoneExemplo: "+351912345678",
  idioma: "pt-PT",
  fusoDoSugerido: "Europe/Lisbon",
  lei: {
    nome: "RGPD",
    numero: "Regulamento (UE) 2016/679",
    artigo: "art. 15.º",
    // Revisada por IA em 2026-10-05, por delegação do dono (doc 88) — não é
    // parecer jurídico. Registro completo no cabeçalho deste arquivo.
    revisada: true,
    revisadaPorIa: true,
    rotuloNoDocumento: "Direito exercido",
  },
  // Os papéis como o RGPD em pt-PT os chama: "responsável pelo tratamento"
  // (art. 4.º, n.º 7) e "encarregado da proteção de dados" (art. 37.º) — as
  // fontes são as mesmas da revisão do doc 88 (JO L 119), com a mesma ressalva
  // de revisão por IA. Enquanto o rodapé dizia "Controlador" e "Encarregado
  // (DPO)", o titular português lia o vocabulário da lei brasileira.
  papel: {
    controlador: "Responsável pelo tratamento",
    encarregado: "Encarregado da proteção de dados",
  },
  // Alínea f) do art. 15.º, n.º 1: a autoridade portuguesa. Conferida em
  // 2026-10-05 na fonte primária (site oficial da CNPD) junto com o resto da
  // revisão do doc 88; a mesma ressalva vale — revisão por IA, sem advogado.
  autoridadeDeSupervisao: {
    nome: "Comissão Nacional de Proteção de Dados (CNPD)",
    site: "https://www.cnpd.pt",
  },
  calendario: {
    feriados: HOLIDAYS_PT_ISO,
    rotulo: "feriados nacionais portugueses",
  },
  padroesDePii: [
    {
      // ANTES do NIF: `+351 912 345 678` tem três blocos que o padrão de NIF
      // também casaria (o miolo `912 345 678`), e o telefone é o dono do número.
      tipo: "telefonePT",
      marcador: "[TELEFONE]",
      fonte: "\\+351[\\s.-]?\\d{3}[\\s.-]?\\d{3}[\\s.-]?\\d{3}",
      naoCobre:
        "telemóvel de 9 dígitos sem o `+351` — é indistinguível de um NIF e os dois são PII; o que separa é o prefixo",
    },
    {
      tipo: "iban",
      marcador: "[IBAN]",
      fonte: "\\bPT\\d{2}(?:\\s?\\d{4}){5}\\s?\\d\\b",
      naoCobre: "IBAN de outro país e IBAN colado a letra sem o prefixo `PT`",
    },
    {
      tipo: "nif",
      marcador: "[NIF]",
      // O lookahead deixa o CPF separado (`123.456.789-09`) para o padrão
      // brasileiro: sem ele, os nove primeiros dígitos viravam `[NIF]` e os
      // dois do dígito de controlo sobravam no texto (medido na cerca
      // `mascara-da-ingestao-tem-o-brasil-por-baixo`).
      fonte: "\\b(?:PT\\s?)?\\d{3}[ .]?\\d{3}[ .]?\\d{3}(?![.\\s-]\\d{2}\\b)\\b",
      naoCobre:
        "NIF colado a letra sem o prefixo `PT` (ex.: `nif123456789`) e NIF com menos de 9 dígitos",
    },
    {
      tipo: "codigoPostal",
      marcador: "[CODIGO_POSTAL]",
      fonte: "\\b\\d{4}[-\\s]\\d{3}\\b",
      naoCobre:
        "código postal sem separador (7 dígitos) e código estrangeiro (CEP brasileiro usa ponto e 8 dígitos)",
    },
  ],
};

const DOCUMENTO_UA: DocumentoDoTitular = {
  rotulo: "РНОКПП",
  exemplo: "1234567890",
  regra: "dígito de controle do РНОКПП",
  mensagemInvalido: "РНОКПП inválido",
  mensagemRepetido: "Já existe um contato com este РНОКПП.",
  confereDigito: true,
  // Na forma que `normalizaHeader` entrega: o NFD tira o breve de «й» e o trema de «ї».
  apelidosDoCabecalho: ["рнокпп", "іпн", "інн"],
  valida: isValidRnokpp,
  normaliza: normalizaNumeroUa,
};

const REGISTRO_UA: RegistroDeEmpresaDoPais = {
  valida(valor, tipo) {
    if (tipo === "legal_entity") return isValidEdrpou(valor);
    if (tipo === null) return isValidEdrpou(valor) || isValidRnokpp(valor);
    return isValidRnokpp(valor);
  },
  normaliza: normalizaNumeroUa,
  mensagemInvalido(tipo) {
    if (tipo === "legal_entity") return "ЄДРПОУ inválido: confira os 8 dígitos.";
    if (tipo === null) return "Número inválido: informe o ЄДРПОУ (8 dígitos) ou o РНОКПП (10 dígitos).";
    return "РНОКПП inválido: confira os 10 dígitos.";
  },
  exemplo: (tipo) => (tipo === "legal_entity" ? "00000000" : "0000000000"),
  rotuloCodigoPostal: "Código postal",
};

/**
 * UCRÂNIA.
 *
 * ─── A citação ─────────────────────────────────────────────────────────────
 *
 * Lei da Ucrânia «Про захист персональних даних» № 2297-VI de 01.06.2010,
 * art. 8, parte 2, item 3 (direito de acesso). Levantada por IA em 2026-12-23
 * (material do Уповноважений з прав людини) e conferida em 2026-12-24, por quem
 * contribuiu com este perfil, com o texto oficial em zakon.rada.gov.ua. Não é
 * parecer jurídico: `revisadaPorIa` segue ligada para manter o aviso na tela.
 *
 * Reconferida em 2026-12-30 pela triagem do PR #7095, por IA, na régua de
 * Portugal (doc 88), com fontes independentes do contribuidor:
 *   • art. 8, ч. 2, п. 3 é «на доступ до своїх персональних даних»; o п. 4 dá
 *     a resposta «не пізніш як за тридцять календарних днів з дня надходження
 *     запиту» (kodeksy.com.ua, art. 8);
 *   • art. 16, ч. 5: o pedido é estudado em até 10 dias úteis e atendido em até
 *     30 dias corridos (kodeksy.com.ua, art. 16; página de 18/04/2025 do
 *     ombudsman.gov.ua sobre o direito de acesso);
 *   • art. 22, ч. 1: o controle é do «Уповноважений» (o Уповноважений
 *     Верховної Ради України з прав людини, art. 2) e dos tribunais;
 *   • a lei segue em vigor: o projeto nº 8153, que a substituiria, passou só em
 *     primeira leitura (yur-gazeta.com, 09/10/2026).
 * O prazo do produto (7 e 15 dias úteis, calendário sem feriados) foi simulado
 * de 2026 a 2030: no máximo 11 e 23 dias corridos, dentro dos 10 dias úteis e
 * dos 30 corridos da lei. Calendário sem feriados só encurta o prazo. O site
 * zakon.rada.gov.ua recusou acesso automatizado nesta conferência.
 */
const PERFIL_UA: PerfilDoPais = {
  codigo: "UA",
  nome: "Ucrânia",
  documento: DOCUMENTO_UA,
  empresa: {
    rotuloNomeLegal: "Razão social",
    rotuloNumero: "Код ЄДРПОУ",
    registro: REGISTRO_UA,
  },
  formulario: { usaCep: false, usaUf: false },
  telefoneExemplo: "+380671234567",
  idioma: "uk",
  fusoDoSugerido: "Europe/Kyiv",
  lei: {
    nome: "Закон про захист персональних даних",
    numero: "Lei da Ucrânia nº 2297-VI, de 01.06.2010",
    artigo: "art. 8, parte 2, item 3",
    revisada: true,
    revisadaPorIa: true,
    rotuloNoDocumento: "Direito exercido",
  },
  papel: {
    // Os termos da própria lei: quem decide o tratamento e o responsável pela proteção.
    controlador: "Володілець персональних даних",
    encarregado: "Відповідальна особа із захисту персональних даних",
  },
  autoridadeDeSupervisao: {
    nome: "Уповноважений Верховної Ради України з прав людини",
    site: "https://www.ombudsman.gov.ua",
  },
  // Lista vazia de propósito: sob lei marcial os feriados não são dias de folga.
  // Revisar quando a lei marcial terminar.
  calendario: { feriados: [], rotulo: "dias úteis, sem feriados (lei marcial)" },
  padroesDePii: [
    {
      // ANTES do РНОКПП: o telefone nacional também tem 10 dígitos. Com o 38 na frente, o
      // código da operadora pode vir separado do 0 e entre parênteses ("+380 (67) 123-45-67").
      tipo: "telefoneUA",
      marcador: "[TELEFONE]",
      fonte:
        "(?:(?:\\+|\\b)38[\\s.-]?\\(?0[\\s.-]?\\(?\\d{2}|\\(0\\d{2}|\\b0\\d{2})\\)?[\\s.-]?\\d{3}[\\s.-]?\\d{2}[\\s.-]?\\d{2}\\b",
      naoCobre:
        "telefone sem o 0 inicial; um РНОКПП começado em 0 é redigido como telefone",
    },
    {
      tipo: "iban",
      marcador: "[IBAN]",
      fonte: "\\bUA\\d{2}(?:\\s?\\d){25}\\b",
      naoCobre: "IBAN de outro país",
    },
    {
      tipo: "rnokpp",
      marcador: "[РНОКПП]",
      fonte: "\\b\\d{10}\\b",
      naoCobre:
        "passaporte e cartão de identidade; redige também qualquer outro número de 10 dígitos",
    },
  ],
};

/**
 * O PERFIL GENÉRICO — para quem atende um país que ainda não tem perfil
 * próprio (issue #5285, saída 2).
 *
 * Não cita lei (não há citação revisada), aceita o documento como TEXTO LIVRE
 * sem prometer dígito verificador e telefone só em E.164. No endereço, CEP e
 * UF não existem: o formulário mostra só os campos que cabem em qualquer país.
 * O Brasil e Portugal não mudam — cada um continua com o seu perfil.
 */
export const PAIS_GENERICO: CodigoDePais = "XX";

const DOCUMENTO_GENERICO: DocumentoDoTitular = {
  rotulo: "Documento",
  exemplo: "Número do documento",
  regra: "texto livre, sem validação de dígito",
  mensagemInvalido: "Documento inválido",
  confereDigito: false,
  apelidosDoCabecalho: ["documento", "identidade", "bilhete", "nif"],
  valida: (valor) => valor.trim().length > 0,
  normaliza: (valor) => valor.trim(),
};

const PERFIL_GENERICO: PerfilDoPais = {
  codigo: PAIS_GENERICO,
  nome: "Outro país",
  generico: true,
  documento: DOCUMENTO_GENERICO,
  empresa: {
    rotuloNomeLegal: "Nome legal",
    rotuloNumero: "Número da empresa",
  },
  formulario: {
    usaCep: false,
    usaUf: false,
  },
  telefoneExemplo: "+244923456789",
  idioma: "pt-BR",
  fusoDoSugerido: "UTC",
  lei: null,
  papel: {
    controlador: "Controlador",
    encarregado: "Encarregado (DPO)",
  },
  calendario: {
    feriados: [],
    rotulo: "feriados nacionais do país",
  },
  padroesDePii: [],
};

/**
 * O registro de países conhecidos.
 *
 * ⚠️ Conhecer ≠ oferecer. A lista que o operador escolhe é
 * `paisesOferecidos()`, e ela exige `lei.revisada` — com a única exceção do
 * perfil genérico, que não cita lei nenhuma. Entram aqui, à medida do
 * trabalho de cada país: documento (forma, e checksum só quando é público),
 * lei com citação revisada, calendário de feriados e padrões de PII. País
 * incompleto mora aqui com o que já tem — nunca meio perfil publicado.
 *
 * Exportado mutável de propósito: os testes de tabela registram um país
 * sintético para provar o mecanismo sem publicar citação não revisada.
 */
export const PERFIS_DO_PAIS: Record<CodigoDePais, PerfilDoPais> = {
  BR: PERFIL_BR,
  PT: PERFIL_PT,
  UA: PERFIL_UA,
  [PAIS_GENERICO]: PERFIL_GENERICO,
};

/** O perfil de um código; vazio ou desconhecido degrada para o Brasil. */
export function perfilDoPais(codigo: CodigoDePais | null | undefined): PerfilDoPais {
  const chave = (codigo ?? "").trim().toUpperCase();
  if (chave === "") return PERFIS_DO_PAIS[PAIS_PADRAO]!;
  return PERFIS_DO_PAIS[chave] ?? PERFIS_DO_PAIS[PAIS_PADRAO]!;
}

/** O que o seletor de Configurações › Empresa oferece. */
export function paisesOferecidos(): PerfilDoPais[] {
  return Object.values(PERFIS_DO_PAIS)
    .filter((p) => p.lei?.revisada === true || p.generico === true)
    .sort((a, b) => a.nome.localeCompare(b.nome));
}

/**
 * Os campos fixos do formulário de contato deste país.
 *
 * Brasil e Portugal mantêm CEP e UF (o caminho de sempre); qualquer outro
 * perfil esconde os dois, a menos que declare `formulario` dizendo o contrário.
 * O formulário e o schema leem daqui — nenhum componente decide sozinho.
 */
export function camposDoFormularioDeContato(perfil: PerfilDoPais): CamposDoFormularioDoPais {
  const padrao = perfil.codigo === "BR" || perfil.codigo === "PT";
  return {
    usaCep: perfil.formulario?.usaCep ?? padrao,
    usaUf: perfil.formulario?.usaUf ?? padrao,
  };
}

/** A citação pronta para o documento, ou `null` quando não há lei revisada. */
export function citacaoDaLei(perfil: PerfilDoPais): string | null {
  const lei = perfil.lei;
  if (!lei || !lei.revisada) return null;
  return `${lei.nome} ${lei.artigo} (${lei.numero})`;
}

/**
 * O perfil do país da ORGANIZAÇÃO.
 *
 * Degrada para o Brasil quando a linha da organização não vem (RLS negando,
 * linha removida no meio da requisição) — é o mesmo valor que a coluna vazia
 * representa, ou seja, o comportamento de antes desta feature. Derrubar um
 * cadastro de contato porque a leitura de um campo de configuração falhou
 * seria trocar um rótulo errado por um formulário que não salva (doutrina do
 * `moeda-da-org`). O silêncio, porém, deixa RASTRO: sem ele, uma organização
 * em outro país segue afirmando a lei brasileira sem que ninguém perceba.
 */
export async function perfilDaOrganizacao(
  supabase: SupabaseClient,
  orgId: string,
): Promise<PerfilDoPais> {
  const { data, error } = await supabase
    .from("organizations")
    .select("country")
    .eq("id", orgId)
    .maybeSingle();

  const declarado = (data as { country?: string | null } | null)?.country ?? null;
  const perfil = perfilDoPais(declarado);

  const chave = (declarado ?? "").trim().toUpperCase();
  if (chave !== "" && !PERFIS_DO_PAIS[chave]) {
    const motivo = `país ${chave} não tem perfil revisado; valendo ${perfil.codigo}`;
    console.error("[perfil-do-pais] caiu no padrão", { orgId, motivo });
    void import("@sentry/nextjs")
      .then((Sentry) => {
        Sentry.captureMessage(`[perfil-do-pais] ${motivo}`, {
          level: "warning",
          tags: { subsystem: "legal" },
          extra: { organization_id: orgId },
        });
      })
      .catch(() => {
        /* sem Sentry configurado: o console.error acima é o que resta */
      });
  } else if (error) {
    console.error("[perfil-do-pais] caiu no padrão", { orgId, motivo: error.message });
  }

  return perfil;
}

/**
 * Como `perfilDaOrganizacao`, mas sem padrão: `null` quando o país não pôde ser
 * lido, ou não tem perfil. É para quem decide o que pode SAIR da instalação:
 * ali, procurar só o documento brasileiro no texto de uma empresa de outro país
 * seria responder "está limpo" sem ter olhado. Coluna vazia continua Brasil.
 */
export async function perfilLidoDaOrganizacao(
  supabase: SupabaseClient,
  orgId: string,
): Promise<PerfilDoPais | null> {
  const { data, error } = await supabase
    .from("organizations")
    .select("country")
    .eq("id", orgId)
    .maybeSingle();
  if (error || !data) return null;
  const chave = ((data as { country: string | null }).country ?? "").trim().toUpperCase();
  return PERFIS_DO_PAIS[chave || PAIS_PADRAO] ?? null;
}
