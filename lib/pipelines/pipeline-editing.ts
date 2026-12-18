import { chaveDeNome, slugDeNome } from "@/lib/leads/stage-editing";

/**
 * As regras da edição dos FUNIS, sem tocar no banco.
 *
 * O andar de baixo (etapas) já tem o seu par em `lib/leads/stage-editing.ts`, e
 * este arquivo é deliberadamente simétrico a ele: mesma forma de `Resultado`,
 * mesmas mensagens em português citando o NOME, mesma separação entre validar e
 * traduzir em UPDATEs. Quem entender um entende o outro.
 *
 * ⚠️ ARQUIVAR, NÃO APAGAR — e por três motivos independentes, não um:
 * `crm_leads_pipeline_id_fkey` é `ON DELETE RESTRICT` (o banco recusa funil com
 * negócio), `webhook_sources.default_pipeline_id` é `ON DELETE CASCADE` (apagar o
 * funil apagaria a fonte de webhook do cliente EM SILÊNCIO, e o formulário
 * público pararia de captar lead), e `automation_rules.actions` cita
 * `pipeline_id` dentro de jsonb SEM FK nenhuma — ali o banco não defende nada, e
 * a regra sobreviveria apontando para o vazio.
 *
 * ⚠️ AS DEPENDÊNCIAS SÃO CONTADAS FORA DAQUI. Este módulo recebe
 * `DependenciasDoFunil` já resolvido porque as três consultas moram na borda do
 * banco (`app/api/v1/pipelines/_funis.ts`) — o que mantém as regras puras e
 * testáveis sem subir Postgres.
 */

/** O que as regras precisam saber de cada funil. Inclui os arquivados — quem filtra é este módulo. */
export interface FunilEditavel {
  id: string;
  name: string;
  slug: string;
  position: number;
  is_default: boolean;
  /**
   * Onde nasce o lead de quem já é cliente (migration 0262). Opcional porque um
   * chamador que só troca nome ou posição não precisa carregá-la, e porque a
   * coluna é nova: um objeto montado antes dela continua compilando.
   */
  is_client_pipeline?: boolean;
  is_archived: boolean;
  /** Opcional porque NENHUMA regra daqui a usa — ela só existe para a tela. */
  description?: string | null;
}

/** O que amarra o funil ao resto do sistema, contado ANTES de arquivar ou excluir. */
export interface DependenciasDoFunil {
  /** Negócios (`crm_leads`) apontando para o funil. */
  negocios: number;
  /** Nomes das fontes de webhook que têm este funil como destino padrão. */
  fontesDeWebhook: string[];
  /** Nomes das automações ATIVAS que mandam card para este funil. */
  regrasAtivas: string[];
}

export type Resultado = { ok: true } | { ok: false; erro: string };

/** Só os funis que disputam nome e aparecem na lista. */
function ativos(funis: FunilEditavel[]): FunilEditavel[] {
  return funis.filter((f) => !f.is_archived);
}

function lista(nomes: string[]): string {
  return nomes.map((n) => `«${n}»`).join(", ");
}

/**
 * Slug técnico do funil, só na criação.
 *
 * A conta é a mesma das etapas (`crm_pipelines_slug_format` e
 * `crm_stages_slug_format` são o MESMO formato) — o que muda é a raiz de
 * emergência: um funil chamado só de emoji vira `funil`, não `etapa`.
 *
 * `slugsExistentes` deve incluir os dos ARQUIVADOS: `uniq_crm_pipelines_org_slug`
 * não é parcial, funil fora da lista continua ocupando o slug.
 */
export function slugDeFunil(nome: string, slugsExistentes: string[] = []): string {
  return slugDeNome(nome, slugsExistentes, "funil");
}

/**
 * Recusa o nome que o usuário leria como duplicado.
 *
 * `funilId` é o funil sendo renomeado (`null` na criação): sem isso, renomear
 * "Clínica" para "Clínica" colidiria consigo mesmo.
 */
export function validarNomeDeFunil(
  nome: string,
  funis: FunilEditavel[],
  funilId: string | null,
): Resultado {
  if (!nome.trim()) {
    return { ok: false, erro: "Dê um nome ao funil — é o que aparece na lista e no topo do quadro." };
  }

  const chave = chaveDeNome(nome);
  // Arquivados não entram: recusar por causa de um funil que sumiu da lista
  // seria um erro sem saída — o usuário não consegue nem ver o que colidiu.
  const colisao = ativos(funis).find((f) => f.id !== funilId && chaveDeNome(f.name) === chave);
  if (colisao) {
    return { ok: false, erro: `Já existe um funil chamado «${colisao.name}». Escolha outro nome.` };
  }

  return { ok: true };
}

/**
 * O funil ATIVO que já ocupa o nome de `funilId` (#2559) — `null` quando o nome está livre.
 *
 * É a MESMA régua de `validarNomeDeFunil` (chave dobrada com `chaveDeNome`,
 * arquivados de fora), saindo como NOME e não como `Resultado` porque quem
 * chama é a rota que tira do arquivo: ela precisa do nome do outro funil para
 * citá-lo no conselho, e para traduzir a frase — `traduzir` só casa a chave do
 * dicionário quando o texto chega com o `{nome}` ainda por preencher.
 */
export function nomeOcupadoPorAtivo(funis: FunilEditavel[], funilId: string): string | null {
  const funil = funis.find((f) => f.id === funilId);
  if (!funil) return null;
  const chave = chaveDeNome(funil.name);
  const colisao = ativos(funis).find((f) => f.id !== funilId && chaveDeNome(f.name) === chave);
  return colisao?.name ?? null;
}

/**
 * Recusa o arquivamento que deixaria a operação sem quadro ou quebraria uma entrada de lead.
 *
 * ⚠️ A ORDEM DAS RECUSAS É A ORDEM DO QUE O USUÁRIO CONSEGUE RESOLVER. Quem tem
 * um funil só tem o funil padrão por definição: mandá-lo "eleger outro padrão"
 * seria um beco sem saída. Por isso a unicidade vem antes de tudo.
 */
export function validarArquivamento(
  funis: FunilEditavel[],
  funilId: string,
  deps: DependenciasDoFunil,
): Resultado {
  const funil = funis.find((f) => f.id === funilId);
  if (!funil) {
    return { ok: false, erro: "Esse funil não está mais na sua lista. Recarregue a página e tente de novo." };
  }

  if (ativos(funis).filter((f) => f.id !== funilId).length === 0) {
    return {
      ok: false,
      erro:
        `«${funil.name}» é o único funil ativo. Sem nenhum funil não há quadro para abrir nem para onde ` +
        `mandar negócio novo — crie outro funil antes de arquivar este.`,
    };
  }

  if (funil.is_default) {
    return {
      ok: false,
      erro:
        `«${funil.name}» é o funil padrão: é para ele que vai o negócio criado sem funil escolhido. ` +
        `Marque OUTRO funil como padrão antes de arquivar este.`,
    };
  }

  // #2559 — A MARCA DE FUNIL DE CLIENTES NÃO VAI PRESA NO ARQUIVO.
  //
  // Arquivar gravava só `is_archived = true` e deixava `is_client_pipeline`
  // no funil que sumia da lista. Enquanto isso, `lib/leads/nascimento-do-lead.ts`
  // filtra `is_client_pipeline` junto de `is_archived = false`: o lead de cliente
  // caía no padrão sem aviso, e ao TIRAR DO ARQUIVO a marca voltava sem ninguém
  // ter escolhido — era a surpresa nº 2 da #2559. É o MESMO molde do funil
  // padrão logo acima (`MarcaExclusiva` é um tipo só para as duas serem a mesma
  // regra), e a ordem é a mesma: o que só resolve marcando OUTRO vem antes das
  // dependências. A marca do outro tem de existir (ou ninguém decide nada), mas
  // o índice `uniq_crm_pipelines_org_client` já garante que só um a carrega.
  //
  // ⚠️ O `{nome}` NOMEIA O FUNIL COMO CHAVE DE TRADUÇÃO, não como texto final:
  // este módulo devolve PT e a rota `DELETE` faz `t(erro).replace("{nome}", …)`.
  // Aqui dentro interpolar o nome deixaria a frase fora do dicionário.
  if (funil.is_client_pipeline && !funis.some((f) => f.id !== funilId && f.is_client_pipeline)) {
    return {
      ok: false,
      erro:
        "«{nome}» é o funil de clientes: é para ele que vai o lead que já é cliente. " +
        "Marque OUTRO funil como funil de clientes antes de arquivar este.",
    };
  }

  if (deps.fontesDeWebhook.length > 0) {
    const plural = deps.fontesDeWebhook.length > 1;
    // ⚠️ A FRASE NÃO AFIRMA QUE A ENTRADA VAI PARAR, e a diferença não é
    // estilo: a contagem inclui fonte DESATIVADA (a exclusão a levaria junto
    // pelo cascade), e prometer que "o lead pararia de chegar" seria falso para
    // ela. O que vale nos dois casos é o vínculo, e é o vínculo que se diz.
    return {
      ok: false,
      erro:
        `«${funil.name}» é o destino ${plural ? "dos formulários" : "do formulário"} ${lista(deps.fontesDeWebhook)}. ` +
        `Aponte ${plural ? "os formulários" : "o formulário"} para outro funil antes de arquivar este — senão o lead ` +
        `que chegar por ${plural ? "eles" : "ele"} fica sem quadro.`,
    };
  }

  if (deps.regrasAtivas.length > 0) {
    const plural = deps.regrasAtivas.length > 1;
    return {
      ok: false,
      erro:
        `${plural ? "As automações" : "A automação"} ${lista(deps.regrasAtivas)} ${plural ? "mandam" : "manda"} card para ` +
        `«${funil.name}». Ajuste ${plural ? "essas automações" : "essa automação"} antes de arquivar o funil.`,
    };
  }

  // Funil COM negócios arquiva: some da lista e do seletor, o histórico continua
  // apontando para ele. É exatamente o que arquivar existe para fazer.
  return { ok: true };
}

/**
 * Recusa a exclusão definitiva — a operação que não tem volta.
 *
 * Herda TODA recusa do arquivamento de propósito: excluir é mais grave que
 * arquivar, então nunca pode ser mais permissivo. O que sobra é o caso honesto do
 * "criei sem querer": funil que nunca recebeu negócio nenhum.
 */
export function podeExcluirDeVez(
  funis: FunilEditavel[],
  funilId: string,
  deps: DependenciasDoFunil,
): Resultado {
  const antes = validarArquivamento(funis, funilId, deps);
  if (!antes.ok) return antes;

  if (deps.negocios > 0) {
    const funil = funis.find((f) => f.id === funilId)!;
    const n = deps.negocios;
    const um = n === 1;
    const negocio = um ? "negócio" : "negócios";
    const historico = um ? "dele" : "deles";
    /**
     * ⚠️ O CONSELHO MUDA CONFORME DE ONDE O CLIQUE VEIO (#979).
     *
     * "Arquive em vez de excluir" é a resposta certa para quem está com o funil
     * na lista viva. Mas o "Excluir de vez" que leva aqui também mora na gaveta
     * do arquivo — e para um funil que JÁ está arquivado aquilo é beco sem
     * saída: manda arquivar algo que não está na lista, que é exatamente o
     * estado sem saída da issue. A recusa em si NÃO muda (nega nos dois casos,
     * nenhuma escrita sai); só o conselho aponta para a porta que existe
     * dali — tirar do arquivo e resolver os negócios antes de excluir.
     */
    const conselho = funil.is_archived
      ? `Ele já está no arquivo, então arquivar de novo não resolve: tire-o do arquivo e ` +
        `resolva ${um ? "o negócio" : "os negócios"} antes de excluir.`
      : `Arquive em vez de excluir — o funil sai da lista e nada se perde.`;

    return {
      ok: false,
      erro:
        `«${funil.name}» tem ${n} ${negocio}, e o histórico ${historico} ` +
        `aponta para este funil. ${conselho}`,
    };
  }

  return { ok: true };
}

/** As marcas exclusivas que um funil pode carregar — uma por organização, cada uma. */
export type MarcaExclusiva = "is_default" | "is_client_pipeline";

export interface UpdateDePadrao {
  pipelineId: string;
  patch: Partial<Record<MarcaExclusiva, boolean>>;
}

/**
 * A troca de uma marca exclusiva de funil traduzida nos UPDATEs, NA ORDEM EM QUE
 * PRECISAM SAIR.
 *
 * ⚠️ A LIBERAÇÃO DO ANTERIOR VEM PRIMEIRO, e não é estética: os dois índices
 * (`uniq_crm_pipelines_org_default` e `uniq_crm_pipelines_org_client`) são
 * imediatos (não deferíveis), então marcar o novo antes de liberar o antigo é um
 * `23505` cru na cara de quem só queria trocar. Mesmo desenho de
 * `updatesDeMarcacao` para etapas.
 *
 * ⚠️ O ANTERIOR É PROCURADO ENTRE TODOS OS FUNIS, ARQUIVADOS INCLUSIVE — e este
 * parágrafo corrige uma afirmação que estava aqui e era falsa. O comentário
 * anterior dizia que o índice de padrão é parcial em `is_archived`; medido em
 * `supabase/baseline.sql`, ele é `where (is_default = true)` e mais nada. Quem
 * pulava o arquivado deixava o banco com dois marcados para liberar um só, e o
 * 23505 aparecia justamente na organização que arquivou o funil antigo em vez de
 * trocar o padrão antes — o caminho mais comum de quem reorganiza o CRM.
 */
export function updatesDeMarcaExclusiva(
  funis: FunilEditavel[],
  novoId: string,
  marca: MarcaExclusiva,
): UpdateDePadrao[] {
  const novo = funis.find((f) => f.id === novoId);
  if (!novo || novo[marca]) return [];

  const updates: UpdateDePadrao[] = [];
  const anterior = funis.find((f) => f.id !== novoId && f[marca]);
  if (anterior) updates.push({ pipelineId: anterior.id, patch: { [marca]: false } });

  updates.push({ pipelineId: novoId, patch: { [marca]: true } });
  return updates;
}

/** O nome que o resto do código já importa. Um caso de `updatesDeMarcaExclusiva`. */
export function updatesDePadrao(funis: FunilEditavel[], novoId: string): UpdateDePadrao[] {
  return updatesDeMarcaExclusiva(funis, novoId, "is_default");
}

/** Uma regra de automação como ela sai do banco — `actions` é jsonb cru. */
export interface RegraDeAutomacao {
  name: string;
  is_active: boolean;
  actions: unknown;
}

/**
 * Nomes das automações ativas que citam este funil.
 *
 * ⚠️ TUDO AQUI É DEFENSIVO PORQUE `actions` NÃO TEM SCHEMA NO BANCO. É jsonb sem
 * FK e sem CHECK: uma regra antiga, ou escrita por outra versão do produto, pode
 * ter qualquer forma. Uma exceção neste laço viraria um 500 no arquivamento —
 * erro técnico no lugar de uma pergunta simples sobre o funil.
 */
export function regrasQueApontamPara(regras: RegraDeAutomacao[], pipelineId: string): string[] {
  const nomes: string[] = [];
  for (const regra of regras) {
    if (!regra.is_active || !Array.isArray(regra.actions)) continue;
    const cita = regra.actions.some((acao) => {
      const config = (acao as { config?: unknown } | null)?.config;
      if (!config || typeof config !== "object") return false;
      return (config as { pipeline_id?: unknown }).pipeline_id === pipelineId;
    });
    if (cita) nomes.push(regra.name);
  }
  return nomes;
}

/**
 * A ORDEM DOS CAMPOS DO FUNIL (#4043) — a regra que permite reordenar sem tocar
 * em atributo nenhum.
 *
 * ⚠️ A FORMA ESCOLHIDA É A LISTA DE CHAVES, NÃO A LISTA DE CAMPOS. Aceitar
 * `settings.fields` inteiro por aqui abriria a segunda porta de escrita do
 * `settings` — a que recria campo, apaga opção e reescreve `mostrar_quando` sem
 * passar pelo `pipelineConfigPatchSchema`. Com as CHAVES na ordem, a única coisa
 * que se pede é uma PERMUTAÇÃO: o handler pega os objetos que já estão gravados,
 * na ordem pedida, e devolve. Nenhum campo nasce, nenhum morre, nenhum atributo
 * é reescrito — e o `custom_fields` dos negócios continua válido porque é lido
 * POR CHAVE.
 *
 * ⚠️ PERMUTAÇÃO EXATA OU NADA. Chave inventada, campo deixado de fora e chave
 * repetida são recusados com o nome na frase, e não "consertados" em silêncio:
 * uma lista truncada gravaria o funil sem o campo que faltou, e o card deixaria
 * de desenhar um dado que continua no banco. Quem chama traduz a recusa em 400.
 *
 * O `settings` vem cru do jsonb (`unknown`), porque é jsonb livre: campo sem
 * chave e chave repetida são estados que existem em funil velho, e a resposta é
 * recusar com o motivo — nunca deixar o item sumir da lista no caminho.
 */
export type OrdemDosCampos = { ok: true; fields: unknown[] } | { ok: false; erro: string };

export function reordenarCamposDoFunil(
  settings: Record<string, unknown> | null | undefined,
  ordem: readonly string[],
): OrdemDosCampos {
  const bruto: unknown[] | null =
    settings && Array.isArray(settings.fields) ? (settings.fields as unknown[]) : null;
  if (!bruto || bruto.length === 0) {
    return { ok: false, erro: "Este funil não tem campos personalizados para reordenar." };
  }

  const atuais: string[] = [];
  for (let i = 0; i < bruto.length; i++) {
    const item = bruto[i];
    const chave =
      item && typeof item === "object" && !Array.isArray(item)
        ? (item as { key?: unknown }).key
        : undefined;
    if (typeof chave !== "string" || chave.length === 0) {
      return {
        ok: false,
        erro:
          `O campo na posição ${i + 1} deste funil está sem chave. Abra o editor de campos e dê ` +
          `uma chave a ele antes de reordenar.`,
      };
    }
    atuais.push(chave);
  }

  // Chave repetida NO FUNIL: a ordem não tem resposta única, então nenhuma lista
  // de chaves descreve o que fazer com as duas cópias.
  const repetidas = [...new Set(atuais.filter((chave, i) => atuais.indexOf(chave) !== i))];
  if (repetidas.length > 0) {
    return {
      ok: false,
      erro:
        `Este funil tem mais de um campo com a chave ${lista(repetidas)}. Cada campo precisa de ` +
        `uma chave própria antes de reordenar.`,
    };
  }

  const vistas = new Set<string>();
  for (const chave of ordem) {
    if (vistas.has(chave)) {
      return {
        ok: false,
        erro:
          `A chave «${chave}» aparece mais de uma vez na ordem enviada. Cada campo ocupa uma ` +
          `posição só.`,
      };
    }
    vistas.add(chave);
  }

  const existentes = new Set(atuais);
  const inventadas = ordem.filter((chave) => !existentes.has(chave));
  if (inventadas.length > 0) {
    return {
      ok: false,
      erro:
        `A ordem cita campo que este funil não tem: ${lista(inventadas)}. Recarregue a página e ` +
        `tente de novo.`,
    };
  }

  const faltando = atuais.filter((chave) => !vistas.has(chave));
  if (faltando.length > 0) {
    return {
      ok: false,
      erro:
        `A ordem deixou de fora ${lista(faltando)}. Ela precisa listar todos os campos deste ` +
        `funil, e só eles — reordenar não pode apagar campo.`,
    };
  }

  // Percorre a ORDEM PEDIDA e busca o objeto já gravado: é o mesmo objeto, não
  // uma cópia normalizada, e é por isso que opção, `mostrar_quando`,
  // `obrigatorio_em`, `allow_new` e `multiple` viajam intactos.
  const fields: unknown[] = [];
  for (const chave of ordem) {
    fields.push(bruto[atuais.indexOf(chave)]);
  }
  return { ok: true, fields };
}

/**
 * As etapas com que um funil novo nasce.
 *
 * ⚠️ FUNIL SEM ETAPA É QUADRO MORTO — a doutrina do sistema vivo em uma linha: o
 * board abriria sem coluna nenhuma e não receberia negócio. E a etapa de GANHO
 * não é enfeite: `/leads/[id]/win` procura `is_won` e responde 422
 * `pipeline_no_won_stage` sem ela, ou seja, o funil nasceria incapaz de fechar
 * negócio.
 *
 * Os nomes são neutros de propósito. O gatilho `fn_seed_default_pipeline_for_org`
 * semeia um funil de e-commerce ("Carrinho abandonado") em toda org nova, e é
 * justamente isso que uma clínica não consegue usar — repetir o erro no funil
 * criado à mão seria absurdo. Tudo aqui é renomeável em Configurações › Funis.
 */
export const ETAPAS_INICIAIS: ReadonlyArray<{
  name: string;
  slug: string;
  is_won: boolean;
  is_lost: boolean;
}> = [
  { name: "Novo", slug: "novo", is_won: false, is_lost: false },
  { name: "Em andamento", slug: "em_andamento", is_won: false, is_lost: false },
  { name: "Ganho", slug: "ganho", is_won: true, is_lost: false },
  { name: "Perdido", slug: "perdido", is_won: false, is_lost: true },
];

/**
 * Posição de um funil entre dois vizinhos (`null` = ponta da lista).
 *
 * Reexportado do mesmo motor do board e das etapas: uma segunda conta de posição
 * divergiria da deles no primeiro ajuste.
 */
export { midpoint as posicaoEntre } from "@/lib/kanban/fractional-indexing";
