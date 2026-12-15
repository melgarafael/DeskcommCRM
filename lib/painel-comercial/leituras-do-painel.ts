/**
 * AS LEITURAS DO PAINEL COMERCIAL COM CACHE E VEZ (`cache.ts`).
 *
 * Mesmas funções de `leitura.ts`, `ligacoes.ts` e `disparos.ts`, com o
 * resultado guardado por organização + entradas e cada consulta passando pelo
 * semáforo do processo. O cache é dos DADOS LIDOS, não da aba desenhada: abas
 * que leem a mesma coisa (a Visão geral, o Funil, a Origem e o Ranking leem a
 * mesma base) aproveitam a leitura umas das outras, e a configuração (lida a
 * cada abertura, fora do cache) continua valendo na hora para o recorte.
 *
 * O que muda a resposta e por isso está na chave: a janela (início e fim, já
 * no fuso da organização), a lista de campanhas do discador e o fuso das
 * ligações, e no nome de quem moveu o lead o modo público (`semEmail`) e os
 * ids pedidos. Papel não muda nenhum destes dados — ele só decide se a aba
 * aparece, e isso é conferido antes, a cada abertura.
 *
 * Fora do cache, de propósito: a configuração, a Roleta (estado por fila e por
 * lead, com botões) e a lista de funis da aba Configuração.
 */
import type { Db } from "@/lib/db";

import { dbDoPainel, lembrar } from "./cache";
import { lerDisparos, type CampanhaDeDisparo } from "./disparos";
import type { Base, JanelaDoPainel } from "./funil";
import { lerBase, nomesDeUsuarios } from "./leitura";
import { consultarLigacoes, type ResumoDasLigacoes } from "./ligacoes";

const datas = (janela: JanelaDoPainel) => [janela.inicio.toISOString(), janela.fim.toISOString()];

export function baseDoPainel(db: Db, organizationId: string, janela: JanelaDoPainel): Promise<Base> {
  return lembrar(organizationId, ["base", ...datas(janela)], () => lerBase(dbDoPainel(db), organizationId, janela));
}

export function ligacoesDoPainel(
  db: Db,
  organizationId: string,
  campanhas: readonly number[],
  janela: JanelaDoPainel,
  fuso: string,
): Promise<ResumoDasLigacoes> {
  return lembrar(organizationId, ["ligacoes", [...campanhas].sort((a, b) => a - b), fuso, ...datas(janela)], () =>
    consultarLigacoes(dbDoPainel(db), organizationId, campanhas, janela, fuso),
  );
}

export function disparosDoPainel(db: Db, organizationId: string, janela: JanelaDoPainel): Promise<CampanhaDeDisparo[]> {
  return lembrar(organizationId, ["disparos", ...datas(janela)], () => lerDisparos(dbDoPainel(db), organizationId, janela));
}

export function nomesDoPainel(
  db: Db,
  organizationId: string,
  ids: string[],
  opcoes: { semEmail?: boolean } = {},
): Promise<Map<string, string>> {
  const semEmail = opcoes.semEmail === true;
  return lembrar(organizationId, ["nomes", semEmail, [...new Set(ids)].sort()], () =>
    nomesDeUsuarios(dbDoPainel(db), organizationId, ids, { semEmail }),
  );
}
