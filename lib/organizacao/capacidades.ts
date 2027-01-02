/**
 * AS CAPACIDADES DA ORGANIZAÇÃO — o que ESTA empresa ligou para si.
 *
 * Irmã de `lib/instalacao/modulos.ts`, em outro nível: módulo opcional é
 * decisão da INSTALAÇÃO (o dono do servidor); capacidade é decisão da
 * ORGANIZAÇÃO (o administrador da empresa). A doutrina de extensões diz a
 * mesma coisa: "a instância decide o pacote; a organização decide o uso".
 *
 * ─── DUAS RÉGUAS DE LEITURA, e elas são declaradas de propósito ─────────────
 *
 * As capacidades que NASCERAM desligadas (`propostas`, `cadencias`,
 * `apresentacao_do_catalogo`, `capacidade_do_produto`, `nota_da_equipe`) ligam
 * com o booleano `true` e desligam com qualquer outra coisa: ausente, malformado,
 * string ou erro de banco. Falha fechada, como `modulosLigados()`.
 *
 * As três de MÓDULO DE TABELA (`honorarios`, `comandas`, `servicos`, #5178)
 * fogem dessa régua de propósito: AUSENTE = SEGUE A INSTALAÇÃO, e só `false`
 * desliga. Elas já estão em uso em empresas reais; com "só `true` liga", todo
 * escritório que usa Honorários perderia a tela no próximo `update.sh`, sem
 * aviso — e o silêncio de uma chave que ninguém escreveu é "nunca desliguei",
 * não "quero desligado". Não "conserte" uma régua para ficar igual à outra:
 * cada bloco de `capacidadesLigadas` diz a sua, e os testes cobram as duas.
 *
 * ERRO DE BANCO, porém, é a MESMA régua para todas: desligado naquela
 * requisição, com o aviso no log (D3.1 item 4 da ADR-0002: "falha de leitura
 * não abre o módulo para quem o desligou"). Nada é guardado entre
 * requisições — a próxima lê de novo.
 *
 * Nunca lança — roda no layout de `/app` e no turno do agente, e um throw ali
 * derruba a tela ou o atendimento.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { lerPoliticaAssistente, type PoliticaAssistente } from "@/lib/instalacao/politica-assistente";
import { redeSocialEmUso } from "@/lib/channels/social/em-uso";
import { modulosLigados, type ModuloOpcional } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { recebimentoConectado } from "@/lib/pagamentos/em-uso";
import { hotelariaAtivaNaEmpresa } from "@/lib/schemas/settings";
import { telefoniaEmUso } from "@/lib/telefonia/em-uso";

/**
 * `telefonia` entrou pela issue #1290: a tela Chamadas (`/app/calls`) aparecia no
 * menu de todo mundo e levava a uma tela vazia para quem nunca ligou o módulo.
 * Ela é uma capacidade da ORGANIZAÇÃO, com o mesmo desenho de `propostas` — não
 * uma segunda régua: o menu lê `capacidades_ligadas` e mais nada.
 *
 * `apresentacao_do_catalogo` (#3525): a sequência de texto, áudio e fotos que o
 * agente envia por produto. A seção da edição, as rotas e a ferramenta do agente
 * perguntam aqui. Desligar não apaga o que foi guardado, e o job que já gravou o
 * snapshot termina. A chave mora em `settings.catalogo.apresentacao`.
 *
 * `capacidade_do_produto` (#3472) é o campo opcional do catálogo: a capacidade
 * que uma loja de celulares cadastra não faz sentido para uma clínica, então a
 * tela, a API, a planilha e a busca do agente perguntam aqui antes de mostrá-lo.
 * Desligar não apaga o que foi guardado. A chave mora em
 * `settings.catalogo.capacidade`.
 *
 * `nota_da_equipe` (#5348): a rotina que lê as conversas conduzidas pela equipe
 * e grava checkpoint, BANT e nota consome IA a cada leitura e manda a conversa
 * para o provedor. Por isso nasce DESLIGADA e cada empresa escolhe ligar. A
 * chave mora em `settings.nota_da_equipe.enabled`; a ausência, um valor que não
 * seja o booleano `true` ou erro de leitura deixam a rotina fora da rodada.
 *
 * `hotelaria` (migration 9636): o módulo de TABELA instalado no servidor mais a
 * chave da empresa `settings.hotelaria.ativa`. Numa instalação de agência, o
 * cliente que não é hotel não vê menu, gatilho nem ferramenta da IA de
 * hotelaria — e é esta resposta que todos eles leem.
 *
 * `trabalhadores`: mesmo desenho da hotelaria, na chave
 * `settings.trabalhadores.ativa`. Ligar manda trechos de conversa ao fornecedor
 * de IA que a empresa conectar, e por isso só o booleano `true` liga.
 *
 * `rede_social` (#4075): a empresa conectou uma conta de rede social. Não é
 * chave que se liga: o sinal é a conexão (`lib/channels/social/em-uso.ts`), como
 * o tronco salvo é o da telefonia. Decide se o gatilho do comentário no
 * Instagram aparece no editor de regras.
 *
 * `recebimento_conectado` (ADR-0009): a empresa conectou a própria conta de
 * recebimento, e o módulo `link_de_pagamento` está ligado para ela. O sinal é a
 * conta ativa (`lib/pagamentos/em-uso.ts`).
 */
export const CAPACIDADES_DA_ORGANIZACAO = [
  "propostas",
  "telefonia",
  "cadencias",
  "assistente_do_crm",
  "apresentacao_do_catalogo",
  "capacidade_do_produto",
  "nota_da_equipe",
  "hotelaria",
  "trabalhadores",
  "rede_social",
  "recebimento_conectado",
  // #5178 — módulos de TABELA com interruptor da empresa. Ficam depois das
  // capacidades que nasceram com a instalação: a empresa só pode DESLIGAR.
  "honorarios",
  "comandas",
  "servicos",
] as const;
export type CapacidadeDaOrganizacao = (typeof CAPACIDADES_DA_ORGANIZACAO)[number];

/**
 * OS TRÊS MÓDULOS DE TABELA COM INTERRUPTOR DA EMPRESA (#5178, D3.1 item 3).
 *
 * A emenda D3.1 da ADR-0002 deixou `honorarios`, `financeiro` (Comandas) e
 * `catalogo_servicos` (Serviços) sem chave por empresa e mandou o assunto para
 * "decisão de produto, issue própria". Esta é a issue: a empresa passa a poder
 * dizer "aqui não", SEMPRE abaixo do teto da instalação.
 *
 * Onde a chave mora: na PRÓPRIA linha da empresa (`organizations.settings.<módulo>.ativa`),
 * como pede o item 2 da emenda. Nunca em `organization_modules`, que continua
 * inerte para módulo de tabela — de propósito.
 */
export const CAPACIDADES_DE_MODULO_DE_TABELA = ["honorarios", "comandas", "servicos"] as const;
export type CapacidadeDeModuloDeTabela = (typeof CAPACIDADES_DE_MODULO_DE_TABELA)[number];

/**
 * O módulo da INSTALAÇÃO que cada capacidade exige (doc 79). A empresa liga a
 * dela; com o módulo desligado no servidor, a chave da empresa não liga nada —
 * e é aqui, e não em cada consumidor, que as duas se somam: tela, menu, rota,
 * ferramenta do agente e cron leem a mesma resposta.
 *
 * `null` quando NÃO existe chave de instalação que o app possa ler: a telefonia
 * entra pelo profile `telefonia` do `COMPOSE_PROFILES`, que só o Docker lê. Nesse
 * caso a capacidade se resolve pelo sinal da própria organização, e o `null` está
 * escrito para que ninguém procure uma chave que não existe em `platform_config`.
 */
const MODULO_DA_CAPACIDADE: Record<CapacidadeDaOrganizacao, ModuloOpcional | null> = {
  propostas: "propostas",
  telefonia: null,
  cadencias: "cadencias",
  assistente_do_crm: "studio",
  apresentacao_do_catalogo: null,
  capacidade_do_produto: null,
  nota_da_equipe: null,
  hotelaria: "hotelaria",
  trabalhadores: "trabalhadores",
  rede_social: null,
  recebimento_conectado: "link_de_pagamento",
  // #5178 — os três módulos de TABELA. `financeiro` e `catalogo_servicos` são
  // os slugs da INSTALAÇÃO; "comandas" e "servicos" são os nomes que o produto
  // usa na tela. O casamento entre os dois mundos mora aqui, num lugar só.
  honorarios: "honorarios",
  comandas: "financeiro",
  servicos: "catalogo_servicos",
};

/**
 * O CASAMENTO DOS DOIS VOCABULÁRIOS, num lugar só: a capacidade é o nome que o
 * produto usa na tela (`comandas`), a chave é o nome do MÓDULO que a instalação
 * instala e que `organizations.settings` guarda (`financeiro`), e o módulo é a
 * linha de `modulos_instalados` — o TETO.
 *
 * `settings.financeiro.ativa` desliga as Comandas; `catalogo_servicos` desliga a
 * tela de Serviços. Nenhum consumidor repete esse mapa.
 */
export const MODULO_DA_CAPACIDADE_DA_EMPRESA: Record<
  CapacidadeDeModuloDeTabela,
  { chave: string; modulo: ModuloOpcional }
> = {
  honorarios: { chave: "honorarios", modulo: "honorarios" },
  comandas: { chave: "financeiro", modulo: "financeiro" },
  servicos: { chave: "catalogo_servicos", modulo: "catalogo_servicos" },
};

/**
 * A EMPRESA DESLIGOU ESTE MÓDULO? — só `ativa: false` desliga (#5178).
 *
 * Ausente, `true`, chave malformada e `settings` ilegível devolvem `false`, que
 * aqui significa "não desligou" — a empresa segue a instalação. É o oposto da
 * régua das capacidades que nasceram desligadas, e é de propósito: ver o
 * cabeçalho deste arquivo.
 */
export function empresaDesligouModulo(
  settings: unknown,
  capacidade: CapacidadeDeModuloDeTabela,
): boolean {
  const chave = objeto(objeto(settings)?.[MODULO_DA_CAPACIDADE_DA_EMPRESA[capacidade].chave]);
  return chave?.ativa === false;
}

function objeto(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function empresaHabilitouAssistente(
  settings: unknown,
  politica: PoliticaAssistente | null = "individual",
): boolean {
  const empresa = objeto(settings);
  if (!empresa) return false;
  const escolha = objeto(empresa.assistente_do_crm)?.enabled;
  // A instalação fornece o padrão. Uma recusa explícita continua valendo.
  return politica === "todas" ? escolha !== false : politica === "individual" && escolha === true;
}

/**
 * `organizations.settings` + os módulos ligados na instalação + o sinal de
 * telefonia da organização → as capacidades ligadas. Pura; nunca lança.
 *
 * `telefoniaEmUsoDaOrganizacao` entra como PARÂMETRO, e não de dentro do
 * `settings`, porque o sinal não mora lá: mora na linha de `voip_trunk_settings`
 * que o cliente salvou (ver `lib/telefonia/em-uso.ts`). Quem já tem o dado em
 * mãos não paga uma consulta; quem não tem usa `capacidadesDaOrganizacao()`.
 * O padrão `false` mantém intacto todo chamador que só pergunta por propostas
 * (os crons do doc 79). `redeSocialConectada` segue o mesmo desenho.
 */
export function capacidadesLigadas(
  settings: unknown,
  modulos: readonly ModuloOpcional[],
  telefoniaEmUsoDaOrganizacao = false,
  redeSocialConectada = false,
  contaDeRecebimentoAtiva = false,
  politica: PoliticaAssistente | null = "individual",
): CapacidadeDaOrganizacao[] {
  const daEmpresa: CapacidadeDaOrganizacao[] = [];
  if (modulos.includes("studio") && empresaHabilitouAssistente(settings, politica)) {
    daEmpresa.push("assistente_do_crm");
  }
  const propostas = objeto(objeto(settings)?.proposals);
  const moduloDePropostas = MODULO_DA_CAPACIDADE.propostas;
  if (propostas?.enabled === true && moduloDePropostas && modulos.includes(moduloDePropostas)) {
    daEmpresa.push("propostas");
  }
  // Sem módulo de instalação (`null`): a decisão é só da organização, e o sinal
  // é o tronco salvo. Com o profile `telefonia` desligado no servidor a tela
  // também não funciona — mas esse estado o app não enxerga, e fingir que
  // enxerga seria pior que o defeito.
  if (telefoniaEmUsoDaOrganizacao) daEmpresa.push("telefonia");
  const cadencias = objeto(objeto(settings)?.cadencias);
  const moduloDeCadencias = MODULO_DA_CAPACIDADE.cadencias;
  if (cadencias?.enabled === true && moduloDeCadencias && modulos.includes(moduloDeCadencias)) {
    daEmpresa.push("cadencias");
  }
  if (objeto(objeto(settings)?.catalogo)?.apresentacao === true) daEmpresa.push("apresentacao_do_catalogo");
  if (objeto(objeto(settings)?.catalogo)?.capacidade === true) daEmpresa.push("capacidade_do_produto");
  if (objeto(objeto(settings)?.nota_da_equipe)?.enabled === true) daEmpresa.push("nota_da_equipe");
  const moduloDeHotelaria = MODULO_DA_CAPACIDADE.hotelaria;
  if (hotelariaAtivaNaEmpresa(settings) && moduloDeHotelaria && modulos.includes(moduloDeHotelaria)) {
    daEmpresa.push("hotelaria");
  }
  if (objeto(objeto(settings)?.trabalhadores)?.ativa === true && modulos.includes("trabalhadores")) {
    daEmpresa.push("trabalhadores");
  }
  if (redeSocialConectada) daEmpresa.push("rede_social");
  const moduloDoRecebimento = MODULO_DA_CAPACIDADE.recebimento_conectado;
  if (contaDeRecebimentoAtiva && moduloDoRecebimento && modulos.includes(moduloDoRecebimento)) {
    daEmpresa.push("recebimento_conectado");
  }
  // #5178 — módulos de TABELA com interruptor da empresa: a instalação é o TETO
  // (sem ela, nada), e a empresa desliga com `ativa: false`. Ausente segue a
  // instalação — a régua está declarada no cabeçalho, e é diferente das de cima.
  for (const capacidade of CAPACIDADES_DE_MODULO_DE_TABELA) {
    const modulo = MODULO_DA_CAPACIDADE[capacidade];
    if (modulo === null || !modulos.includes(modulo)) continue;
    if (empresaDesligouModulo(settings, capacidade)) continue;
    daEmpresa.push(capacidade);
  }
  return daEmpresa;
}

/** Lê a linha da organização. Nunca lança: erro = nenhuma capacidade. */
export async function capacidadesDaOrganizacao(
  db: SupabaseClient,
  organizationId: string,
): Promise<CapacidadeDaOrganizacao[]> {
  try {
    const [{ data, error }, modulos, telefonia, redeSocial, recebimento] = await Promise.all([
      db.from("organizations").select("settings").eq("id", organizationId).maybeSingle(),
      modulosLigados(db, organizationId),
      telefoniaEmUso(db, organizationId),
      redeSocialEmUso(db, organizationId),
      recebimentoConectado(db, organizationId),
    ]);
    if (error) {
      logger.warn("capacidades da organização: leitura recusada — tratando todas como desligadas", {
        organization_id: organizationId,
        detalhe: (error as { message?: string }).message,
      });
      return [];
    }
    // A política global só tem efeito com o módulo disponível na instalação.
    const ativacao = modulos.includes("studio") ? await lerPoliticaAssistente(db) : null;
    return capacidadesLigadas(
      (data as { settings?: unknown } | null)?.settings,
      modulos,
      telefonia,
      redeSocial,
      recebimento,
      ativacao?.politica ?? null,
    );
  } catch (erro) {
    logger.warn("capacidades da organização: leitura falhou — tratando todas como desligadas", {
      organization_id: organizationId,
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return [];
  }
}

/**
 * ESTA EMPRESA PODE USAR O MÓDULO X? — a pergunta que menu, tela e rota fazem
 * (#5178).
 *
 * Responde a conjunção inteira — instalação ligada E a empresa não desligou —
 * chamando `capacidadesLigadas`, que é onde ela mora. É o único leitor fora do
 * layout de `/app`; existe para nenhum consumidor reescrever o "E" e para
 * nenhum deles esquecer o nível da empresa.
 *
 * `false` nos dois lados de propósito: módulo fora da instalação e empresa
 * desligada dão a MESMA resposta (404 na rota, porta fora do menu), como o
 * módulo que não existe — quem desligou não descobre pela resposta o que a
 * instalação tem.
 *
 * Falha de leitura de `settings` = desligado nesta requisição (D3.1 item 4):
 * o módulo não reabre para quem o desligou, e o erro vai para o log.
 */
export async function moduloDaEmpresaLigado(
  db: SupabaseClient,
  organizacaoId: string,
  capacidade: CapacidadeDeModuloDeTabela,
): Promise<boolean> {
  const [linha, modulos] = await Promise.all([
    db.from("organizations").select("settings").eq("id", organizacaoId).maybeSingle(),
    modulosLigados(db),
  ]);
  if (linha.error) {
    logger.warn("módulo da empresa: leitura de settings recusada — tratando como desligado", {
      organization_id: organizacaoId,
      capacidade,
      detalhe: (linha.error as { message?: string }).message,
    });
    return false;
  }
  return capacidadesLigadas(
    (linha.data as { settings?: unknown } | null)?.settings,
    modulos,
  ).includes(capacidade);
}
