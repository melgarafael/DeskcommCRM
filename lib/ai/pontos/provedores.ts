/**
 * OS PROVEDORES QUE O SISTEMA SABE USAR — a lista que substituiu o CHECK.
 *
 * A migration 0127 removeu os três CHECKs que prendiam `provider` em
 * `anthropic|openai|google` no banco, porque eles tornavam impossível cadastrar
 * OpenRouter (ou qualquer provedor novo, ou um modelo local) e porque cada
 * provedor novo viraria uma migration. Com a coluna aberta, a garantia de que a
 * tela não oferece opção inválida passa a morar aqui.
 *
 * A defesa em profundidade continua sendo dupla, e é importante entender de
 * onde vem cada metade:
 *
 *  - **Esta lista** é o que a tela OFERECE. Ela existe para o operador não
 *    escolher algo que o sistema não sabe executar.
 *  - **O registry** (`createDefaultRegistry`) é o que EXECUTA. Um provider que
 *    chegue até ele sem entrada correspondente falha com
 *    `LlmProviderUnknownError` — erro tipado que diz o que fazer, e não uma
 *    violação de constraint que o operador leria como bug do produto.
 *
 * As duas metades precisam concordar, e é justamente esse tipo de par que este
 * repo já viu divergir em silêncio (catálogo × preço). Por isso
 * `tests/unit/provedores-x-registry.test.ts` casa uma com a outra.
 *
 * `PROVEDORES` é só quem ESCREVE texto. Provedor que só decide (o Jev) mora em
 * `PROVEDORES_DE_DECISAO`, no fim deste arquivo — e o porquê está lá.
 */

/**
 * Onde fica a empresa que recebe o dado — o que a cláusula de transferência
 * internacional do documento do operador imprime (#4520).
 *
 * O valor é REGISTRADO no catálogo, não deduzido: não existe geolocalização de
 * chamada de API que responda essa pergunta, e chutar país é pior do que dizer
 * que o provedor não declara. `"desconhecido"` é resposta de primeira classe
 * justamente por isso — o texto legal diz "não declara o país; consulte a
 * política do provedor" em vez de omitir a linha.
 *
 * `"operador"` é o provedor personalizado: o endpoint é do próprio operador, e
 * o dado não sai do servidor dele (o mesmo caso do modelo local que o roteiro
 * prevê).
 *
 * ATENÇÃO ao que este código NÃO diz: a SEDE de quem recebe o texto não é a
 * região onde ele é processado (#4588). Quem quiser a segunda pergunta usa
 * `ProvedorSuportado.paisDeclarado`; `sede` é a primeira, e `pais` é o código
 * que as superfícies imprimem (a declaração quando existe, senão a sede).
 */
export type PaisDoProvedor = "US" | "CN" | "UE" | "operador" | "desconhecido";

/**
 * País de verdade — o que a sede de uma empresa e a declaração de
 * processamento podem ser. `desconhecido`/`operador` ficam de fora: os dois
 * falam do destino do dado, e não de um país (#4588).
 */
export type PaisDaSede = Exclude<PaisDoProvedor, "desconhecido" | "operador">;

/**
 * O NOME do país como o contrato escreve — não é ISO-3166 de tela.
 *
 * Mora AQUI, e não em `lib/legal/operador.ts`, porque tem dois leitores de
 * lados opostos do servidor: a cláusula 9 (servidor) e a linha da tela
 * (`app/app/ai/_components/OndeOTextoEProcessado.tsx`, componente de cliente).
 * `operador.ts` importa `@/lib/auth/server` e `@/lib/supabase/server`; um
 * componente de cliente que importasse o mapa de lá arrastaria sessão e
 * cliente do banco para o bundle. Um mapa, dois leitores, nenhum ciclo.
 */
export const NOME_DO_PAIS: Record<Exclude<PaisDoProvedor, "desconhecido" | "operador">, string> = {
  US: "Estados Unidos",
  CN: "China",
  UE: "União Europeia",
};

/** Como a chave daquele provedor é validada e o que a tela precisa pedir. */
export interface ProvedorSuportado {
  id: string;
  /** Nome como o operador conhece. */
  rotulo: string;
  /**
   * O código que as superfícies IMPRIMEM: a declaração de processamento quando
   * ela existe (`paisDeclarado`), senão a sede registrada (`sede`), senão
   * `desconhecido`/`operador` (#4588).
   *
   * Existe porque a tela e a cláusula já o leem — e porque os dois casos
   * continuam no mesmo vocabulário fechado. Quem precisa saber QUAL dos dois é
   * lê os campos abaixo; este aqui, sozinho, não responde isso.
   */
  pais: PaisDoProvedor;
  /**
   * A SEDE registrada por este catálogo (#4588) — onde fica a empresa que
   * recebe o texto. Não é declaração sobre a região de processamento: a OpenAI
   * declara região por projeto, o Gemini não publica a lista de países da
   * Developer API e o OpenRouter escolhe o provedor por modelo, a cada chamada.
   *
   * `null` em `desconhecido`/`operador`: não há sede de terceiro a registrar.
   */
  sede: PaisDaSede | null;
  /**
   * A DECLARAÇÃO do provedor sobre onde o texto é processado (#4588) — `null`
   * quando ele não publica essa informação, que é o caso da maioria.
   *
   * Só é preenchido junto com `fonteDoPais`: país declarado sem documento
   * citável seria a mesma afirmação sem lastro que este campo existe para
   * separar da sede.
   */
  paisDeclarado: PaisDaSede | null;
  /** Uma frase sobre quando escolher este, para quem não acompanha o mercado. */
  quandoUsar: string;
  /**
   * O provedor aceita apontar para outro endpoint (é OpenAI-compatível)? É o
   * que habilita gateway próprio e, no roteiro, modelo local.
   */
  aceitaEndpointProprio: boolean;
  /** O catálogo de modelos vem de uma API pública que dá para sincronizar? */
  catalogoSincronizavel: boolean;
  /** Onde o operador pega a chave — a tela mostra o link. */
  ondePegarAChave: string;
  /**
   * Como a chave começa — vira placeholder do campo, para a pessoa reconhecer que copiou a coisa certa.
   */
  prefixoDaChave: string;
  /**
   * PROVENIÊNCIA da declaração de processamento (#4518/#4519/#4588): a URL do
   * documento público da empresa e a data em que ele foi consultado.
   *
   * `null` sempre que `paisDeclarado` é `null` — para `desconhecido`/
   * `operador`, que não têm declaração a citar, e para quem simplesmente não
   * publica a região (a maioria). Fonte não se inventa para provar um país.
   */
  fonteDoPais: { url: string; consultadoEm: string } | null;
  /**
   * POR QUE não há `paisDeclarado` — a razão, em uma frase, quando o provedor
   * não publica onde processa (#4518).
   *
   * `null` se e somente se `paisDeclarado` existe: quem declara não deve
   * motivo, e quem não declara não pode ficar calado. O `fonteDoPais: null`
   * sozinho já dizia "não há fonte"; não dizia se é porque o provedor não
   * publica, porque publica por projeto, ou porque ninguém conferiu — e a
   * diferença é a mesma entre dado ausente e dado que ninguém procurou.
   */
  motivoDaRegiaoNaoDeclarada: string | null;
  /**
   * O que acontece com o LUGAR quando o operador aponta o endpoint para outro
   * host — `null` quando o provedor não aceita endpoint próprio (#4518).
   *
   * `aceitaEndpointProprio` diz que a base URL PODE ser trocada; este campo diz
   * o que a troca faz com a pergunta "onde o texto é processado". Sem ele o
   * catálogo responderia com o país do provedor para uma chamada que, na
   * prática, sai para o host que o operador configurou — a mesma herança
   * indevida que o #4588 separou entre sede e declaração.
   */
  ondeExecutaComEndpointProprio: string | null;
}

/**
 * O LOGIN POR ASSINATURA (#1639) — vocabulário da credencial E da conversa.
 *
 * A linha em `ai_provider_credentials` deste provedor guarda um PAR DE TOKENOS
 * (access + refresh), não uma chave de API: quem a lê é o painel de conexão da
 * empresa, a renovação e o resolvedor da assinatura — nunca um leitor genérico
 * (`lib/ai/credentials.ts` recusa este provider de propósito: mandaria o JSON
 * dos tokens como se fosse chave).
 *
 * A constante mora aqui (e não em `./reserva-da-assinatura`) porque é
 * vocabulário: quem escreve e quem lê importam do mesmo lugar, sem ciclo. Ela
 * vem ANTES de `PROVEDORES` porque é dentro da lista, na entrada do provedor,
 * que este id é usado — um `const` declarado depois da lista estouraria em TDZ
 * na hora de avaliar o próprio array.
 */
export const PROVEDOR_POR_ASSINATURA = "openai-assinatura";

/**
 * O SEGUNDO LOGIN (#6056): a conta Google, pelo Cloud Code Assist.
 *
 * Mesmo desenho do `openai-assinatura` — a linha guarda um PAR DE TOKENOS, não
 * uma chave — com uma diferença de peso: o Code Assist exige o `project` da
 * conta além do token, então quem lê a linha é `login-gemini.ts`, que resolve os
 * dois. É a razão de este provedor existir em vez de reaproveitar `google`: a
 * fábrica de modelo recebe um `apiKey` só, e o projeto não cabe ali sem virar
 * string opaca atravessando log e erro.
 *
 * Fica DESLIGADO de fábrica por construção: sem `GOOGLE_CODE_ASSIST_CLIENT_ID`
 * na instalação não há app OAuth, e o painel nem oferece o botão.
 */
export const PROVEDOR_GEMINI_ASSINATURA = "google-assinatura";

/** Todo provedor cujo segredo é um par de tokenos. Um lugar só para a lista. */
export const IDS_DE_ASSINATURA = [PROVEDOR_POR_ASSINATURA, PROVEDOR_GEMINI_ASSINATURA] as const;

export type ProvedorDeAssinatura = (typeof IDS_DE_ASSINATURA)[number];

/**
 * A pergunta que a gravação, a rotação e o leitor genérico fazem.
 *
 * Existe porque o erro que importa aqui não é de tipo, é de ROTA: tratar uma
 * linha de assinatura como chave manda o JSON dos tokenos para o provedor no
 * lugar de uma credencial, e o provedor responde 401 — que a tela mostra como
 * "chave inválida", culpando a pessoa por um defeito nosso.
 */
export function ehProvedorDeAssinatura(id: string): id is ProvedorDeAssinatura {
  return (IDS_DE_ASSINATURA as readonly string[]).includes(id);
}

export const PROVEDORES = [
  {
    id: "anthropic",
    rotulo: "Anthropic (Claude)",
    // Sede da Anthropic PBC, em São Francisco — quem a cláusula 9 nomeia como
    // recebedor do dado. A região de PROCESSAMENTO da API é a do contrato do
    // operador; não há declaração de região em fonte citável, e por isso
    // `paisDeclarado` fica nulo (#4588).
    pais: "US",
    sede: "US",
    paisDeclarado: null,
    fonteDoPais: null,
    // A Anthropic não publica a região de processamento da API: o que existe é
    // o contrato de cada operador, e a política de privacidade fala em
    // suboperadores, não em país de execução.
    motivoDaRegiaoNaoDeclarada:
      "não publica a região de processamento da API; ela é a do contrato de cada operador",
    // A API é a da própria Anthropic, em `api.anthropic.com`: não há base URL
    // própria a apontar.
    ondeExecutaComEndpointProprio: null,
    quandoUsar:
      "O padrão recomendado para conversar com o cliente: é o que melhor segue instruções longas e usa as ferramentas do CRM.",
    aceitaEndpointProprio: false,
    catalogoSincronizavel: false,
    ondePegarAChave: "https://console.anthropic.com/settings/keys",
    prefixoDaChave: "sk-ant-…",
  },
  {
    id: "openai",
    rotulo: "OpenAI (GPT)",
    // OpenAI, em São Francisco. A data residency é declarada por PROJETO/REGIÃO
    // (EUA, Europa, Reino Unido, Japão…), não por API: o que se registra aqui é
    // a SEDE de quem responde, e nenhum país único há para declarar (#4588).
    pais: "US",
    sede: "US",
    paisDeclarado: null,
    fonteDoPais: null,
    // A OpenAI declara data residency por PROJETO/REGIÃO (EUA, Europa, Reino
    // Unido, Japão…), não um país único da API — por isso não há declaração a
    // registrar, e o motivo é este, não "não se sabe".
    motivoDaRegiaoNaoDeclarada:
      "declara residência de dados por projeto e região (EUA, Europa, Reino Unido, Japão), não um país único da API",
    // Com base URL própria, o texto vai para o host configurado e o país
    // registrado deixa de valer — é a execução em qualquer lugar.
    ondeExecutaComEndpointProprio:
      "vai para o host da base URL que você configurar, e o país do catálogo deixa de valer",
    quandoUsar:
      "Na configuração padrão, transcreve áudio. Para indexar material, uma chave OpenAI ou OpenRouter atende ao mesmo modelo de embedding.",
    aceitaEndpointProprio: true,
    catalogoSincronizavel: false,
    ondePegarAChave: "https://platform.openai.com/api-keys",
    prefixoDaChave: "sk-…",
  },
  {
    id: PROVEDOR_POR_ASSINATURA,
    rotulo: "OpenAI pela assinatura (ChatGPT)",
    // A assinatura é da OpenAI: mesma sede do `openai`, o dado sai para a mesma
    // empresa. A residência por projeto do `openai` é da API; para a assinatura
    // o catálogo não registra declaração de região.
    pais: "US",
    sede: "US",
    paisDeclarado: null,
    fonteDoPais: null,
    // A assinatura não publica a região da conta: o catálogo registra a sede da
    // OpenAI e nada sobre onde a inferência roda.
    motivoDaRegiaoNaoDeclarada:
      "não publica a região de processamento da conta de assinatura",
    // O endpoint é o do login da própria OpenAI (Sign in with ChatGPT), e não
    // aceita base URL alternativa.
    ondeExecutaComEndpointProprio: null,
    quandoUsar:
      "Conecte sua conta pessoal do ChatGPT dentro dos limites da assinatura; para operação em volume, prefira uma chave de API da organização. Uma chave da própria organização pode servir de reserva.",
    // A assinatura não se aponta para outro endereço nem sincroniza catálogo:
    // o endpoint é o da própria OpenAI e o modelo vem do que a conta tem.
    aceitaEndpointProprio: false,
    catalogoSincronizavel: false,
    // Não existe chave a copiar aqui: quem conecta é o painel de Credenciais
    // desta instalação (Sign in with ChatGPT por PKCE). O link aponta para o
    // serviço cuja ASSINATURA este provedor usa; catálogo e inferência SIWC
    // usam a API pública oficial em `api.openai.com`.
    ondePegarAChave: "https://chatgpt.com/",
    // Placeholder do campo de chave, que para este provedor não tem o que
    // colar: o texto já diz a recusa antes de a pessoa tentar.
    prefixoDaChave: "conectado pelo login — não se cola chave",
  },
  {
    id: PROVEDOR_GEMINI_ASSINATURA,
    rotulo: "Google pela assinatura (Gemini)",
    // A conta é do Google: mesma sede do `google`. O Code Assist não publica a
    // região de processamento da conta de assinatura, e o que se registra é a
    // sede de quem responde.
    pais: "US",
    sede: "US",
    paisDeclarado: null,
    fonteDoPais: null,
    motivoDaRegiaoNaoDeclarada:
      "não publica a região de processamento da conta de assinatura (Code Assist)",
    // O endpoint é o do Cloud Code Assist, da própria Google: não há base URL
    // alternativa a apontar.
    ondeExecutaComEndpointProprio: null,
    quandoUsar:
      "Conecta a conta Google que já tem o Gemini no Code Assist. NÃO é o Google AI Pro do aplicativo: aquela assinatura é da conversa no site do Gemini, e a cota de API continua sendo a chave do AI Studio. Para operação em volume, prefira a chave de API.",
    // Sem endpoint próprio e sem catálogo sincronizável: o modelo vem do que a
    // conta enxerga, e quem lista é o próprio Code Assist.
    aceitaEndpointProprio: false,
    catalogoSincronizavel: false,
    // O link é o serviço cuja CONTA este provedor usa; o login em si acontece
    // no painel de Credenciais desta instalação (OAuth com o app do operador).
    ondePegarAChave: "https://codeassist.google.com/",
    prefixoDaChave: "conectado pelo login — não se cola chave",
  },
  {
    id: "google",
    rotulo: "Google (Gemini)",
    // Google LLC, em Mountain View. A Gemini Developer API não publica a lista
    // de países de processamento (região explícita só no Vertex AI, que não é o
    // caminho desta chave): o que se registra é a SEDE, não uma declaração
    // (#4588).
    pais: "US",
    sede: "US",
    paisDeclarado: null,
    fonteDoPais: null,
    // A Gemini Developer API não publica a lista de países de processamento; a
    // região explícita existe só no Vertex AI, que não é o caminho desta chave.
    motivoDaRegiaoNaoDeclarada:
      "não publica a lista de países da Gemini Developer API; a região explícita só existe no Vertex AI",
    ondeExecutaComEndpointProprio: null,
    quandoUsar:
      "Alternativa com contexto muito longo e custo baixo para tarefas de classificação.",
    aceitaEndpointProprio: false,
    catalogoSincronizavel: false,
    ondePegarAChave: "https://aistudio.google.com/apikey",
    prefixoDaChave: "AIza…",
  },
  {
    id: "openrouter",
    rotulo: "OpenRouter",
    // OpenRouter, Inc., nos Estados Unidos. O roteamento escolhe o provedor por
    // MODELO, então onde o texto é processado varia a cada chamada — o que se
    // registra é a SEDE de quem responde a API, não a região de processamento
    // (#4588).
    pais: "US",
    sede: "US",
    paisDeclarado: null,
    fonteDoPais: null,
    // O roteamento escolhe o provedor por MODELO, a cada chamada: não existe um
    // país único a declarar, e a variação é a resposta — não a ausência dela.
    motivoDaRegiaoNaoDeclarada:
      "escolhe o provedor por modelo a cada chamada, então a região varia e não há país único",
    // Com base URL própria o roteamento do OpenRouter deixa de valer.
    ondeExecutaComEndpointProprio:
      "vai para o host da base URL que você configurar, e o roteamento do OpenRouter deixa de valer",
    quandoUsar:
      "Uma chave só dá acesso a centenas de modelos de dezenas de fabricantes, inclusive os gratuitos. É o caminho mais simples para experimentar sem abrir conta em cada provedor.",
    aceitaEndpointProprio: true,
    catalogoSincronizavel: true,
    ondePegarAChave: "https://openrouter.ai/keys",
    prefixoDaChave: "sk-or-…",
  },
  {
    id: "deepseek",
    rotulo: "DeepSeek",
    // DeepSeek (Hangzhou DeepSeek Artificial Intelligence), na China. A política
    // de privacidade da própria empresa declara, em letra, que processa e
    // armazena os dados pessoais na República Popular da China — é o único do
    // catálogo com FONTE por provedor, e a URL é dela. Aqui as duas perguntas
    // do #4588 caem no mesmo país: sede em Hangzhou e declaração de
    // processamento na China.
    pais: "CN",
    sede: "CN",
    paisDeclarado: "CN",
    fonteDoPais: {
      url: "https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html",
      consultadoEm: "2026-11-12",
    },
    // Declaração existe: não há motivo de ausência a registrar.
    motivoDaRegiaoNaoDeclarada: null,
    // Com base URL própria, a declaração da DeepSeek sobre a China descreve o
    // endpoint DELA, não o host que o operador apontar.
    ondeExecutaComEndpointProprio:
      "vai para o host da base URL que você configurar, e a declaração da DeepSeek sobre a China deixa de valer",
    quandoUsar:
      "Muito barata e desconta sozinha o trecho repetido da conversa, sem você configurar nada — o custo cai para quem atende com um roteiro que não muda.",
    aceitaEndpointProprio: true,
    catalogoSincronizavel: true,
    ondePegarAChave: "https://platform.deepseek.com/api_keys",
    prefixoDaChave: "sk-…",
  },
  {
    id: "requesty",
    rotulo: "Requesty",
    // NÃO DECLARADO, e de propósito: a Requesty oferece manter o tráfego na
    // Europa (`quandoUsar` acima), mas o país da empresa que responde a API
    // não está numa fonte que este repo possa citar com data. O documento diz
    // "não declara o país; consulte a política do provedor" em vez de inventar
    // uma sede — a cláusula 9 é assinada por quem opera.
    pais: "desconhecido",
    sede: null,
    paisDeclarado: null,
    fonteDoPais: null,
    // Nem sede nem declaração: a empresa não publica, em fonte que este repo
    // possa citar com data, o país de onde responde a API.
    motivoDaRegiaoNaoDeclarada:
      "não publica, em fonte citável, o país de onde responde a API; oferece manter o tráfego na Europa por configuração",
    ondeExecutaComEndpointProprio:
      "vai para o host da base URL que você configurar, e a opção de manter o tráfego na Europa deixa de valer",
    quandoUsar:
      "Uma chave só para centenas de modelos de vários fabricantes, com a opção de manter o tráfego na Europa. Bom para comparar modelos sem abrir conta em cada provedor.",
    aceitaEndpointProprio: true,
    catalogoSincronizavel: true,
    ondePegarAChave: "https://app.requesty.ai/api-keys",
    prefixoDaChave: "rqsty-…",
  },
  {
    id: "aimlapi",
    rotulo: "AI/ML API",
    // NÃO DECLARADO: a AI/ML API escolhe o provedor de origem por MODELO, como a
    // OpenRouter, e este repo não tem fonte citável com data para a sede da
    // empresa nem para uma região de processamento. O documento diz "não
    // declara o país; consulte a política do provedor" em vez de chutar.
    pais: "desconhecido",
    sede: null,
    paisDeclarado: null,
    fonteDoPais: null,
    motivoDaRegiaoNaoDeclarada:
      "escolhe o provedor de origem por modelo e não publica, em fonte citável, o país de onde responde a API",
    // Endpoint fixo em `api.aimlapi.com`: não há base URL própria a apontar.
    ondeExecutaComEndpointProprio: null,
    quandoUsar:
      "Uma chave só para centenas de modelos de chat de vários fabricantes (OpenAI, Anthropic, Google, DeepSeek e outros), com cobrança por uso numa conta só. Bom para comparar modelos sem abrir conta em cada provedor.",
    aceitaEndpointProprio: false,
    catalogoSincronizavel: true,
    ondePegarAChave: "https://aimlapi.com/app/keys",
    prefixoDaChave: "a1b2c3…",
  },
  {
    id: "custom",
    rotulo: "Provedor personalizado (compatível com OpenAI)",
    // O endpoint é do próprio operador (gateway, LiteLLM, proxy corporativo):
    // não há terceiro a nomear, e o dado fica no servidor dele.
    pais: "operador",
    sede: null,
    paisDeclarado: null,
    fonteDoPais: null,
    // Não há terceiro cujo país registrar: quem recebe o texto é o próprio
    // operador, e o lugar é o servidor dele.
    motivoDaRegiaoNaoDeclarada:
      "o endpoint é do próprio operador: não há terceiro cujo país registrar",
    ondeExecutaComEndpointProprio:
      "é o próprio endpoint do operador: o texto fica onde o servidor dele estiver, e o CRM não sabe onde é",
    quandoUsar:
      "Endpoint seu que fala a API da OpenAI — OmniRouter, 9Router, LiteLLM hospedado ou proxy corporativo, num endereço público. Você informa o endereço (base URL) e a chave, e o CRM conversa com ele como conversa com a OpenAI.",
    aceitaEndpointProprio: true,
    catalogoSincronizavel: false,
    // O provedor personalizado NÃO tem portal de chave — quem emite a chave é
    // o gateway do próprio operador. O valor fica só porque o tipo exige um
    // endereço para os outros; o diálogo esconde o link "Onde pegar a chave"
    // quando este provedor está escolhido, e a página que explica o recurso é
    // `docs/features/provedor-personalizado.md`. TLD `.example` de propósito:
    // é o reservado para documentação (RFC 2606/6761), que a catraca de marca
    // não trata como host de terceiro — e o link não é clicável, é escondido.
    ondePegarAChave: "https://docs.example/provedor-personalizado",
    prefixoDaChave: "sk-…",
  },
] as const satisfies readonly ProvedorSuportado[];
// `as const satisfies` e não anotação de tipo: a anotação apagaria os literais
// e `Provider` viraria `string`, deixando o compilador aceitar qualquer texto
// como provedor — que é exatamente a garantia que esta lista existe para dar.

/**
 * Só os ids, na forma que o `z.enum` exige (tupla não-vazia de literais).
 *
 * Existe para os pontos de ESCRITA derivarem daqui em vez de repetir a lista:
 * a rota de credenciais, o schema de versão do agente e o diálogo da tela
 * tinham cada um a sua cópia, e quando a 0127 abriu o banco para a OpenRouter
 * as três continuaram recusando — o produto oferecia um provedor que não tinha
 * como ser cadastrado.
 */
export const IDS_DE_PROVEDOR = PROVEDORES.map((p) => p.id) as unknown as readonly [
  (typeof PROVEDORES)[number]["id"],
  ...(typeof PROVEDORES)[number]["id"][],
];

export const PROVEDOR_POR_ID: ReadonlyMap<string, ProvedorSuportado> = new Map(
  PROVEDORES.map((p) => [p.id, p]),
);

export function ehProvedorSuportado(id: string): boolean {
  return PROVEDOR_POR_ID.has(id);
}

/**
 * OS PROVEDORES QUE TÊM CHAVE MAS NÃO CONVERSAM — lista IRMÃ, não um campo.
 *
 * O Jev devolve decisão tipada (nota, escolha, sim/não), nunca texto. Se ele
 * entrasse em `PROVEDORES`, os doze consumidores de "quem escreve" (seletor do
 * agente, "Qual você contratou" do onboarding, Modelo padrão da empresa,
 * seletor de cada ponto) o ofereceriam como cérebro do atendimento, e todo
 * turno morreria em `LlmProviderUnknownError`.
 *
 * Por isso a separação é por LISTA e não por um campo `natureza` na lista
 * única: um consumidor NOVO de `PROVEDORES` simplesmente não vê o Jev, que é o
 * lado seguro. Quem precisa dele — só as superfícies de CHAVE — pede a união
 * explicitamente, e `tests/unit/provedores-de-decisao-catraca.test.ts` cobra
 * que ninguém mais a peça.
 */
export const PROVEDORES_DE_DECISAO = [
  {
    id: "typesafe",
    rotulo: "Jev (TypeSafe AI)",
    // A mesma empresa que a política de privacidade já nomeia: TypeSafe AI, nos
    // Estados Unidos. É a SEDE registrada pelo catálogo; sobre a região de
    // processamento não há declaração citável (#4588).
    pais: "US",
    sede: "US",
    paisDeclarado: null,
    fonteDoPais: null,
    // A TypeSafe AI não publica a região de processamento do Jev; registra-se a
    // sede da empresa, e nada além dela.
    motivoDaRegiaoNaoDeclarada:
      "não publica a região de processamento do serviço de decisão",
    // A chamada é a da API da TypeSafe: não aceita base URL própria.
    ondeExecutaComEndpointProprio: null,
    quandoUsar:
      "Não conversa com o cliente: toma decisões rápidas e baratas — como perceber se o cliente está irritado — geralmente em menos de um segundo. Trabalha junto com a sua IA principal.",
    aceitaEndpointProprio: false,
    catalogoSincronizavel: false,
    ondePegarAChave: "https://console.typesafe.ai/keys",
    prefixoDaChave: "apikey_…",
  },
] as const satisfies readonly ProvedorSuportado[];

export const IDS_DE_PROVEDOR_DE_DECISAO = PROVEDORES_DE_DECISAO.map(
  (p) => p.id,
) as unknown as readonly [
  (typeof PROVEDORES_DE_DECISAO)[number]["id"],
  ...(typeof PROVEDORES_DE_DECISAO)[number]["id"][],
];

/** Tudo o que tem chave cadastrável: a tela de Credenciais e a rota dela. */
export const PROVEDORES_COM_CHAVE = [...PROVEDORES, ...PROVEDORES_DE_DECISAO] as const;

/**
 * O LOGIN POR ASSINATURA — por que esta entrada fica em `PROVEDORES_COM_CHAVE`
 * embora não se pareça com uma chave.
 *
 * `PROVEDORES_COM_CHAVE` é a união das duas listas (`tests/unit/provedores-de-decisao-catraca.test.ts`
 * cobra que seja exatamente elas), e a assinatura entrou em `PROVEDORES`
 * porque o seletor do agente, o padrão da empresa e o validador de escrita
 * derivam de lá: é a lista de quem CONVERSA, e este provedor conversa.
 *
 * O que NÃO mudou: colar o par de tokens como chave continua sendo o erro que
 * este provider existe para não cometer — quem lê a linha é o painel de
 * conexão, a renovação e `resolveOrgLlmConfig` (um leitor genérico mandaria o
 * JSON dos tokens no lugar da chave), e `validateProviderKey` devolve recusa
 * explicando que a credencial nasce pelo login.
 */
export type ProvedorComChave =
  | (typeof PROVEDORES_COM_CHAVE)[number]["id"]
  | typeof PROVEDOR_POR_ASSINATURA;

export const IDS_COM_CHAVE = PROVEDORES_COM_CHAVE.map((p) => p.id) as unknown as readonly [
  ProvedorComChave,
  ...ProvedorComChave[],
];

export function ehProvedorDeDecisao(id: string): boolean {
  return (IDS_DE_PROVEDOR_DE_DECISAO as readonly string[]).includes(id);
}

/**
 * O nome de gente de qualquer provedor que aparece numa execução, inclusive o
 * Jev. Devolve só o rótulo, e não a lista: quem precisa NOMEAR (a tela de
 * Execuções) não pede a união, e a catraca continua valendo só para CHAVE.
 */
export function rotuloDoProvedor(id: string): string | undefined {
  return PROVEDORES_COM_CHAVE.find((p) => p.id === id)?.rotulo;
}
