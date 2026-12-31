/**
 * O que a contagem de uso quer dizer para quem configura o agente.
 *
 * `fn_agent_tool_usage` devolve números crus (total, falhas, em_teste, última
 * vez). Número cru na tela é ruído: o invariante 5 da doutrina exige que todo
 * dado exibido responda "por que estou vendo isto e o que faço a seguir".
 *
 * Aqui cada capacidade vira um SINAL com uma recomendação em português. Puro e
 * sem I/O de propósito — a precedência entre os sinais é a parte que erra
 * sozinha, e é o que o teste prende.
 */
import { COBERTA_PELA_NATIVA } from "@/lib/mcp/tools/ferramentas-do-harness";
import type { ToolRisk } from "@/lib/mcp/tools/pacotes";

/** Uma linha como `fn_agent_tool_usage` devolve. */
export interface LinhaDeUso {
  tool_name: string;
  total: number;
  falhas: number;
  em_teste: number;
  ultima_vez: string | null;
}

/** O mínimo do catálogo que a projeção precisa. */
export interface CapacidadeConhecida {
  name: string;
  rotulo: string;
  o_que_toca: string;
  risco: ToolRisk;
}

export type SinalDeUso =
  | "fora_da_configuracao"
  | "so_falha"
  | "falhando"
  | "nunca_usada"
  | "recem_ligada"
  | "so_em_teste"
  | "saudavel";

export interface CapacidadeComUso extends CapacidadeConhecida {
  ligada: boolean;
  total: number;
  falhas: number;
  em_teste: number;
  ultima_vez: string | null;
  sinal: SinalDeUso;
  /** O "e daí?" — o que o humano faz com este número. */
  recomendacao: string;
}

/**
 * Ordem de gravidade. É a ordem em que os cartões aparecem: o que exige ação
 * primeiro, o que está bem por último. Também é a precedência entre sinais —
 * uma capacidade que só falhou, e só em teste, é um problema de falha, não uma
 * curiosidade sobre teste.
 */
const GRAVIDADE: Record<SinalDeUso, number> = {
  so_falha: 0,
  falhando: 1,
  fora_da_configuracao: 2,
  nunca_usada: 3,
  so_em_teste: 4,
  saudavel: 5,
  // Recém-ligada não pede decisão nenhuma: vai para o fim da lista.
  recem_ligada: 6,
};

function classificar(
  ligada: boolean,
  uso: LinhaDeUso | undefined,
  configuracaoRecente: boolean,
): SinalDeUso {
  const total = uso?.total ?? 0;
  const falhas = uso?.falhas ?? 0;
  const emTeste = uso?.em_teste ?? 0;

  // "Nunca usada nos últimos 30 dias, considere desligar" só quer dizer algo se
  // a capacidade TEVE 30 dias para ser usada. Numa configuração feita agora, a
  // mesma frase manda o dono desligar o que ele acabou de ligar — foi o que a
  // prova com IA real mostrou: 7 capacidades "pedindo decisão" dois minutos
  // depois de criadas.
  if (total === 0) return configuracaoRecente ? "recem_ligada" : "nunca_usada";
  if (falhas === total) return "so_falha";
  if (falhas > 0) return "falhando";
  if (!ligada) return "fora_da_configuracao";
  if (emTeste === total) return "so_em_teste";
  return "saudavel";
}

function recomendar(
  sinal: SinalDeUso,
  uso: { total: number; falhas: number; em_teste: number },
  janelaEmDias: number,
): string {
  if (sinal === "recem_ligada") {
    return "Ligada há pouco tempo. Ainda não houve atendimento em que ela fosse útil — volte aqui depois de alguns dias.";
  }
  switch (sinal) {
    case "so_falha":
      return uso.total === 1
        ? "A única tentativa falhou. Abra a execução para ver o motivo — enquanto isso o agente tenta e não consegue."
        : `Todas as ${uso.total} tentativas falharam. Abra as execuções para ver o motivo — enquanto isso o agente tenta e não consegue.`;
    case "falhando":
      return `${uso.falhas} de ${uso.total} tentativas falharam. Vale abrir as execuções e entender o que a impede.`;
    case "fora_da_configuracao":
      // Não afirme a causa: quem cai aqui pode ser o pedido de ajuda humana
      // (que o sistema oferece sozinho) ou uma capacidade desligada DEPOIS de
      // já ter sido usada. Dizer "é o caso do pedido de ajuda humana" mente na
      // segunda hipótese, e foi o que a prova em tela pegou.
      return "O agente usou esta capacidade sem ela estar ligada nesta configuração. Ou ela foi desligada depois de já ter sido usada, ou é o pedido de ajuda humana — esse o sistema oferece sozinho quando o repasse para uma pessoa está ativado.";
    case "nunca_usada":
      return `Ligada e nunca usada nos últimos ${janelaEmDias} dias. Ela ocupa uma das vagas e concorre com as outras quando o agente escolhe o que fazer — considere desligar.`;
    case "so_em_teste":
      return "Só foi usada nos seus testes. Nenhum atendimento real precisou dela ainda.";
    case "saudavel":
      return uso.em_teste > 0
        ? `${uso.total} usos, nenhuma falha (${uso.em_teste} em teste).`
        : `${uso.total} usos, nenhuma falha.`;
  }
}

export interface MontarUsoInput {
  /** `tool_ids` da versão que o humano está olhando. */
  ligadas: ReadonlyArray<string>;
  catalogo: ReadonlyArray<CapacidadeConhecida>;
  linhas: ReadonlyArray<LinhaDeUso>;
  janelaEmDias: number;
  /**
   * Quando esta configuração passou a valer (ISO). Se ela é mais nova que a
   * janela, "nunca usada" não é diagnóstico — é só o relógio.
   */
  configuradaEm?: string | null;
  /** Injetável para o teste não depender do relógio da máquina. */
  agora?: number;
}

/**
 * Junta configuração (o que está ligado) com realidade (o que foi usado).
 *
 * Entram no resultado as capacidades ligadas E as usadas. Uma capacidade
 * desligada e nunca usada não é informação — é o estado de quase tudo no
 * catálogo, e listá-la afogaria as poucas linhas que pedem decisão.
 */
export function montarUsoDeCapacidades(input: MontarUsoInput): CapacidadeComUso[] {
  const { ligadas, catalogo, linhas, janelaEmDias, configuradaEm } = input;

  const agora = input.agora ?? Date.now();
  const configuracaoRecente =
    configuradaEm != null &&
    agora - new Date(configuradaEm).getTime() < janelaEmDias * 86_400_000;

  const usoPorNome = new Map(linhas.map((l) => [l.tool_name, l]));
  const ligadasSet = new Set(ligadas);

  const nomes = new Set<string>([...ligadas, ...linhas.map((l) => l.tool_name)]);
  const porNome = new Map(catalogo.map((c) => [c.name, c]));

  const resultado: CapacidadeComUso[] = [];
  for (const name of nomes) {
    const uso = usoPorNome.get(name);
    const ligada = ligadasSet.has(name);
    const conhecida = porNome.get(name);
    const sinal = classificar(ligada, uso, configuracaoRecente);
    const total = uso?.total ?? 0;
    const falhas = uso?.falhas ?? 0;
    const emTeste = uso?.em_teste ?? 0;
    // A capacidade que a ferramenta interna cobre sai do atendimento quando a
    // interna está lá (`COBERTA_PELA_NATIVA`), e o uso da interna não entra nesta
    // contagem. "Considere desligar por concorrer com as outras" seria falso; a
    // linha fica (falhar aberto na informação) e diz o que vale nos dois casos.
    const coberta = COBERTA_PELA_NATIVA[name];
    const recomendacao =
      coberta !== undefined && sinal === "nunca_usada"
        ? coberta.nota
        : recomendar(sinal, { total, falhas, em_teste: emTeste }, janelaEmDias);

    resultado.push({
      name,
      // Capacidade que saiu do catálogo entre a configuração e agora: mostrar o
      // id cru é feio, mas sumir com a linha esconderia uso real do agente.
      rotulo: conhecida?.rotulo ?? name,
      o_que_toca: conhecida?.o_que_toca ?? "Capacidade removida do sistema",
      risco: conhecida?.risco ?? "atencao",
      ligada,
      total,
      falhas,
      em_teste: emTeste,
      ultima_vez: uso?.ultima_vez ?? null,
      sinal,
      recomendacao,
    });
  }

  return resultado.sort((a, b) => {
    const porGravidade = GRAVIDADE[a.sinal] - GRAVIDADE[b.sinal];
    if (porGravidade !== 0) return porGravidade;
    if (b.total !== a.total) return b.total - a.total;
    return a.rotulo.localeCompare(b.rotulo, "pt-BR");
  });
}

/**
 * A CHAVE ÚNICA do termo: título do aviso, contagem, dedup E o painel comparam
 * SEMPRE por aqui (#484). Mora neste módulo, que é puro, para o painel e o
 * aviso (`aviso-de-busca-vazia.ts`) lerem a MESMA régua. Minúsculas porque "Pizza" e "pizza" são a mesma pergunta do cliente;
 * espaços colapsados porque "pizza  grande" e "pizza grande" também.
 *
 * Não dobra acento de propósito: a régua do repo para busca sem acento é a
 * coluna do banco (`contacts.busca_sem_acento`), e trazer meia-régua para cá
 * faria duas verdades sobre o mesmo termo.
 */
export function normalizarTermoDaBusca(termo: string): string {
  return termo.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Uma linha como `fn_agent_tool_usage_por_termo` devolve. */
export interface LinhaDeTermo {
  tool_name: string;
  termo: string;
  total: number;
  falhas: number;
  ultima_vez: string | null;
}

/** Um termo que não achou, já pronto para a tela. */
export interface TermoSemResultado {
  tool_name: string;
  termo: string;
  total: number;
  falhas: number;
  /** `falhas / total`, entre 0 e 1 — separa "termo difícil" de "não existe". */
  taxa_de_falha: number;
  ultima_vez: string | null;
}

/**
 * Os termos que NÃO acharam — a lista de compras do dono da loja (#484, caminho 2).
 *
 * `fn_agent_tool_usage` diz "quantas falhas"; isto diz QUAL termo falha, e com
 * que frequência. Só entra termo que falhou alguma vez: um termo que sempre acha
 * é sucesso e não pede ação nenhuma. A ordem é por número de falhas (o que mais
 * dói primeiro); empate desempata pela taxa (o que falha SEMPRE é mais grave que
 * o que falha às vezes) e, por fim, pelo termo, para a lista ser estável.
 *
 * Puro de propósito: a precedência é a parte que erra sozinha, e é o que o teste
 * prende. Não é a tela nem o aviso (caminho 3, fora do recorte) — é o dado.
 */
export function termosSemResultado(
  linhas: ReadonlyArray<LinhaDeTermo>,
): TermoSemResultado[] {
  // O banco agrupa pelo termo CRU (`metadata->>'termo'`), e o aviso da Central
  // agrupa pelo termo normalizado: «Pizza», «pizza» e «PIZZA» abrem UM aviso, e
  // o painel tem de mostrar UMA linha "3 de 3", não três "1 de 1". A soma vem
  // antes do filtro: uma variação que achou entra no total da que falhou.
  const porTermo = new Map<string, LinhaDeTermo>();
  for (const l of linhas) {
    const termo = normalizarTermoDaBusca(l.termo);
    const chave = `${l.tool_name}\u0000${termo}`;
    const atual = porTermo.get(chave);
    porTermo.set(
      chave,
      atual === undefined
        ? { ...l, termo }
        : {
            ...atual,
            total: atual.total + l.total,
            falhas: atual.falhas + l.falhas,
            ultima_vez: maisRecente(atual.ultima_vez, l.ultima_vez),
          },
    );
  }
  return [...porTermo.values()]
    .filter((l) => l.falhas > 0)
    .map((l) => ({
      tool_name: l.tool_name,
      termo: l.termo,
      total: l.total,
      falhas: l.falhas,
      taxa_de_falha: l.total > 0 ? l.falhas / l.total : 0,
      ultima_vez: l.ultima_vez,
    }))
    .sort(
      (a, b) =>
        b.falhas - a.falhas ||
        b.taxa_de_falha - a.taxa_de_falha ||
        a.termo.localeCompare(b.termo, "pt-BR"),
    );
}

/** O instante mais recente entre dois ISO-8601 (nulo perde para qualquer data). */
function maisRecente(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/** O resumo de uma linha só, para o topo do painel. */
export function resumirUso(capacidades: ReadonlyArray<CapacidadeComUso>): {
  usos: number;
  falhas: number;
  precisam_de_atencao: number;
} {
  return {
    usos: capacidades.reduce((acc, c) => acc + c.total, 0),
    falhas: capacidades.reduce((acc, c) => acc + c.falhas, 0),
    // `recem_ligada` fica de fora de propósito: ela não pede decisão nenhuma.
    precisam_de_atencao: capacidades.filter(
      (c) => c.sinal === "so_falha" || c.sinal === "falhando" || c.sinal === "nunca_usada",
    ).length,
  };
}
