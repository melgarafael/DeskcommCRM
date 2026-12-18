/**
 * As duas regras que a tela de sugestão de resposta erra quando ficam soltas.
 *
 * Vivem aqui, fora da rota e fora do componente, porque as duas são decisões
 * puras — entra um valor, sai um valor — e porque as duas já falharam em
 * produção sem que nenhum teste pudesse alcançá-las de onde estavam.
 */

/** Os estados que uma sugestão pode ter, iguais aos de `ai_reply_drafts`. */
export type StatusDaSugestao =
  "generating" | "pending" | "approved" | "sending" | "sent" | "dismissed" | "stale" | "failed";

/**
 * Uma sugestão nestes estados não tem mais nada a oferecer a quem atende.
 *
 * ## O defeito, medido em produção em 2026-09-12
 *
 * O painel pedia as cinco últimas sugestões da conversa (`order by created_at
 * desc limit 5`), mostrava a primeira e **não olhava o estado dela**. Rejeitar
 * não fecha nada: a sugestão rejeitada continua sendo a mais recente, então o
 * painel seguia exibindo o texto morto — com a caixa de edição desabilitada,
 * sem botão de aprovar, sem botão de fechar (não existe nenhum no componente).
 *
 * E o caso que travou de vez: quem rejeita costuma pedir outra em seguida. Se
 * essa geração falha, nada substitui a rejeitada, e a tela fica presa naquele
 * texto indefinidamente. Foi exatamente o que aconteceu.
 *
 * `sent` entra na lista porque o texto enviado já aparece na conversa, logo
 * acima — repeti-lo numa caixa desabilitada é dizer duas vezes a mesma coisa.
 *
 * `failed` NÃO entra, de propósito: ela ainda diz o que conferir, e essa frase
 * é a única pista que sobra para quem não sabe por que a sugestão não veio.
 */
const SEM_NADA_A_OFERECER: ReadonlySet<string> = new Set<StatusDaSugestao>([
  "dismissed",
  "stale",
  "sent",
]);

/**
 * Qual sugestão o painel mostra — ou nenhuma, e aí ele volta ao estado neutro
 * (o título genérico e o botão "Sugerir resposta").
 *
 * Olha **só a mais recente**, de propósito. A alternativa — procurar na lista a
 * primeira que ainda sirva — ressuscitaria uma sugestão antiga logo depois de a
 * atual ser rejeitada, e quem atende veria um texto que já tinha sumido voltar
 * sozinho à tela. Entre mostrar demais e mostrar de menos, aqui o erro barato é
 * mostrar de menos: o botão de gerar outra está sempre ali.
 */
export function sugestaoParaMostrar<T extends { status: string }>(
  sugestoes: readonly T[] | undefined,
): T | undefined {
  const maisRecente = sugestoes?.[0];
  if (!maisRecente) return undefined;
  return SEM_NADA_A_OFERECER.has(maisRecente.status) ? undefined : maisRecente;
}

/** O que a tela diz quando a geração falha, e com que código. */
export interface MotivoDaFalha {
  readonly codigo: string;
  /**
   * A FAMÍLIA do motivo (issue #2975) — o "tipo" que o painel mostra acima da
   * frase: destinatário, conteúdo, janela do número, restrição comercial, anexo,
   * capacidades ou geração.
   *
   * Existe porque "qual veto barrou" tem duas metades: a família diz de QUE
   * assunto é o veto, e o `texto` diz o que aconteceu. Sem a família, uma lista de
   * frases soltas no mesmo parágrafo faz o operador procurar o assunto no meio do
   * texto; e a família é o que continua legível quando a frase específica muda.
   *
   * Só `motivoDoVeto` preenche: `motivoDaFalha` (exceção da rota) fala de outra
   * coisa e não tem família a declarar.
   */
  readonly tipo?: string;
  /** Em português; quem chama passa pelo `t()` para o idioma de quem lê. */
  readonly texto: string;
  /**
   * `true` quando a causa é conhecida e acionável — quem lê sabe o que fazer.
   * `false` quando caímos no genérico, e aí só o registro no servidor ajuda.
   */
  readonly acionavel: boolean;
  /**
   * Só nos vetos de ENVIO: a causa numa frase curta, sem instrução e sem ponto
   * final. O painel a usa quando a sugestão pendente veio depois de uma versão
   * barrada (doc de decisão 234), e ali `texto` mentiria — ele manda "gerar de
   * novo" e diz "nada foi enviado" sobre uma sugestão que está sendo oferecida.
   * Ausente nos códigos que não barram versão nenhuma: as paradas da geração
   * (`no_candidate`, truncamento, teto) e `unknown_preview_tool`, que a prévia
   * grava sem recusar envio algum.
   */
  readonly causa?: string;
}

/**
 * Traduz a exceção de `generateReplyDraft` na frase que quem atende lê.
 *
 * ## O defeito que isto conserta
 *
 * A rota fazia `} catch {` — **sem nome**. A causa era descartada ali mesmo, e
 * três situações sem nada em comum viravam a mesma frase: "Não foi possível
 * gerar a sugestão. Confira a publicação e a configuração do agente."
 *
 * Pior: a tela mostra o identificador da requisição junto, o que faz a mensagem
 * parecer rastreável. Não era — nada tinha sido registrado, em lugar nenhum,
 * então o identificador não levava a nada. Um número que promete e não entrega
 * é pior que nenhum número: manda a pessoa procurar onde não há o que achar.
 *
 * Medido: o dono da instalação levou o erro para o suporte com o identificador
 * em mãos, e não havia como descobrir a causa nem lendo o código — só sabotando
 * cada caminho para ver qual produzia aquela frase.
 *
 * As duas causas nomeadas são as que `generateReplyDraft` lança de propósito;
 * o resto (falha do provedor de IA, tempo esgotado, rede, erro de SQL) cai no
 * genérico — e aí a frase deixa de fingir que sabe, e diz que o motivo ficou
 * registrado.
 */
export function motivoDaFalha(erro: unknown): MotivoDaFalha {
  const marca = erro instanceof Error ? erro.message : String(erro ?? "");
  if (marca === "reply_no_agent")
    return {
      codigo: "reply_no_agent",
      texto:
        "Nenhum agente publicado atende este canal. Publique uma versão do agente em IA › Agentes.",
      acionavel: true,
    };
  if (marca === "reply_context_unavailable")
    return {
      codigo: "reply_context_unavailable",
      texto:
        "Não dá para sugerir nesta conversa: o contato pediu para não receber mensagens, foi anonimizado, ou o histórico não pôde ser lido.",
      acionavel: true,
    };
  return {
    codigo: "reply_unavailable",
    texto:
      "Não foi possível gerar a sugestão. O motivo ficou registrado no servidor com o identificador abaixo.",
    acionavel: false,
  };
}

/**
 * As FAMÍLIAS de motivo que o painel mostra como "tipo" (issue #2975).
 *
 * São poucas de propósito: o código é do motor e muda com ele, a família é do
 * produto e responde à pergunta que quem atende faz primeiro — "isto é sobre o
 * contato, sobre o texto, sobre o número ou sobre o anexo?".
 */
export const TIPOS_DE_VETO = {
  destinatario: "Destinatário",
  conteudo: "Conteúdo da resposta",
  janela: "Janela e limites do número",
  comercial: "Restrição comercial",
  anexo: "Anexo da resposta",
  capacidades: "Capacidades do agente",
  geracao: "Geração da sugestão",
} as const;

/**
 * O que a tela diz quando um VETO da prévia barrou a sugestão (issue #2975).
 *
 * O rascunho assistido guarda só o CÓDIGO do primeiro impedimento
 * (`ai_reply_drafts.error_code`, gravado por `reply-drafts.ts` a partir de
 * `result.impediments[0].code`); a frase que o veto carregava morre no servidor.
 * Sem esta tradução, o painel de revisão mostrava a MESMA frase genérica para
 * todos os vetos — de "o contato está descadastrado" a "a janela de 24h
 * fechou" —, e quem atende não tinha como saber o caso nem o que fazer.
 *
 * Os códigos são contrato do motor (`guardrails/before-send.ts`, promessa,
 * afirmação de fato, mídia da prévia). A substância dos textos é a mesma de
 * `lib/inbox/retention-copy.ts`, que traduz os vetos do envio AUTÔNOMO; o
 * formato aqui é outro porque a superfície é outra: lá é um aviso de retenção
 * com título e os knobs do número; aqui é UM rascunho que falhou.
 *
 * `null` para código ausente ou desconhecido — quem chama mantém o texto
 * genérico, que continua verdadeiro.
 */
export function motivoDoVeto(codigo: string | null | undefined): MotivoDaFalha | null {
  switch (codigo) {
    case "contato_bloqueado":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.destinatario,
        causa: "o contato pediu para não receber mensagens (opt-out)",
        acionavel: false,
        texto:
          "O contato pediu para não receber mensagens (opt-out): o envio pelo automático fica bloqueado. Nada a enviar.",
      };
    case "atendimento_com_humano":
      // #3310: NÃO é opt-out. A conversa foi passada para a equipe (ou alguém a
      // pausou à mão) e o contato não pediu para sair — dizer "descadastrado"
      // aqui faz quem atende abandonar um cliente vivo. `acionavel: true`
      // porque há o que fazer, e o texto diz o quê.
      return {
        codigo,
        tipo: TIPOS_DE_VETO.destinatario,
        causa: "a conversa estava com a equipe, com o atendimento automático pausado",
        acionavel: true,
        texto:
          "A conversa está com a equipe: o atendimento automático está pausado. Use “Devolver ao automático” para a IA voltar a responder.",
      };
    case "lgpd_anonymized":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.destinatario,
        causa: "o contato foi anonimizado (LGPD)",
        acionavel: false,
        texto: "Este contato foi anonimizado (LGPD) — é proibido enviar mensagens a ele.",
      };
    case "lgpd_missing_legal_basis":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.destinatario,
        causa: "não havia base legal (LGPD) registrada para o primeiro contato com este lead",
        acionavel: true,
        texto:
          "Não há base legal (LGPD) registrada para o primeiro contato com este lead. O time precisa regularizar o cadastro antes de abordar.",
      };
    case "promise_out_of_table":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.conteudo,
        causa: "prometia um preço ou condição fora da tabela aprovada",
        acionavel: true,
        texto:
          "A resposta prometia um preço ou condição fora da tabela aprovada. Ajuste a tabela de promessas ou gere de novo sem a promessa.",
      };
    case "promise_semantic":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.conteudo,
        causa: "continha uma promessa que o sistema não registrou",
        acionavel: true,
        texto:
          "A resposta continha uma promessa que o sistema não registrou (ex.: um retorno combinado). Marque o retorno ou gere de novo sem prometer.",
      };
    case "case_promise_without_case":
    // #2916 — o mesmo efeito para quem opera; o código separado serve ao trace e ao fail-safe.
    case "followup_promise_without_followup":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.conteudo,
        causa: "prometia voltar a falar com o cliente sem deixar o retorno marcado no CRM",
        acionavel: true,
        texto:
          "A resposta prometeu voltar a falar com o cliente, mas não deixou o retorno marcado no CRM. Agende o retorno ou gere de novo sem a promessa.",
      };
    case "internal_vocabulary_leak":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.conteudo,
        causa: "usava um termo interno que não pode chegar ao cliente",
        acionavel: true,
        texto:
          "A resposta usava um termo interno que não pode chegar ao cliente. Gere de novo — se repetir, ajuste o texto do agente.",
      };
    case "clinical_claim":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.conteudo,
        causa: "fazia uma afirmação clínica, e a camada de afirmações clínicas está ligada",
        acionavel: true,
        texto:
          "A resposta fazia uma afirmação clínica, e a camada de afirmações clínicas está ligada nesta organização. Gere de novo sem o trecho.",
      };
    case "agenda_stall_sem_ferramenta":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.conteudo,
        causa: "dependia de horário, e o agente não tem ferramenta de agenda ligada",
        acionavel: true,
        texto:
          "A resposta ia depender de horário, mas o agente não tem ferramenta de agenda ligada. Ligue a agenda no agente ou gere de novo sem horário.",
      };
    case "registro_afirmado_sem_efeito":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.conteudo,
        causa: "dizia que o interesse do cliente foi registrado, mas nada foi gravado neste turno",
        acionavel: true,
        texto:
          "A resposta dizia que o interesse do cliente foi registrado, mas a ferramenta de registro não gravou nada neste turno. Nada foi enviado — ligue a criação de negócio no agente ou gere de novo com o registro de fato.",
      };
    case "disclosure_required":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.conteudo,
        causa: "não se apresentava como assistente virtual na primeira mensagem a um contato novo",
        acionavel: true,
        texto:
          "A primeira mensagem a um contato novo precisa se apresentar como assistente virtual. Ajuste o modelo de apresentação e gere de novo.",
      };
    case "messaging_window_closed":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.janela,
        causa: "a janela de 24 horas com este contato estava fechada",
        acionavel: true,
        texto:
          "A janela de 24 horas com este contato fechou: o canal recusa texto livre. Responda com um modelo aprovado ou aguarde o contato escrever de novo.",
      };
    case "factual_claim_contradicted":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.conteudo,
        causa: "afirmava um fato que o material de referência CONTRADIZ",
        acionavel: true,
        texto:
          "A resposta afirmava um fato que o material de referência CONTRADIZ. Nada foi enviado — confira a base de conhecimento e gere de novo.",
      };
    case "factual_claim_unsupported":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.conteudo,
        causa: "afirmava um fato sem apoio no material de referência",
        acionavel: true,
        texto:
          "A resposta afirmava um fato sem apoio no material de referência. Nada foi enviado — confira a base de conhecimento e gere de novo.",
      };
    case "produto_nao_encontrado":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "ia mostrar um produto que não foi encontrado no cadastro",
        acionavel: true,
        texto:
          "A resposta ia mostrar um produto que não foi encontrado no cadastro. Confira o produto e gere de novo.",
      };
    case "unknown_preview_tool":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.capacidades,
        acionavel: true,
        texto:
          "A sugestão tentou usar uma ação que a prévia não reconhece. Gere de novo; se repetir, revise as ferramentas ligadas no agente.",
      };
    case "generation_failed":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.geracao,
        acionavel: true,
        texto:
          "A geração da sugestão falhou, ou o contexto da conversa não pôde ser montado. Tente de novo; se repetir, o motivo ficou registrado no servidor.",
      };
    case "max_steps_exhausted":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.geracao,
        acionavel: true,
        texto:
          'O agente gastou o teto de passos da configuração em consultas e terminou sem propor uma resposta. Nada foi enviado. Gere de novo; se repetir, aumente "Ações por atendimento" no agente ou reduza o que ele precisa consultar antes de responder.',
      };
    case "output_truncated":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.geracao,
        acionavel: true,
        texto:
          "A geração da sugestão foi cortada no limite de tamanho da resposta e parou antes de propor algo. Nada foi enviado ao cliente. Gere de novo; se repetir, reduza o que o agente precisa escrever de uma vez ou aumente o teto de tokens de saída do provedor.",
      };
    case "correction_no_decision":
      // #5762 — a correção do turno mudo terminou sem resposta e sem declarar o
      // silêncio por `finish_without_reply`: é falha da correção, não decisão.
      return {
        codigo,
        tipo: TIPOS_DE_VETO.geracao,
        acionavel: true,
        texto:
          "A correção automática terminou sem propor resposta e sem declarar uma decisão válida de não responder. Nada foi enviado ao cliente. Gere de novo; se repetir, revise a execução do agente.",
      };
    case "no_candidate":
      // A prévia terminou sem nenhum send_message aceito e SEM causa de parada
      // (#3093): truncamento, teto de passos e texto solto (este, depois da
      // correção do turno mudo) ganharam código próprio. O que sobra é a
      // DECISÃO — a saudação automática do WhatsApp Business de quem foi
      // abordado (o caso do #3092), ou o agente que só propôs uma ação e não
      // escreveu. Decisão não é defeito: o texto não culpa a configuração e
      // oferece gerar de novo caso a pessoa esperasse uma resposta.
      return {
        codigo,
        tipo: TIPOS_DE_VETO.geracao,
        acionavel: true,
        texto:
          "O agente decidiu não responder: terminou sem propor uma resposta e sem nenhum impedimento no caminho. Se você esperava uma, gere de novo; senão, não há nada a enviar.",
      };
    case "contato_interno":
      // #2975 — o `stopGate` também veta por ETIQUETA de contato interno. O painel
      // mandava "conferir a configuração do agente" para um caso que não tem o que
      // configurar: quem está do outro lado é da própria equipe.
      return {
        codigo,
        tipo: TIPOS_DE_VETO.destinatario,
        causa: "o contato é interno, marcado por etiqueta da equipe",
        acionavel: false,
        texto:
          "Este contato é interno (tem etiqueta da lista de contatos internos): a IA não responde a ele, como numa conversa assumida pela equipe. Nada a enviar.",
      };
    case "concessao_sem_lastro":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.conteudo,
        causa: "oferecia um desconto ou condição sem lastro na tabela de valores",
        acionavel: true,
        texto:
          "A resposta oferecia um desconto ou uma condição que só aparece do lado do cliente — não há lastro na tabela de valores. Nada foi enviado: registre o combinado ou gere de novo sem a concessão.",
      };
    case "handoff_promise_without_handoff":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.conteudo,
        causa: "prometia passar a conversa para a equipe sem ter acionado a passagem",
        acionavel: true,
        texto:
          "A resposta prometeu passar a conversa para a equipe, mas a passagem não foi acionada neste turno. Gere de novo com a passagem ou sem a promessa.",
      };
    case "commercial_requires_human":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.comercial,
        causa: "falava de valores ou negociação, que nesta empresa só a equipe trata",
        acionavel: true,
        texto:
          "Esta empresa deixa valores e negociação só com a equipe, e a resposta falava disso. Nada foi enviado: quem responde é uma pessoa — a passagem para a equipe já está entre as ações propostas.",
      };
    case "outside_window":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.janela,
        causa: "o número estava fora da janela de envio",
        acionavel: true,
        texto:
          "O número está fora da janela de envio agora. Nada foi enviado: gere de novo quando a janela reabrir.",
      };
    case "warmup_cap":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.janela,
        causa: "o número está em aquecimento e o limite do dia foi atingido",
        acionavel: true,
        texto:
          "Este número ainda está em aquecimento e o limite diário de envios dele foi atingido — é proteção contra bloqueio do WhatsApp. Nada foi enviado: a sugestão volta a sair amanhã.",
      };
    case "daily_cap":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.janela,
        causa: "o limite diário de envios do número foi atingido",
        acionavel: true,
        texto:
          "O limite diário de envios deste número foi atingido — é proteção contra bloqueio do WhatsApp. Nada foi enviado: libera de novo amanhã.",
      };
    case "followup_cap":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.janela,
        causa: "o limite diário de follow-ups do número foi atingido",
        acionavel: true,
        texto:
          "O limite diário de follow-ups deste número foi atingido — proteção contra bloqueio do WhatsApp. Nada foi enviado: a mensagem volta amanhã.",
      };
    case "mass_identical":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.janela,
        causa: "a mesma mensagem estava se repetindo em massa pelo número",
        acionavel: true,
        texto:
          "A mesma mensagem já saía em massa por este número, e o envio foi segurado para ele não parecer robô para o WhatsApp. Nada foi enviado: personalize o texto com o contexto do contato e gere de novo.",
      };
    case "imagem_e_produto_juntos":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "pedia foto do catálogo e imagem por link na mesma mensagem",
        acionavel: true,
        texto:
          "A resposta pedia foto do catálogo e imagem por link na mesma mensagem, e só um dos dois pode ir. Gere de novo escolhendo um deles.",
      };
    case "material_e_produto_juntos":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "pedia material da empresa e fotos do catálogo na mesma mensagem",
        acionavel: true,
        texto:
          "A resposta pedia um documento da empresa e fotos do catálogo na mesma mensagem, e só um anexo pode ir. Gere de novo escolhendo um deles.",
      };
    case "material_nao_encontrado":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "ia anexar um material que não está ativo na lista do agente",
        acionavel: true,
        texto:
          "O material que a resposta ia anexar não está ativo na lista deste agente — material de outro agente, inativo ou inexistente não é enviado. Ligue o material no agente e gere de novo.",
      };
    case "material_fora_da_organizacao":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "o arquivo do material não está na pasta desta empresa",
        acionavel: true,
        texto:
          "O arquivo deste material não está na pasta desta empresa, então ele não é enviado. Cadastre o material de novo no acervo antes de usá-lo numa resposta.",
      };
    case "material_incompativel_com_canal":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "o material não é aceito por este canal",
        acionavel: true,
        texto:
          "O material não é aceito por este canal: o tipo ou o formato do arquivo não vai pelo WhatsApp. Troque o arquivo ou gere de novo sem o anexo.",
      };
    case "material_tipo_recusado":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "o material não tem tipo reconhecido, ou é áudio",
        acionavel: true,
        texto:
          "O tipo deste material não é enviável: material da empresa sai como documento, imagem ou vídeo MP4, e áudio tem o caminho da nota de voz. Converta o arquivo antes de cadastrá-lo.",
      };
    case "material_tamanho_invalido":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "o arquivo do material está vazio ou sem tamanho registrado",
        acionavel: true,
        texto:
          "O arquivo deste material está vazio ou sem tamanho registrado, então ele não é enviado. Suba o arquivo de novo no acervo.",
      };
    case "material_grande_demais":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "o arquivo do material passa do limite de tamanho do canal",
        acionavel: true,
        texto:
          "O arquivo deste material passa do limite de tamanho aceito para o tipo dele (o vídeo tem o limite do WhatsApp). Reduza o arquivo ou gere de novo sem o anexo.",
      };
    case "material_limite_do_dia":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "o material já foi enviado 3 vezes nesta conversa nas últimas 24 horas",
        acionavel: true,
        texto:
          "Este material já foi enviado três vezes nesta conversa nas últimas 24 horas — o limite é 3. Se o cliente pedir de novo, responda em texto dizendo que o arquivo já está acima na conversa.",
      };
    case "material_ja_enviado":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "o material já foi enviado nesta conversa nos últimos 7 dias",
        acionavel: true,
        texto:
          "Este material já foi enviado nesta conversa nos últimos 7 dias e o cliente não pediu de novo. Gere de novo sem o anexo, ou reenvie quando o cliente pedir explicitamente.",
      };
    case "material_nao_copiado":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "não foi possível preparar o arquivo do material agora",
        acionavel: true,
        texto:
          "Não foi possível preparar o arquivo deste material agora, e ele não foi enviado. Tente de novo em instantes; se repetir, a equipe envia o arquivo pela conversa.",
      };
    case "material_nao_preparado":
    case "midia_nao_preparada":
      return {
        codigo,
        tipo: TIPOS_DE_VETO.anexo,
        causa: "a prévia não conseguiu preparar o anexo da resposta",
        acionavel: true,
        texto:
          "A prévia não conseguiu preparar o anexo desta resposta, então não há como afirmar que ele sairia no envio real. Corrija a preparação do arquivo e gere de novo.",
      };
    case "capabilities_unavailable":
      // Não barra uma VERSÃO: as ferramentas ligadas no agente não carregaram
      // neste turno. Por isso não tem `causa` (o aviso de versão barrada mentiria)
      // e continua acionável — a correção é nas ferramentas do agente.
      return {
        codigo,
        tipo: TIPOS_DE_VETO.capacidades,
        acionavel: true,
        texto:
          "As capacidades configuradas no agente não puderam ser carregadas neste turno, e a resposta sairia sem elas. Gere de novo; se repetir, revise as ferramentas ligadas no agente.",
      };
    default:
      return null;
  }
}

/**
 * Os códigos que `motivoDoVeto` conhece — exportado para o teste varrer TODOS
 * (um case novo sem par no teste deixa de ser silencioso) e para quem quiser
 * medir cobertura.
 */
export const CODIGOS_DE_VETO_CONHECIDOS: readonly string[] = [
  "contato_bloqueado",
  "atendimento_com_humano",
  "lgpd_anonymized",
  "lgpd_missing_legal_basis",
  "promise_out_of_table",
  "promise_semantic",
  "case_promise_without_case",
  "followup_promise_without_followup",
  "internal_vocabulary_leak",
  "clinical_claim",
  "agenda_stall_sem_ferramenta",
  "registro_afirmado_sem_efeito",
  "disclosure_required",
  "messaging_window_closed",
  "factual_claim_contradicted",
  "factual_claim_unsupported",
  "produto_nao_encontrado",
  "unknown_preview_tool",
  "generation_failed",
  // #3093 — a parada da geração deixou de se chamar `no_candidate`: estes dois
  // são o truncamento (`finish_reason = 'length'`) e o teto de `max_steps`.
  "output_truncated",
  "max_steps_exhausted",
  "correction_no_decision",
  "no_candidate",
  // #2975 — os vetos que chegavam ao painel SEM tradução e caíam na frase
  // genérica. O `stopGate` também veta por etiqueta de contato interno; a cadeia
  // ganhou concessão sem lastro e promessa de passagem sem passagem; a prévia
  // veta conflito de anexos, material da empresa (7 recusas) e as capacidades que
  // não carregaram; e o número tem quatro travas próprias (janela, aquecimento,
  // teto do dia e teto do follow-up) mais a repetição em massa. Das quatro
  // travas, só a janela chega ao rascunho da prévia: ela roda como RESPOSTA, e a
  // resposta não passa pelos tetos (`pacing/engine.ts`). Os três tetos ficam aqui
  // para quem mostrar o código fora da prévia, não na lista abaixo.
  "contato_interno",
  "concessao_sem_lastro",
  "handoff_promise_without_handoff",
  "commercial_requires_human",
  "outside_window",
  "warmup_cap",
  "daily_cap",
  "followup_cap",
  "mass_identical",
  "imagem_e_produto_juntos",
  "material_e_produto_juntos",
  "material_nao_encontrado",
  "material_fora_da_organizacao",
  "material_incompativel_com_canal",
  "material_tipo_recusado",
  "material_tamanho_invalido",
  "material_grande_demais",
  "material_limite_do_dia",
  "material_ja_enviado",
  "material_nao_copiado",
  "material_nao_preparado",
  "midia_nao_preparada",
  "capabilities_unavailable",
];

/**
 * Os códigos que a PRÉVIA ASSISTIDA pode gravar em `ai_reply_drafts.error_code`.
 *
 * Lista fechada de propósito: é o contrato entre o motor e o painel de revisão.
 * Todo código daqui TEM de ter motivo (`motivoDoVeto`) — o teste desta lista é o
 * que impede o retorno da frase genérica quando um gate novo aparece. Um código
 * fora daqui que chegue ao rascunho continua caindo no texto genérico, que segue
 * verdadeiro; o que não pode é um código CONHECIDO do motor ficar sem tradução.
 *
 * Origem de cada família:
 *  - cadeia `before_send` (`guardrails/before-send.ts` + `pacing/` + `spinning/`
 *    + `promise/`): o que a `evaluateBeforeSend` devolve em `veto.code` com o
 *    contexto da prévia. Do `pacing/`, só `outside_window`: a prévia monta o
 *    contexto com `resposta: true`, e `decidePacing` libera a resposta antes de
 *    qualquer teto — `warmup_cap`, `daily_cap` e `followup_cap` não chegam aqui;
 *  - prévia (`agent/preview.ts`): conflito de anexos, mídia/material recusados e
 *    ferramenta desconhecida;
 *  - turno (`agent/inbound-turn.ts`): capacidades que não carregaram, restrição
 *    comercial e o desfecho sem candidato;
 *  - rascunho (`agent/reply-drafts.ts`): `generation_failed` no `catch`.
 */
export const CODIGOS_DE_IMPEDIMENTO_DA_PREVIA: readonly string[] = [
  // cadeia before_send
  "contato_bloqueado",
  "contato_interno",
  "atendimento_com_humano",
  "lgpd_anonymized",
  "lgpd_missing_legal_basis",
  "outside_window",
  "mass_identical",
  "messaging_window_closed",
  "promise_out_of_table",
  "concessao_sem_lastro",
  "promise_semantic",
  "factual_claim_contradicted",
  "factual_claim_unsupported",
  "case_promise_without_case",
  "followup_promise_without_followup",
  "handoff_promise_without_handoff",
  "internal_vocabulary_leak",
  "clinical_claim",
  "commercial_requires_human",
  "agenda_stall_sem_ferramenta",
  "registro_afirmado_sem_efeito",
  "disclosure_required",
  // prévia
  "produto_nao_encontrado",
  "midia_nao_preparada",
  "imagem_e_produto_juntos",
  "material_e_produto_juntos",
  "material_nao_encontrado",
  "material_fora_da_organizacao",
  "material_tipo_recusado",
  "material_incompativel_com_canal",
  "material_tamanho_invalido",
  "material_grande_demais",
  "material_limite_do_dia",
  "material_ja_enviado",
  "material_nao_copiado",
  "material_nao_preparado",
  "unknown_preview_tool",
  // turno
  "capabilities_unavailable",
  "output_truncated",
  "max_steps_exhausted",
  "correction_no_decision",
  "no_candidate",
  // rascunho
  "generation_failed",
];

/**
 * O rascunho tem algo a OFERECER a quem atende?
 *
 * Decide o estado do `ai_reply_drafts` no fim da prévia (`reply-drafts.ts`), e
 * o defeito que isto conserta é o caso 2 da issue #3093: o rascunho ia para
 * `failed` sempre que o corpo ficava vazio — inclusive quando o agente tinha
 * proposto uma ação e só não escreveu (registrar a proposta, passar para a
 * equipe, etiquetar). O painel então dizia "Não foi possível concluir a
 * sugestão" para um desfecho que deu certo, e a proposta registrada aparecia
 * como falha da geração.
 *
 * `failed` continua sendo o desfecho certo quando NÃO há nada: nem resposta, nem
 * proposta. Aí a frase da tela é a única pista de que a geração não entregou.
 *
 * A regra é a MESMA que o SQL usa (`reply-drafts.ts` passa este booleano como o
 * parâmetro do `case`), para não haver duas versões dela em dois lugares.
 *
 * A proposta sozinha só conta quando o desfecho é a DECISÃO (`no_candidate`, ou
 * nenhum impedimento). Um veto (opt-out, LGPD, janela de 24h), o truncamento ou
 * o teto de passos seguidos de proposta continuam `failed`: o painel só mostra o
 * motivo (`motivoDoVeto`) em `failed`, e em `pending` quem atende veria a lista
 * de propostas sem saber por que não há resposta — o #2975 de volta.
 */
export function temOfertaAoAtendente(
  body: string,
  propostas: readonly unknown[] | null | undefined,
  codigoDoImpedimento: string | null | undefined,
): boolean {
  return (
    body.trim() !== "" ||
    ((propostas?.length ?? 0) > 0 &&
      (codigoDoImpedimento == null || codigoDoImpedimento === "no_candidate"))
  );
}
