/**
 * Os MÓDULOS OPCIONAIS da instalação: desligados por padrão, ligados pelo dono
 * do servidor em `/admin/sistema`.
 *
 * ─── De onde vem ────────────────────────────────────────────────────────────
 *
 * Doc 37 (18/09): o banco de dados externo é "módulo opcional da instalação,
 * desligado por padrão — o mesmo caminho da telefonia". Ele abre uma porta de
 * saída de rede e de credencial que a maioria dos clientes não usa; desligado,
 * quem não liga não carrega o risco. E o doc 24: todo liga/desliga de
 * configuração geral tem lugar na tela de admin, sem `.env`. O #1372 entrou sem
 * a chave — a tela de cadastrar banco aparecia para toda empresa.
 *
 * ─── Por que `platform_config` (0341), e não uma coluna em `platform_settings` ─
 *
 * `platform_settings` é singleton, e CRIAR a linha dele tem efeito colateral:
 * `signup_mode` nasce `'aberto'` pelo default da coluna, e linha presente vence o
 * `SIGNUP_MODE` do `.env` (ver `lib/auth/politica-de-cadastro.ts`). Ligar um
 * módulo numa instalação que nunca abriu a tela de cadastro reabriria o cadastro
 * dela. Em `platform_config` cada chave é uma linha própria: ligar isto não toca
 * em mais nada, e a migração de dados (0384) pode escrevê-la sem risco.
 *
 * ─── A regra de leitura ─────────────────────────────────────────────────────
 *
 * Só o valor `ligado` liga. Linha ausente, outro valor, ou banco que não
 * respondeu = DESLIGADO — falha fechada, porque o que o módulo guarda atrás da
 * porta é credencial de outro sistema. Não há piso no `.env`: a decisão do dono
 * é que a chave mora na tela.
 *
 * O cliente entra por PARÂMETRO: o motor do agente é outro processo e chega aqui
 * com o próprio cliente de serviço; o Next passa `createAdminClient()`. A tabela
 * não tem policy (0341): só o service role a lê.
 *
 * ponytail: sem memo — é uma leitura por chave primária, no mesmo `Promise.all`
 * das consultas que o layout já faz. Memo de processo (como `comportamento.ts`)
 * só se isto aparecer medido num perfil.
 *
 * ─── A camada POR EMPRESA (#3868) ───────────────────────────────────────────
 *
 * O interruptor nasceu da instalação e valia para todas as empresas hospedadas.
 * Quem revende não tinha como dar `propostas` a um cliente e negar a outro. Agora
 * `organization_modules` (migration 9416) guarda a EXCEÇÃO de uma empresa, e
 * `modulosLigados(db, organizacaoId)` aplica: linha da empresa vence, ausência
 * herda a instalação, e instalação desligada vence tudo (o servidor é teto).
 * Quem não configura nada — e quem chama sem `organizacaoId` — vê exatamente o
 * que via antes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { logger } from "@/lib/logger";

/**
 * `banco_externo`, `fluxos_atendimento`, `propostas`, `crm_b2b`, `cobranca`, `login_codex`, `setores`, `avisos`, `conferir_whatsapp`, `mcp_por_agente`, `cold_call`, `status_whatsapp`, `painel_atendimento`, `reservas_de_lugar`, `link_de_pagamento`, `canal_bot`, `canal_webchat`, `campanha_por_email`, `revisao_por_km`, `agencias`, `catalogo_por_feed`, `canal_sms` e `conexao_por_servico` ligam/desligam por uma linha em `platform_config`
 * (ver o resto deste arquivo). `honorarios`, `financeiro`, `lista_de_espera`, `cadencias`, `ouvidoria`, `amigo`, `catalogo_servicos`, `hotelaria` e `trabalhadores` são MÓDULOS DE TABELA (ADR-0002): a fonte da
 * verdade é `modulos_instalados`, escrita só por `fn_modulo_instalar` (`lib/modulos/service.ts`),
 * nunca por esta tela. Os dois mecanismos convivem na mesma lista porque é isso que
 * `deModuloDesligado` (catálogo de tools MCP) precisa: "este módulo, seja qual for o mecanismo
 * por trás, está ligado nesta instalação?".
 */
export const MODULOS_OPCIONAIS = [
  "banco_externo",
  "fluxos_atendimento",
  "propostas",
  "crm_b2b",
  "honorarios",
  "cadencias",
  // #1907 item 4 — a comanda nasce em `modulos_instalados` como os honorários:
  // sem a linha `financeiro` as telas de comanda e as rotas de
  // `app/api/v1/financeiro/comandas/*` não existem para ninguém, e a
  // provisionadora (`fn_financeiro_provisionar`) só roda onde o módulo está
  // instalado. `MODULOS_DE_TABELA` abaixo é o que faz `moduloLigado` enxergá-lo.
  "financeiro",
  // Doc 208 (A): a lista de espera da agenda. A tabela nasce só onde o módulo é
  // instalado, e cada organização ainda escolhe os prazos antes de ligar.
  "lista_de_espera",
  // Doc 212 (A/A): o catálogo de serviços do #3480 — tipo, unidade, prazo, sinal
  // e variações de um item do catálogo. O preço continua no item; o detalhe nasce
  // só onde o módulo é instalado.
  "catalogo_servicos",
  // #3611 (fatia 1, PR #3625): a tabela `ouvidoria_manifestacoes` nasce só em
  // `fn_ouvidoria_provisionar`. Sem esta linha a chave da empresa
  // (`settings.ouvidoria.ativa`) ligava uma porta para uma tabela que não existe.
  "ouvidoria",
  "cobranca",
  "login_codex",
  "setores",
  "avisos",
  "conferir_whatsapp",
  "mcp_por_agente",
  "cold_call",
  "status_whatsapp",
  "painel_atendimento",
  "reservas_de_lugar",
  "link_de_pagamento",
  "canal_bot",
  "canal_webchat",
  "campanha_por_email",
  "revisao_por_km",
  // #6420 (fatia 1, PR #6561): a faturação do negócio à empresa. Entra
  // desligada de fábrica — a maioria das instalações não precisa dos campos
  // fiscais no negócio, e a seção só existe com a chave ligada.
  "faturacao_do_negocio",
  // #4594 (fatia 1): o menu de boas-vindas com opções numeradas. Assume a
  // ENTRADA da conversa sem chamar modelo nenhum — é o atendimento de quem
  // não quer gastar token para receber "bom dia". Entra desligado porque muda
  // quem responde primeiro, e quem já atende por IA ou à mão não pode acordar
  // com um menu que não configurou.
  "menu_de_atendimento",
  // #4461/#4613 (main): agências administram clientes; catálogo por feed.
  // O `amigo` é módulo de TABELA — entra na lista geral, nunca na de flag.
  "agencias",
  "catalogo_por_feed",
  // #5315: a ponte com a Loja Integrada. Entra DESLIGADA de fábrica — a rota
  // de webhook, a tela de conexão e a porta do menu só existem depois que quem
  // administra a instalação liga. Sem isto a rota ficava no ar recebendo corpo
  // de terceiro em toda instalação, sem ninguém ter pedido.
  "loja_integrada",
  "canal_sms",
  "conexao_por_servico",
  "yampi",
  "amigo",
  "feegow",
  // Migration 9636: hotéis, resorts e pousadas. Módulo de TABELA — as três
  // tabelas nascem só em `fn_hotelaria_provisionar`; a empresa ainda liga o uso
  // dela em `settings.hotelaria.ativa` (capacidade `hotelaria`).
  "hotelaria",
  "studio",
  // Migration 9842: trabalhadores de IA que leem conversas e entregam relatório.
  // Módulo de TABELA (`fn_trabalhadores_provisionar`). Está no registro, mas AINDA
  // NÃO SE INSTALA: fica fora de `CATALOGO_DE_MODULOS`, de
  // `CAPACIDADES_DA_ORGANIZACAO` e do menu até a última parte da construção
  // do módulo, que traz as telas.
  "trabalhadores",
] as const;
export type ModuloOpcional = (typeof MODULOS_OPCIONAIS)[number];

/** Os módulos de tabela do ADR-0002 dentro de `MODULOS_OPCIONAIS` — resolvidos por
 * `modulos_instalados.estado = 'ativo'`, nunca por `platform_config`. */
const MODULOS_DE_TABELA = ["honorarios", "financeiro", "lista_de_espera", "cadencias", "ouvidoria", "amigo", "catalogo_servicos", "hotelaria", "studio", "feegow", "trabalhadores"] as const satisfies readonly ModuloOpcional[];

/**
 * Só os módulos por FLAG — os que a tela `/admin/sistema` liga e desliga via
 * `updateModuloDaInstalacao`. Um módulo de tabela NUNCA entra aqui: ele se instala por
 * `fn_modulo_instalar` (`/admin/modulos`), e deixá-lo passar pelo Zod desse action tentaria
 * gravar em `platform_config` com uma chave que não existe — silenciosamente, porque
 * `CHAVE_DO_MODULO[modulo]` seria `undefined`.
 */
export const MODULOS_OPCIONAIS_POR_FLAG = [
  "banco_externo",
  "fluxos_atendimento",
  "propostas",
  "crm_b2b",
  "cobranca",
  "login_codex",
  "setores",
  "avisos",
  "conferir_whatsapp",
  "mcp_por_agente",
  "cold_call",
  "status_whatsapp",
  "painel_atendimento",
  "reservas_de_lugar",
  "link_de_pagamento",
  "canal_bot",
  "canal_webchat",
  "campanha_por_email",
  "revisao_por_km",
  "faturacao_do_negocio",
  "menu_de_atendimento",
  "agencias",
  "catalogo_por_feed",
  "loja_integrada",
  "canal_sms",
  "conexao_por_servico",
  "yampi",
] as const satisfies readonly ModuloOpcional[];

/**
 * Os módulos por FLAG que a camada POR EMPRESA governa (#3868). O interruptor da
 * instalação continua existindo e continua sendo o TETO; o que muda é que cada
 * empresa pode ter a EXCEÇÃO dela (`organization_modules`, migration 9416).
 *
 * De fora, e por motivos diferentes:
 *
 *  - `cobranca`: decisão SÓ de quem administra o servidor (spec da cobrança §9) e
 *    o runtime a pergunta por `fn_cobranca_ligada()`, que não conhece organização.
 *    O que é cobrado de um cliente é PLANO, não módulo — anti-escopo do #3868.
 *  - `login_codex`: é do painel desta instalação (`/admin/sistema`), não uma
 *    capacidade que a empresa use.
 *  - `honorarios` e `financeiro` já ficam fora por mecanismo: são módulos de
 *    TABELA (ADR-0002), provisionados por instalação (F3 do #3868).
 *
 * `catalogo_por_feed` entrou na camada no #4871 (F2), junto com o cron que o
 * consome: é um módulo por FLAG cujo efeito é o SERVIDOR sair para a internet a
 * cada 2 h e reescrever preço do catálogo de UMA empresa. Numa instalação que
 * hospeda várias, a exceção da empresa é o que impede o feed da que desligou de
 * continuar sendo buscado. `cadencias` NÃO entra: é módulo de TABELA, e desligar
 * por empresa ali é a mesma conversa de `honorarios`/`financeiro` (F3) — o que a
 * empresa desliga hoje é a capacidade dela (`settings.cadencias.enabled`), já
 * lida por `cadenciasLigadas`.
 *
 * `link_de_pagamento` entrou na camada no #4093/#4241 (1ª fatia da Entrega 1 do
 * desenho de pagamentos na conversa, §8.1): o desenho manda que o módulo aceite
 * exceção por empresa, para uma empresa não ver link de pagamento numa instalação
 * que o oferece às outras. A instalação continua sendo o TETO; esta linha só
 * permite o desligamento por empresa.
 */
export const MODULOS_POR_EMPRESA = [
  "banco_externo",
  "fluxos_atendimento",
  "propostas",
  "crm_b2b",
  "setores",
  "avisos",
  "conferir_whatsapp",
  "mcp_por_agente",
  "cold_call",
  "catalogo_por_feed",
  "canal_webchat",
  // O SMS (#4415) entra pela mesma razão do chat no site: numa instalação com
  // várias empresas, a que não usa SMS não vê a aba nem a rota de conexão.
  "canal_sms",
  // Mesma razão do SMS: a empresa que conecta o número de outro jeito não vê o cartão.
  "conexao_por_servico",
  "yampi",
  // #4093/#4241 — portão da Entrega 1 de pagamentos na conversa (§8.1): o
  // módulo passa a aceitar exceção por empresa, sempre com a instalação de teto.
  "link_de_pagamento",
] as const satisfies readonly (typeof MODULOS_OPCIONAIS_POR_FLAG)[number][];
export type ModuloPorEmpresa = (typeof MODULOS_POR_EMPRESA)[number];

/** A linha de cada módulo por FLAG em `platform_config`. O formato é o da CHECK da 0341.
 * Não inclui os módulos de tabela — esses vêm de `modulos_instalados`. */
export const CHAVE_DO_MODULO: Record<(typeof MODULOS_OPCIONAIS_POR_FLAG)[number], string> = {
  banco_externo: "MODULO_BANCO_EXTERNO",
  // Doc 64 (a): os fluxos de atendimento do #1130 entram desligados. A IA passa
  // a conduzir um roteiro de perguntas no turno — quem não liga não carrega o
  // caminho novo (`lib/agent-engine/agent/roteiro-no-turno.ts`).
  fluxos_atendimento: "MODULO_FLUXOS_DE_ATENDIMENTO",
  // Doc 79 (b): a proposta comercial do #1832 tem DUAS chaves — esta, de quem
  // administra o servidor (quem revende decide se oferece), e a de cada
  // empresa em Configurações › Propostas. Desligada aqui, nenhuma empresa vê
  // nem liga (`lib/organizacao/capacidades.ts` exige as duas).
  propostas: "MODULO_PROPOSTAS",
  // Doc 68 (b): empresas, pessoas que decidem e importação de planilha — a
  // metade B2B do #1621. A maior parte de quem usa vende para pessoas; quem
  // vende para empresas liga. Desligado, as telas e as rotas somem (404).
  crm_b2b: "MODULO_CRM_B2B",
  // Spec da cobrança do revendedor (§1.2, D-1): capacidade do NÚCLEO com chave
  // da instalação. As tabelas `cobranca_*` existem em todo banco, vazias; a
  // chave decide se valem. Desligada: rotas 404, limites "sem limite", cron pula.
  cobranca: "MODULO_COBRANCA",
  // #1639: o login do Codex por assinatura. Desligado por padrão é a condição
  // que o mantenedor pôs (02/10): só quem administra a instalação liga, e
  // ligar libera o painel de conexão em /admin/sistema.
  login_codex: "MODULO_LOGIN_CODEX",
  // Doc 213 (A): os setores de atendimento do #3485 entram desligados. Eles
  // organizam e filtram a Equipe e não mudam quem recebe a conversa; quem não
  // usa não vê a aba. Desligado, a aba, a coluna e as rotas somem (404).
  setores: "MODULO_SETORES",
  // #1418 (fatia 1): o aviso que o admin da empresa escreve e que chega como
  // push para a equipe. Muita instalação tem uma ou duas pessoas, e o recado
  // para a equipe não serve a elas. Desligado, a rota responde 404.
  avisos: "MODULO_AVISOS",
  // #3887: a prospecção pergunta ao WhatsApp, pela conexão por QR do cliente, se
  // cada telefone achado tem conta. É consulta em massa a partir do número do
  // cliente, a qualquer hora e sem o aquecimento de número novo, num ritmo que
  // ninguém mediu contra banimento. Quem aceita o risco liga; desligado, nada é
  // consultado e a prospecção segue como antes (`lib/prospecting/whatsapp.ts`).
  conferir_whatsapp: "MODULO_CONFERIR_WHATSAPP",
  // Doc 252 (A): os servidores MCP POR AGENTE do #3857, com OAuth em que cada
  // cliente autoriza a própria conta. Serve a quem vende produto conectado, não
  // à maioria. Desligado, a seção do agente e a lista da ficha somem, as duas
  // rotas públicas respondem 404 e o turno não monta servidor do agente.
  mcp_por_agente: "MODULO_MCP_POR_AGENTE",
  // #3933: a fila de ligações ativas (cold call). Discagem ativa é coisa de nicho
  // (régua do núcleo enxuto): quem não prospecta por telefone não carrega a tela
  // nem as rotas. Desligado, a porta some, a tela e as rotas respondem 404.
  cold_call: "MODULO_COLD_CALL",
  // #3397: publicar Status por token é peça de marketing de quem integra outro
  // sistema, não atendimento (régua do núcleo enxuto). O contrato do canal fica
  // no núcleo; a porta é a ferramenta MCP, e desligada ela não é oferecida.
  status_whatsapp: "MODULO_STATUS_WHATSAPP",
  // #3403: a tela de leitura de quem atende um número só. Quem atende bem pelo
  // Inbox não precisa dela (régua do núcleo enxuto). Desligado, a porta some e a
  // tela responde 404.
  painel_atendimento: "MODULO_PAINEL_DE_ATENDIMENTO",
  // Doc 283 (A): o lugar com capacidade em pessoas do #4029 (mesa, camarote,
  // quadra) serve a restaurante, casa de evento e quadra, não à maioria. A
  // parte de banco entra para todos e não muda nada para quem não cria lugar;
  // desligado, criar um lugar pela agenda responde 404.
  reservas_de_lugar: "MODULO_RESERVAS_DE_LUGAR",
  // Doc 232 (A) e doc 280 (A): o recebimento do cliente final na conversa, com
  // o aviso de "pago" do provedor (#3509). Abre um endereço público que move
  // negócio sozinho; quem não cobra por link não carrega essa porta. Desligado,
  // registrar responde 404 e o aviso também.
  link_de_pagamento: "MODULO_LINK_DE_PAGAMENTO",
  // Doc 216 (A): o canal do robô de mensagens do #3486 é integração OPCIONAL.
  // Serve a quem atende por robô, não à maioria, e abre conexão com um
  // fornecedor a mais. Desligado, a aba de Conexões some e conectar responde
  // 404; um robô já conectado segue atendendo até a empresa desconectá-lo.
  canal_bot: "MODULO_CANAL_BOT",
  // Chat no site: o widget que a empresa cola na própria página e cujas conversas
  // chegam ao Inbox. Nasce desligado de fábrica. Quem consulta a chave é
  // `chatNoSiteLigado` (lib/channels/webchat/modulo.ts).
  canal_webchat: "MODULO_CANAL_WEBCHAT",
  // Doc 305 (A): a campanha por e-mail do #4289 chegou em partes. Esta guarda o
  // assunto, o corpo e o público; o envio, o descadastro em um clique e a lista
  // de quem pediu para não receber ainda não existem, e por isso o módulo está em
  // `MODULOS_AINDA_NAO_LIGAVEIS`: a tela não oferece o interruptor. Desligado, a opção
  // "E-mail" não aparece na nova campanha e criar ou editar uma responde 404
  // (`decidirConteudo`, em `lib/campanhas/conteudo-do-canal.ts`).
  campanha_por_email: "MODULO_CAMPANHA_POR_EMAIL",
  // #4376 (PR #4536 de @webtecnica): a quilometragem informada vira a data
  // prevista da próxima revisão. Régua de oficina, concessionária e frota, não
  // da maioria (régua do núcleo enxuto). Sem tabela: grava no campo de data do
  // negócio que o funil declarou em `pipelines.settings.revisao_por_km`.
  // Desligado, o km gravado não projeta nada e o roteiro não faz consulta a mais
  // (`lib/revisao-por-km/modulo.ts`).
  revisao_por_km: "MODULO_REVISAO_POR_KM",
  // #6420 (fatia 1, PR #6561): a faturação do negócio à empresa. Desligada,
  // a seção some da tela e a API recusa corpo com `billing_*` sem gravar.
  faturacao_do_negocio: "MODULO_FATURACAO_DO_NEGOCIO",
  // #4594 (fatia 1): o menu de atendimento sem IA. A chave da INSTALAÇÃO é a
  // porta de fora; a da empresa é `settings.menu_de_atendimento.ativa`. As duas
  // são necessárias — o administrador do servidor decide se oferece, a empresa
  // decide se usa. Desligada aqui, `atenderMenuSemIa` devolve `tratado: false`
  // e a mensagem segue o caminho de hoje (`lib/atendimento/menu/atender.ts`).
  menu_de_atendimento: "MODULO_MENU_DE_ATENDIMENTO",
  // Doc 321 (1A): a agência que administra as empresas dos clientes (#4034, de
  // @micaelecamily8-cyber). É a única porta DE PROPÓSITO entre empresas, e serve
  // a quem revende o CRM como agência, não à maioria. Desligado, as rotas de
  // `/api/v1/agencia/*` respondem 404, as telas somem e o banco ignora as
  // sessões de agência (`fn_agencias_ligado`, migration 9379): nenhuma policy
  // nova concede acesso. Ligado, cada empresa-agência ainda precisa ser
  // habilitada no painel dela, em /admin/tenants.
  agencias: "MODULO_AGENCIAS",

  // Doc 322 (A): o catálogo sincronizado por feed do #3587 (PR #4179 de
  // @webtecnica) serve à revenda cujo sistema de estoque publica um feed, não à
  // maioria (régua do núcleo enxuto). Ele faz o SERVIDOR buscar uma URL de fora
  // a cada 2 h e reescrever preço no catálogo que a IA responde. Desligado, a
  // rota responde 404, a seção some da tela de Produtos e o cron não lê nenhuma
  // fonte — nem a de quem configurou antes de desligar (`sincronizarFontes`).
  catalogo_por_feed: "MODULO_CATALOGO_POR_FEED",

  // #5315: a Loja Integrada escreve pedido em `orders`. A chave nasce
  // desligada; desligada, a rota de webhook responde 404 antes de qualquer
  // leitura de banco, a tela de conexão não abre e a porta não entra no menu.
  loja_integrada: "MODULO_LOJA_INTEGRADA",

  // #4415 (PR #4574): o canal de SMS é integração OPCIONAL, no molde do
  // `canal_bot`. Serve a quem atende por SMS (em geral fora do Brasil), não à
  // maioria, e abre conexão com um fornecedor a mais. Desligado, a aba de
  // Conexões some e conectar responde 404; um número já conectado segue
  // atendendo até a empresa desconectá-lo.
  canal_sms: "MODULO_CANAL_SMS",
  // A conexão do número oficial por um serviço de terceiro que é Tech Provider da
  // Meta (`lib/channels/servico-de-conexao/`). É pago e as mensagens recebidas passam
  // por ele, então quem administra o servidor decide se oferece. Desligado, o cartão
  // some de Conexões › API Oficial e a rota responde 404; um número já conectado por
  // ele segue enviando e recebendo.
  conexao_por_servico: "MODULO_CONEXAO_POR_SERVICO",
  yampi: "MODULO_YAMPI",
};

const LIGADO = "ligado";
const DESLIGADO = "desligado";

/** Os módulos ligados nesta instalação, dos dois mecanismos. Nunca lança: erro de banco =
 * nenhum módulo daquele mecanismo — falha fechada, os dois lados.
 *
 * `organizacaoId`, quando vem, aplica a camada POR EMPRESA (#3868) só sobre os módulos
 * por FLAG — a instalação continua sendo o TETO:
 *
 *   1. a linha da empresa vence (`ligado` liga, `desligado` tira);
 *   2. sem linha, a empresa herda a instalação — quem nunca configurou sente nada;
 *   3. instalação desligada vence a linha `ligado` da empresa, sempre;
 *   4. só o valor `ligado` liga; qualquer outro conta como desligado.
 *
 * SEM `organizacaoId` nada muda — nem a resposta, nem o número de consultas: é o que
 * mantém intactos os 90 arquivos que ainda perguntam só pela instalação (F2 do #3868).
 */
export async function modulosLigados(
  db: SupabaseClient,
  organizacaoId?: string | null,
): Promise<ModuloOpcional[]> {
  const [porFlag, porTabela, daEmpresa] = await Promise.all([
    lerModulosPorFlag(db),
    lerModulosDeTabela(db),
    organizacaoId ? modulosDesligadosNaEmpresa(db, organizacaoId) : Promise.resolve(null),
  ]);
  // `ok:false` = a leitura daquele mecanismo falhou. Falha fechada: nenhum
  // módulo daquele mecanismo liga, como antes (`[]`).
  const flagsLigadas = porFlag.ok ? porFlag.valor : [];
  const tabelaLigada = porTabela.ok ? porTabela.valor : [];
  // `null` = não perguntaram pela empresa. `ok:false` = a leitura da empresa falhou:
  // falha fechada nos módulos por FLAG, como a chave da instalação ilegível. Os módulos
  // de TABELA não dependem desta leitura e seguem a instalação, como hoje.
  const desligados = daEmpresa === null ? null : daEmpresa.ok ? daEmpresa.desligados : "todos";
  const flags = desligados === "todos" ? [] : flagsLigadas.filter((m) => !desligados?.has(m));
  return [...flags, ...tabelaLigada];
}

/**
 * As EMPRESAS que desligaram um módulo, em UMA leitura — para os TRABALHOS DE
 * FUNDO (#4871).
 *
 * Um cron não tem "a empresa do request": a mesma execução percorre muitas
 * empresas (`proposal-acceptance-rate` lê `organizations` inteira; o tick da
 * prospecção pega até 20 organizações por rodada). Perguntar
 * `modulosLigados(db, org)` dentro do laço custaria três idas ao banco por
 * empresa, a cada minuto; esta leitura resolve a rodada inteira de uma vez, e
 * a decisão de cada empresa passa a ser uma consulta em memória.
 *
 * Devolve só as empresas que TÊM linha e NÃO estão `ligado` — a mesma régua de
 * `modulosDesligadosNaEmpresa`: só `ligado` liga. Empresa sem linha não aparece,
 * porque ela HERDA a instalação; e a instalação continua sendo o TETO de quem
 * chama, que segue consultando `modulosLigados(db)` sem organização.
 *
 * `null` = a leitura falhou, e é DIFERENTE de um `Set` vazio de propósito: vazio
 * é "ninguém desligou", `null` é "não sei" — e quem grava aviso ou fala com o
 * cliente não pode tratar "não sei" como "pode". Falha fechada, como o
 * `ok:false` de `modulosLigados`: o chamador não processa ninguém.
 */
export async function empresasComModuloDesligado(
  db: SupabaseClient,
  modulo: ModuloPorEmpresa,
): Promise<Set<string> | null> {
  try {
    const { data, error } = await db
      .from("organization_modules")
      .select("organization_id, estado")
      .eq("modulo", modulo);
    if (error) {
      logger.warn("módulos da empresa: leitura em lote recusada — ninguém será processado nesta rodada", {
        modulo,
        codigo: error.code,
        detalhe: error.message,
      });
      return null;
    }
    const linhas = (data ?? []) as Array<{ organization_id: string; estado: string }>;
    return new Set(linhas.filter((l) => l.estado !== LIGADO).map((l) => l.organization_id));
  } catch (erro) {
    logger.warn("módulos da empresa: leitura em lote falhou — ninguém será processado nesta rodada", {
      modulo,
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return null;
  }
}

/** As linhas da EMPRESA que tiram módulo (só `desligado` sai da lista; `ligado`
 * confirma o que a instalação já ligou). Nunca lança. */
async function modulosDesligadosNaEmpresa(
  db: SupabaseClient,
  organizacaoId: string,
): Promise<{ ok: true; desligados: Set<ModuloOpcional> } | { ok: false }> {
  try {
    const { data, error } = await db
      .from("organization_modules")
      .select("modulo, estado")
      .eq("organization_id", organizacaoId);
    if (error) {
      logger.warn("módulos da empresa: leitura recusada — tratando os módulos por flag como desligados", {
        organization_id: organizacaoId,
        codigo: error.code,
        detalhe: error.message,
      });
      return { ok: false };
    }
    const linhas = (data ?? []) as Array<{ modulo: string; estado: string }>;
    const desligados = new Set<ModuloOpcional>();
    for (const modulo of MODULOS_POR_EMPRESA) {
      const linha = linhas.find((l) => l.modulo === modulo);
      // Só `ligado` liga — a mesma régua da `platform_config` (0341). A CHECK da
      // migration 9416 recusa o resto; valor estranho que entre por SQL manual não liga.
      if (linha !== undefined && linha.estado !== LIGADO) desligados.add(modulo);
    }
    return { ok: true, desligados };
  } catch (erro) {
    logger.warn("módulos da empresa: leitura falhou — tratando os módulos por flag como desligados", {
      organization_id: organizacaoId,
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return { ok: false };
  }
}

/** O resultado de uma leitura de chave de módulo: `ok:false` = NÃO deu para ler.
 *
 * A distinção existe porque os dois consumidores precisam de lados opostos dela:
 * `modulosLigados` falha FECHADO (erro = nenhum módulo, o certo para um portão)
 * e o caminho de autorização precisa saber que houve erro para NÃO guardá-lo
 * como se fosse um "desligado" de verdade (`estadoDoModulo`).
 */
type LeituraDosModulos<T> = { ok: true; valor: T } | { ok: false };

async function lerModulosPorFlag(
  db: SupabaseClient,
): Promise<LeituraDosModulos<Array<(typeof MODULOS_OPCIONAIS_POR_FLAG)[number]>>> {
  try {
    const { data, error } = await db
      .from("platform_config")
      .select("chave, valor")
      .in("chave", Object.values(CHAVE_DO_MODULO));
    if (error) {
      logger.warn("módulos da instalação: leitura recusada — tratando todos como desligados", {
        codigo: error.code,
        detalhe: error.message,
      });
      return { ok: false };
    }
    const linhas = (data ?? []) as Array<{ chave: string; valor: string | null }>;
    return {
      ok: true,
      valor: MODULOS_OPCIONAIS_POR_FLAG.filter((m) =>
        linhas.some((l) => l.chave === CHAVE_DO_MODULO[m] && l.valor === LIGADO),
      ),
    };
  } catch (erro) {
    logger.warn("módulos da instalação: leitura falhou — tratando todos como desligados", {
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return { ok: false };
  }
}

async function lerModulosDeTabela(
  db: SupabaseClient,
): Promise<LeituraDosModulos<Array<(typeof MODULOS_DE_TABELA)[number]>>> {
  try {
    const { data, error } = await db
      .from("modulos_instalados")
      .select("modulo, estado")
      .in("modulo", MODULOS_DE_TABELA)
      .eq("estado", "ativo");
    if (error) {
      // A tabela nasce na migration 0340, que já é antiga; um 42P01 aqui só aconteceria num
      // banco anterior a ela, e falhar fechado (nenhum módulo de tabela ativo) é o correto.
      logger.warn("módulos de tabela: leitura recusada — tratando todos como desligados", {
        codigo: error.code,
        detalhe: error.message,
      });
      return { ok: false };
    }
    const linhas = (data ?? []) as Array<{ modulo: string }>;
    return { ok: true, valor: MODULOS_DE_TABELA.filter((m) => linhas.some((l) => l.modulo === m)) };
  } catch (erro) {
    logger.warn("módulos de tabela: leitura falhou — tratando todos como desligados", {
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return { ok: false };
  }
}

/** Os TRÊS estados de um módulo, para quem precisa distinguir "desligado" de
 * "não deu para ler" (`erro`).
 *
 * `moduloLigado` responde sim/não e, por contrato, falha FECHADO: erro de banco
 * vira "desligado". Num portão isso é o certo. No caminho de AUTORIZAÇÃO que se
 * cacheia por 30 s, não: guardar um erro de leitura como "desligado" faria a
 * agência perder a delegação até o TTL por causa de um incidente de rede — e o
 * erro não é estado, é incidente. Com o estado próprio, quem chama não guarda
 * `erro` e a requisição seguinte já pergunta de novo.
 *
 * Custa as MESMAS duas leituras de `modulosLigados` (`platform_config` e
 * `modulos_instalados`), no mesmo `Promise.all`: é a régua única de módulo do
 * repositório, não uma segunda leitura só-de-flag. `agencias` é módulo de FLAG,
 * então `modulos_instalados` não decide a resposta dele — mas sai da mesma
 * consulta que todo o resto do produto faz.
 */
export type EstadoDoModulo = "ligado" | "desligado" | "erro";

export async function estadoDoModulo(
  db: SupabaseClient,
  modulo: ModuloOpcional,
): Promise<EstadoDoModulo> {
  const [porFlag, porTabela] = await Promise.all([lerModulosPorFlag(db), lerModulosDeTabela(db)]);
  if (!porFlag.ok || !porTabela.ok) return "erro";
  return [...porFlag.valor, ...porTabela.valor].includes(modulo) ? "ligado" : "desligado";
}


export async function moduloLigado(
  db: SupabaseClient,
  modulo: ModuloOpcional,
  organizacaoId?: string | null,
): Promise<boolean> {
  return (await modulosLigados(db, organizacaoId)).includes(modulo);
}

/**
 * Quanto tempo o turno do agente confia na última leitura da chave. O motor lia
 * `platform_config` a cada mensagem recebida (revisão do PR 1 dos fluxos:
 * +1 ida ao banco por turno, em toda instalação, para a minoria que liga o
 * módulo). O custo do memo: desligar a chave vale para o turno em até 30 s.
 */
export const MEMO_DO_MODULO_MS = 30_000;

const memoDoModulo = new Map<ModuloOpcional, { ligado: boolean; ate: number }>();

/**
 * `moduloLigado` com memo de processo — para o caminho QUENTE (o turno do
 * agente). Telas e rotas seguem lendo o banco a cada vez.
 *
 * Só a INSTALAÇÃO: o memo é por módulo, então uma decisão por empresa não cabe
 * aqui sem uma chave por organização — é a F2 do #3868, junto com os chamadores
 * que ainda não passam a organização.
 */
export async function moduloLigadoComMemo(
  db: SupabaseClient,
  modulo: ModuloOpcional,
  agora: number = Date.now(),
): Promise<boolean> {
  const memo = memoDoModulo.get(modulo);
  if (memo !== undefined && memo.ate > agora) return memo.ligado;
  const ligado = await moduloLigado(db, modulo);
  memoDoModulo.set(modulo, { ligado, ate: agora + MEMO_DO_MODULO_MS });
  return ligado;
}

/**
 * O MESMO memo, guardando só o "ligado".
 *
 * `moduloLigadoComMemo` memoriza os dois lados, e do lado do "desligado" isso
 * NEGA poder: a chave é ligada (`platform_config`, outra instância, SQL direto)
 * e a resposta continua "desligado" por até 30 s. No turno do agente o custo
 * declarado é desligar valer em até 30 s — mas em `agenciasQueAdministro` quem
 * paga é a pessoa: `agency_org_ids` volta vazio, `TenantSwitcher` devolve
 * `null` (uma organização e nenhuma agência) e a tela fica SEM "Gerenciar
 * organizações" até o memo expirar. Foi assim que o e2e `agencias-organizacoes`
 * estourou 240 s (#5802): a pessoa dona abriu a tela com o módulo desligado,
 * ligou a chave, e a agência que entrou em seguida não tinha seletor nenhum.
 *
 * Guardar só o "ligado" mantém o ganho do caminho quente — com o módulo em uso,
 * zero leituras depois da primeira — e devolve o "desligado" ao banco. Um
 * "ligado" obsoleto não abre nada: quem decide a lista é a RLS
 * `fn_agencia_pode_gerir`, que também consulta a chave; ele só custa a leitura
 * que o gate queria evitar, por no máximo `MEMO_DO_MODULO_MS`.
 */
export async function moduloLigadoComMemoPositivo(
  db: SupabaseClient,
  modulo: ModuloOpcional,
  agora: number = Date.now(),
): Promise<boolean> {
  return (await estadoDoModuloComMemoPositivo(db, modulo, agora)) === "ligado";
}

/**
 * O `estadoDoModulo` com o MESMO memo positivo: só o "ligado" fica guardado, e
 * `desligado`/`erro` vão ao banco toda vez.
 *
 * É o que o caminho de autorização usa DENTRO da carga do cache curto: com o
 * módulo em uso o memo economiza as leituras mesmo quando a lista de agências
 * não pode ser guardada (lista não vazia); com o módulo desligado, quem segura
 * o custo é o `comCacheCurto` por sessão — um "desligado" memorizado no
 * PROCESSO negaria a delegação recém-concedida por até 30 s (#5802).
 */
export async function estadoDoModuloComMemoPositivo(
  db: SupabaseClient,
  modulo: ModuloOpcional,
  agora: number = Date.now(),
): Promise<EstadoDoModulo> {
  const memo = memoDoModulo.get(modulo);
  if (memo?.ligado === true && memo.ate > agora) return "ligado";
  const estado = await estadoDoModulo(db, modulo);
  if (estado === "ligado") memoDoModulo.set(modulo, { ligado: true, ate: agora + MEMO_DO_MODULO_MS });
  return estado;
}

/**
 * A chave da COBRANÇA com o mesmo memo, para quem só tem o pool `pg`: o gate do
 * LLM (lib/agent-engine/edge/llm/run-model-call.ts), que roda em TODA chamada
 * com a chave da instalação. Lê pela função que o próprio `fn_limite_do_plano`
 * consulta. Erro = desligada: o teto do plano não roda e a chamada segue — o
 * mesmo lado de `lerTetoDoPlano` indisponível.
 */
export async function cobrancaLigadaComMemo(
  db: Pick<pg.Pool, "query">,
  agora: number = Date.now(),
): Promise<boolean> {
  const memo = memoDoModulo.get("cobranca");
  if (memo !== undefined && memo.ate > agora) return memo.ligado;
  let ligado = false;
  try {
    const { rows } = await db.query<{ ligada: boolean }>("select public.fn_cobranca_ligada() as ligada");
    ligado = rows[0]?.ligada === true;
  } catch (erro) {
    logger.warn("módulos da instalação: leitura da cobrança falhou — tratando como desligada", {
      codigo: (erro as { code?: unknown } | null)?.code,
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
  }
  memoDoModulo.set("cobranca", { ligado, ate: agora + MEMO_DO_MODULO_MS });
  return ligado;
}

/** Só para teste: esquece o memo. */
export function esquecerMemoDosModulos(): void {
  memoDoModulo.clear();
}

/**
 * Módulos que existem no código mas ainda NÃO podem ser ligados por quem opera
 * (a capacidade chega em partes e o que a torna usável ainda não entrou).
 * A cobrança saiu daqui na PR 3a, que trouxe o provedor de pagamento.
 *
 * `campanha_por_email` (doc 305, A): a base do #4289 guarda assunto, corpo e
 * público, mas não envia. Ligar hoje levaria a pessoa a criar uma campanha que
 * não sai. Sai desta lista quando existir o envio com descadastro em um clique
 * e a lista de quem pediu para não receber.
 */
export const MODULOS_AINDA_NAO_LIGAVEIS: readonly ModuloOpcional[] = ["campanha_por_email"];

/**
 * Módulos que são decisão SÓ de quem administra o servidor e não aparecem para a
 * empresa em Configurações › Recursos opcionais. "Cobrança dos seus clientes —
 * Desligado por quem administra o servidor" diria à empresa que ela pode pedir
 * para ser cobrada (spec da cobrança §9).
 */
export const MODULOS_SO_DA_INSTALACAO: readonly ModuloOpcional[] = ["cobranca", "agencias"];

/**
 * Grava a escolha de quem administra a instalação. `semeado_do_env = false`
 * pela regra da 0341: foi uma pessoa, e nada sobrescreve.
 */
export async function gravarModulo(
  db: SupabaseClient,
  modulo: (typeof MODULOS_OPCIONAIS_POR_FLAG)[number],
  ligado: boolean,
  ator: string,
): Promise<boolean> {
  const { error } = await db.from("platform_config").upsert(
    {
      chave: CHAVE_DO_MODULO[modulo],
      valor: ligado ? LIGADO : DESLIGADO,
      eh_segredo: false,
      semeado_do_env: false,
      updated_by: ator,
    },
    { onConflict: "chave" },
  );
  if (error) {
    logger.error("módulos da instalação: não deu para gravar", {
      modulo,
      codigo: error.code,
      detalhe: error.message,
    });
    return false;
  }
  return true;
}
