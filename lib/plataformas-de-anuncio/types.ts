import type { DadosDoContato } from "@/lib/conversoes/identificadores-do-envio";

import type { IdentificadoresGoogle } from "./google/identificadores";

/**
 * O vocabulário AGNÓSTICO do eixo de plataformas de anúncio.
 *
 * ─── Por que esta fronteira existe, ao lado de `lib/channels/` ──────────────
 *
 * A doutrina de restrição de canal (`docs/doctrine/restricao-de-canal.md`,
 * invariante 1) diz que nenhuma feature nomeia um provider. `lib/channels/` é a
 * fronteira onde os nomes podem viver — mas CANAL, nesta casa, é o que ENTREGA
 * MENSAGEM a um contato, e é governado por capabilities que descrevem o que a
 * plataforma permite dizer: janela de 24h, template aprovado, risco de ban,
 * intervalo mínimo por destinatário.
 *
 * Reportar conversão não tem nenhuma dessas físicas. Não há janela, não há
 * template, não há ban, não há destinatário. Uma linha em `CHANNEL_CAPABILITIES`
 * que respondesse "não se aplica" às sete colunas afirmaria que isto é canal
 * quando não é — e o invariante 2 (toda restrição declara ORIGEM e FÍSICA)
 * viraria formulário preenchido com nada.
 *
 * E há o motivo concreto, que é o que decide: os dois eixos são INDEPENDENTES.
 * Uma organização pode receber lead de anúncio clique-para-WhatsApp num número
 * servido por qualquer transporte de mensagem. Pendurar conversões em
 * `lib/channels/` amarraria "reportar venda" a "ter canal oficial conectado".
 *
 * Então: segunda fronteira, mesma natureza, mesma catraca. `scripts/lint-channels.ts`
 * ganhou uma entrada em `ALLOWED` para este diretório — não uma exceção de
 * feature, que é o que o lint existe para impedir.
 *
 * ─── O que NÃO pode aparecer fora daqui ─────────────────────────────────────
 *
 * O nome do endpoint, o formato do payload, o nome dos campos da plataforma.
 * `meta_ads` PODE: é o slug da plataforma no vocabulário que a 0164 já criou
 * (`PlataformaDeAnuncio` em `lib/leads/atribuicao-de-anuncio.ts`), e o padrão de
 * `scripts/lint-channels.pattern.ts` não o proíbe — ele proíbe nome de
 * TRANSPORTE (`meta_cloud`, `graph.facebook.com`), que é outra coisa.
 */

/**
 * A plataforma que hospeda o anúncio.
 *
 * Declarado aqui e não importado de `lib/leads/`: a feature descreve a
 * atribuição que ela CAPTUROU; esta fronteira descreve para onde se pode
 * REPORTAR. Os dois conjuntos coincidem hoje e não têm por que coincidir sempre
 * — existe plataforma que atribui e não recebe conversão de volta.
 */
export type ApiDeConversaoGoogle = "google_ads" | "data_manager";

export type PlataformaDeAnuncio = "meta_ads" | "google_ads";

/**
 * Venda, qualificação e cada etapa configurada são resultados distintos e
 * deduplicados separadamente. `Etapa:<uuid>` vem das regras por etapa do Google
 * (0436) e `MetaEtapa:<uuid>` das da Meta (0524).
 */
export type NomeDoEvento =
  "Purchase" | "LeadSubmitted" | "QualifiedLead" | `Etapa:${string}` | `MetaEtapa:${string}`;

/**
 * Uma conversão pronta para sair — no formato da CASA, não no da plataforma.
 *
 * Quem monta isto (`lib/conversoes/`) não sabe que campo vira o quê no fio. Quem
 * traduz (o transporte) não sabe de onde veio nem por que foi decidido enviar.
 */
export interface ConversaoOffline {
  organizationId: string;
  /** Nulo apenas no LeadSubmitted por clique quando nenhum card foi criado. */
  leadId: string | null;
  evento: NomeDoEvento;
  /**
   * Deduplicação determinística: por lead nos eventos antigos, por clique no
   * LeadSubmitted causal. O transporte nunca deriva esta identidade.
   *
   * A plataforma descarta a segunda cópia com o mesmo par (id, evento). É a
   * SEGUNDA camada — a primeira é o índice único do livro-razão. Duas porque
   * contar a mesma venda duas vezes envenena o otimizador e não tem sintoma:
   * o algoritmo passa a perseguir um público que comprou metade do que parece.
   */
  eventoId: string;
  /**
   * QUANDO a venda aconteceu (o `closed_at` do lead), nunca quando o worker
   * acordou. A plataforma recusa evento velho demais, e carimbar `now()` faria
   * um backlog de drain virar atribuição errada em vez de erro visível.
   */
  ocorridoEm: Date;
  /**
   * O clique que originou a conversa — `ad_source_id` do contato (0164).
   * Vazio quando a pessoa chegou pela página com UTM da Meta: aí a identidade
   * é só o telefone, e o transporte declara a origem de acordo.
   */
  cliqueDeOrigem: string;
  /**
   * A identidade do NAVEGADOR, quando o clique foi capturado na PÁGINA
   * (formulário, #2317): o `fbc`/`fbp` que a landing page mandou. Só existe
   * junto com `cliqueDeOrigem` vazio — é o outro lado da mesma troca: quem tem
   * `ctwa_clid` não tem cookie de página, e quem tem cookie de página não veio
   * de uma conversa. Quem lê `cliqueDeOrigem` para decidir a origem declarada
   * não precisa olhar este campo; o transporte, sim, para montar o
   * `user_data`.
   */
  identidadeDoNavegador?: { fbc: string | null; fbp: string | null };
  identificadoresGoogle?: IdentificadoresGoogle;
  /**
   * O `leadgen_id` do formulário Meta que gerou este negócio (Instant Form),
   * EM CLARO — a documentação da Meta (Conversion Leads CRM integration) diz
   * que ele viaja como `user_data.lead_id`, sem hash, e é o campo de
   * correspondência de prioridade mais alta do fluxo de formulário. Vazio
   * nos caminhos de clique-para-WhatsApp e Google.
   */
  metaLeadId?: string | null;
  /** E.164 sem `+`, ainda EM CLARO: o hash é responsabilidade do transporte. */
  telefone: string | null;
  /**
   * Os identificadores que a REGRA DA ETAPA escolheu (#5391), no vocabulário
   * de `lib/conversoes/identificadores-do-envio.ts`. Ausente = padrão de hoje,
   * não lista vazia: é o que permite este transporte entrar antes da fatia da
   * configuração sem mudar um único byte do que já sai.
   */
  identificadores?: readonly string[];
  /**
   * Os dados do contato que os identificadores escolhidos podem usar. Vem em
   * claro do CRM; quem decide o FORMATO (hash, normalização, em claro) é o
   * transporte de cada plataforma.
   */
  dadosDoContato?: DadosDoContato;
  valorCentavos: number | null;
  moeda: string;
  /**
   * O nome do evento NO FIO, quando ele não é o `evento` do livro-razão — o
   * evento padrão de uma regra de etapa da Meta (`InitiateCheckout`,
   * `LeadSubmitted`…), enquanto o livro-razão guarda `MetaEtapa:<uuid>`.
   */
  eventoNaPlataforma?: string | null;
}

/**
 * O resultado, com a FÍSICA da falha declarada — não um booleano.
 *
 * Invariante 2 da doutrina: a origem da restrição decide o que fazer quando ela
 * barra. Aqui isso vira três desfechos com tratamentos que não se substituem:
 *
 *  - `ok`          → gravado como enviado, nunca reenviado.
 *  - `transitorio` → rede, 5xx, throttle. O drain reagenda SEM contar tentativa;
 *                    amanhã funciona sozinho e ninguém precisa ser avisado.
 *  - `permanente`  → token inválido, dataset errado, evento velho demais.
 *                    Reagendar não conserta: alguém tem de mexer na configuração.
 *                    Vira linha `error` no livro-razão, que a tela mostra.
 *
 * Fundir os dois últimos em "falhou" produziria ou retry infinito de um problema
 * humano, ou alarme para uma instabilidade que se resolve sozinha. Os dois erros
 * já foram cometidos nesta casa em outros módulos.
 */
export type ResultadoDeEnvio =
  | { tipo: "ok"; detalhe?: string }
  | { tipo: "processando"; protocolo: string; detalhe: string }
  | { tipo: "transitorio"; detalhe: string; tentarEmMs?: number }
  | { tipo: "permanente"; detalhe: string; rejeicaoConfirmada?: boolean };

/**
 * As credenciais que o transporte precisa, já decifradas.
 *
 * `datasetId`/`accessToken`/`testEventCode` são o formato que a Meta usa
 * (token longo-vivo, direto). O Google Ads não cabe nesse molde — o access
 * token dele expira em ~1h e é derivado na hora, a partir de um refresh
 * token, pelo PRÓPRIO transporte (`google/conversions.ts`), não por
 * `credenciais.ts`, que é agnóstico e não sabe fazer essa troca. `google`
 * carrega o que falta: o refresh token decifrado e os três identificadores
 * de para onde reportar (migration 0307). `undefined` para quem não é Google.
 */
export interface CredencialDeConversao {
  datasetId: string;
  accessToken: string;
  /** Preenchido = envio marcado como teste, não conta para otimização. */
  testEventCode: string | null;
  /**
   * Os ids que a Meta exige em `user_data` quando o evento é
   * `business_messaging`/`whatsapp` (#2098): sem um dos dois ela recusa o
   * Purchase com error_subcode 2804116. Vem de
   * `organizations.settings.conversions` (ver `meta/identidade.ts`), não de
   * coluna — e é `null` quando a organização não informou: o transporte não
   * inventa id, manda sem e deixa a recusa ser da Meta, com a mensagem dela.
   */
  meta?: {
    pageId: string | null;
    whatsappBusinessAccountId: string | null;
  };
  google?: {
    api?: ApiDeConversaoGoogle;
    /** Decifrado; NUNCA o access token — esse é derivado a cada envio. */
    refreshToken: string;
    customerId: string;
    /** `null` = acesso direto, sem conta de gerente (MCC). */
    loginCustomerId: string | null;
    conversionActionId: string;
    /** Negócio ganho sem valor (0436). Ausente = `obrigatorio`, o comportamento de sempre. */
    modoDeValorDaVenda?: "obrigatorio" | "quando_houver" | "nunca";
    /** Envia o telefone em SHA-256 (E.164) junto da conversão (0436). */
    enviarTelefone?: boolean;
  };
}

/** O contrato que todo transporte de conversão cumpre. */
export interface TransporteDeConversao {
  plataforma: PlataformaDeAnuncio;
  consultar?(credencial: CredencialDeConversao, protocolo: string): Promise<ResultadoDeEnvio>;
  enviar(credencial: CredencialDeConversao, conversao: ConversaoOffline): Promise<ResultadoDeEnvio>;
  /**
   * QUAIS campos de identificador este evento leva DE FATO no payload (#5391),
   * com o nome que o vocabulário usa (`ph`, `fbc`, `em`…).
   *
   * Existe para a conferência do MÍNIMO da etapa não ter lista própria: quem
   * responde é o MESMO código que monta o payload, então um dado que o
   * transporte deixe de mandar (ou passe a mandar) muda a resposta no mesmo
   * commit. Uma lista paralela no chamador continuaria dizendo "presente" para
   * um campo que a normalização do transporte descartou — e o evento sairia
   * sem o identificador que a etapa exige, com `sent` no livro-razão.
   *
   * Devolve os campos do payload, não só os do vocabulário: filtrar pelo
   * vocabulário é do chamador, que é quem conhece a plataforma da regra.
   */
  identificadoresNoEvento(
    credencial: CredencialDeConversao,
    conversao: ConversaoOffline,
  ): string[];
}

// ─────────────────────────────────────────────────────────────────────────────
// O EIXO DE LEITURA (0214) — métricas da conta de anúncios, para a tela
// ─────────────────────────────────────────────────────────────────────────────
//
// Vizinho do eixo de conversões acima, e deliberadamente SEM contato com ele.
// Lá o sistema ESCREVE na conta do cliente e o erro custa dinheiro dele (uma
// conversão falsa envenena o otimizador em silêncio). Aqui ele só LÊ, e o pior
// desfecho é uma tabela vazia com um aviso — por isso os dois não compartilham
// credencial, interruptor nem caminho de falha. A separação está justificada por
// extenso no cabeçalho da migration 0214.

/** As credenciais de leitura, já decifradas. */
export interface CredencialDeLeitura {
  accessToken: string;
  /** `act_<id>` que a tela abre por padrão. Nulo = ninguém escolheu ainda. */
  contaPadrao: string | null;
}

/**
 * Uma conta de anúncios alcançável pelo token.
 *
 * `moeda` não é enfeite: o token do dono do produto alcança contas em BRL, mas
 * nada impede uma conta em USD na mesma credencial. Formatar tudo em real
 * mostraria "R$ 364,63" para um gasto que foi em dólar — número errado, com
 * aparência de certo, que é o pior tipo de erro numa tela de custo.
 */
export interface ContaDeAnuncio {
  id: string;
  nome: string;
  moeda: string;
  /**
   * O `account_status` cru da plataforma (1 = ativa, 2 = desativada,
   * 3 = pendência de cobrança, …). Repassado em vez de virar booleano porque a
   * tela precisa DIZER qual é o problema: uma conta com cobrança pendente
   * devolve tabela vazia, e sem esta informação a tela pareceria quebrada.
   */
  status: number;
}

/**
 * O resultado de uma leitura, com a FÍSICA da falha declarada — não um `null`.
 *
 * Mesma doutrina do `ResultadoDeEnvio` acima (invariante 2: a origem da
 * restrição decide o que fazer quando ela barra), com os desfechos que ESTA
 * feature realmente tem:
 *
 *  - `token_invalido`         → alguém precisa colar um token novo. Códigos
 *                               190/102/463 da plataforma.
 *  - `permissao_insuficiente` → o token existe e vale, mas não tem `ads_read`
 *                               ou não alcança aquela conta. Códigos 10/200/272.
 *  - `limite_de_chamadas`     → cota. Resolve-se sozinho esperando, e a tela diz
 *                               em quanto tempo. Códigos 4/17/613/80000-80004.
 *  - `campo_invalido`         → código 100. NÃO é problema de quem opera: é bug
 *                               nosso, ou campo que a plataforma removeu da
 *                               versão que pedimos. Fica separado porque mandar
 *                               o operador "tentar de novo mais tarde" quando o
 *                               conserto é um deploy desperdiça o dia dele.
 *                               Foi assim que `video_3_sec_watched_actions`
 *                               apareceu: válido até a v21, erro 100 na v22.
 *  - `transitorio`            → rede, timeout, 5xx. Tentar de novo resolve.
 */
export type FalhaDeLeitura =
  | "token_invalido"
  | "permissao_insuficiente"
  | "limite_de_chamadas"
  | "campo_invalido"
  | "transitorio";

export type ResultadoDeLeitura<T> =
  | {
      ok: true;
      dados: T;
      /**
       * Ressalva da leitura que quem olha a TELA precisa saber, mesmo tendo dado.
       *
       * Hoje é uma só, e vem da repetição sem os campos do Connect rate (ver
       * `lerInsights`): o dado chegou, mas uma coluna ficou vazia porque a
       * plataforma recusou o campo. Coluna vazia sem explicação é
       * indistinguível de "esta campanha não mediu" — e trocar um erro visível
       * (a tela caindo) por um erro invisível (número ausente com cara de zero)
       * é pior. O motivo CRU do provedor fica no log do servidor; aqui vai a
       * frase que a tela consegue mostrar.
       */
      aviso?: string;
    }
  | { ok: false; falha: FalhaDeLeitura; detalhe: string };

/**
 * O que a tela mostra de "Resultado", já resolvido.
 *
 * A plataforma devolve a MÉTRICA e o INDICADOR juntos (`results` traz
 * `indicator: "actions:onsite_conversion.messaging_conversation_started_7d"`),
 * e os dois viajam juntos até a tela de propósito: um "15" sozinho na coluna
 * Resultado não diz se são conversas, cadastros ou compras — e campanhas de
 * objetivos diferentes na mesma tabela tornam a coluna ilegível sem o rótulo.
 */
export interface ResultadoDaCampanha {
  /** Nulo quando a campanha não veiculou: a plataforma manda o indicador sem valor. */
  valor: number | null;
  custoPorResultado: number | null;
  /** O `indicator` cru, para o rótulo e para depuração. Nulo se nem ele veio. */
  indicador: string | null;
}

/**
 * Uma linha da tabela de campanhas — o formato da CASA, não o do fio.
 *
 * TUDO é nullable de propósito, e não por preguiça de tipagem: uma campanha sem
 * veiculação no período volta da plataforma sem `cpm`, sem `ctr`, sem `cpc` e
 * sem os campos de vídeo. Tipar como `number` obrigaria um `?? 0` na borda, e
 * "CTR 0,00%" é uma AFIRMAÇÃO FALSA — a campanha não teve CTR zero, ela não teve
 * medição. A tela mostra "—", que é a verdade.
 */
export interface LinhaDeCampanha {
  campanhaId: string;
  nome: string;
  /** `status` da campanha (ACTIVE/PAUSED/…). Nulo se ela sumiu entre as duas chamadas. */
  status: string | null;
  /** `effective_status` — a veiculação real, que difere do status quando o pai está pausado. */
  veiculacao: string | null;
  objetivo: string | null;
  /**
   * `created_time` da campanha, como a plataforma manda (`…+0000`).
   *
   * Nulo quando a linha veio SÓ de insights — campanha apagada entre as duas
   * chamadas, ou payload sem o campo. A ordenação trata nulo como "sem data" e
   * joga a linha para o fim, em vez de tratá-la como 1970 (#3911).
   */
  criadaEm: string | null;
  /** `start_time` da campanha. Desempata `criadaEm` igual, e serve de data quando ela falta. */
  iniciadaEm: string | null;
  resultado: ResultadoDaCampanha;
  gasto: number | null;
  impressoes: number | null;
  alcance: number | null;
  cpm: number | null;
  ctr: number | null;
  /**
   * Percentual já calculado (visualizações da página ÷ cliques no link × 100).
   * Nulo em campanha sem clique no link ou cujo objetivo não leva a uma página.
   */
  connectRate: number | null;
  frequencia: number | null;
  cpc: number | null;
  /** Percentual já calculado (reproduções ÷ impressões × 100). Nulo em campanha sem vídeo. */
  hookRate: number | null;
  thruPlays: number | null;
}
