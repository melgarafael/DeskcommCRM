/**
 * OS PONTOS DO SISTEMA QUE USAM IA — a lista única.
 *
 * ## Por que este arquivo existe
 *
 * O DeskcommCRM chama modelo de linguagem em vários lugares — quantos, quem
 * responde é `PONTOS_DE_IA.length`, não esta frase. Até aqui, QUAL modelo
 * cada um usava estava espalhado por três pilhas que não se falavam
 * (`runModelCall` com BYOK por org, `lib/ai/gateway.ts` por variável de
 * ambiente, `lib/ai/runtime/agent.ts` com um terceiro `switch`) e por sete
 * variáveis de ambiente. Não havia lugar nenhum onde a pergunta "quem usa IA
 * aqui, e com qual chave?" tivesse resposta.
 *
 * A consequência não era teórica. Três casos medidos neste repo:
 *
 *  - Um tenant com Anthropic como padrão e um agente publicado em OpenAI
 *    mandava `gpt-5-mini` para o endpoint da Anthropic; o turno inteiro morria
 *    antes de o agente responder, e a tela não mostrava nada
 *    (`lib/agent-engine/agent/aux-model-args.ts`).
 *  - A transcrição de áudio recebia a chave da Anthropic — o Whisper é da
 *    OpenAI — e recusava toda tentativa, com a chave certa no `.env`
 *    (`workers/media-derive-worker.ts`).
 *  - A descrição de imagem usa o modelo de conversa da organização; se ele não
 *    enxerga imagem, a descrição volta vazia e ninguém é avisado
 *    (`workers/media-derive-worker.ts`).
 *
 * Os três têm a mesma forma: uma escolha de modelo feita longe de quem sofre a
 * consequência, sem superfície para configurar e sem rastro para diagnosticar.
 *
 * ## O que este registro é (e o que não é)
 *
 * É a fonte de verdade de QUAIS pontos existem, o que cada um faz em português
 * de gente, e QUE CAPACIDADE o modelo escolhido precisa ter. Não é onde a
 * escolha mora: a escolha é por organização e vive no banco
 * (`ai_purpose_bindings`). Este arquivo é o catálogo contra o qual essa escolha
 * é validada.
 *
 * Ele alimenta três consumidores: a tela de provedores (`/app/ai/providers`), a
 * tela de execuções (`/app/ai/runs`) e a validação de compatibilidade que
 * impede escolher um modelo sem ferramentas para o ponto que precisa delas.
 *
 * ## A regra que o mantém honesto
 *
 * `tests/unit/pontos-de-ia-completude.test.ts` varre o código e reprova nos
 * dois sentidos: ponto que o código chama e não está aqui (ponto oculto, o
 * problema original), e ponto que está aqui e nenhum código chama (botão que
 * não controla nada, que é pior — gasta a confiança do operador numa tela que
 * mente). Ao adicionar uma chamada de modelo nova, este arquivo entra no mesmo
 * commit.
 *
 * ## Granularidade: por que um ponto por chamada, e não por grupo
 *
 * A tela agrupa por papel para não assustar quem não é engenheiro, mas o
 * registro — e o binding no banco — é por PONTO. Isso não é rigor gratuito: o
 * roteiro do produto prevê modelos locais, e um modelo local pequeno só é
 * confiável quando é especialista em uma tarefa só. Agrupar no armazenamento
 * fecharia essa porta; agrupar só na exibição a mantém aberta.
 */

/** O papel que o ponto cumpre — é como a tela agrupa, para quem não é engenheiro. */
export type PapelDeIa =
  | "atender"
  | "entender"
  | "proteger"
  | "lembrar"
  | "perceber"
  | "melhorar";

export const PAPEIS: Record<PapelDeIa, { rotulo: string; explicacao: string }> = {
  atender: {
    rotulo: "Atender o cliente",
    explicacao: "Escrever o que o cliente lê e agir no funil durante a conversa.",
  },
  entender: {
    rotulo: "Entender a conversa",
    explicacao: "Ler o que chegou e decidir o que aquilo significa para o negócio.",
  },
  proteger: {
    rotulo: "Proteger a operação",
    explicacao: "Barrar manipulação e promessa que a empresa não pode cumprir.",
  },
  lembrar: {
    rotulo: "Lembrar e buscar",
    explicacao: "Guardar o essencial da conversa e achar o material certo do seu negócio.",
  },
  perceber: {
    rotulo: "Ver e ouvir",
    explicacao: "Transformar áudio, imagem e vídeo do cliente em texto que o agente entende.",
  },
  melhorar: {
    rotulo: "Melhorar e testar",
    explicacao: "Avaliar o próprio desempenho e conferir se a configuração está de pé.",
  },
};

/**
 * O que o modelo escolhido precisa saber fazer. Campo ausente = não exige.
 *
 * É o que transforma o painel de "lista de nomes bonitos" em guarda real: o
 * catálogo da OpenRouter declara `tools` em `supported_parameters` e as
 * modalidades em `architecture.input_modalities`, então a compatibilidade é
 * checada com dado do provedor, não com uma tabela nossa que envelhece.
 */
export interface CapacidadeExigida {
  /** Chamar ferramentas. Sem isso o ponto não cria lead nem move o funil. */
  tools?: boolean;
  /** Ler imagem. */
  imagem?: boolean;
  /** Transcrever áudio. */
  audio?: boolean;
  /** É embedding, e o vetor precisa ter exatamente esta dimensão. */
  embeddingDims?: number;
}

/**
 * Onde o ponto grava telemetria hoje. `nenhum` é dívida — ver Frente 2.
 *
 * `ai_invocations` NÃO está aqui de propósito: a migration 0130 a depreciou e
 * `lib/ai/log-invocation.ts` passou a gravar em `llm_calls`. Enquanto o valor
 * existia no tipo, três pontos continuaram declarando-o e o registro — o
 * artefato que existe para responder "quem usa IA aqui, e onde isso fica
 * registrado" — apontava para uma tabela que ninguém mais escreve. Tirá-lo do
 * union é o que faz o `tsc` reprovar a volta, em vez de depender de alguém
 * reparar.
 */
export type DestinoDeTelemetria =
  | "llm_calls"
  | "ai_agent_runs"
  | "nenhum";

export interface PontoDeIa {
  /** Casa com o `purpose` passado ao seam, ou com o id do ponto fora dele. */
  id: string;
  /** Nome curto na tela. */
  rotulo: string;
  /** O que faz, para quem não é engenheiro. */
  oQueFaz: string;
  papel: PapelDeIa;
  exige: CapacidadeExigida;
  /** Arquivo que emite a chamada — auditável pelo teste de completude. */
  emissor: string;
  /**
   * O que o USUÁRIO vê quando este ponto falha. É a coluna que faz a tela de
   * execuções responder "por que falhou" a quem não lê mensagem de erro —
   * escrita em consequência de negócio, nunca em jargão.
   */
  sintomaDeFalha: string;
  /**
   * Ponto que NÃO aceita troca de modelo, com a razão por escrito. A tela
   * mostra o cadeado junto da razão: sem ela, o operador conclui que o produto
   * é limitado, em vez de entender que a troca quebraria algo em silêncio.
   */
  /**
   * Ponto que o produto resolve sozinho — a escolha do painel não se aplica.
   *
   * `usa` diz o que ele de fato chama, em par fechado: serve para o que NÃO
   * tem degrau. `escada` é o caso contrário — o ponto não tem resposta própria,
   * e o resolvedor devolve o degrau que quem chamou decidiu
   * (`entrada.transcricao`). Marcar `escada` é o que impede a tela de voltar a
   * anunciar um `whisper-1` fixo para quem transcreve pelo modelo de conversa
   * da organização (#2190).
   *
   * `opcoes`, quando presente, é o menu FECHADO de serviços entre os quais o
   * painel deixa escolher — fechado porque o ponto não fala a API de chat. Com
   * `escada`, o menu só escolhe o degrau 0 dela (ver `escada-de-transcricao.ts`);
   * a escolha grava em `ai_purpose_bindings` como qualquer outra. A PRIMEIRA
   * opção é a padrão: é nela que o painel abre quando o efetivo não casa com
   * nenhuma (`CartaoDoPonto`).
   */
  fixo?: {
    razao: string;
    usa?: { provider: string; modelId: string };
    escada?: "transcricao";
    /**
     * `modeloLivre` (#4713): a opção aceita QUALQUER `model_id` daquele
     * provedor, e o `modelId` declarado é só o valor inicial da tela. Existe
     * para o serviço compatível com OpenAI do ponto de transcrição: o modelo
     * de um gateway (Groq, 9Router, LiteLLM) não está no catálogo daqui, então
     * um menu de par fechado não teria como oferecê-lo.
     */
    opcoes?: readonly { provider: string; modelId: string; rotulo: string; modeloLivre?: boolean }[];
  };
  registraEm: DestinoDeTelemetria;
  /**
   * O ponto sabe ser decidido pelo Jev (`lib/ai/decisao/`), que devolve decisão
   * tipada em vez de texto. Só marque o ponto que TEM chamador do Jev:
   * `tests/unit/pontos-de-ia-decisao-rapida.test.ts` cobra os dois lados, porque
   * ponto marcado sem chamador é botão que não controla nada.
   */
  decisaoRapida?: {
    primitiva: "score" | "choice" | "noul";
    /** O que o Jev faz neste ponto, para quem não é engenheiro. Vai à tela. */
    oQueOJevFaz: string;
  };
}

/**
 * O menu dos dois pontos de embedding. O MODELO é o mesmo nas opções — é o pin
 * de contrato de `lib/ai/embeddings/chave.ts` —, então escolher aqui muda QUEM
 * calcula, nunca o mapa: nada precisa ser reindexado. O endereço do serviço
 * compatível sai da credencial `custom`, que já o exige no cadastro.
 */
const OPCOES_DE_EMBEDDING = [
  { provider: "openai", modelId: "text-embedding-3-small", rotulo: "Automático" },
  { provider: "custom", modelId: "text-embedding-3-small", rotulo: "Serviço compatível com OpenAI" },
] as const;

/**
 * Ids dos dois pontos que gravam em `llm_calls` FORA do seam, por insert direto
 * do worker de mídia — constante, para o `purpose` gravado e o id daqui não
 * divergirem (a tela de Execuções rotula a linha pelo id). As entradas abaixo
 * seguem com o id LITERAL, porque testes ancoram o recorte do ponto nele;
 * `midia-grava-custo-em-llm-calls` confere que cada constante casa com uma entrada.
 */
export const PONTO_TRANSCRICAO_DE_AUDIO = "transcricao_de_audio";
export const PONTO_VISAO_DE_IMAGEM = "visao_de_imagem";

export const PONTOS_DE_IA: readonly PontoDeIa[] = [
  {
    id: "agent_preview",
    rotulo: "Testar ou revisar resposta",
    oQueFaz: "Prepara uma resposta com a versão e o conhecimento do agente, sem aplicar alterações ao cliente.",
    papel: "atender",
    exige: {tools:true,imagem:true},
    emissor: "lib/agent-engine/agent/inbound-turn.ts",
    sintomaDeFalha: "O teste ou a sugestão não consegue preparar a resposta para revisão.",
    registraEm: "llm_calls",
  },
  // ─────────────────────────── Atender o cliente ───────────────────────────
  {
    id: "agent_turn",
    rotulo: "Responder o cliente",
    oQueFaz:
      "Escreve a resposta que o cliente lê no WhatsApp, consultando o material do seu negócio e usando as ferramentas do CRM.",
    papel: "atender",
    exige: { tools: true, imagem: true },
    emissor: "lib/agent-engine/agent/inbound-turn.ts",
    sintomaDeFalha:
      "O cliente manda mensagem e ninguém responde. A conversa fica parada na Caixa de entrada sem aviso.",
    registraEm: "llm_calls",
  },
  {
    // ═══ POR QUE O FOLLOW-UP TEM PONTO PRÓPRIO, separado de `agent_turn` ═══
    //
    // O mesmo turno do agente (`executarTurnoDoAgente`, em `inbound-turn.ts`)
    // roda em dois tipos de trabalho que custam e exigem coisas diferentes:
    //
    //  - `inbound_turn` RESPONDE quem escreveu. É ali que o agente opera o CRM
    //    de verdade — move etapa, grava o pedido —, e o modelo é a
    //    personalidade dele: fica na versão publicada (`agent_turn`).
    //  - `followup_turn` RETOMA quem parou de responder — o passo de IA de um
    //    fluxo de follow-up, ou o retorno que o próprio agente combinou. Não há
    //    pergunta nova do cliente: o trabalho é quase só escrever.
    //
    // Medido numa instalação real (30/09–02/10/2026): os follow-ups eram 31%
    // do gasto do agente (162 turnos, 3,7¢ cada no modelo da versão publicada).
    // Comparados em 42 turnos reais, um modelo barato escreveu bem as retomadas
    // e NÃO operou o CRM (não moveu etapa nem guardou pedido) — então trocar o
    // modelo do agente inteiro custaria o funil. Trocar só aqui, não.
    //
    // A escolha mora no painel, mas SEM escolha nada muda: vale o modelo da
    // versão publicada, como antes deste ponto existir
    // (`PONTOS_DO_AGENTE_COM_ESCOLHA_NO_PAINEL`, em `resolver.ts`). Exige
    // ferramentas como `agent_turn`, porque o turno é o mesmo e as ferramentas
    // do CRM continuam na mão do modelo — a catraca recusa o modelo que não as
    // sabe usar.
    id: "followup_turn",
    rotulo: "Escrever o follow-up",
    oQueFaz:
      "Escreve as mensagens que o agente manda sozinho quando o cliente para de responder: os passos de IA dos fluxos de follow-up e os retornos que ele mesmo combinou. Sem escolha aqui, usa o modelo da versão publicada do agente.",
    papel: "atender",
    exige: { tools: true, imagem: true },
    emissor: "lib/agent-engine/agent/inbound-turn.ts",
    sintomaDeFalha:
      "O follow-up não sai: o cliente que parou de responder não recebe a retomada, e o fluxo fica parado no passo da mensagem.",
    registraEm: "llm_calls",
  },
  {
    id: "operator_turn",
    rotulo: "Trabalhar o funil",
    oQueFaz:
      "Cria o lead, move de etapa e registra o que ficou combinado, enquanto a conversa acontece.",
    papel: "atender",
    exige: { tools: true },
    emissor: "lib/agent-engine/agent/operator-turn.ts",
    sintomaDeFalha:
      "O cliente é atendido normalmente, mas nada aparece no funil — nenhum lead criado, nenhuma etapa movida.",
    registraEm: "llm_calls",
  },
  {
    id: "automation_ai_message",
    rotulo: "Abordar quem preencheu o formulário",
    oQueFaz:
      "Escreve a primeira mensagem para quem acabou de preencher um formulário, usando os campos que a pessoa respondeu e a orientação que você deu na automação.",
    papel: "atender",
    // Sem tools: o texto vem e quem envia é a automação, com janela de horário
    // e opt-out. Dar `send_message` ao modelo faria dele o remetente.
    exige: {},
    emissor: "lib/agent-engine/agent/abordagem-de-formulario.ts",
    sintomaDeFalha:
      "O lead entra pelo formulário, a automação roda, e a mensagem de abordagem nunca é escrita — o contato fica no funil sem ninguém falar com ele.",
    registraEm: "llm_calls",
  },
  {
    id: "prospecting_agent_setup_chat",
    rotulo: "Montar agente por conversa",
    oQueFaz: "Conversa com o administrador e prepara uma proposta de agente para uma campanha. A criação depende da confirmação no resumo.",
    papel: "melhorar",
    exige: {},
    emissor: "lib/prospecting/agent-chat.ts",
    sintomaDeFalha: "A conversa de configuração mostra um erro e preserva o que foi escrito; nenhum agente é criado.",
    registraEm: "llm_calls",
  },
  {
    id: "draft_suggestion",
    rotulo: "Sugerir resposta ao atendente",
    oQueFaz:
      "Escreve um rascunho de resposta para o atendente humano revisar antes de enviar.",
    papel: "atender",
    exige: {},
    emissor: "lib/agent-engine/agent/draft-reply.ts",
    sintomaDeFalha:
      "O botão de sugerir resposta não traz nada, e o atendente escreve do zero sem saber por quê.",
    registraEm: "llm_calls",
  },
  {
    id: "gerencial_chat",
    rotulo: "Consultar indicadores com assistente",
    oQueFaz: "Explica oportunidades e números consultados na organização, sem alterar registros.",
    papel: "melhorar",
    exige: { tools: true },
    emissor: "lib/assistente-gerencial/modelo.ts",
    sintomaDeFalha: "O assistente avisa que não conseguiu consultar os indicadores da empresa.",
    registraEm: "llm_calls",
  },
  {
    id: "gerencial_followup",
    rotulo: "Sugerir fluxo de follow-up com IA",
    oQueFaz: "Transforma uma descrição em rascunho de follow-up para revisão humana.",
    papel: "melhorar",
    exige: { tools: true },
    emissor: "lib/assistente-gerencial/modelo.ts",
    sintomaDeFalha: "O editor não recebe a sugestão; o rascunho existente permanece intacto.",
    registraEm: "llm_calls",
  },
  {
    id: "gerencial_automacao",
    rotulo: "Sugerir automação com IA",
    oQueFaz:
      "Transforma uma instrução em alterações no rascunho de uma automação, sempre sujeitas à revisão humana.",
    papel: "melhorar",
    exige: { tools: true },
    emissor: "lib/assistente-gerencial/modelo.ts",
    sintomaDeFalha:
      "O editor preserva o rascunho atual e informa que a sugestão não pôde ser preparada.",
    registraEm: "llm_calls",
  },
  {
    id: "proposal_assistant",
    rotulo: "Ajustar proposta por instrução",
    oQueFaz:
      "Interpreta um pedido curto ('baixa 10% e tira a hospedagem') e monta as mudanças na proposta comercial, para uma pessoa revisar antes de aplicar.",
    papel: "atender",
    exige: { tools: true },
    emissor: "lib/propostas/assistente.ts",
    sintomaDeFalha:
      "O botão de ajustar a proposta por instrução não devolve nenhuma mudança, e quem está editando precisa mexer campo por campo à mão.",
    registraEm: "llm_calls",
  },
  {
    id: "proposal_fill_from_conversation",
    rotulo: "Preencher proposta com a conversa",
    oQueFaz:
      "Lê a conversa com o cliente e sugere valores para os campos que faltam preencher no documento da proposta, para uma pessoa revisar e confirmar campo por campo.",
    papel: "atender",
    exige: { tools: true },
    emissor: "lib/propostas/preencher-com-conversa.ts",
    sintomaDeFalha:
      "O botão 'Preencher com a conversa' não sugere nada, e quem revisa preenche cada campo lendo a conversa manualmente.",
    registraEm: "llm_calls",
  },
  {
    id: "proposal_template_import",
    rotulo: "Transformar proposta da empresa em modelo",
    oQueFaz:
      "Lê a proposta que a empresa já usa (PDF ou texto) e a divide em seções de modelo, trocando os dados de um cliente específico por campos preenchíveis, para uma pessoa revisar antes de salvar.",
    papel: "atender",
    exige: { tools: true },
    emissor: "lib/propostas/modelos/importar.ts",
    sintomaDeFalha:
      "O botão de criar modelo a partir de um arquivo não devolve nada, e a pessoa monta o modelo seção por seção à mão.",
    registraEm: "llm_calls",
  },
  {
    id: "bot_respond",
    rotulo: "Responder (motor antigo)",
    oQueFaz:
      "Caminho de resposta anterior ao motor de agentes atual, mantido para instalações que ainda o usam.",
    papel: "atender",
    exige: {},
    emissor: "workers/ai-response-worker.ts",
    sintomaDeFalha:
      "Nas instalações que ainda dependem dele, o cliente fica sem resposta e a conversa não avança.",
    registraEm: "llm_calls",
  },

  // ────────────────────────── Entender a conversa ──────────────────────────
  {
    id: "intent_router",
    rotulo: "Escolher qual agente atende",
    oQueFaz:
      "Lê a mensagem que chegou e decide qual dos seus agentes deve pegar aquela conversa.",
    papel: "entender",
    exige: {},
    emissor: "lib/agent-engine/agent/intent-classifier.ts",
    sintomaDeFalha:
      "A conversa cai sempre no mesmo agente, ou em nenhum — como se os roteadores que você configurou não existissem.",
    registraEm: "llm_calls",
    decisaoRapida: {
      primitiva: "choice",
      oQueOJevFaz:
        "Lê a última mensagem do cliente, sozinha, e escolhe entre as intenções do seu roteador qual agente deve atender.",
    },
  },
  {
    id: "stage_classifier",
    rotulo: "Identificar a etapa do lead",
    oQueFaz:
      "Lê a conversa e sugere em que etapa do funil aquele cliente está de verdade.",
    papel: "entender",
    exige: {},
    emissor: "lib/agent-engine/agent/stage-classifier.ts",
    sintomaDeFalha:
      "Os leads param de andar sozinhos pelo funil e ficam todos na etapa em que entraram.",
    registraEm: "llm_calls",
  },
  {
    id: "case_chat",
    rotulo: "Conversar sobre o caso com a equipe",
    oQueFaz:
      "Responde às perguntas de quem vai decidir um caso: lê o caso, o que a equipe já decidiu e a " +
      "conversa com o cliente, e explica em português. Nunca fala com o cliente nem mexe no caso.",
    papel: "entender",
    // `exige: {}` porque o ponto roda SEM FERRAMENTA NENHUMA: o servidor monta o
    // contexto inteiro antes de chamar o modelo. Ferramenta de leitura
    // alcançaria outros casos e outros contatos da organização; ferramenta de
    // efeito faria a consulta virar ação. Sem exigência, qualquer modelo barato
    // serve — e a tela não recusa a escolha por falta de ferramentas.
    exige: {},
    emissor: "lib/agent-engine/agent/conversa-do-caso.ts",
    sintomaDeFalha:
      "Quem vai decidir o caso pergunta e não recebe resposta — decide sem o contexto, ou larga o caso na fila.",
    registraEm: "llm_calls",
  },
  {
    id: "sentiment_classify",
    rotulo: "Medir o clima da conversa",
    oQueFaz:
      "Avalia se o cliente está satisfeito ou irritado, para escalar ao humano antes de perder a venda.",
    papel: "entender",
    exige: {},
    emissor: "workers/ai-sentiment-worker.ts",
    sintomaDeFalha:
      "Cliente irritado não é mais escalado para um humano, e a insatisfação só aparece quando ele já sumiu.",
    registraEm: "llm_calls",
    decisaoRapida: {
      primitiva: "score",
      oQueOJevFaz:
        "Percebe, geralmente em menos de um segundo, se o cliente está irritado — e avisa para passar a conversa a uma pessoa.",
    },
  },
  {
    id: "followup_classify",
    rotulo: "Ler a resposta ao follow-up",
    // As saídas são as que a empresa criou no passo "Classificar (IA)", não uma
    // lista fixa: "aceitou, recusou ou pediu para falar depois" prometia classes
    // que o fluxo pode nem ter.
    oQueFaz:
      "Lê a resposta do cliente à mensagem do follow-up e diz em qual das saídas que você criou no fluxo ela se encaixa — o fluxo segue por essa saída.",
    papel: "entender",
    exige: {},
    emissor: "lib/agent-engine/agent/followup-flow-classify.ts",
    sintomaDeFalha:
      "O follow-up trava no mesmo passo: o cliente respondeu, mas o fluxo não segue para lugar nenhum.",
    registraEm: "llm_calls",
    decisaoRapida: {
      primitiva: "choice",
      oQueOJevFaz:
        "Lê a resposta do cliente à mensagem do follow-up, sozinha, e diz em qual das saídas que você criou no fluxo ela se encaixa.",
    },
  },
  {
    id: "followup_decide_timing",
    rotulo: "Escolher a hora do follow-up",
    oQueFaz: "Decide o melhor momento para retomar uma conversa que esfriou.",
    papel: "entender",
    exige: {},
    emissor: "lib/agent-engine/agent/followup-flow-classify.ts",
    sintomaDeFalha:
      "As retomadas saem todas no mesmo horário fixo, sem respeitar o ritmo de cada cliente.",
    registraEm: "llm_calls",
  },

  {
    id: "flow_validate",
    rotulo: "Validar a resposta do fluxo",
    oQueFaz:
      "Quando o fluxo está esperando uma resposta, lê a mensagem do cliente com o contexto da conversa e devolve SÓ o dado que deve ser salvo — ou diz que ele não respondeu.",
    papel: "entender",
    exige: {},
    emissor: "lib/agent-engine/agent/flow-validate.ts",
    sintomaDeFalha:
      "Dado errado entra no cadastro do cliente (ex.: o modelo grava a resposta na pergunta errada) ou o cliente fica sem a pergunta seguinte.",
    registraEm: "llm_calls",
  },
  {
    id: "conversion_value_from_conversation",
    rotulo: "Ler o valor da venda na conversa",
    oQueFaz:
      "Quando um negócio vindo de anúncio da Meta é ganho sem valor preenchido, lê a conversa e acha o valor e o produto vendidos, para a compra ser reportada à Meta. Só aceita valor que aparece escrito na conversa.",
    papel: "entender",
    exige: { tools: true },
    emissor: "lib/conversoes/valor-da-conversa.ts",
    sintomaDeFalha:
      "A venda vinda de anúncio fica como pendência 'sem valor' em Configurações › Conversões, e a Meta não recebe a compra até alguém preencher o valor do negócio.",
    registraEm: "llm_calls",
  },
  {
    id: "nota_da_equipe",
    rotulo: "Dar nota às conversas da equipe",
    oQueFaz:
      "Lê as conversas que a sua equipe conduz sem o agente e anota compromissos, objeções e a chance de compra do negócio.",
    papel: "entender",
    exige: {},
    emissor: "lib/leads/nota-da-mao-da-equipe.ts",
    sintomaDeFalha:
      "As conversas que a equipe conduz ficam sem nota de chance de compra, e o Radar não as enxerga.",
    registraEm: "llm_calls",
  },

  // ────────────────────────── Proteger a operação ──────────────────────────
  {
    id: "jailbreak_detect",
    rotulo: "Barrar tentativa de manipulação",
    oQueFaz:
      "Percebe quando alguém tenta enganar o agente para ele fugir das suas regras.",
    papel: "proteger",
    exige: {},
    emissor: "lib/agent-engine/guardrails/jailbreak/classifier.ts",
    sintomaDeFalha:
      "O agente passa a aceitar instruções de estranhos e pode falar em nome da empresa coisas que você nunca autorizou.",
    registraEm: "llm_calls",
    decisaoRapida: {
      primitiva: "choice",
      oQueOJevFaz:
        "Percebe, na mensagem do cliente, quem tenta enganar o agente para ele fugir das suas regras — e soma esse sinal ao da sua IA de sempre, sem nunca apagá-lo.",
    },
  },
  {
    id: "sem_proposito_detect",
    rotulo: "Encerrar conversa sem intenção real",
    oQueFaz:
      "Percebe quando a mensagem é só brincadeira, provocação ou falta de intenção real de atendimento — e, repetindo o sinal, encerra a conversa para a IA parar de gastar respostas com quem não quer nada.",
    papel: "proteger",
    exige: {},
    emissor: "lib/agent-engine/guardrails/sem-proposito/classifier.ts",
    sintomaDeFalha:
      "A IA continua respondendo a quem só está brincando ou enrolando, e os créditos de IA da empresa escorrem numa conversa que não leva a lugar nenhum.",
    registraEm: "llm_calls",
  },
  {
    id: "promise_semantic",
    rotulo: "Impedir promessa que não se cumpre",
    oQueFaz:
      "Confere se a resposta promete prazo, desconto ou condição que a empresa não pode honrar.",
    papel: "proteger",
    exige: {},
    emissor: "lib/agent-engine/guardrails/promise/semantic.ts",
    sintomaDeFalha:
      "O agente promete ao cliente coisas que a operação não entrega, e a cobrança chega depois.",
    registraEm: "llm_calls",
  },

  {
    // A conferência de fato (#2231): o ponto é dela (o Jev responde por aqui, e
    // a credencial é a que resolve), não uma IA de sempre reservada — quem
    // decide é só o Jev, e sem resposta a frase segue como está (fail-open).
    id: "afirmacao_de_fato",
    rotulo: "Conferir afirmações de fato na resposta",
    oQueFaz:
      "Lê a resposta que o assistente vai enviar e confere, nas evidências consultadas neste turno, se o que ele afirma sobre o negócio está escrito ali — ou se o material diz o contrário.",
    papel: "proteger",
    exige: {},
    emissor: "lib/ai/decisao/afirmacao-de-fato.ts",
    sintomaDeFalha:
      "O agente diz ao cliente um horário, um preço ou um endereço que não está em nenhum material, e a pessoa vai até a loja ou à recepção por algo que não é verdade.",
    registraEm: "llm_calls",
    decisaoRapida: {
      primitiva: "noul",
      oQueOJevFaz:
        "Lê a resposta que o assistente vai enviar e confere, nas evidências consultadas neste turno, se o que ele afirma sobre o negócio está escrito ali — ou se o material diz o contrário.",
    },
  },

  // ─────────────────────────── Lembrar e buscar ────────────────────────────
  {
    id: "compaction",
    rotulo: "Resumir a conversa longa",
    oQueFaz:
      "Condensa uma conversa comprida no essencial, para o agente não perder o fio nem encarecer cada resposta.",
    papel: "lembrar",
    exige: {},
    emissor: "lib/agent-engine/agent/compaction.ts",
    sintomaDeFalha:
      "Em conversas longas o agente esquece o que já foi combinado e começa a repetir perguntas.",
    registraEm: "llm_calls",
  },
  {
    id: "flush",
    rotulo: "Guardar o combinado",
    oQueFaz:
      "Extrai da conversa os compromissos, objeções e dados do cliente antes de fechar o atendimento.",
    papel: "lembrar",
    exige: {},
    emissor: "lib/agent-engine/agent/compaction.ts",
    sintomaDeFalha:
      "O que foi combinado com o cliente não fica registrado, e o próximo atendimento começa do zero.",
    registraEm: "llm_calls",
  },
  {
    id: "checkpoint",
    rotulo: "Fechar o atendimento",
    oQueFaz:
      "Escreve o resumo de encerramento do turno, que o próximo atendimento lê ao abrir.",
    papel: "lembrar",
    exige: {},
    emissor: "lib/agent-engine/agent/inbound-turn.ts",
    sintomaDeFalha:
      "Cada retomada de conversa parece a primeira: o agente não sabe o que aconteceu antes.",
    registraEm: "llm_calls",
  },
  {
    id: "embedding_indexar",
    rotulo: "Indexar o seu material",
    oQueFaz:
      "Prepara os documentos do seu negócio para que o agente consiga encontrá-los na hora de responder.",
    papel: "lembrar",
    exige: { embeddingDims: 1536 },
    emissor: "lib/ai/embed.ts",
    fixo: {
      razao:
        "O material indexado e a busca precisam usar exatamente o mesmo modelo — são coordenadas de um mesmo mapa. Trocar só um dos lados não dá erro: o agente simplesmente para de achar o seu conteúdo, sem avisar. Para mudar de modelo aqui é preciso reindexar tudo de uma vez.",
      opcoes: OPCOES_DE_EMBEDDING,
    },
    sintomaDeFalha:
      "Você sobe um documento e ele nunca fica pronto para uso; o agente responde sem conhecer o seu material.",
    // `nenhum`, e não `llm_calls`: `lib/ai/embed.ts` não chama `logInvocation`
    // nem passa pelo seam — não há uma linha de telemetria para este ponto em
    // lugar nenhum. Declarar a tabela certa seria mentir sobre uma cobertura
    // que não existe; a dívida fica visível com o nome dela.
    registraEm: "nenhum",
  },
  {
    id: "embedding_consultar",
    rotulo: "Buscar no seu material",
    oQueFaz:
      "Encontra, entre os seus documentos, os trechos que respondem à pergunta do cliente.",
    papel: "lembrar",
    exige: { embeddingDims: 1536 },
    emissor: "lib/agent-engine/edge/llm/embed.ts",
    fixo: {
      razao:
        "Precisa usar o mesmo modelo com que o material foi indexado. Se divergir, a busca continua funcionando e devolve resultados errados — falha silenciosa, e por isso a troca é feita junto com a reindexação, não aqui.",
      opcoes: OPCOES_DE_EMBEDDING,
    },
    sintomaDeFalha:
      "O agente responde de forma genérica, ignorando o que está escrito nos seus documentos.",
    registraEm: "nenhum",
  },

  // ───────────────────────────── Ver e ouvir ───────────────────────────────
  {
    id: "transcricao_de_audio",
    rotulo: "Ouvir o áudio do cliente",
    oQueFaz: "Transforma o áudio que o cliente mandou em texto que o agente lê.",
    papel: "perceber",
    exige: { audio: true },
    emissor: "lib/messaging/media/transcription.ts",
    fixo: {
      razao:
        "Quem ouve o áudio é a escada de transcrição, e ela decide a cada nota de voz — não há um modelo único a fixar aqui. Primeiro o serviço desta instalação (TRANSCRIPTION_API_KEY); na falta dele, a chave OpenAI com o modelo de transcrição de sempre (whisper-1, ou o que TRANSCRIPTION_MODEL trouxer); se a conversa da organização for OpenRouter, a própria OpenRouter transcreve com a mesma chave; e quando não há chave OpenAI nenhuma, o modelo de conversa da organização — desde que ele declare a capacidade de áudio, que é como uma organização só com Gemini transcreve. Sem nenhum dos quatro, o áudio não vira texto, e o motivo aparece aqui. Por isso fixar um provedor aqui apagaria os degraus seguintes. O painel deixa escolher dois serviços antes de todos eles: o ElevenLabs (Scribe), com a chave do ElevenLabs da organização, e um serviço compatível com OpenAI com endereço, modelo, chave e idioma da própria organização, que passa a vencer o serviço desta instalação. Sem essas chaves, vale a ordem acima.",
      // ⚠️ POR QUE NÃO HÁ MAIS um par fixo (provider "openai" + "whisper-1")
      // neste ponto (#2190): o objeto `fixo` vive sem o campo que declarava
      // esse par.
      //
      // Depois da #2189 quem ouve o áudio é a ESCADA
      // (`lib/messaging/media/escada-de-transcricao.ts`), e a organização SEM
      // chave OpenAI transcreve pelo próprio modelo de conversa. O par fixo
      // continuava anunciando `whisper-1` — e o texto ao lado dizendo "exige
      // uma chave desse serviço" —, ou seja, a tela apontava um caminho que
      // ninguém vai usar para uma organização que já está ouvindo o áudio. Dois
      // caminhos anunciados para o mesmo áudio.
      //
      // O anúncio certo não cabe num literal: depende de quem chamou. Por isso
      // o ponto declara `escada: "transcricao"` e o resolvedor devolve o que a
      // escada decidiu (`entrada.transcricao`); quem roda a escada é a rota do
      // painel, com a MESMA `decidirTranscricao` do worker. A régua em
      // `tests/unit/a-tela-e-o-motor-concordam-sobre-imagem.test.ts` compara os
      // dois lados e reprova a volta de um provider fixo.
      escada: "transcricao",
      // O menu é a única escolha que a escada aceita de fora: o ElevenLabs
      // (Scribe) é o degrau 0 dela, e só vale quando escolhido aqui — ter a
      // chave do ElevenLabs para a VOZ do agente não é escolher transcrever com
      // ele. "Automático" é a escada sem o degrau 0; o par openai/whisper-1 é só
      // a etiqueta gravada dessa escolha, porque não há como apagar um binding
      // pela tela. Nenhum dos dois é OpenAI-compatível com o outro: o Scribe
      // mora em `transcription-elevenlabs.ts` (`/v1/speech-to-text`, `xi-api-key`).
      opcoes: [
        { provider: "openai", modelId: "whisper-1", rotulo: "Automático" },
        { provider: "elevenlabs", modelId: "scribe_v1", rotulo: "ElevenLabs (Scribe)" },
        // #4713 · o degrau 0b da escada. `custom` é o provedor compatível com
        // OpenAI de `provedores.ts`: o endereço (`base_url`) e a chave são da
        // ORGANIZAÇÃO — a chave é a credencial `custom` que ela já cadastra — e
        // o modelo é livre, porque o de um gateway (Groq, 9Router, LiteLLM) não
        // está no catálogo daqui. `whisper-1` é só o valor inicial da tela.
        {
          provider: "custom",
          modelId: "whisper-1",
          rotulo: "Serviço compatível com OpenAI",
          modeloLivre: true,
        },
      ],
    },
    sintomaDeFalha:
      "O cliente manda áudio e o agente responde como se não tivesse recebido nada.",
    registraEm: "llm_calls",
  },
  {
    id: "visao_de_imagem",
    rotulo: "Ver a imagem do cliente",
    oQueFaz:
      "Descreve a foto, o print ou o comprovante que o cliente enviou, para o agente saber do que se trata.",
    papel: "perceber",
    exige: { imagem: true },
    emissor: "workers/media-derive-worker.ts",
    sintomaDeFalha:
      "O cliente manda uma foto do produto ou um comprovante e o agente age como se a imagem não existisse.",
    registraEm: "llm_calls",
  },
  {
    id: "sintese_de_voz",
    rotulo: "Responder o cliente falando",
    oQueFaz:
      "Transforma a resposta do agente em nota de voz, nas organizações e versões que ligaram essa opção.",
    papel: "atender",
    exige: {},
    emissor: "lib/agent-engine/edge/crm/send-message.ts",
    fixo: {
      razao:
        "Usa o ElevenLabs — não é um modelo de conversa, e hoje não há um segundo serviço de síntese para escolher entre.",
      usa: { provider: "elevenlabs", modelId: "eleven_multilingual_v2" },
    },
    sintomaDeFalha:
      "A organização ligou a resposta em voz e o agente continua respondendo só em texto.",
    registraEm: "llm_calls",
  },

  // ────────────────────────── Melhorar e testar ────────────────────────────
  {
    id: "flywheel_judge",
    rotulo: "Avaliar o próprio atendimento",
    oQueFaz:
      "Revisa atendimentos já concluídos e julga quais foram bons, para o agente aprender com eles.",
    papel: "melhorar",
    exige: {},
    emissor: "lib/agent-engine/flywheel/live.ts",
    sintomaDeFalha:
      "A tela de Propostas para de sugerir melhorias, e o agente estaciona no desempenho atual.",
    registraEm: "llm_calls",
  },
  {
    id: "flywheel_distiller",
    rotulo: "Extrair a lição",
    oQueFaz:
      "Transforma os bons atendimentos em orientação prática para o agente aplicar nos próximos.",
    papel: "melhorar",
    exige: {},
    emissor: "lib/agent-engine/flywheel/live.ts",
    sintomaDeFalha:
      "As melhorias identificadas não viram instrução, e o mesmo acerto precisa ser redescoberto toda vez.",
    registraEm: "llm_calls",
  },
  {
    id: "connection_test",
    rotulo: "Testar a conexão com o provedor",
    oQueFaz:
      "Faz uma chamada de verdade ao provedor para confirmar que a chave e o modelo escolhidos funcionam.",
    papel: "melhorar",
    exige: {},
    emissor: "lib/agent-engine/edge/llm/test-model.ts",
    sintomaDeFalha:
      "O botão de testar não conclui, e você fica sem saber se a configuração está de pé antes de colocar no ar.",
    registraEm: "llm_calls",
  },
  {
    id: "teste_de_agente",
    rotulo: "Ensaiar o agente antes de publicar",
    oQueFaz:
      "Roda o agente contra uma conversa de mentira, para você ver como ele responderia sem falar com cliente de verdade.",
    papel: "melhorar",
    exige: { tools: true },
    emissor: "lib/ai/runtime/agent.ts",
    fixo: {
      razao:
        "Usa o modelo da versão do agente que você está ensaiando — e é exatamente isso que faz o ensaio valer. " +
        "Se este ponto tivesse modelo próprio, você testaria uma configuração diferente da que vai publicar, e o " +
        "ensaio deixaria de prever o comportamento real. Para trocar o modelo, troque na versão do agente.",
    },
    sintomaDeFalha:
      "O ensaio do agente não devolve resposta, e você precisa publicar às cegas para descobrir se ficou bom.",
    registraEm: "ai_agent_runs",
  },
  {
    id: "contagem_de_tokens",
    rotulo: "Medir o tamanho do contexto",
    oQueFaz:
      "Calcula quanto do limite do modelo a conversa já ocupa, para decidir a hora de resumir.",
    papel: "melhorar",
    exige: {},
    emissor: "lib/agent-engine/edge/llm/count-tokens.ts",
    fixo: {
      razao:
        "Cada família de modelo conta o tamanho do texto de um jeito próprio, então a medida precisa vir do mesmo provedor do modelo em uso — não é uma escolha à parte.",
    },
    sintomaDeFalha:
      "O sistema erra a hora de resumir a conversa: resume cedo demais e perde contexto, ou tarde demais e a resposta é recusada.",
    registraEm: "nenhum",
  },
] as const;

/** Índice por id, para quem resolve um binding. */
export const PONTO_POR_ID: ReadonlyMap<string, PontoDeIa> = new Map(
  PONTOS_DE_IA.map((p) => [p.id, p]),
);

/**
 * Os pontos agrupados como a tela mostra. A ordem dentro de cada papel é a de
 * declaração, que já está escrita na ordem em que o operador pensa (o que o
 * cliente vê primeiro, depois o que sustenta aquilo).
 */
export function pontosPorPapel(): Record<PapelDeIa, PontoDeIa[]> {
  const vazio = Object.fromEntries(
    Object.keys(PAPEIS).map((k) => [k, [] as PontoDeIa[]]),
  ) as Record<PapelDeIa, PontoDeIa[]>;

  for (const ponto of PONTOS_DE_IA) vazio[ponto.papel].push(ponto);
  return vazio;
}

/** Os pontos que aceitam troca de modelo — os únicos que a tela deixa editar. */
export function pontosConfiguraveis(): PontoDeIa[] {
  return PONTOS_DE_IA.filter((p) => p.fixo === undefined);
}
