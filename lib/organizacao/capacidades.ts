/**
 * AS CAPACIDADES DA ORGANIZAÇÃO — o que ESTA empresa ligou para si.
 *
 * Irmã de `lib/instalacao/modulos.ts`, em outro nível: módulo opcional é
 * decisão da INSTALAÇÃO (o dono do servidor); capacidade é decisão da
 * ORGANIZAÇÃO (o administrador da empresa). A doutrina de extensões diz a
 * mesma coisa: "a instância decide o pacote; a organização decide o uso".
 *
 * Só o booleano `true` liga. Ausente, malformado, string ou erro de banco =
 * desligado: falha fechada, como `modulosLigados()`. Nunca lança — roda no
 * layout de `/app` e no turno do agente, e um throw ali derruba a tela ou o
 * atendimento.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { redeSocialEmUso } from "@/lib/channels/social/em-uso";
import { modulosLigados, type ModuloOpcional } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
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
 * `hotelaria` (migration 9636): o módulo de TABELA instalado no servidor mais a
 * chave da empresa `settings.hotelaria.ativa`. Numa instalação de agência, o
 * cliente que não é hotel não vê menu, gatilho nem ferramenta da IA de
 * hotelaria — e é esta resposta que todos eles leem.
 *
 * `rede_social` (#4075): a empresa conectou uma conta de rede social. Não é
 * chave que se liga: o sinal é a conexão (`lib/channels/social/em-uso.ts`), como
 * o tronco salvo é o da telefonia. Decide se o gatilho do comentário no
 * Instagram aparece no editor de regras.
 */
export const CAPACIDADES_DA_ORGANIZACAO = [
  "propostas",
  "telefonia",
  "cadencias",
  "apresentacao_do_catalogo",
  "capacidade_do_produto",
  "hotelaria",
  "rede_social",
] as const;
export type CapacidadeDaOrganizacao = (typeof CAPACIDADES_DA_ORGANIZACAO)[number];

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
  apresentacao_do_catalogo: null,
  capacidade_do_produto: null,
  hotelaria: "hotelaria",
  rede_social: null,
};

function objeto(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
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
): CapacidadeDaOrganizacao[] {
  const daEmpresa: CapacidadeDaOrganizacao[] = [];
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
  const moduloDeHotelaria = MODULO_DA_CAPACIDADE.hotelaria;
  if (hotelariaAtivaNaEmpresa(settings) && moduloDeHotelaria && modulos.includes(moduloDeHotelaria)) {
    daEmpresa.push("hotelaria");
  }
  if (redeSocialConectada) daEmpresa.push("rede_social");
  return daEmpresa;
}

/** Lê a linha da organização. Nunca lança: erro = nenhuma capacidade. */
export async function capacidadesDaOrganizacao(
  db: SupabaseClient,
  organizationId: string,
): Promise<CapacidadeDaOrganizacao[]> {
  try {
    const [{ data, error }, modulos, telefonia, redeSocial] = await Promise.all([
      db.from("organizations").select("settings").eq("id", organizationId).maybeSingle(),
      modulosLigados(db, organizationId),
      telefoniaEmUso(db, organizationId),
      redeSocialEmUso(db, organizationId),
    ]);
    if (error) {
      logger.warn("capacidades da organização: leitura recusada — tratando todas como desligadas", {
        organization_id: organizationId,
        detalhe: (error as { message?: string }).message,
      });
      return [];
    }
    return capacidadesLigadas((data as { settings?: unknown } | null)?.settings, modulos, telefonia, redeSocial);
  } catch (erro) {
    logger.warn("capacidades da organização: leitura falhou — tratando todas como desligadas", {
      organization_id: organizationId,
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return [];
  }
}
