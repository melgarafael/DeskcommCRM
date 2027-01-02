/**
 * ═══ O QUE O VETO DA CADEIA `before_send` DISPARA ═══
 *
 * Recorte 2 do #636. A cadeia em si mora em `guardrails/before-send.ts` desde a
 * F4-08; o que vivia solto era o PÓS-veto: três `if` encadeados no meio de
 * `send_message.execute`, dentro de um arquivo de 9 mil linhas, decidindo se a
 * equipe é avisada (teto de respostas, interlocutor automático, limite da rede).
 * Quem fosse acrescentar o quarto aviso entrava no sítio errado — que é o
 * defeito que a issue nomeia.
 *
 * A divisão é a de sempre: **decisão pura** (`avisosDoVeto`, sem I/O, testável
 * sem banco) e **executor fino** (`avisarEquipePeloVeto`, que só chama as ações
 * que a decisão pediu). As funções de cada aviso continuam nas donas delas
 * (`teto-de-respostas.ts`, `interlocutor-automatico.ts`, `limite-da-rede.ts`) —
 * este módulo não reimplementa nenhuma, só ordena.
 *
 * NADA AQUI MUDA O ENVIO: quando o veto volta ao modelo, quem decide isso é o
 * turno. Aqui só se avisa a equipe do que o veto significou.
 */
import type pg from "pg";

import type { Logger } from "../../obs/logger";
import {
  CODIGO_DO_INTERLOCUTOR_AUTOMATICO,
  silenciarConversaPorInterlocutorAutomatico,
  type FamiliaDePista,
} from "../interlocutor-automatico";
import { CODIGOS_DO_LIMITE_DA_REDE, avisarEquipeDoLimiteDaRede } from "../limite-da-rede";
import {
  CODIGO_DO_SEM_PROPOSITO,
  avisarEquipeDoSemProposito,
  silenciarConversaPorSemProposito,
} from "../conversa-sem-proposito";
import {
  CODIGO_DO_TETO_DE_RESPOSTAS,
  avisarEquipeDoTetoDeRespostas,
  silenciarConversaPeloTeto,
} from "../teto-de-respostas";

/** Os avisos que um veto pode pedir. Um veto pede zero, um ou dois. */
export type AvisoDeVeto =
  | "teto_de_respostas"
  | "interlocutor_automatico"
  | "sem_proposito"
  | "limite_da_rede";

/**
 * A DECISÃO, sem I/O: quais avisos este resultado da cadeia pede.
 *
 * Prévia devolve vazio em todos os casos — ela não toca no canal, então um
 * aviso à equipe seria ruído sobre um envio que não existiu. Envio que saiu
 * também devolve vazio: aviso é sobre veto.
 */
export function avisosDoVeto(entrada: {
  status: "sent" | "vetoed";
  codigo?: string | null;
  isPreview: boolean;
}): AvisoDeVeto[] {
  if (entrada.isPreview || entrada.status !== "vetoed") return [];
  const codigo = entrada.codigo ?? "";
  const avisos: AvisoDeVeto[] = [];
  if (codigo === CODIGO_DO_TETO_DE_RESPOSTAS) avisos.push("teto_de_respostas");
  if (codigo === CODIGO_DO_INTERLOCUTOR_AUTOMATICO) avisos.push("interlocutor_automatico");
  if (codigo === CODIGO_DO_SEM_PROPOSITO) avisos.push("sem_proposito");
  if ((CODIGOS_DO_LIMITE_DA_REDE as readonly string[]).includes(codigo)) {
    avisos.push("limite_da_rede");
  }
  return avisos;
}

/** As três ações, injetáveis para teste. */
export interface AcoesDoAvisoDeVeto {
  teto: (entrada: {
    organizationId: string;
    conversationId: string;
    porConversa: number;
    janelaMinutos: number;
    silenciarMinutos: number;
    log: Logger;
    pool: pg.Pool;
  }) => Promise<void>;
  interlocutor: (entrada: {
    organizationId: string;
    conversationId: string;
    pistas: number;
    familias: readonly FamiliaDePista[];
    log: Logger;
    pool: pg.Pool;
  }) => Promise<void>;
  limiteDaRede: (entrada: {
    organizationId: string;
    conversationId: string;
    codigo: string;
    mensagem: string;
    log: Logger;
    pool: pg.Pool;
  }) => Promise<void>;
  semProposito: (entrada: {
    organizationId: string;
    conversationId: string;
    log: Logger;
    pool: pg.Pool;
  }) => Promise<void>;
}

const ACOES_REAIS: AcoesDoAvisoDeVeto = {
  async teto({
    organizationId,
    conversationId,
    porConversa,
    janelaMinutos,
    silenciarMinutos,
    log,
    pool,
  }) {
    await avisarEquipeDoTetoDeRespostas(pool, {
      organizationId,
      conversationId,
      porConversa,
      janelaMinutos,
      log,
    });
    // O silêncio só vale DEPOIS do aviso: a equipe precisa saber por que a
    // conversa parou de responder. `silenciarConversaPeloTeto` já no-opa com 0.
    await silenciarConversaPeloTeto(pool, {
      organizationId,
      conversationId,
      minutos: silenciarMinutos,
      log,
    });
  },
  async interlocutor({ organizationId, conversationId, pistas, familias, log, pool }) {
    await silenciarConversaPorInterlocutorAutomatico(pool, {
      organizationId,
      conversationId,
      pistas,
      familias,
      log,
    });
  },
  async limiteDaRede({ organizationId, conversationId, codigo, mensagem, log, pool }) {
    await avisarEquipeDoLimiteDaRede(pool, {
      organizationId,
      conversationId,
      codigo,
      mensagem,
      log,
    });
  },
  async semProposito({ organizationId, conversationId, log, pool }) {
    // O aviso vem ANTES do silêncio, como no teto: a equipe precisa saber por
    // que a conversa parou de responder. O silêncio é temporário e reversível.
    await avisarEquipeDoSemProposito(pool, { organizationId, conversationId, log });
    await silenciarConversaPorSemProposito(pool, { organizationId, conversationId, log });
  },
};

/**
 * Executa exatamente os avisos que `avisosDoVeto` pediu, na ordem da lista.
 * Nunca lança: as três funções reais já são best-effort, e um aviso que falha
 * não pode derrubar o turno.
 */
export async function avisarEquipePeloVeto(entrada: {
  avisos: readonly AvisoDeVeto[];
  organizationId: string;
  conversationId: string;
  codigo: string;
  mensagem: string;
  pool: pg.Pool;
  log: Logger;
  teto: { porConversa: number; janelaMinutos: number; silenciarMinutos: number };
  pistas: number;
  familias: readonly FamiliaDePista[];
  acoes?: Partial<AcoesDoAvisoDeVeto>;
}): Promise<void> {
  if (entrada.avisos.length === 0) return;
  const acoes = { ...ACOES_REAIS, ...entrada.acoes };
  for (const aviso of entrada.avisos) {
    try {
      if (aviso === "teto_de_respostas") {
        await acoes.teto({
          organizationId: entrada.organizationId,
          conversationId: entrada.conversationId,
          porConversa: entrada.teto.porConversa,
          janelaMinutos: entrada.teto.janelaMinutos,
          silenciarMinutos: entrada.teto.silenciarMinutos,
          log: entrada.log,
          pool: entrada.pool,
        });
      } else if (aviso === "interlocutor_automatico") {
        await acoes.interlocutor({
          organizationId: entrada.organizationId,
          conversationId: entrada.conversationId,
          pistas: entrada.pistas,
          familias: entrada.familias,
          log: entrada.log,
          pool: entrada.pool,
        });
      } else if (aviso === "sem_proposito") {
        await acoes.semProposito({
          organizationId: entrada.organizationId,
          conversationId: entrada.conversationId,
          log: entrada.log,
          pool: entrada.pool,
        });
      } else {
        await acoes.limiteDaRede({
          organizationId: entrada.organizationId,
          conversationId: entrada.conversationId,
          codigo: entrada.codigo,
          mensagem: entrada.mensagem,
          log: entrada.log,
          pool: entrada.pool,
        });
      }
    } catch (err) {
      entrada.log.warn("aviso de veto não entregue (o turno segue)", {
        aviso,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
