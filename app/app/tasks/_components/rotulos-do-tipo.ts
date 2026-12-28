import type { TipoDaTarefa } from "@/lib/tarefas/tipos";

/** O nome de cada tipo de tarefa na tela. Chaves literais: o `t()` não aceita montada. */
export function rotulosDoTipo(t: (texto: string) => string): Record<TipoDaTarefa, string> {
  return {
    call: t("Ligação telefônica"),
    meeting: t("Reunião"),
    visit: t("Visita"),
    email: t("E-mail"),
    whatsapp: t("WhatsApp"),
    proposal: t("Proposta"),
    other: t("Outro"),
  };
}
