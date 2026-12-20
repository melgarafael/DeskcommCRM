/**
 * Capacidades de COMÉRCIO — o que o cliente já comprou e o que existe à venda.
 *
 * Ficou de fora do épico até ser cobrado, e era a lacuna mais direta do pilar 1:
 * um agente de vendas que não enxerga o catálogo nem o histórico de pedidos
 * negocia no escuro — promete o que não existe, ou repete uma oferta que o
 * cliente já comprou.
 *
 * Service role bypassa RLS: TODA query filtra `organization_id` manualmente, e a
 * fonte é sempre `ctx.organizationId` (token/cookie), NUNCA o input.
 */
import { z } from "zod";

import type { McpContext, McpToolDefinition } from "../types";
import { buscarComRelaxamento } from "@/lib/catalogo/busca";
import {
  PERIODOS_DO_CATALOGO,
  resolverPeriodoDoCatalogo,
  rotuloDeItemDatado,
} from "@/lib/catalogo/periodo";
import { INSTRUCOES_DE_SERVICO, vitrineDeServicos } from "@/lib/catalogo/servicos-na-busca";
import { MODULO_SERVICOS, todosOsDetalhes } from "@/lib/catalogo/servicos-supabase";
import { moduloLigadoComMemo } from "@/lib/instalacao/modulos";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { IDIOMA_PADRAO, normalizarIdioma, type Idioma } from "@/lib/i18n/idiomas";
import { formatCents } from "@/lib/money";
import { fusoUtilizavel } from "@/lib/tempo/fusos";

// ---------------------------------------------------------------------------
// pedidos de um cliente
// ---------------------------------------------------------------------------

const pedidosInputShape = {
  contact_id: z.string().uuid().describe("O cliente cujos pedidos se quer ver."),
  limite: z.number().int().min(1).max(20).optional().default(10),
};

export const crmListContactOrders: McpToolDefinition<typeof pedidosInputShape> = {
  name: "crm_list_contact_orders",
  description:
    "Lista os pedidos de um contato, do mais recente para o mais antigo, com status, valor, " +
    "forma de pagamento, situação de entrega e código de rastreio. Use antes de prometer prazo " +
    "ou repetir oferta: o cliente pode já ter comprado." +
    " Em conversa de atendimento, devolve apenas os pedidos do contato desta conversa.",
  inputSchema: pedidosInputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    // ── OS PEDIDOS DE QUEM NÃO É DESTA CONVERSA NÃO SÃO DESTA LEITURA (#2178) ─
    //
    // A mesma recusa de `crm_get_contact` (#2158), e ANTES da consulta: a
    // chamada é por `contact_id`, então o pedido de OUTRO cliente da mesma
    // organização é recusado com motivo em texto e a linha nunca sai do
    // banco. Pedidos são valor, entrega e rastreio — dado que, uma vez lido,
    // vai para o WhatsApp do cliente A encaminhável, sem volta.
    //
    // RECUSA, e não tradução: trocar o `contact_id` pelo do turno faria o
    // modelo perguntar pelo pedido de um cliente e receber o de outro.
    //
    // `ctx.contatoDoTurno` é contexto de CONFIANÇA (injetado por
    // `lib/ai/runtime/tools.ts`, nunca escrito pelo modelo); sem ele — rota
    // HTTP, MCP externo, agente sem conversa — os pedidos de qualquer
    // contato da organização seguem vindo como antes. O Operador recebe o
    // contato do turno e também fica escopado.
    if (ctx.contatoDoTurno && input.contact_id !== ctx.contatoDoTurno) {
      return {
        permitido: false,
        motivo: "fora_da_conversa",
        mensagem:
          "esta conversa é com outra pessoa — os pedidos de um cliente que não é o desta " +
          "conversa não são seus para ver; siga a conversa com quem está falando.",
      };
    }
    const { data, error } = await ctx.supabase
      .from("orders")
      .select(
        "id, external_id, external_provider, status, total_cents, currency, payment_method, fulfillment_status, tracking_code, ordered_at, is_anonymized",
      )
      .eq("organization_id", ctx.organizationId)
      .eq("contact_id", input.contact_id)
      .order("ordered_at", { ascending: false, nullsFirst: false })
      .limit(input.limite);

    if (error) throw new Error(`listar_pedidos_falhou: ${error.message}`);

    return {
      pedidos: (data ?? []).map((p) => ({
        ...p,
        // Pedido anonimizado por LGPD continua contando para histórico, mas o
        // conteúdo não volta: dizer isso é melhor que devolver campos vazios e
        // deixar o modelo concluir que o cliente nunca comprou.
        ...(p.is_anonymized ? { aviso: "pedido anonimizado a pedido do titular" } : {}),
      })),
    };
  },
};

// ---------------------------------------------------------------------------
// buscar no catálogo
// ---------------------------------------------------------------------------

const produtosInputShape = {
  termo: z
    .string()
    .trim()
    .min(2)
    .describe("o que a pessoa disse — pode ser o nome, a marca, o código ou tudo junto"),
  limite: z.number().int().min(1).max(20).optional().default(8),
  somente_disponiveis: z.boolean().optional().default(true),
};

/**
 * O aviso que a busca manda junto com o resultado.
 *
 * ⚠️ OS DOIS SOMAM, NÃO SE EXCLUEM — e a ordem importa. Eram `if/else` com o
 * empate ganhando, e a precedência reabria justamente o buraco que o
 * relaxamento veio fechar. Medido: "iphone 15 pro 512" numa loja sem nenhum 512
 * relaxa, acha o 128 e o 256, os dois empatam em 1.000 — e o agente recebia
 * "pergunte qual é" em vez de "não há 512 aqui". Ele perguntaria "128 ou 256?"
 * a quem pediu 512.
 *
 * E não é coincidência rara: os dois coincidem SEMPRE que a variante ausente
 * empata os candidatos restantes, que é o formato do caso.
 *
 * O relaxamento vem primeiro porque é a restrição mais forte: saber que a loja
 * não tem o que foi pedido muda a resposta inteira; saber qual dos dois é
 * apenas a próxima pergunta.
 */
/**
 * Tamanho da página da varredura do catálogo.
 *
 * 1000 é o `max_rows` declarado em `supabase/config.toml:12` — pedir mais numa
 * página não traz mais nada, o servidor corta de qualquer jeito.
 */
const TAMANHO_DA_PAGINA = 1000;

/**
 * Teto DECLARADO da varredura: 10 páginas = 10 000 produtos.
 *
 * O teto existe porque a pontuação roda em memória e um catálogo sem limite
 * puxaria a loja inteira a cada pergunta de preço. O que muda em relação ao
 * `.limit(2000)` anterior não é só o número: é que estourar este teto agora
 * PRODUZ UM SINAL (`varreduraParcial`) em vez de virar silêncio.
 */
const PAGINAS_MAXIMAS = 10;

export function avisosDaBusca(input: { empate: boolean; ignorados: readonly string[] }): string {
  const avisos: string[] = [];
  if (input.ignorados.length > 0) {
    avisos.push(
      `não há produto com ${input.ignorados.join(" nem ")} no catálogo desta loja. ` +
        "O que está aqui foi encontrado IGNORANDO esse número. Se ele era a capacidade, o " +
        "tamanho ou o modelo que a pessoa pediu, diga que a loja não tem essa opção — " +
        "NÃO responda o preço destes como se fossem o que ela pediu. Se era quantidade ou " +
        "orçamento, siga normalmente.",
    );
  }
  if (input.empate) {
    avisos.push(
      "mais de um produto casa igualmente o que a pessoa disse, e o preço deles é diferente. " +
        "Pergunte qual é antes de responder valor.",
    );
  }
  return avisos.join(" ");
}

/**
 * O vocabulário fechado do vazio desta busca. Quem contar "não achei" depois —
 * por loja, por termo — conta por estes valores, não por texto de mensagem.
 */
export type MotivoDeVazio = "sem_estoque" | "varredura_parcial" | "nao_encontrado";

/**
 * "Não achei" NÃO é sucesso.
 *
 * A busca já sabe distinguir "não achei" de "falhei" — é o que as três respostas
 * vazias dizem ao modelo. O que faltava era DIZER ISSO À AUDITORIA: a chamada
 * terminava bem, `metadata.success` virava `true`, e o painel de capacidades
 * (`fn_agent_tool_usage`) contava `falhas: 0` enquanto o agente nunca achava um
 * produto e o dono lia "nenhuma falha" (issue #484). A busca que não acha nada é
 * exatamente a que o dono precisa ver.
 *
 * Quem lê este predicado é a auditoria em `lib/ai/runtime/tools.ts`. Vazio
 * declarado = o vazio que carrega `motivo`; resposta com item = sucesso, como
 * sempre foi.
 */
export function motivoDoVazioDaBusca(resultado: unknown): string | null {
  if (resultado === null || typeof resultado !== "object") return null;
  const r = resultado as { produtos?: unknown; motivo?: unknown };
  if (!Array.isArray(r.produtos) || r.produtos.length > 0) return null;
  return typeof r.motivo === "string" && r.motivo.length > 0 ? r.motivo : null;
}

export const crmSearchProducts: McpToolDefinition<typeof produtosInputShape> = {
  name: "crm_search_products",
  description:
    "Busca no catálogo da loja e devolve o PREÇO EXATO, o que está disponível e o código de cada " +
    "produto. Use SEMPRE que a pessoa perguntar preço, e responda com o valor que voltar aqui — " +
    "nunca com um valor que você lembra ou estima: preço errado dito a um cliente é promessa que a " +
    "loja terá de cumprir ou desfazer. " +
    "Passe o que a pessoa escreveu, do jeito que ela escreveu: a busca entende erro de digitação " +
    "('ifone') e acha por marca, categoria ou código. " +
    "⚠️ SE VOLTAR MAIS DE UM produto com `empate: true`, NÃO escolha por conta própria — os dois " +
    "casam igualmente o que ela disse, e a diferença entre eles é de preço. Pergunte qual é. " +
    "Lista vazia só significa que a loja não tem esse item quando a busca conseguiu varrer o " +
    "catálogo INTEIRO: se a resposta disser que a varredura foi parcial, não afirme que a loja não " +
    "tem — diga que vai confirmar com a equipe. Em qualquer caso, não invente preço e nunca " +
    "invente um valor que você lembra. " +
    "Produto com `fotos` tem foto cadastrada: ao apresentá-lo, passe o `codigo` dele em " +
    "`produto_codigo` no send_message, e a foto vai junto com o texto.",
  inputSchema: produtosInputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  // Vazio aqui não é sucesso: `produtos: []` com motivo é "não achei" e passa a
  // ser auditado como falha, para o painel parar de dizer "nenhuma falha"
  // enquanto ninguém acha nada (#484). Tool sem este campo segue tratando vazio
  // como sucesso — agenda vazia numa janela é resposta, não falha.
  motivoDoVazio: motivoDoVazioDaBusca,
  // O que a pessoa escreveu vai junto do registro: é o que deixa o painel
  // contar "não achei POR TERMO" — a lista de compras do dono da loja (issue
  // #484, caminho 2). O termo já viaja em `args`, mas declarado aqui sobe para
  // `metadata.termo`, chave única que a leitura no banco lê sem conhecer tool.
  termoBuscado: (input) => (input.termo.trim().length > 0 ? input.termo.trim() : null),
  handler: async (input, ctx) => {
    // Traz os ativos da org e pontua em memória. A busca por token (palavra
    // difusa, número exato) não é exprimível num `ilike` — e é ela que impede o
    // 128GB de aparecer para quem pediu 256GB. O corte por org acontece no
    // banco, que é o que importa para o isolamento.
    //
    // ⚠️ O TETO PEDIDO NÃO ERA O TETO APLICADO. `supabase/config.toml:12`
    // declara `max_rows = 1000`: o PostgREST corta a resposta nesse número, e o
    // `.limit(2000)` que estava aqui nunca trouxe 2000 — trouxe no máximo 1000.
    // Por isso a truncagem NÃO pode ser deduzida de `linhas.length === limite`:
    // o corte é do servidor e o cliente não sabe qual é. Quem sabe é o `count`,
    // que a consulta passa a pedir — varredura parcial vira DADO, não palpite.
    //
    // E sem `ORDER BY` o Postgres devolve linhas ARBITRÁRIAS: a ordem é a que o
    // plano der, e muda com o tempo e com o vacuum. Numa loja acima do teto, o
    // produto pedido podia não estar no lote que veio, e a busca respondia "não
    // há nada com esse nome" para um produto que a loja TEM. (issue #480)
    // ⚠️ `count` é `number | null`, e o `null` NÃO significa zero: significa que
    // o servidor não disse quantos há (cabeçalho `Content-Range` ausente ou não
    // parseável — proxy, gateway, versão). A versão anterior fazia
    // `total = count ?? total` com `total` iniciado em 0, e a parada
    // `linhas.length >= total` virava `>= 0` — verdadeira já na primeira página.
    // Resultado: varria 1 página de uma loja de 3000, não achava, e ainda dizia
    // "não há nada com esse nome" com `varreduraParcial` FALSO, porque
    // `0 > 1000` é falso. O defeito da issue #480 voltava inteiro e em silêncio.
    //
    // Agora quem prova o fim é uma PÁGINA VAZIA, que é fato independente do
    // count: não há linha depois de `de`. O count, quando vem, só antecipa a
    // parada. E `varreduraParcial` passa a ser "não cheguei ao fim", em vez de
    // uma comparação com um total que pode nunca ter existido.
    const linhas: unknown[] = [];
    let total: number | null = null;
    let alcancouOFim = false;
    for (let pagina = 0; pagina < PAGINAS_MAXIMAS; pagina++) {
      const de = pagina * TAMANHO_DA_PAGINA;
      const { data: lote, error, count } = await ctx.supabase
        .from("catalog_products")
        .select(
          "id, codigo, nome, descricao, marca, categoria, capacidade, preco_cents, moeda, controla_estoque, quantidade, ativo, fotos",
          { count: "exact" },
        )
        .eq("organization_id", ctx.organizationId)
        .eq("ativo", true)
        // Ordem estável e única: o corte, quando houver, é reproduzível — e a
        // paginação por `range` só é correta sobre uma ordem determinística.
        .order("codigo", { ascending: true })
        .range(de, de + TAMANHO_DA_PAGINA - 1);

      if (error) throw new Error(`buscar_produtos_falhou: ${error.message}`);
      if (count !== null) total = count;
      const recebidas = lote ?? [];
      linhas.push(...recebidas);
      // Página vazia = não há mais nada. Vale mesmo sem count.
      if (recebidas.length === 0) {
        alcancouOFim = true;
        break;
      }
      // Com count, dá para parar sem gastar a ida que confirmaria o vazio —
      // que é o caso da esmagadora maioria das lojas, pequenas e numa página só.
      if (total !== null && linhas.length >= total) {
        alcancouOFim = true;
        break;
      }
    }

    const data = linhas;
    // A varredura foi parcial? Isso é o que separa "não achei no que varri" de
    // "a loja não tem" — e só a segunda pode ser dita ao cliente.
    const varreduraParcial = !alcancouOFim;

    type Linha = {
      id: string;
      codigo: string;
      nome: string;
      descricao: string | null;
      marca: string | null;
      categoria: string | null;
      capacidade: string | null;
      preco_cents: number;
      moeda: string;
      controla_estoque: boolean;
      quantidade: number;
      ativo: boolean;
      fotos: string[] | null;
    };

    // Desligada na empresa, a capacidade guardada não pontua nem sai na resposta.
    const capacidadeLigada = (await capacidadesDaOrganizacao(ctx.supabase, ctx.organizationId)).includes(
      "capacidade_do_produto",
    );
    const produtos: Linha[] = capacidadeLigada
      ? (data as Linha[])
      : (data as Linha[]).map((linha) => ({ ...linha, capacidade: null }));

    // ─── O catálogo de serviços (módulo opcional, doc 212) ──────────────────
    //
    // Desligado: nada muda — nem consulta, nem resposta. Ligado: os detalhes do
    // módulo decidem quem a IA pode oferecer, a variação responde pelo
    // principal, e o serviço ganha o bloco `servico`. Sem conseguir ler os
    // detalhes, a busca FALHA (lança), como já falha sem ler o catálogo: tratar
    // o erro como "não é serviço" devolveria à conversa o item que a equipe
    // tirou dela (`ia_oferece = false`).
    //
    // #5178: a vitrine segue a INSTALAÇÃO, nunca o
    // interruptor da empresa. Desligar Serviços esconde menu, tela e rotas; não
    // devolve à conversa o que a equipe tirou da IA.
    const vitrine = (await moduloLigadoComMemo(ctx.supabase, MODULO_SERVICOS))
      ? vitrineDeServicos(produtos, await todosOsDetalhes(ctx.supabase, ctx.organizationId), {
          familiaParcial: varreduraParcial,
        })
      : null;

    const busca = buscarComRelaxamento(vitrine ? vitrine.visiveis : produtos, input.termo);
    const { ignorados } = busca;
    const achados = vitrine ? vitrine.principalNoLugar(busca.achados) : busca.achados;
    // Serviço não tem prateleira: a tela de produtos e a planilha podem marcar
    // `controla_estoque` num item de serviço, e ele não some por "sem estoque".
    const temEstoque = (p: Linha) => vitrine?.ehServico(p.id) || !p.controla_estoque || p.quantidade > 0;

    // `controla_estoque` é o conserto de uma armadilha da versão anterior, que
    // filtrava por quantidade sempre: numa loja que não conta estoque (decant de
    // perfume, item sob encomenda) o catálogo INTEIRO ficava invisível.
    const disponiveis = input.somente_disponiveis
      ? achados.filter((a) => temEstoque(a.produto))
      : achados;

    const topo = disponiveis.slice(0, input.limite);

    if (topo.length === 0) {
      if (achados.length > 0) {
        return {
          produtos: [],
          // Existe, mas ninguém pode comprar. Para a auditoria isto é vazio
          // declarado — "não achei um produto que dê para vender" —, não sucesso.
          motivo: "sem_estoque" satisfies MotivoDeVazio,
          mensagem:
            "esse produto existe no catálogo, mas está sem estoque. Não prometa: ofereça avisar quando chegar.",
        };
      }
      // Afirmar ausência exige ter varrido o catálogo inteiro. Sobre uma
      // amostra, a frase honesta é outra — e ela leva o agente a uma conduta
      // diferente com o cliente, que é o ponto.
      //
      // ⚠️ E O TAMANHO ENTRA NA MESMA REGRA: `total` é `number | null` e o
      // `null` é "o servidor não disse os quantos", não "zero". Interpolar
      // `${total}` sem olhar entregava ao agente a frase "o catálogo desta
      // loja tem null" — uma afirmação sobre o tamanho que ninguém mediu, no
      // lugar exato onde a regra é declarar a dúvida. Quando o count não veio,
      // o tamanho desconhecido é DITO como desconhecido: medido, o agente
      // repetia "tem null" (tests/unit/catalogo-nao-corta-cego.test.ts).
      return {
        produtos: [],
        // Os dois vazios NÃO são o mesmo vazio, e a auditoria agora os separa:
        // varredura parcial é "não sei", ausência é "não tem" (#484).
        motivo: (varreduraParcial ? "varredura_parcial" : "nao_encontrado") satisfies MotivoDeVazio,
        mensagem: varreduraParcial
          ? `não encontrei entre os ${linhas.length} produtos que consegui consultar, e ` +
            (total === null
              ? "o servidor não informou quantos produtos o catálogo desta loja tem ao todo: " +
                "eu não sei. "
              : `o catálogo desta loja tem ${total}. `) +
            "NÃO diga que a loja não tem — diga que vai confirmar com a equipe. Se a pessoa souber " +
            "o código ou o nome exato, peça: com ele a busca acha."
          : "não há nada com esse nome no catálogo da loja. Não invente preço — diga que vai confirmar com a equipe.",
      };
    }

    // Empate é o sinal de que a pessoa precisa escolher. Ex.: "iphone 15 pro 256"
    // casa o Pro e o Pro Max igualmente, e a diferença entre eles é o preço.
    const empate = topo.length > 1 && topo[0]!.nota === topo[1]!.nota;

    const mensagem = avisosDaBusca({ empate, ignorados });
    const servicos = new Map(topo.flatMap(({ produto }) => {
      const s = vitrine?.descricao(produto.id);
      return s ? [[produto.id, s] as const] : [];
    }));

    return {
      produtos: topo.map(({ produto }) => ({
        codigo: produto.codigo,
        nome: produto.nome,
        preco: formatCents(produto.preco_cents, produto.moeda),
        preco_cents: produto.preco_cents,
        ...(produto.marca ? { marca: produto.marca } : {}),
        ...(produto.descricao ? { descricao: produto.descricao } : {}),
        ...(produto.capacidade ? { capacidade: produto.capacidade } : {}),
        // Serviço não tem prateleira: `temEstoque` também pergunta à vitrine.
        disponivel: temEstoque(produto),
        // Quantas fotos, e não quais: o caminho é vocabulário interno e a URL
        // assinada expira. Quem manda a foto é o `send_message` do agente, com
        // `produto_codigo` — ele acha as fotos pelo código (migration 0390).
        ...(produto.fotos && produto.fotos.length > 0 ? { fotos: produto.fotos.length } : {}),
        // Serviço (#3372, módulo ligado): tipo, "a partir de", variações com
        // preço e sinal, prazo e as instruções internas MARCADAS.
        ...(servicos.has(produto.id) ? { servico: servicos.get(produto.id) } : {}),
      })),
      // A orientação viaja com o dado, e só quando há serviço: a descrição da
      // ferramenta é a mesma com o módulo ligado ou desligado.
      ...(servicos.size > 0 ? { instrucoes_servico: INSTRUCOES_DE_SERVICO } : {}),
      empate,
      // Relaxamento é o irmão do empate: nos dois a busca sabe que a resposta
      // NÃO é exatamente o que foi pedido, e nos dois quem decide é a pessoa.
      // A diferença é o que falta — no empate, qual das opções; aqui, se o
      // número que sumiu importava.
      ...(ignorados.length > 0 ? { numeros_ignorados: ignorados } : {}),
      ...(mensagem ? { mensagem } : {}),
    };
  },
};

// ---------------------------------------------------------------------------
// itens datados do catálogo — a programação por período (#5149)
// ---------------------------------------------------------------------------

/**
 * Teto da varredura datada: um mês de programação pode ter 30 itens, e a busca
 * de loja corta em 20. O teto próprio desta leitura é maior de propósito.
 */
const TETO_DE_ITENS_DATADOS = 200;

const itensDatadosInputShape = {
  periodo: z
    .enum(PERIODOS_DO_CATALOGO)
    .describe(
      "período OBRIGATÓRIO, vocabulário fechado: hoje, amanha, fim_de_semana, esta_semana, " +
        "proxima_semana, este_mes, proximo_mes, proximos (os próximos `dias`), data (com `dia`) " +
        "ou intervalo (com `de` e `ate`). A conta é feita no fuso da organização.",
    ),
  dia: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "use AAAA-MM-DD")
    .optional()
    .describe("data civil no fuso da organização, só com periodo=data"),
  de: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "use AAAA-MM-DD")
    .optional()
    .describe("primeiro dia civil (inclusive), só com periodo=intervalo"),
  ate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "use AAAA-MM-DD")
    .optional()
    .describe("último dia civil (inclusive), só com periodo=intervalo"),
  dias: z
    .number()
    .int()
    .min(1)
    .max(60)
    .optional()
    .describe("quantos dias a partir de hoje, só com periodo=proximos (1 a 60)"),
  termo: z
    .string()
    .trim()
    .min(2)
    .optional()
    .describe("filtra DENTRO do período (ex.: 'jazz' no mês), mesma busca do catálogo"),
  limite: z.number().int().min(1).max(100).optional().default(50),
};

/**
 * O idioma e o fuso da organização numa leitura só (`organizations.locale`,
 * `organizations.timezone`), degradando para os padrões. O fuso vem daqui em
 * vez de `lib/propostas/data-no-fuso`: este arquivo é núcleo e não importa
 * pasta de módulo opcional; a regra de fuso é a mesma (`fusoUtilizavel`).
 */
async function configuracaoDaOrganizacao(
  db: McpContext["supabase"],
  organizationId: string,
): Promise<{ idioma: Idioma; fuso: string }> {
  try {
    const consulta = db.from("organizations") as unknown as {
      select: (colunas: string) => {
        eq: (coluna: string, valor: string) => { maybeSingle: () => Promise<{ data: unknown }> };
      };
    };
    const { data } = await consulta
      .select("locale, timezone")
      .eq("id", organizationId)
      .maybeSingle();
    const linha = (data ?? null) as { locale?: string | null; timezone?: string | null } | null;
    return {
      idioma: normalizarIdioma(linha?.locale ?? null),
      fuso: fusoUtilizavel(linha?.timezone),
    };
  } catch {
    return { idioma: IDIOMA_PADRAO, fuso: fusoUtilizavel(null) };
  }
}

type LinhaDatada = {
  id: string;
  codigo: string;
  nome: string;
  descricao: string | null;
  marca: string | null;
  categoria: string | null;
  capacidade: string | null;
  preco_cents: number;
  moeda: string;
  controla_estoque: boolean;
  quantidade: number;
  fotos: string[] | null;
  inicio_em: string;
  fim_em: string | null;
};

const COLUNAS_DATADAS =
  "id, codigo, nome, descricao, marca, categoria, capacidade, preco_cents, moeda, " +
  "controla_estoque, quantidade, fotos, inicio_em, fim_em";

export const crmListDatedItems: McpToolDefinition<typeof itensDatadosInputShape> = {
  name: "crm_list_dated_items",
  description:
    "Lista os itens DATADOS do catálogo (shows, sessões, programação, temporada) que caem no " +
    "período pedido, ordenados por data, com a data já formatada no fuso da organização " +
    "(\"sáb 29/11, 21h\"), preço e se está disponível. Use para \"o que tem hoje?\", \"e no fim de " +
    "semana?\", \"o que tem esta semana?\", \"qual a programação do mês?\". `periodo` é " +
    "obrigatório e a conta de calendário (qual segunda, qual sábado, quando vira o mês) é feita " +
    "pelo servidor: não calcule datas você mesmo. Devolve também o intervalo usado (`intervalo`), " +
    "que você deve repetir ao cliente. Item que já passou não aparece; `termo` filtra dentro do " +
    "período.",
  inputSchema: itensDatadosInputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    // Nasce DESLIGADA por empresa (chave `capacidade_do_produto`): a tela de
    // capacidades, o agente e o MCP externo filtram pelo catálogo, mas o handler
    // confere de novo — é a última porta, e falha fechada se `settings` não ler.
    if (
      !(await capacidadesDaOrganizacao(ctx.supabase, ctx.organizationId)).includes(
        "capacidade_do_produto",
      )
    ) {
      return { error: "Os itens com data do catálogo estão desligados nesta organização." };
    }
    const { fuso, idioma } = await configuracaoDaOrganizacao(ctx.supabase, ctx.organizationId);
    const agora = new Date();
    const resolvido = resolverPeriodoDoCatalogo(
      { periodo: input.periodo, dia: input.dia, de: input.de, ate: input.ate, dias: input.dias },
      agora,
      fuso,
    );
    if (!resolvido.ok) {
      return {
        periodo: input.periodo,
        itens: [],
        motivo: resolvido.motivo,
        mensagem: resolvido.mensagem,
      };
    }

    // Item que já passou não aparece: o corte é `agora`, ou o início da janela
    // quando a janela começa no futuro. Item com `fim_em` (temporada/exposição)
    // vale enquanto o fim não passou; item de data única vale enquanto não
    // começou — as duas condições vão no filtro do banco.
    const corte = resolvido.inicio.getTime() > agora.getTime() ? resolvido.inicio : agora;
    const corteIso = corte.toISOString();
    const { data, error } = await ctx.supabase
      .from("catalog_products")
      .select(COLUNAS_DATADAS)
      .eq("organization_id", ctx.organizationId)
      .eq("ativo", true)
      .not("inicio_em", "is", null)
      .lt("inicio_em", resolvido.fim.toISOString())
      .or(`and(fim_em.is.null,inicio_em.gte.${corteIso}),fim_em.gte.${corteIso}`)
      .order("inicio_em", { ascending: true })
      .order("id", { ascending: true })
      .limit(TETO_DE_ITENS_DATADOS);

    if (error) throw new Error(`listar_itens_datados_falhou: ${error.message}`);

    const linhas = (data ?? []) as unknown as LinhaDatada[];
    const filtradas = input.termo
      ? (() => {
          const ids = new Set(
            buscarComRelaxamento(linhas, input.termo).achados.map(({ produto }) => produto.id),
          );
          return linhas.filter((linha) => ids.has(linha.id));
        })()
      : linhas;
    const topo = filtradas.slice(0, input.limite);

    return {
      periodo: resolvido.periodo,
      intervalo: {
        de: resolvido.inicioCivil,
        ate: resolvido.fimCivil,
        rotulo: resolvido.rotulo,
      },
      fuso,
      // O teto de 50 é o padrão desta leitura: sem este aviso, um mês com 60
      // itens seria apresentado como a programação inteira.
      tem_mais: filtradas.length > topo.length,
      itens: topo.map((produto) => ({
        codigo: produto.codigo,
        nome: produto.nome,
        preco: formatCents(produto.preco_cents, produto.moeda),
        preco_cents: produto.preco_cents,
        ...(produto.marca ? { marca: produto.marca } : {}),
        ...(produto.descricao ? { descricao: produto.descricao } : {}),
        ...(produto.capacidade ? { capacidade: produto.capacidade } : {}),
        inicio_em: produto.inicio_em,
        ...(produto.fim_em ? { fim_em: produto.fim_em } : {}),
        quando: rotuloDeItemDatado(new Date(produto.inicio_em), fuso, idioma),
        ...(produto.fim_em
          ? { quando_fim: rotuloDeItemDatado(new Date(produto.fim_em), fuso, idioma) }
          : {}),
        disponivel: !produto.controla_estoque || produto.quantidade > 0,
      })),
      ...(topo.length === 0
        ? { mensagem: `não há itens datados entre ${resolvido.rotulo} no catálogo.` }
        : {}),
    };
  },
};
