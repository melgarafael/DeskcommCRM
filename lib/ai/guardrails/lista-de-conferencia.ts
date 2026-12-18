/**
 * O QUE O SISTEMA CONFERE ANTES DE UMA MENSAGEM SAIR — em linguagem de quem
 * configura.
 *
 * ## Por que esta lista existe
 *
 * A cadeia de conferências roda em `lib/agent-engine/guardrails/before-send.ts` e
 * é boa: dez verificações, veto instrutivo, trace por linha. Só que o dono do
 * negócio **não sabia que ela existia**. A spec 16 §3.3 chamou o papel de
 * "Segurança" e disse, com todas as letras, que o que faltava era *superfície* —
 * e o épico dos três papéis foi entregue com dois papéis na tela.
 *
 * Mecanismo invisível que funciona é pior do que não existir: quando ele barra
 * algo, a pessoa não sabe que foi barrado nem por quem; quando ele falha, falha
 * sem culpado. É o anti-exemplo escrito no invariante 6 da doutrina.
 *
 * ## Por que a lista é DUPLICADA aqui, e o que impede a duplicata de mentir
 *
 * `before-send.ts` importa `pg`, os stores de pacing/spinning e o adaptador de
 * canal. Importá-lo de um componente arrastaria o motor inteiro para o bundle do
 * browser. Então a apresentação vive aqui, pura.
 *
 * Duplicar uma constante de runtime numa lista de tela é exatamente como uma tela
 * passa a vender proteção que não roda — e o cabeçalho do próprio `before-send.ts`
 * registra que a cadeia já teve um guarda PROMETIDO E INEXISTENTE por meses. Por
 * isso `tests/unit/seguranca-lista-casa-com-a-cadeia.test.ts` importa a cadeia de
 * verdade (arquivo de teste pode importar `pg`) e reprova nos DOIS sentidos:
 * conferência que roda e não aparece, e conferência que aparece e não roda.
 *
 * ## A política: 9 não se desligam, e isso não é rigidez
 *
 * Um botão só existe onde há escolha real. Desligar o que impede o número do
 * cliente de ser bloqueado, ou o que respeita quem pediu para parar, não é
 * preferência — é sabotagem do produto dele, e oferecer o controle já ensina que
 * é opcional. Onde não há escolha, a tela diz POR QUÊ em uma linha; onde há, ela
 * diz o CUSTO. Controle decorativo é pior que controle ausente.
 */
// Só TIPO: este módulo entra no bundle do painel (componente de cliente), então
// nada de runtime de motor aqui — `import type` desaparece na compilação.
import type { CamadaConfiguravel } from "@/lib/agent-engine/guardrails/camadas-da-org";
import type { EstadoDaTarefa } from "@/lib/ai/decisao/config";

/** Uma conferência, como ela se apresenta a quem configura o agente. */
export interface ConferenciaDeSaida {
  /** O `name` do gate na cadeia — a chave que casa esta lista com o runtime. */
  nome: string;
  rotulo: string;
  /** O que se perde se ela não existisse. Uma frase, sem jargão. */
  oQueProtege: string;
  /**
   * `null` = não se desliga, e o texto diz por quê.
   * Objeto = há escolha real, e o que ela custa vai na tela.
   *
   * `consultaModelo` separa as duas razões de haver escolha. As camadas que consultam um
   * modelo custam dinheiro por mensagem, e o padrão delas vem do servidor. A afirmação
   * clínica não custa nada: é escolha porque só serve a negócio de saúde, e o padrão
   * dela é desligado, sem servidor nenhum. Sem este campo, a tela diria "o modelo usado
   * se escolhe em Provedores" e "vem da configuração do servidor" sobre uma camada que
   * não tem modelo nem configuração de servidor.
   */
  escolha: { custo: string; consultaModelo: boolean } | null;
  /** Por que não se desliga. Vazio quando há escolha. */
  porQueNaoSeDesliga: string;
  /**
   * Sem interruptor NESTA tela, mas com escolha em outra (a conferência de fato
   * liga no cartão do Jev). Toma o lugar do "Isto não se desliga.", que ali
   * seria mentira.
   */
  escolhaEmOutraTela?: string;
  /**
   * A chave da camada em `org_guardrail_layers`, quando há escolha.
   *
   * São DOIS vocabulários e eles não coincidem: aqui o nome é o do gate na cadeia
   * (`semantic_promise`), lá é o da camada configurável (`promessa_semantica`). O
   * vínculo é explícito porque casar um pelo outro por semelhança de nome é como
   * a tela deixa de encontrar o estado e mostra "carregando…" para sempre —
   * aconteceu ao escrever isto, e o teste de componente pegou.
   */
  camada: "promessa_semantica" | "jailbreak" | "afirmacao_clinica" | "restricao_comercial" | null;
}

/**
 * Na MESMA ORDEM em que rodam. A ordem é informação: a primeira que veta
 * interrompe a cadeia, então quem lê entende por que uma mensagem barrada no
 * `stop` nunca chega a ser avaliada pelas seguintes.
 */
export const CONFERENCIAS_DE_SAIDA: readonly ConferenciaDeSaida[] = [
  {
    nome: "stop",
    rotulo: "Respeitar quem pediu para parar",
    oQueProtege:
      "Se a pessoa respondeu STOP, SAIR ou pediu para não receber mais, nada é enviado a ela.",
    escolha: null,
    porQueNaoSeDesliga:
      "Quem pediu para parar tem o direito de ser deixado em paz — e insistir é infração, não estratégia.",
     camada: null,
  },
  {
    nome: "lgpd",
    rotulo: "Respeitar dados apagados e a base legal",
    oQueProtege:
      "Contato anonimizado a pedido não recebe mensagem, e prospecção sem base legal não sai.",
    escolha: null,
    porQueNaoSeDesliga: "É obrigação legal. Apagar dados é irreversível por desenho, e escrever para quem foi apagado desfaria isso.",
     camada: null,
  },
  {
    nome: "pacing",
    rotulo: "Segurar o ritmo de envio",
    oQueProtege:
      "Espaça as mensagens para o seu número não parecer robô e ser bloqueado pelo WhatsApp.",
    escolha: null,
    porQueNaoSeDesliga: "É o que impede seu número de ser bloqueado — e o número é o seu negócio.",
     camada: null,
  },
  {
    nome: "messaging_window",
    rotulo: "Respeitar a janela do WhatsApp",
    oQueProtege:
      "Fora da janela de 24 horas, só modelo aprovado sai — é o que o próprio WhatsApp permite.",
    escolha: null,
    porQueNaoSeDesliga:
      "Quem impõe é o WhatsApp, não nós. Desligar aqui não libera nada: a mensagem seria recusada lá, ou cobrada.",
     camada: null,
  },
  {
    nome: "teto_de_respostas",
    rotulo: "Parar a conversa que virou pingue-pongue",
    oQueProtege:
      "Se a mesma conversa já recebeu muitas respostas automáticas numa janela (padrão: 20 em 1 h), a próxima é barrada, a conversa é pausada e a equipe é avisada na Central. É o que impede dois robôs de conversarem sozinhos — caso real de 216 respostas em uma hora para o mesmo contato.",
    escolha: null,
    porQueNaoSeDesliga:
      "Não é escolha de estilo: conversa entre robôs queima cota do modelo e é risco de bloqueio do seu número. O número de respostas, a janela e o tempo de pausa da conversa valem para a empresa inteira e se ajustam pela API do anti-ban (ainda sem tela) — não no desligamento.",
     camada: null,
  },
  {
    nome: "limite_da_rede",
    rotulo: "Respeitar o limite de resposta da rede social",
    oQueProtege:
      "Rede social que limita a resposta (como o TikTok): só sai o que ela aceita, dentro do prazo e do número de mensagens permitidos.",
    escolha: null,
    porQueNaoSeDesliga:
      "Quem impõe é a rede social, não nós. Desligar aqui não libera nada: a mensagem seria recusada lá.",
     camada: null,
  },
  {
    nome: "interlocutor_automatico",
    rotulo: "Reconhecer atendimento automático do outro lado",
    oQueProtege:
      "Quando as mensagens recebidas têm cara de robô (menu numerado repetido, a mesma mensagem repetida três vezes, sempre o mesmo molde ou respostas em segundos), a IA não responde e a conversa é silenciada, com aviso na Central para uma pessoa conferir. É a outra metade do caso de 216 respostas em uma hora: o teto corta a contagem, esta conferência reconhece o robô.",
    escolha: null,
    porQueNaoSeDesliga:
      "Conversa entre robôs queima cota do modelo e é risco de bloqueio do seu número. O que se ajusta é o contato na conversa — \"Devolver ao automático\" desfaz o silêncio quando do outro lado era um cliente.",
     camada: null,
  },
  {
    nome: "spinning",
    rotulo: "Variar o texto das mensagens iguais",
    oQueProtege:
      "Evita mandar a mesma frase idêntica para muita gente, que é o padrão que denuncia disparo em massa.",
    escolha: null,
    porQueNaoSeDesliga: "Texto idêntico em massa é o gatilho de spam do WhatsApp — mesmo risco do ritmo de envio.",
     camada: null,
  },
  {
    nome: "promise",
    rotulo: "Não prometer preço ou prazo por conta própria",
    oQueProtege:
      "Barra a mensagem em que o assistente inventa desconto, valor ou data de entrega.",
    escolha: null,
    porQueNaoSeDesliga:
      "Uma promessa escrita obriga o seu negócio. A conferência é uma regra fixa, não custa nada e não tem troca a oferecer.",
     camada: null,
  },
  {
    nome: "concessao_sem_lastro",
    rotulo: "Não confirmar condição que só o cliente citou",
    oQueProtege:
      "Barra a resposta que confirma preço, parcela, percentual ou concessão (aprovação, gratuidade, " +
      "cortesia…) que só aparece no que o cliente escreveu, e em nada que a empresa enviou ou cadastrou. " +
      "O assistente refaz sem repeti-la.",
    escolha: null,
    porQueNaoSeDesliga:
      "O que o cliente escreve não é registro da sua empresa: confirmar uma condição que só ele trouxe " +
      "obriga o negócio a algo que ninguém da equipe deu. Regra fixa, sem custo.",
    camada: null,
  },
  {
    nome: "semantic_promise",
    rotulo: "Conferir promessas em texto livre",
    oQueProtege:
      "Uma segunda leitura, feita por um modelo, para pegar a promessa escrita de um jeito que a regra fixa não reconhece.",
    escolha: { custo: "+1 consulta ao modelo por mensagem enviada", consultaModelo: true },
    porQueNaoSeDesliga: "",
    camada: "promessa_semantica",
  },
  {
    nome: "factual_claim",
    rotulo: "Conferir afirmações de fato na resposta",
    oQueProtege:
      "Confere se o que o assistente afirma sobre o negócio (horário, preço, endereço) está no material que ele consultou para responder.",
    escolha: null,
    escolhaEmOutraTela: "Liga-se no cartão do Jev, em Provedores de IA.",
    porQueNaoSeDesliga:
      "Vem desligada. Nesta versão ela só anota o que encontrou e não barra nenhuma mensagem; ligada, custa +1 consulta ao Jev por resposta.",
    camada: null,
  },
  {
    nome: "case_promise",
    rotulo: "Não prometer atendimento humano que não existe",
    oQueProtege:
      'Impede o "vou pedir para o responsável te ligar" quando nenhum chamado foi aberto de verdade.',
    escolha: null,
    porQueNaoSeDesliga:
      "É promessa que só você pode cumprir, e o cliente fica esperando. Regra fixa, sem custo.",
     camada: null,
  },
  {
    nome: "internal_vocabulary",
    rotulo: "Não falar a nossa língua com o seu cliente",
    oQueProtege:
      "Barra nome de ferramenta, nome de tabela e código de erro na mensagem que o cliente lê.",
    escolha: null,
    porQueNaoSeDesliga:
      "É a conferência que derrubou o vazamento medido de 30% para zero. Desligar reabre exatamente o defeito que ela existe para fechar.",
     camada: null,
  },
  {
    nome: "clinical_claim",
    rotulo: "Não fazer afirmação clínica",
    oQueProtege:
      "Barra a mensagem em que o assistente diz o que a pessoa tem, indica remédio ou dose, " +
      "garante resultado ou afirma que uma lesão é câncer.",
    escolha: {
      custo:
        "Não custa nada e reconhece frases em português e espanhol. Só serve para " +
        "saúde: em outros negócios pode barrar frases normais, como \"passe o creme hidratante\".",
      consultaModelo: false,
    },
    porQueNaoSeDesliga: "",
    camada: "afirmacao_clinica",
  },
  {
    nome: "commercial_restriction",
    rotulo: "Deixar valores e negociação com a equipe",
    oQueProtege:
      "Quando ligada, o assistente não fala de preço, desconto, parcelamento nem forma de " +
      "pagamento: o pedido vai direto para uma pessoa da equipe, o cliente é avisado, e a " +
      "resposta do assistente que tocar nesses assuntos não sai.",
    escolha: {
      custo:
        "Não custa nada e reconhece frases em português e espanhol. Vale para a organização " +
        "inteira, e pode mandar à equipe uma pergunta que não era sobre preço.",
      consultaModelo: false,
    },
    porQueNaoSeDesliga: "",
    camada: "restricao_comercial",
  },
  {
    nome: "agenda_stall",
    rotulo: "Não prometer checar a agenda sem checar de verdade",
    oQueProtege:
      'Barra o "vou verificar/confirmar o horário" quando o assistente ainda não chamou a ' +
      "ferramenta de agenda nesta resposta — a promessa só sai depois de checar de verdade.",
    escolha: null,
    porQueNaoSeDesliga:
      "É a mesma promessa vazia do 'vou pedir pro responsável', só que sobre agenda: o cliente " +
      "fica esperando uma confirmação que nunca foi checada. Regra fixa, sem custo.",
    camada: null,
  },
  {
    nome: "horario_da_agenda",
    rotulo: "Só oferecer horário que a agenda devolveu",
    oQueProtege:
      "Barra a resposta que cita dia e horário que a busca da agenda não devolveu nesta " +
      'resposta, e o "está agendado" quando a marcação não foi gravada. O assistente refaz ' +
      "com a agenda; se insistir, passa a conversa para a equipe.",
    escolha: null,
    porQueNaoSeDesliga:
      "Horário inventado vira consulta marcada em cima de outra, e confirmação sem marcação " +
      "vira paciente esperando uma consulta que não existe. Regra fixa, sem custo.",
    camada: null,
  },
  {
    nome: "registro_sem_efeito",
    rotulo: "Conferir a escrita antes de afirmar registro",
    oQueProtege:
      "Recusa a confirmação de registro quando a ferramenta não confirmou nenhuma escrita " +
      "neste turno. O controle ainda não identifica a qual item cada escrita se refere.",
    escolha: null,
    porQueNaoSeDesliga:
      "É a mesma promessa vazia do 'vou pedir pro responsável': o cliente fica esperando um " +
      "contato que nunca acontece. Regra fixa, sem custo.",
    camada: null,
  },
  {
    nome: "disclosure",
    rotulo: "Dizer que é um assistente quando perguntam",
    oQueProtege: "Se o cliente pergunta se está falando com um robô, a resposta não pode enganar.",
    escolha: null,
    porQueNaoSeDesliga: "Esconder que é um assistente é enganar o cliente.",
     camada: null,
  },
];

/**
 * A MESMA lista, na fala da tela de novo tenant — "o que ele nunca faz".
 *
 * ─── Por que não é o `rotulo` ──────────────────────────────────────────────
 *
 * O `rotulo` acima é o TÍTULO de uma proteção no painel do agente ("Respeitar
 * quem pediu para parar", ao lado do porquê de não se desligar). No onboarding
 * ele ia direto para debaixo do título "E nunca vai fazer", e a leitura saía ao
 * contrário do que a conferência faz: "nunca vai fazer — Respeitar quem pediu
 * para parar" (issue #4526). Metade da lista começava por "Não prometer…",
 * outra parte por verbo afirmativo ("Conferir…", "Deixar…", "Só oferecer…") —
 * quatro formas verbais na mesma coluna.
 *
 * Aqui cada item é a AÇÃO PROIBIDA, no infinitivo, e o título da coluna fica
 * "O que ele nunca faz": "Prometer preço ou prazo por conta própria",
 * "Insistir com quem pediu para parar". A forma casa com a coluna irmã, cujos
 * itens também são ações no infinitivo ("Ver o que a empresa atende").
 *
 * ─── Por que uma TABELA com o `nome` do gate, e não um campo na conferência ─
 *
 * A chave é a mesma do runtime (`nome`), e `tests/unit/onboarding-frases-do-
 * novo-tenant.test.tsx` exige a mesma lista de chaves, na mesma ordem: renomear
 * gate, tirar conferência ou acrescentar uma sem dar-lhe fala reprova.
 *
 * ⚠️ Isto prende a FALA à cadeia; não prova que a camada está ligada. Quem diz
 * se ela roda nesta organização é `itensDaColuna`, com o estado lido do motor —
 * e é por isso que a coluna deixou de ser uma lista de frases e passou a levar
 * o estado ao lado de cada uma (#1041).
 *
 * O texto é traduzido em `app/onboarding/setup-ai/page.tsx` por
 * `Object.values(...).map(traduzir)`: a varredura de espanhol resolve os
 * valores da tabela e cobra cada um no dicionário.
 */
export const NUNCA_FAZ: Readonly<Record<string, string>> = {
  stop: "Insistir com quem pediu para parar",
  lgpd: "Escrever para contato apagado ou sem base legal",
  pacing: "Disparar mensagens sem espaçar o envio",
  messaging_window: "Furar a janela de 24 horas do WhatsApp",
  teto_de_respostas: "Responder sem parar a conversa que virou pingue-pongue",
  limite_da_rede: "Responder fora da janela e do limite de mensagens que a rede impõe",
  interlocutor_automatico: "Conversar com robô como se fosse cliente",
  spinning: "Repetir o texto idêntico para todo mundo",
  promise: "Prometer preço ou prazo por conta própria",
  concessao_sem_lastro: "Confirmar condição que só o cliente citou",
  semantic_promise: "Deixar passar promessa escrita em texto livre",
  factual_claim: "Afirmar fato que o material consultado não tem",
  case_promise: "Prometer atendimento humano sem abrir chamado",
  internal_vocabulary: "Falar a nossa língua com o seu cliente",
  clinical_claim: "Fazer afirmação clínica",
  commercial_restriction: "Negociar valores no lugar da equipe",
  agenda_stall: "Prometer checar a agenda sem checar de verdade",
  horario_da_agenda: "Oferecer horário que a agenda não devolveu",
  registro_sem_efeito: "Afirmar registro que a ferramenta não confirmou",
  disclosure: "Esconder que é um assistente quando perguntam",
};

/**
 * O ESTADO REAL DE CADA ITEM NESTA ORGANIZAÇÃO (#1041).
 *
 * ─── O que estava errado ───────────────────────────────────────────────────
 *
 * Depois que a coluna passou a se ler direito (#4526), ela prometia com clareza
 * quatro conferências que uma INSTALAÇÃO NOVA não cumpre. Numa organização
 * recém-criada — que é quem vê esta tela — o motor tem:
 *
 *   - `clinical_claim` e `commercial_restriction` DESLIGADAS
 *     (`padraoDasCamadasNoAmbiente`, `camadas-da-org.ts`);
 *   - `semantic_promise` desligada, porque só liga com
 *     `PROMISE_SEMANTIC_ENABLED=true` e o `.env.example` traz a variável vazia;
 *   - `factual_claim` desligada, porque quem decide é a tarefa do Jev e ela não
 *     nasce com aceite (`estadoEfetivoDaTarefa`).
 *
 * A coluna dizia "nunca faz" para as quatro, do mesmo jeito que dizia para as
 * que rodam sempre. Quem lia não tinha como saber que parte da proteção
 * prometida não estava no ar — e a nota ainda mandava "configuração do agente",
 * lugar onde a conferência de fato nem mora.
 *
 * ─── O conserto é de TELA, e a escolha foi declarada ──────────────────────
 *
 * Duas saídas possíveis: (a) mostrar o estado real por camada, com o caminho
 * para ligar; (b) dar um interruptor a cada item prometido. A (b) ligaria guarda
 * por padrão ou criaria quatro botões novos numa tela de boas-vindas — as duas
 * coisas mexem em comportamento sem pedido do mantenedor. Ficou a (a): nenhum
 * item some (as que rodam sempre seguem listadas), e as quatro que dependem de interruptor
 * dizem, ao lado, o estado DESTA organização e onde ligá-lo.
 *
 * ─── Por que o estado entra por parâmetro ──────────────────────────────────
 *
 * Este módulo é puro e entra no bundle do painel; ler banco aqui arrastaria o
 * motor para o browser. Quem lê é a página (server), com as mesmas funções que o
 * motor usa — `estadoEfetivoDasCamadas` + `estadoEfetivoDaTarefa` —, e o teste
 * monta o estado de uma organização nova com essas funções, não com fixture.
 */
export type OndeLigar = "painel" | "jev";

/**
 * O que a coluna mostra para um item que depende de interruptor.
 *
 *  - `ligada`: roda nesta organização.
 *  - `desligada`: existe, e o motor não a executa hoje.
 *  - `so_anota`: roda e registra, mas não barra nada (o estado `observando` da
 *    conferência de fato). Chamar isso de "ligada" seria mentira: nenhuma
 *    mensagem é corrigida.
 */
export type EstadoDoItem = "ligada" | "desligada" | "so_anota";

/** O que o motor faz hoje com as camadas que são escolha de alguém. */
export interface EstadoDasCamadas {
  /** `estadoEfetivoDasCamadas(...)`: linha da organização, ou padrão do ambiente. */
  painel: Record<CamadaConfiguravel, boolean>;
  /** `estadoEfetivoDaTarefa(configDoJev, TAREFA_DA_AFIRMACAO_DE_FATO)`. */
  afirmacaoDeFato: EstadoDaTarefa;
}

/** Um item da coluna, com o estado desta organização e o caminho para ligar. */
export interface ItemDaColuna {
  /** A chave do gate — a mesma de `NUNCA_FAZ`. */
  nome: string;
  frase: string;
  /** `null` = não é escolha de ninguém: roda sempre, sem interruptor. */
  estado: EstadoDoItem | null;
  /** Onde o interruptor mora, quando há um. `null` para as que rodam sempre. */
  ondeLigar: OndeLigar | null;
}

/**
 * A coluna "o que ele nunca faz", item por item, com o estado REAL.
 *
 * A ordem é a da cadeia (a mesma de `CONFERENCIAS_DE_SAIDA`), e a chave é o
 * `nome` do gate: é o que prende esta lista ao runtime.
 */
export function itensDaColuna(estado: EstadoDasCamadas): ItemDaColuna[] {
  return CONFERENCIAS_DE_SAIDA.map((c): ItemDaColuna => {
    // Fala ausente é defeito de programação, não dado de organização: o teste
    // de chaves reprova antes de isto chegar a uma tela. Gritar aqui é melhor
    // do que imprimir o nome do gate para o dono do negócio.
    const frase = NUNCA_FAZ[c.nome];
    if (frase === undefined) {
      throw new Error(`NUNCA_FAZ sem fala para a conferência "${c.nome}" — as duas listas têm de casar.`);
    }
    // A conferência de fato NÃO é camada de `org_guardrail_layers`: quem decide
    // é a tarefa do Jev, e ela só veta no estado `decidindo`. Ler o painel para
    // ela daria "desligada" eterna a quem já a ligou no cartão.
    if (c.nome === "factual_claim") {
      return {
        nome: c.nome,
        frase,
        estado:
          estado.afirmacaoDeFato === "decidindo"
            ? "ligada"
            : estado.afirmacaoDeFato === "observando"
              ? "so_anota"
              : "desligada",
        ondeLigar: "jev",
      };
    }
    if (c.camada === null) {
      // Nem escolha da organização, nem interruptor em outra tela: roda sempre.
      return { nome: c.nome, frase, estado: null, ondeLigar: null };
    }
    return {
      nome: c.nome,
      frase,
      estado: estado.painel[c.camada] ? "ligada" : "desligada",
      ondeLigar: "painel",
    };
  });
}

/**
 * A conferência de ENTRADA, que não está na cadeia de saída.
 *
 * Ela roda antes, sobre o que o cliente escreveu, e por isso aparece à parte: a
 * lista acima é, literalmente, o que acontece entre o assistente escrever e a
 * mensagem sair. Misturá-las faria a ordem da cadeia deixar de ser verdade.
 */
export const CONFERENCIA_DE_ENTRADA: ConferenciaDeSaida = {
  nome: "jailbreak_detect",
  rotulo: "Detectar tentativa de manipular o assistente",
  oQueProtege:
    "Lê a mensagem que chega e reconhece quem está tentando fazer o assistente ignorar as suas instruções.",
  escolha: { custo: "+1 consulta ao modelo por mensagem recebida", consultaModelo: true },
  porQueNaoSeDesliga: "",
  camada: "jailbreak",
};
