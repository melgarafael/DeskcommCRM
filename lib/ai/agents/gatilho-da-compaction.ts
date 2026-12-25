import { loadEnv } from "@/lib/agent-engine/env";

/**
 * O gatilho da compaction que o motor usa (`COMPACTION_TRIGGER_MESSAGES`), para o
 * editor do agente avisar quando a janela de histórico chega a ele (#6845).
 *
 * App e worker leem o mesmo `.env`, então o número da tela é o do motor. Com o
 * `.env` inválido o motor nem sobe; aqui a tela segue sem o aviso, em vez de cair.
 */
export function gatilhoDaCompaction(source: NodeJS.ProcessEnv = process.env): number | undefined {
  try {
    return loadEnv(source).COMPACTION_TRIGGER_MESSAGES;
  } catch {
    return undefined;
  }
}
