/**
 * OS ATALHOS DO CARD (issue #3487) — botões que levam o atendente a OUTRO
 * sistema com o dado do cliente já preenchido: `tel:` para o softphone do PABX,
 * `https://…?cliente={{erp_id}}` para o app de pedidos.
 *
 * ─── Por que a régua mora AQUI, e não na tela ───────────────────────────────
 *
 * O modelo de link é digitado por uma PESSOA e renderizado para OUTRAS. O valor
 * vira `<a href>`, e `javascript:`/`data:` num href é execução de código a um
 * clique de distância. A defesa tem de existir nos dois extremos:
 *
 *   1. na GRAVAÇÃO — `pipelineConfigPatchSchema` recusa o atalho e a linha do
 *      funil nunca é tocada (`app/actions/settings/updatePipelineConfig.ts`);
 *   2. na RENDERIZAÇÃO — `atalhosParaExibir` revalida o que veio do banco.
 *
 * A segunda não é redundância decorativa: o `settings` é jsonb, escrito também
 * por script, seed, service role e importação de backup. Um valor gravado por
 * fora do formulário passaria pela primeira porta sem nunca tocá-la. É a mesma
 * doutrina de `lib/leads/links-de-contato.ts`, que já a aplica ao link do
 * contato — e é de propósito que as duas réguas digam a MESMA coisa.
 *
 * ─── Por que só `tel:`, `http:` e `https:` ─────────────────────────────────
 *
 * `tel:` é o caso que a issue pede (softphone do PABX disca por ele) e não
 * navega; `http:`/`https:` abrem em aba nova. `mailto:`/`sms:` ficaram de fora
 * desta fatia: nenhum dos dois casos reais da issue os usa, e cada esquema a
 * mais é superfície a mais para revisar. Quem precisar deles acrescenta AQUI —
 * a lista é uma só, lida pela gravação e pela renderização.
 */

/** Os esquemas aceitos, em minúsculas e COM os dois-pontos. */
export const ESQUEMAS_DE_ATALHO = ["tel:", "https:", "http:"] as const;
export type EsquemaDeAtalho = (typeof ESQUEMAS_DE_ATALHO)[number];

/**
 * Os ícones que o cadastro oferece — lista FIXA do design system, na mesma
 * ideia de `TIPOS_DE_LINK`: o operador escolhe de uma lista, não digita nome de
 * ícone. O mapa ícone→componente mora na tela (`components/kanban/AtalhosDoCard`),
 * porque importar React aqui tornaria este módulo intestável em `node`.
 */
export const ICONES_DE_ATALHO = [
  "telefone",
  "carrinho",
  "link",
  "boleto",
  "documento",
  "mapa",
  "email",
  "site",
] as const;
export type IconeDeAtalho = (typeof ICONES_DE_ATALHO)[number];

/**
 * Seis é o teto do que cabe numa faixa ao lado do negócio sem virar menu. Acima
 * disso o "atalho" deixa de ser atalho: quem tem vinte links precisa de uma
 * tela de links, não de uma fileira de botões no card.
 */
export const MAX_ATALHOS = 6;

/**
 * A FORMA do telefone dentro do `tel:` (2ª fatia da #3487).
 *
 * `completo` é o E.164 que `contacts.phone_number` guarda (`+5511…`) e serve a
 * quem disca internacional. `sem_pais` é DDD + número (`11…`), que é a forma
 * que o PABX em nuvem do relato disca — e a coluna NÃO pode mudar para atender
 * esse caso: é a mesma ficha que a ingestão do canal usa. Quem escolhe é o
 * atalho, por destino.
 */
export const MODOS_DE_DISCAGEM = ["completo", "sem_pais"] as const;
export type ModoDeDiscagem = (typeof MODOS_DE_DISCAGEM)[number];

export const TAMANHO_MAXIMO_DO_ROTULO = 40;
/** Folgado de propósito: URL de pedido com parâmetros passa de 300 sem esforço. */
export const TAMANHO_MAXIMO_DO_MODELO = 2000;

/**
 * Abaixo disto não é telefone, é fragmento: `tel:+1` abriria o softphone para
 * discar um dígito. O piso é 8 (o menor número nacional que o produto atende);
 * DDD + número no Brasil dá 10 ou 11.
 */
const MINIMO_DE_DIGITOS_NO_TELEFONE = 8;

/** Um atalho COMO ESTÁ no `settings` do funil (sem validação aplicada). */
export interface AtalhoDoCard {
  rotulo: string;
  icone: IconeDeAtalho;
  url: string;
  /**
   * A forma do telefone no `tel:`. AUSENTE = `completo`, que é o comportamento
   * de todo atalho gravado antes desta opção existir — por isso opcional: o
   * jsonb antigo continua com a mesma forma, e o padrão é aplicado na hora de
   * montar o link, não na leitura (que regravaria o objeto).
   */
  discagem?: ModoDeDiscagem;
}

/** O que a montagem do link precisa saber ALÉM do modelo e dos dados. */
export interface OpcoesDoAtalho {
  discagem?: ModoDeDiscagem;
}

/** Um atalho já validado e com o href montado — o que a tela desenha. */
export interface AtalhoExibivel {
  rotulo: string;
  icone: IconeDeAtalho;
  href: string;
  /** `true` para `http(s):` — abre em aba nova, com `noopener noreferrer`. */
  externo: boolean;
}

/**
 * Os dados do negócio e do contato que os marcadores resolvem.
 *
 * Tudo opcional: `undefined`, `null` e string vazia dizem a mesma coisa aqui —
 * "não tem" —, e é essa resposta que faz o botão NÃO aparecer.
 */
export interface DadosDoAtalho {
  telefone?: string | null;
  nome?: string | null;
  email?: string | null;
  documento?: string | null;
  lead?: { id?: string | null; campos?: Record<string, unknown> | null } | null;
  contato?: { id?: string | null; campos?: Record<string, unknown> | null } | null;
}

/**
 * Chaves de campo personalizado que respondem por `{{documento}}`, na ordem.
 *
 * O contato guarda CPF só como hash (`cpf_hash`), então o documento em claro —
 * quando existe — está em `custom_fields`. Ler as três grafias que as
 * organizações realmente usam evita a saída covarde de exigir que renomeiem o
 * campo para o botão funcionar.
 */
const CHAVES_DE_DOCUMENTO = ["documento", "cpf", "cnpj"] as const;

/** Controle (C0 e DEL): o que um navegador pode engolir dentro de um esquema. */
const CONTROLE = /[\u0000-\u001f\u007f]/;

function texto(valor: unknown): string {
  return typeof valor === "string" ? valor.trim() : "";
}

/**
 * O esquema declarado no começo do texto, em minúsculas, ou `null`.
 *
 * Não usa `new URL` de propósito: `new URL("tel:119...")` funciona, mas
 * `new URL` de um modelo com marcador (`https://x/?c={{id}}`) também — e ele
 * normalizaria a string ANTES da interpolação, que é justamente a etapa que
 * precisa ficar literal. O que se lê aqui é o prefixo, nada mais.
 */
export function esquemaDoModelo(bruto: string | null | undefined): string | null {
  const achado = /^([a-z][a-z0-9+.-]*):/i.exec(texto(bruto));
  const esquema = achado?.[1];
  return esquema ? `${esquema.toLowerCase()}:` : null;
}

/**
 * `true` se o endereço `http(s)` tem marcador na AUTORIDADE (host, porta,
 * usuário) — tudo entre as barras iniciais e o primeiro `/`, `?`, `#` ou `\\`.
 *
 * As barras iniciais são TODAS as `/` e `\\` depois do esquema, não só as duas
 * primeiras: é assim que o parser do navegador lê `http(s)` (`https:///x` abre o
 * host `x`). Recortar só `//` deixaria a autoridade vazia aos olhos da régua e
 * cheia aos olhos do navegador.
 *
 * `encodeURIComponent` não codifica `.`, então um marcador ali deixaria o valor
 * de um campo escolher o domínio para onde o botão leva. O domínio é decisão de
 * quem configura o funil; o dado do cliente só entra depois dele.
 */
function marcadorNoDominio(cauda: string): boolean {
  const autoridade = cauda.replace(/^[/\\]+/, "").split(/[/?#\\]/, 1)[0] ?? "";
  return autoridade.includes("{{");
}

const MARCADOR = /\{\{\s*([^{}\s]+)\s*\}\}/g;

/**
 * O modelo de link passa na régua? (gravação E renderização usam ESTA função.)
 *
 * As recusas, cada uma por um motivo concreto:
 *  - esquema fora da lista → `javascript:`, `data:`, `file:`, `vbscript:`;
 *  - caractere de controle em qualquer posição → `java\nscript:` é executado
 *    por navegador que ignora o espaço em branco dentro do esquema, e a
 *    comparação de prefixo sozinha não pegaria;
 *  - nada depois do esquema → `tel:` sozinho não leva a lugar nenhum;
 *  - `http(s)` sem `//` → `https:javascript:…` é URL válida para o parser e
 *    seria um host esquisito; exigir `//` fecha a forma.
 *
 * O que esta função NÃO faz: resolver marcador. `{{erp_id}}` é texto legítimo
 * AQUI — quem decide se ele tem valor é `montarHref`, no clique.
 */
export function modeloAceito(bruto: string | null | undefined): boolean {
  const modelo = texto(bruto);
  if (!modelo || modelo.length > TAMANHO_MAXIMO_DO_MODELO) return false;
  if (CONTROLE.test(modelo)) return false;

  const esquema = esquemaDoModelo(modelo);
  if (!esquema || !(ESQUEMAS_DE_ATALHO as readonly string[]).includes(esquema)) return false;

  const cauda = modelo.slice(esquema.length);
  if (cauda.trim() === "") return false;
  if (esquema === "http:" || esquema === "https:") {
    if (!cauda.startsWith("//")) return false;
    if (marcadorNoDominio(cauda)) return false;
    if (!hostDoModeloTemPonto(modelo)) return false;
  }

  return true;
}

/**
 * O CÓDIGO da recusa, não a frase. `null` = passa.
 *
 * A frase é da TELA, e não deste módulo, por dois motivos práticos: a chave de
 * tradução tem de ser literal no arquivo da tela (o guarda de espanhol varre o
 * AST das telas e reprova prosa portuguesa fora de `t()`), e a razão em texto
 * solto aqui obrigaria quem traduz a mexer em domínio. Código é contrato; frase
 * é interface.
 */
export type RecusaDoModelo =
  | "vazio"
  | "longo"
  | "invisivel"
  | "sem_esquema"
  | "esquema_proibido"
  | "sem_destino"
  | "sem_barras"
  | "marcador_no_dominio"
  | "dominio_sem_ponto";

export function motivoDaRecusaDoModelo(
  bruto: string | null | undefined,
): RecusaDoModelo | null {
  const modelo = texto(bruto);
  if (!modelo) return "vazio";
  if (modelo.length > TAMANHO_MAXIMO_DO_MODELO) return "longo";
  if (CONTROLE.test(modelo)) return "invisivel";
  const esquema = esquemaDoModelo(modelo);
  if (!esquema) return "sem_esquema";
  if (!(ESQUEMAS_DE_ATALHO as readonly string[]).includes(esquema)) return "esquema_proibido";
  const cauda = modelo.slice(esquema.length);
  if (cauda.trim() === "") return "sem_destino";
  if (esquema === "http:" || esquema === "https:") {
    if (!cauda.startsWith("//")) return "sem_barras";
    if (marcadorNoDominio(cauda)) return "marcador_no_dominio";
    if (!hostDoModeloTemPonto(modelo)) return "dominio_sem_ponto";
  }
  return null;
}

/**
 * Os marcadores escritos no modelo, na ordem em que aparecem, em minúsculas.
 *
 * Serve à tela de cadastro (mostrar o que o botão vai pedir) e ao teste que
 * garante que `{{telefone}}` e `{{ telefone }}` são a mesma variável.
 */
export function marcadoresDoModelo(bruto: string | null | undefined): string[] {
  const modelo = texto(bruto);
  const saida: string[] = [];
  for (const achado of modelo.matchAll(/\{\{\s*([^{}\s]+)\s*\}\}/g)) {
    const escrito = achado[1];
    if (!escrito) continue;
    const chave = escrito.toLowerCase();
    if (!saida.includes(chave)) saida.push(chave);
  }
  return saida;
}

/**
 * Telefone → o que pode entrar num `tel:`: `+` e dígitos, nada mais.
 *
 * Espaço, parêntese e hífen quebram o link em alguns softphones (o `+` vira
 * `%2B` ou o número é cortado no primeiro espaço), e é por isso que a
 * normalização acontece ANTES de montar o href — não é cosmética, é o que faz
 * o clique discar.
 *
 * `sem_pais` (2ª fatia da #3487) tira o `55` e o `+` e devolve DDD + número, que
 * é o que o PABX do relato disca. `completo` mantém o E.164 de sempre, com o
 * `+` só se ele já estava lá: inventar código de país seria pior que não discar.
 */
export function normalizarTelefoneParaTel(
  bruto: string | null | undefined,
  modo: ModoDeDiscagem = "completo",
): string | null {
  const original = texto(bruto);
  if (!original) return null;
  const digitos = original.replace(/\D/g, "");
  if (digitos.length < MINIMO_DE_DIGITOS_NO_TELEFONE) return null;
  const semPais = modo === "sem_pais";
  const alvo = semPais ? semOCodigoDoPais(digitos) : digitos;
  if (alvo.length < MINIMO_DE_DIGITOS_NO_TELEFONE) return null;
  // `+` sem país é link inválido: em `sem_pais`, o número é só dígitos.
  return !semPais && original.startsWith("+") ? `+${alvo}` : alvo;
}

/**
 * Tira o código do país brasileiro, e SÓ ele.
 *
 * As três condições são o que separa "código do país" de "número que começa com
 * 55" (DDD 55 existe, Santa Maria/RS): o comprimento tem de ser o de um número
 * brasileiro COM país (12 = fixo, 13 = celular, já que sem país o máximo é 11),
 * os dois dígitos seguintes têm de formar um DDD válido, e é a MESMA prudência
 * de `phoneLookupVariants` com o nono dígito — cortar um `55` que era DDD
 * inventaria um número e a chamada sairia para outra pessoa.
 *
 * Fora disso, o número volta inteiro: estrangeiro e cadastro estranho não são
 * adivinhados.
 */
function semOCodigoDoPais(digitos: string): string {
  if (!digitos.startsWith("55")) return digitos;
  if (digitos.length !== 12 && digitos.length !== 13) return digitos;
  const ddd = digitos.slice(2, 4);
  if (!/^[1-9][0-9]$/.test(ddd)) return digitos;
  return digitos.slice(2);
}

function campoDe(
  campos: Record<string, unknown> | null | undefined,
  chave: string,
): string | null {
  const valor = campos?.[chave];
  if (typeof valor === "string" && valor.trim()) return valor.trim();
  // Número não é texto, mas "loja 12" existe: `number` e `boolean` viram string
  // só para o valor entrar no link — o que NÃO se faz é transformar objeto
  // (`{ rua, numero }`) em `[object Object]` dentro de uma URL.
  if (typeof valor === "number" || typeof valor === "boolean") return String(valor);
  return null;
}

function documentoDoContato(dados: DadosDoAtalho): string | null {
  const declarado = texto(dados.documento);
  if (declarado) return declarado;
  for (const chave of CHAVES_DE_DOCUMENTO) {
    const achado =
      campoDe(dados.contato?.campos, chave) ??
      campoDe(dados.lead?.campos, chave);
    if (achado) return achado;
  }
  return null;
}

/**
 * Os marcadores que, além de existir, precisam ter FORMA para entrar no link.
 * São os únicos que `resolverMarcador` pode devolver como `invalido`.
 */
export const MARCADORES_COM_VALIDACAO = ["telefone", "email"] as const;
export type MarcadorComValidacao = (typeof MARCADORES_COM_VALIDACAO)[number];

/**
 * O que a resolução de UM marcador achou: o valor, ou POR QUE não há valor.
 *
 * `ausente` e `invalido` pedem consertos diferentes a quem atende: o primeiro
 * se resolve preenchendo o campo; o segundo, CORRIGINDO um campo que já está
 * preenchido. Dizer "Falta o campo telefone" com o telefone na tela manda a
 * pessoa procurar um campo vazio que não existe.
 */
export type ResolucaoDoMarcador =
  | { valor: string }
  | { valor: null; falha: "ausente" }
  | { valor: null; falha: "invalido"; marcador: MarcadorComValidacao };

const AUSENTE = { valor: null, falha: "ausente" } as const;

function resolvido(valor: string | null): ResolucaoDoMarcador {
  return valor === null ? AUSENTE : { valor };
}

/**
 * A resolução de UM marcador — o ponto por onde TODOS os marcadores passam
 * (`montarHref` e o motivo do botão desabilitado leem a mesma resposta).
 *
 * Sem valor, o botão não abre: é o que impede um link com `{{telefone}}` cru ou
 * vazio — o defeito que a issue proíbe.
 *
 * Campo personalizado sem prefixo procura no NEGÓCIO primeiro e no contato
 * depois. A ordem não é arbitrária: o atalho mora no card do negócio, e é o
 * `custom_fields` do negócio que o funil manda preencher (`settings.fields`).
 * Quem quiser o do contato escreve `contact.<campo>` e não depende de sorte.
 */
export function resolverMarcador(
  chave: string,
  dados: DadosDoAtalho,
  opcoes: OpcoesDoAtalho = {},
): ResolucaoDoMarcador {
  const k = chave.trim().toLowerCase();

  if (k === "telefone") {
    if (!texto(dados.telefone)) return AUSENTE;
    const telefone = normalizarTelefoneParaTel(dados.telefone, opcoes.discagem);
    return telefone ? { valor: telefone } : { valor: null, falha: "invalido", marcador: "telefone" };
  }
  if (k === "nome") return resolvido(texto(dados.nome) || null);
  if (k === "primeiro_nome") {
    const nome = texto(dados.nome);
    return resolvido(nome ? (nome.split(/\s+/)[0] ?? null) : null);
  }
  if (k === "email") {
    const email = texto(dados.email);
    if (!email) return AUSENTE;
    // Sem `@` não é e-mail: jogar o lixo na URL só produz um link que falha do
    // lado de lá, e o botão existiria para não funcionar.
    return email.includes("@") ? { valor: email } : { valor: null, falha: "invalido", marcador: "email" };
  }
  if (k === "documento") return resolvido(documentoDoContato(dados));

  if (k === "lead.id") return resolvido(texto(dados.lead?.id) || null);
  if (k === "contact.id" || k === "contato.id") return resolvido(texto(dados.contato?.id) || null);

  if (k.startsWith("lead.")) return resolvido(campoDe(dados.lead?.campos, k.slice("lead.".length)));
  if (k.startsWith("contact.")) return resolvido(campoDe(dados.contato?.campos, k.slice("contact.".length)));
  if (k.startsWith("contato.")) return resolvido(campoDe(dados.contato?.campos, k.slice("contato.".length)));

  return resolvido(campoDe(dados.lead?.campos, k) ?? campoDe(dados.contato?.campos, k));
}

/** O valor de UM marcador, ou `null` quando não há valor que entre no link. */
export function valorDoMarcador(
  chave: string,
  dados: DadosDoAtalho,
  opcoes: OpcoesDoAtalho = {},
): string | null {
  return resolverMarcador(chave, dados, opcoes).valor;
}

/**
 * Preenche a cauda do modelo. `null` se ALGUM marcador ficou sem valor.
 *
 * A codificação é por valor, com `encodeURIComponent`, e só para `http(s)`:
 * assim `{{nome}}` com `&` ou `#` não corta a URL nem vira outro parâmetro —
 * é a regra da issue ("o operador não consegue injetar parâmetro nem trocar o
 * destino pelo conteúdo de um campo"). No `tel:` não se codifica nada: a cauda
 * inteira vira dígitos logo depois, e `%2B` no lugar do `+` quebraria o discado.
 */
function preencher(
  cauda: string,
  dados: DadosDoAtalho,
  codificar: boolean,
  opcoes: OpcoesDoAtalho = {},
): string | null {
  let faltou = false;
  const saida = cauda.replace(MARCADOR, (_literal, bruto: string) => {
    const valor = valorDoMarcador(bruto, dados, opcoes);
    if (valor === null) {
      faltou = true;
      return "";
    }
    return codificar ? encodeURIComponent(valor) : valor;
  });
  return faltou ? null : saida;
}

/**
 * O `href` do clique, ou `null`. `null` = o botão não aparece.
 *
 * A ordem é defesa em profundidade: o MODELO passa na régua, cada valor é
 * codificado, e o RESULTADO passa na mesma régua de novo. A última conferência
 * existe porque a interpolação é o único ponto em que texto de fora entra na
 * string — e um link que só é seguro porque ninguém pensou no caso é o tipo de
 * coisa que a próxima edição desfaz sem perceber.
 */
export function montarHref(
  modelo: string | null | undefined,
  dados: DadosDoAtalho,
  opcoes: OpcoesDoAtalho = {},
): string | null {
  if (!modeloAceito(modelo)) return null;
  const inteiro = texto(modelo);
  const esquema = esquemaDoModelo(inteiro);
  if (!esquema) return null;
  const cauda = inteiro.slice(esquema.length);

  let href: string;
  if (esquema === "tel:") {
    const cru = preencher(cauda, dados, false, opcoes);
    if (cru === null) return null;
    const telefone = normalizarTelefoneParaTel(cru, opcoes.discagem);
    if (!telefone) return null;
    href = `tel:${telefone}`;
  } else {
    const cru = preencher(cauda, dados, true, opcoes);
    if (cru === null) return null;
    href = `${esquema}${cru}`;
  }

  // A régua de novo, agora sobre o que vai para o DOM.
  if (!modeloAceito(href)) return null;

  if (esquema !== "tel:") {
    // Endereço que o parser recusa (ou sem ponto no host) abriria uma aba de
    // erro: melhor o botão não existir.
    try {
      const url = new URL(href);
      if (!url.hostname.includes(".")) return null;
      // O host do clique é o host do MODELO. Os marcadores viram um texto fixo
      // para ler o host que quem configurou o funil escreveu; se a interpolação
      // mudou o host, o dado do cliente escolheu o destino.
      const doModelo = new URL(`${esquema}${cauda.replace(MARCADOR, "x")}`);
      if (url.host !== doModelo.host) return null;
    } catch {
      return null;
    }
  }
  return href;
}

/**
 * POR QUE um atalho configurado não abre.
 *
 * `endereco` = nenhum dado conserta: o modelo é recusado pela régua (esquema
 * proibido, sem destino, marcador no domínio) ou o host escrito nele não forma
 * endereço (sem ponto); `dado` = algum marcador está sem valor no
 * negócio/contato; `invalido` = nenhum marcador está vazio, mas algum dado
 * cadastrado não tem forma (telefone com menos de 8 dígitos, e-mail sem `@`);
 * `numero` = todos os marcadores têm valor, mas o `tel:` fica com menos de
 * `MINIMO_DE_DIGITOS_NO_TELEFONE` dígitos.
 *
 * A distinção não é cosmética: são consertos diferentes. `endereco` se conserta
 * em Configurações › Funis, por quem configura; `dado` se conserta no card, por
 * quem atende — e é a diferença entre "o atalho está errado" e "falta preencher
 * o cadastro". `invalido` e `numero` existem porque dizer "falta o campo" com
 * o campo preenchido manda quem atende procurar um campo vazio que não existe.
 */
export type MotivoDaIndisponibilidade = "endereco" | "dado" | "invalido" | "numero";

/** Um atalho que NÃO abre — o botão fica, desabilitado, com o motivo. */
export interface AtalhoIndisponivel {
  rotulo: string;
  icone: IconeDeAtalho;
  motivo: MotivoDaIndisponibilidade;
  /** Os marcadores do modelo que ficaram sem valor. Vazio fora de `dado`. */
  faltando: string[];
  /** Os marcadores com dado cadastrado mas sem forma. Vazio fora de `invalido`. */
  invalidos: MarcadorComValidacao[];
}

/**
 * O que a faixa desenha, na ORDEM gravada: link pronto ou botão explicado.
 *
 * Antes desta união a faixa só conhecia `AtalhoExibivel`, e o atalho sem dado
 * simplesmente não existia na tela. A issue #3487 pede o contrário — "variável
 * sem valor deixa o botão desabilitado, com a dica 'falta o campo X'" —, e o
 * produto já tem essa régua em `AbrirConversaDoLead` ("desabilitado E
 * explicado"): sumir faz o operador achar que o atalho nunca foi configurado.
 * O que NÃO se faz continua igual: nenhum `<a href>` nasce sem todos os
 * marcadores resolvidos.
 */
export type ItemDoAtalho =
  | ({ disponivel: true } & AtalhoExibivel)
  | ({ disponivel: false } & AtalhoIndisponivel);

/**
 * Os marcadores do modelo cujo dado NÃO EXISTE, em minúsculas e na ordem do
 * modelo. Dado presente mas inválido não entra aqui (ver `resolverMarcador`).
 * Lista vazia não quer dizer que o link abre — isso é `montarHref`.
 *
 * Existe separada de `montarHref` para a faixa poder DIZER o que falta: o href
 * `null` responde "não abre", não responde "falta o campo erp_id".
 */
export function marcadoresFaltantes(
  modelo: string | null | undefined,
  dados: DadosDoAtalho,
  opcoes: OpcoesDoAtalho = {},
): string[] {
  return marcadoresDoModelo(modelo).filter((chave) => {
    const r = resolverMarcador(chave, dados, opcoes);
    return r.valor === null && r.falha === "ausente";
  });
}

/**
 * A faixa INTEIRA, com o motivo de cada atalho que não abre.
 *
 * Cada item é julgado SOZINHO, de propósito: um atalho quebrado não derruba os
 * outros, e é o mesmo critério de `motivosComCategoriaDoFunil`. Item sem forma
 * de atalho (`lerAtalho` devolve `null`) continua fora: rótulo vazio ou ícone
 * inventado são jsonb sujo, não atalho que alguém configurou — e não há o que
 * dizer na tela sobre um botão sem nome.
 */
export function itensDoAtalho(
  atalhos: unknown,
  dados: DadosDoAtalho,
): ItemDoAtalho[] {
  const lista = Array.isArray(atalhos) ? atalhos : [];
  const saida: ItemDoAtalho[] = [];
  for (const item of lista.slice(0, MAX_ATALHOS)) {
    const atalho = lerAtalho(item);
    if (!atalho) continue;
    const opcoes = { discagem: atalho.discagem };
    const href = montarHref(atalho.url, dados, opcoes);
    if (href) {
      saida.push({
        disponivel: true,
        rotulo: atalho.rotulo,
        icone: atalho.icone,
        href,
        externo: !href.startsWith("tel:"),
      });
      continue;
    }
    saida.push({
      disponivel: false,
      rotulo: atalho.rotulo,
      icone: atalho.icone,
      ...motivoDeNaoAbrir(atalho.url, dados, opcoes),
    });
  }
  return saida;
}

/**
 * Por que `montarHref` devolveu `null`, julgado pelo que de fato falhou.
 *
 * `modeloAceito` sozinho não separa "endereço" de "dado": `montarHref` recusa
 * também o que a régua do modelo deixa passar. O host de um `http(s)` vem
 * inteiro do MODELO (marcador no domínio é recusado), então host sem ponto é
 * `endereco` mesmo com marcador vazio — preencher o campo não o conserta.
 * Campo vazio vem antes de campo inválido: é o primeiro conserto a fazer. E o
 * `tel:` com todos os marcadores válidos só falha por ficar curto.
 */
function motivoDeNaoAbrir(
  url: string,
  dados: DadosDoAtalho,
  opcoes: OpcoesDoAtalho,
): Pick<AtalhoIndisponivel, "motivo" | "faltando" | "invalidos"> {
  const modelo = texto(url);
  const esquema = esquemaDoModelo(modelo);
  if (!esquema || !modeloAceito(modelo) || (esquema !== "tel:" && !hostDoModeloTemPonto(modelo))) {
    return { motivo: "endereco", faltando: [], invalidos: [] };
  }
  const faltando: string[] = [];
  const invalidos: MarcadorComValidacao[] = [];
  for (const chave of marcadoresDoModelo(modelo)) {
    const r = resolverMarcador(chave, dados, opcoes);
    if (r.valor !== null) continue;
    if (r.falha === "ausente") faltando.push(chave);
    else if (!invalidos.includes(r.marcador)) invalidos.push(r.marcador);
  }
  if (faltando.length > 0) return { motivo: "dado", faltando, invalidos: [] };
  if (invalidos.length > 0) return { motivo: "invalido", faltando: [], invalidos };
  return { motivo: esquema === "tel:" ? "numero" : "endereco", faltando: [], invalidos: [] };
}

/**
 * Só o que abre — o recorte que o código antigo consumia.
 *
 * Continua existindo porque é a resposta de "tem o que desenhar?" que outros
 * pontos fazem sem querer explicar nada (a rota do resumo, por exemplo).
 */
export function atalhosParaExibir(
  atalhos: unknown,
  dados: DadosDoAtalho,
): AtalhoExibivel[] {
  const saida: AtalhoExibivel[] = [];
  for (const item of itensDoAtalho(atalhos, dados)) {
    if (!item.disponivel) continue;
    saida.push({
      rotulo: item.rotulo,
      icone: item.icone,
      href: item.href,
      externo: item.externo,
    });
  }
  return saida;
}

/**
 * Um item do jsonb → `AtalhoDoCard`, ou `null` se não tem forma de atalho.
 *
 * Não aplica a régua do modelo: quem faz isso é `modeloAceito`/`montarHref`, e
 * a tela de cadastro precisa poder LER um item recusado para mostrá-lo à pessoa
 * que vai consertá-lo (apagar o que está errado seria esconder o problema).
 */
export function lerAtalho(item: unknown): AtalhoDoCard | null {
  if (!item || typeof item !== "object") return null;
  const bruto = item as { rotulo?: unknown; icone?: unknown; url?: unknown; discagem?: unknown };
  const rotulo = texto(bruto.rotulo);
  const url = texto(bruto.url);
  if (!rotulo || rotulo.length > TAMANHO_MAXIMO_DO_ROTULO) return null;
  if (!(ICONES_DE_ATALHO as readonly string[]).includes(String(bruto.icone))) return null;
  if (!url) return null;
  const atalho: AtalhoDoCard = { rotulo, icone: bruto.icone as IconeDeAtalho, url };
  // Valor fora da lista não é erro de segurança (não vira href): volta como
  // ausente, que é o comportamento padrão. Só o que foi escolhido na tela entra.
  if ((MODOS_DE_DISCAGEM as readonly string[]).includes(String(bruto.discagem))) {
    atalho.discagem = bruto.discagem as ModoDeDiscagem;
  }
  return atalho;
}

/**
 * Os atalhos cadastrados neste funil, na ordem gravada.
 *
 * Espelha `motivosDoFunil`: é o que a tela de configuração e o leitor do cache
 * do quadro chamam. Item sem forma é descartado; item com modelo inválido FICA
 * (ver `lerAtalho`) — a diferença entre "não sei ler isto" e "isto está errado"
 * importa para quem vai consertar.
 */
export function atalhosDoFunil(settings: unknown): AtalhoDoCard[] {
  const bruto = (settings as { atalhos?: unknown } | null | undefined)?.atalhos;
  if (!Array.isArray(bruto)) return [];
  const saida: AtalhoDoCard[] = [];
  for (const item of bruto.slice(0, MAX_ATALHOS)) {
    const atalho = lerAtalho(item);
    if (atalho) saida.push(atalho);
  }
  return saida;
}

/** O host escrito no modelo `http(s)` tem ponto? Mesma leitura de `montarHref`. */
function hostDoModeloTemPonto(modelo: string): boolean {
  try {
    return new URL(modelo.replace(MARCADOR, "x")).hostname.includes(".");
  } catch {
    return false;
  }
}
