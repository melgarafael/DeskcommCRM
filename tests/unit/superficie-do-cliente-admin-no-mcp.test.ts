import { beforeAll, describe, expect, it } from "vitest";

import {
  type ChamadaDaSuperficie,
  type ClasseDaSuperficie,
  type Fonte,
  fontesDoRepo,
  medirSuperficie,
} from "./helpers/superficie-admin";

/**
 * A SUPERFÍCIE DE CLIENTE ADMIN NO SUBGRAFO DO MCP — congelada.
 *
 * ## O que este arquivo congela
 *
 * Toda função alcançada com `ctx.supabase` / `cfg.supabase` dentro de `app/`,
 * `lib/` e `workers/`, com o TIPO com que o parâmetro dela foi declarado:
 *
 *   - `admin` — toda declaração anota o parâmetro como
 *     `ReturnType<typeof createAdminClient>` (ou recebe `McpContext`, cujo
 *     `supabase` é admin por contrato em `lib/mcp/types.ts`);
 *   - `dual` — ao menos uma declaração aceita `SupabaseClient` (inclusive alias
 *     importado, como `SB`), então o mesmo código serve sessão e service role;
 *   - `indefinido` — nenhuma declaração afirma nem nega (ex.: parâmetro
 *     `unknown`). É o único caso que precisa de razão escrita.
 *
 * ## O que este arquivo NÃO prova (declarado, não escondido)
 *
 * **Isto é um congelamento de SUPERFÍCIE, não de procedência.** Ele responde
 * "quem PODE receber o cliente admin e de que tipo o parâmetro é"; não responde
 * de onde veio o `organization_id` de cada consulta, nem se a função filtra por
 * ele — isso é a cerca irmã (`admin-client-exige-filtro-de-tenant.test.ts`), e a
 * procedência por ponto de chamada segue matéria de revisão.
 *
 * ## Por que precisa existir
 *
 * `lib/mcp/types.ts` tipa `ctx.supabase` como admin, mas a ferramenta MCP não
 * chama o handler por uma cadeia estática: `lib/mcp/server.ts` faz
 * `await tool.handler(args, ctx)`. Despacho dinâmico não tem raiz estática, e
 * sem este mapa uma função nova que recebe o cliente admin passaria a existir
 * sem ninguém declarar — que é exatamente o ponto cego que a onda anterior
 * fechou em 29 parâmetros de `lib/mcp`.
 *
 * ## Limitações da medição (por desenho, não por bug conhecido)
 *
 *   - resolução por NOME + `import`: `export { x } from` / `export *` não são
 *     seguidos — a entrada sai `indefinido`, nunca chutada;
 *   - sombra de nome no mesmo arquivo resolve a função local, não a importada;
 *   - alias de variável só é seguido na forma `const f = deps.f ?? importado`;
 *     `const db = ctx.supabase` não é (a cerca irmã também não segue);
 *   - chamada por propriedade (`obj.fn(ctx.supabase)`) não é medida;
 *   - nomes homônimos em arquivos diferentes são distinguidos pelo `origem`,
 *     que é o arquivo de declaração resolvido pelo import.
 *
 * ## Como atualizar
 *
 * A superfície cresceu? Acrescente a linha com a classificação medida — e, se
 * for `indefinido`, a razão. A superfície encolheu? Remova a linha. Este
 * arquivo não é allowlist de dispensa: ele não autoriza nada, só impede que a
 * superfície mude em silêncio.
 */

type Declarada = { funcao: string; origem: string; classe: ClasseDaSuperficie };

const INVENTARIO: readonly Declarada[] = [
  { funcao: "abrirAcesso", origem: "lib/external-db/acesso.ts", classe: "dual" },
  { funcao: "alterarAgendamentoHandler", origem: "app/api/v1/agenda/agendamentos/_handler.ts", classe: "dual" },
  // `crm_save_org_memory`: lê a opção da empresa e abre o aviso da Central, as duas
  // filtrando pelo `organizationId` do contexto da ferramenta.
  { funcao: "anotacaoEsperaAprovacao", origem: "lib/ai/aviso-de-anotacao-pendente.ts", classe: "dual" },
  { funcao: "apresentacaoOferecidaNoTurno", origem: "lib/catalogo/apresentacao-ligada.ts", classe: "dual" },
  { funcao: "assertServiceBoundarySupabase", origem: "lib/atendimento/origem.ts", classe: "dual" },
  { funcao: "avisarAnotacaoPendente", origem: "lib/ai/aviso-de-anotacao-pendente.ts", classe: "dual" },
  { funcao: "avisarQuePropostaPrecisaDeRevisao", origem: "lib/propostas/aviso-de-revisao.ts", classe: "dual" },
  { funcao: "beginServiceAtOrigin", origem: "lib/atendimento/origem.ts", classe: "dual" },
  { funcao: "buscarConhecimento", origem: "lib/ai/knowledge/busca.ts", classe: "dual" },
  { funcao: "buscarPadroesDaOrganizacao", origem: "lib/propostas/padroes-da-organizacao.ts", classe: "dual" },
  { funcao: "cancelarAgendamentoHandler", origem: "app/api/v1/agenda/agendamentos/_handler.ts", classe: "dual" },
  { funcao: "capacidadesDaOrganizacao", origem: "lib/organizacao/capacidades.ts", classe: "dual" },
  // #6436 — `crm_list_stages` com `incluir_fluxos` passa o `ctx.supabase` (admin
  // no token) à mesma leitura que as rotas REST de etapas chamam com o client de
  // sessão; o parâmetro é anotado `SupabaseClient`, por isso `dual`. Ela lê os
  // fluxos de follow-up, as versões ativas e os agentes publicados, filtrando
  // pelo `organizationId` que recebe de quem chama.
  { funcao: "carregaFluxosPorEtapa", origem: "lib/followup/fluxos-da-etapa.ts", classe: "dual" },
  { funcao: "carregaRadarDeRisco", origem: "lib/leads/radar-de-risco.ts", classe: "dual" },
  { funcao: "carregarFunilDaOrganizacao", origem: "lib/metrics/funil-da-organizacao.ts", classe: "dual" },
  { funcao: "carregarPrevisao", origem: "lib/leads/previsao.ts", classe: "dual" },
  { funcao: "carregarRosterDeAtendimento", origem: "lib/escalacao/atendentes.ts", classe: "dual" },
  { funcao: "carregarServidoresDoAgenteNoTurno", origem: "lib/mcp/servidor-externo/do-agente/carregar.ts", classe: "admin" },
  { funcao: "carregarServidorMcpExternoDoTurno", origem: "lib/mcp/servidor-externo/carregar.ts", classe: "admin" },
  { funcao: "completarDestinoDoNegocio", origem: "lib/external-db/receitas/destino-pela-referencia.ts", classe: "dual" },
  { funcao: "conferirCamposDoNegocio", origem: "lib/ai/decisao/campo-do-negocio.ts", classe: "admin" },
  { funcao: "contextoDoAdaptador", origem: "lib/hotelaria/propriedade.ts", classe: "dual" },
  { funcao: "conversasVisiveisDosCasos", origem: "lib/escalacao/chamados.ts", classe: "dual" },
  { funcao: "countConversationsHandler", origem: "app/api/v1/conversations/_handler.ts", classe: "dual" },
  { funcao: "countLeadsHandler", origem: "app/api/v1/leads/_handler.ts", classe: "dual" },
  { funcao: "createContactHandler", origem: "app/api/v1/contacts/_handler.ts", classe: "dual" },
  { funcao: "createLeadHandler", origem: "app/api/v1/leads/_handler.ts", classe: "dual" },
  { funcao: "criarRascunho", origem: "lib/inbox/rascunho-sugerido.ts", classe: "dual" },
  // #1506 F3 — o módulo do vínculo de pessoa recebe o `ctx.supabase` (admin no
  // token) e o client de sessão da rota: parâmetro anotado `SupabaseClient` nos
  // três, por isso `dual`.
  { funcao: "desligarContatoDoNegocio", origem: "lib/leads/contatos-relacionados.ts", classe: "dual" },
  { funcao: "lerContatosRelacionados", origem: "lib/leads/contatos-relacionados.ts", classe: "dual" },
  { funcao: "ligarContatoAoNegocio", origem: "lib/leads/contatos-relacionados.ts", classe: "dual" },
  { funcao: "emitLeadActivity", origem: "lib/leads/activity-emitter.ts", classe: "dual" },
  { funcao: "encerraDemanda", origem: "lib/leads/encerramento.ts", classe: "dual" },
  { funcao: "encontrarContatoPorTelefone", origem: "lib/channels/contato-por-telefone.ts", classe: "dual" },
  { funcao: "escritaAlcancaAConversa", origem: "lib/ai/runtime/escopo-das-escritas.ts", classe: "dual" },
  { funcao: "excluirTarefaHandler", origem: "app/api/v1/tasks/_handler.ts", classe: "dual" },
  { funcao: "fecharConversaHandler", origem: "app/api/v1/conversations/[id]/_handler.ts", classe: "dual" },
  { funcao: "funisDeProdutoDoRoteador", origem: "lib/agent-engine/agent/destino-da-intencao.ts", classe: "dual" },
  { funcao: "fusoDaOrganizacao", origem: "lib/propostas/data-no-fuso.ts", classe: "dual" },
  { funcao: "getContactHandler", origem: "app/api/v1/contacts/_handler.ts", classe: "dual" },
  { funcao: "getConversationHandler", origem: "app/api/v1/conversations/_handler.ts", classe: "dual" },
  { funcao: "getLeadHandler", origem: "app/api/v1/leads/_handler.ts", classe: "dual" },
  { funcao: "getQueuePosition", origem: "lib/routing/queue.ts", classe: "dual" },
  { funcao: "getQueuePositions", origem: "lib/routing/queue.ts", classe: "dual" },
  { funcao: "getQueueStatus", origem: "lib/routing/queue.ts", classe: "dual" },
  { funcao: "gravarListaDoCanal", origem: "lib/channels/mensagens-do-aparelho-ignoradas-do-canal.ts", classe: "dual" },
  { funcao: "horariosLivresDaOrg", origem: "lib/agenda/consulta.ts", classe: "dual" },
  { funcao: "hotelariaLigada", origem: "lib/hotelaria/modulo.ts", classe: "dual" },
  // A chave de idempotência decide o id da mensagem: uma leitura em `messages`,
  // filtrada pelo `organizationId` do contexto. A rota REST usa a mesma função.
  { funcao: "identidadeDoEnvioComChave", origem: "lib/messaging/identidade-do-envio.ts", classe: "dual" },
  { funcao: "idDoTipoPorSlug", origem: "lib/agenda/consulta.ts", classe: "dual" },
  { funcao: "lerAgendaDaRevisao", origem: "lib/ai/runtime/recibos-de-agendamento.ts", classe: "dual" },
  { funcao: "lerAnexoDoNegocio", origem: "lib/leads/anexos-do-negocio.ts", classe: "dual" },
  { funcao: "lerChamado", origem: "lib/escalacao/chamados.ts", classe: "dual" },
  { funcao: "lerContinuidadeHumana", origem: "lib/escalacao/continuidade.ts", classe: "dual" },
  { funcao: "lerFunil", origem: "lib/leads/stage-operations.ts", classe: "dual" },
  { funcao: "lerListaDoCanal", origem: "lib/channels/mensagens-do-aparelho-ignoradas-do-canal.ts", classe: "dual" },
  { funcao: "lerServico", origem: "lib/agenda/servicos/consulta.ts", classe: "dual" },
  { funcao: "listaAgendamentos", origem: "lib/agenda/consulta.ts", classe: "dual" },
  { funcao: "listarAnexosDoNegocio", origem: "lib/leads/anexos-do-negocio.ts", classe: "dual" },
  { funcao: "listarChamados", origem: "lib/escalacao/chamados.ts", classe: "dual" },
  { funcao: "listarModelosAtivos", origem: "lib/propostas/modelos/catalogo-da-organizacao.ts", classe: "dual" },
  { funcao: "listaTiposDeAtendimento", origem: "lib/agenda/consulta.ts", classe: "dual" },
  { funcao: "listContactsHandler", origem: "app/api/v1/contacts/_handler.ts", classe: "dual" },
  { funcao: "listConversationsHandler", origem: "app/api/v1/conversations/_handler.ts", classe: "dual" },
  { funcao: "listLeadsHandler", origem: "app/api/v1/leads/_handler.ts", classe: "dual" },
  { funcao: "listMessagesHandler", origem: "app/api/v1/messages/_handler.ts", classe: "dual" },
  { funcao: "listPipelinesHandler", origem: "app/api/v1/pipelines/_handler.ts", classe: "dual" },
  { funcao: "loadEligibleAttendants", origem: "lib/routing/eligibles.ts", classe: "dual" },
  { funcao: "marcarAgendamentoHandler", origem: "app/api/v1/agenda/agendamentos/_handler.ts", classe: "dual" },
  { funcao: "marcarComChave", origem: "app/api/v1/agenda/agendamentos/_handler.ts", classe: "dual" },
  { funcao: "moduloLigado", origem: "lib/instalacao/modulos.ts", classe: "dual" },
  { funcao: "moduloLigadoComMemo", origem: "lib/instalacao/modulos.ts", classe: "dual" },
  { funcao: "modulosLigados", origem: "lib/instalacao/modulos.ts", classe: "dual" },
  { funcao: "moedaDaOrganizacao", origem: "lib/catalogo/moeda-da-org.ts", classe: "dual" },
  { funcao: "moveLeadHandler", origem: "app/api/v1/leads/_handler.ts", classe: "dual" },
  { funcao: "negociosDoCompromisso", origem: "lib/agenda/negocios-do-compromisso.ts", classe: "dual" },
  { funcao: "nomesDeQuemEnviouCom", origem: "lib/users/nome-de-quem-enviou.ts", classe: "dual" },
  { funcao: "nomesDosAtendentesCom", origem: "lib/users/nome-do-atendente.ts", classe: "dual" },
  { funcao: "observeServiceOrigin", origem: "lib/atendimento/origem.ts", classe: "dual" },
  { funcao: "openSharedContactConversation", origem: "lib/messaging/open-shared-contact-conversation.ts", classe: "dual" },
  { funcao: "patchContactHandler", origem: "app/api/v1/contacts/_handler.ts", classe: "dual" },
  { funcao: "pausarIaHandler", origem: "app/api/v1/conversations/[id]/_handler.ts", classe: "dual" },
  { funcao: "perfilDaOrganizacao", origem: "lib/legal/perfil-do-pais.ts", classe: "dual" },
  // Recebe o cliente de service role de `CrmEdgeConfig`; a anotação admin é o
  // contrato que o ponto de chamada já cumpria (`inbound-turn`).
  { funcao: "portasDeProducao", origem: "lib/agent-engine/agent/aviso-fora-do-horario.ts", classe: "admin" },
  { funcao: "primeiroLugarLivre", origem: "lib/agenda/servicos/consulta.ts", classe: "dual" },
  { funcao: "propoeReativacao", origem: "lib/leads/reactivation.ts", classe: "admin" },
  { funcao: "proporCamposDoNegocio", origem: "lib/leads/proposta-de-campos-por-documento.ts", classe: "dual" },
  { funcao: "proporDadoDoContato", origem: "lib/contacts/proposta-de-dado.ts", classe: "admin" },
  { funcao: "reabrirConversaHandler", origem: "app/api/v1/conversations/[id]/_handler.ts", classe: "dual" },
  { funcao: "registrarNomeAplicadoNaTimeline", origem: "lib/contacts/telefone-aplicado.ts", classe: "dual" },
  { funcao: "resolverAcervoDoAgente", origem: "lib/ai/knowledge/busca.ts", classe: "dual" },
  { funcao: "resolverItensDaProposta", origem: "lib/propostas/itens.ts", classe: "dual" },
  { funcao: "resolverModelo", origem: "lib/propostas/modelos/resolver.ts", classe: "dual" },
  { funcao: "retomarIaHandler", origem: "app/api/v1/conversations/[id]/_handler.ts", classe: "dual" },
  { funcao: "retomarLeadHandler", origem: "app/api/v1/leads/_handler.ts", classe: "dual" },
  { funcao: "sendMessageHandler", origem: "app/api/v1/messages/_handler.ts", classe: "dual" },
  { funcao: "settingsDoFunil", origem: "lib/leads/campos-exigidos.ts", classe: "dual" },
  { funcao: "sincronizaEstagioDoAgente", origem: "lib/leads/agent-stage-sync.ts", classe: "dual" },
  // `crm_solicitar_pagamento`: toda leitura e escrita filtra pelo `organizationId` do turno.
  { funcao: "solicitarPagamento", origem: "lib/pagamentos/pedido-da-ia.ts", classe: "dual" },
  { funcao: "subirMidiaDaConversa", origem: "lib/messaging/media/upload-da-conversa.ts", classe: "dual" },
  { funcao: "telefonesDaFichaParaIa", origem: "lib/mcp/tools/contacts.ts", classe: "admin" },
  { funcao: "todosOsDetalhes", origem: "lib/catalogo/servicos-supabase.ts", classe: "dual" },
  { funcao: "updateLeadHandler", origem: "app/api/v1/leads/_handler.ts", classe: "dual" },
];

type Divergencias = {
  /** Medidas que o inventário não declara. */
  novas: string[];
  /** Declaradas que a medição não encontra mais. */
  sumidas: string[];
  /** Presentes nos dois lados, com classe diferente. */
  mudas: { chave: string; declarada: ClasseDaSuperficie; medida: ClasseDaSuperficie }[];
};

const chave = (c: { funcao: string; origem: string }): string => `${c.funcao}@${c.origem}`;

/** Comparação pura — o mesmo código que mede o repo prova o mecanismo. */
function comparar(
  medida: readonly ChamadaDaSuperficie[],
  declarado: readonly Declarada[],
): Divergencias {
  const porChave = new Map(medida.map((c) => [chave(c), c]));
  const declaradas = new Map(declarado.map((d) => [chave(d), d]));
  const novas = [...porChave.keys()].filter((k) => !declaradas.has(k)).sort();
  const sumidas = [...declaradas.keys()].filter((k) => !porChave.has(k)).sort();
  const mudas = [...declaradas.entries()]
    .filter(([k, d]) => porChave.has(k) && porChave.get(k)?.classe !== d.classe)
    .map(([k, d]) => ({
      chave: k,
      declarada: d.classe,
      medida: porChave.get(k)?.classe as ClasseDaSuperficie,
    }))
    .sort((a, b) => a.chave.localeCompare(b.chave));
  return { novas, sumidas, mudas };
}

const FONTE_SINTETICA_ADMIN: Fonte = {
  arquivo: "controle/sintetico.ts",
  texto: `
    import type { createAdminClient } from "@/lib/supabase/admin";
    export async function funcaoAdmin(admin: ReturnType<typeof createAdminClient>) {
      void admin;
    }
    export async function chamadora(ctx: { supabase: unknown }) {
      await funcaoAdmin(ctx.supabase);
    }
  `,
};

describe("controles do inventário: o mecanismo distingue os três casos", () => {
  it("C1: função nova recebendo ctx.supabase sem linha no inventário é reprovada", () => {
    const medida = medirSuperficie([FONTE_SINTETICA_ADMIN]);
    expect(medida.map(chave)).toEqual(["funcaoAdmin@controle/sintetico.ts"]);
    expect(comparar(medida, []).novas).toEqual(["funcaoAdmin@controle/sintetico.ts"]);
  });

  it("C2: entrada declarada que deixa de receber o cliente é reprovada", () => {
    const sumiu = { funcao: "funcaoAdmin", origem: "controle/sintetico.ts", classe: "admin" as const };
    expect(comparar([], [sumiu]).sumidas).toEqual(["funcaoAdmin@controle/sintetico.ts"]);
  });

  it("C3: entrada que perde a classificação (admin → dual) é reprovada", () => {
    const medida = medirSuperficie([FONTE_SINTETICA_ADMIN]);
    const divergencias = comparar(medida, [
      { funcao: "funcaoAdmin", origem: "controle/sintetico.ts", classe: "dual" },
    ]);
    expect(divergencias.novas).toEqual([]);
    expect(divergencias.sumidas).toEqual([]);
    expect(divergencias.mudas).toEqual([
      { chave: "funcaoAdmin@controle/sintetico.ts", declarada: "dual", medida: "admin" },
    ]);
  });
});

describe("a superfície de cliente admin no subgrafo do MCP", () => {
  let medida: ChamadaDaSuperficie[];

  beforeAll(() => {
    medida = medirSuperficie(fontesDoRepo());
    // ~3 mil arquivos parseados: isolado custa ~5 s, e sob a suíte inteira em
    // paralelo passa dos 15 s do teto padrão. O timeout maior é da varredura.
  }, 60_000);

  it("a medição não é vazia e enxerga uma entrada conhecida", () => {
    expect(medida.length).toBeGreaterThan(60);
    expect(medida.map(chave)).toContain("proporDadoDoContato@lib/contacts/proposta-de-dado.ts");
  });

  it("nenhuma função passa a receber ctx.supabase/cfg.supabase sem classificação", () => {
    const { novas } = comparar(medida, INVENTARIO);
    expect(
      novas,
      "função nova recebendo o cliente admin: acrescente a linha em INVENTARIO com a classe medida",
    ).toEqual([]);
  });

  it("nenhuma classificação declarada some sem que o inventário seja corrigido", () => {
    const { sumidas } = comparar(medida, INVENTARIO);
    expect(
      sumidas,
      "entrada órfã: a função já não recebe ctx.supabase/cfg.supabase — remova a linha de INVENTARIO",
    ).toEqual([]);
  });

  it("a classe medida é a classe declarada (admin, dual ou indefinido)", () => {
    const { mudas } = comparar(medida, INVENTARIO);
    expect(
      mudas,
      "a assinatura mudou de tipo: atualize a classificação e justifique (indefinido exige razão)",
    ).toEqual([]);
  });
});
