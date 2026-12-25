/**
 * "Agente de voz atende ligações do WhatsApp" — a opção por organização que
 * entrega a ligação RECEBIDA pelo WaCalls ao agente de voz ativo
 * (`ai_agents.channel = 'voice'`), sem um atendente humano no navegador.
 *
 * Mora em `organizations.settings.calls.agent_answers`, no mesmo desenho de
 * `lib/organizacao/bloqueio-de-chamadas.ts`: uma chave só no jsonb
 * compartilhado, e ESTE arquivo é o único que conhece o caminho.
 *
 * ⚠️ AUSENTE É DESLIGADO. A ligação do WhatsApp continua tocando no painel
 * para um humano atender, exatamente como antes de a opção existir. Só o
 * booleano `true` liga; valor malformado também é desligado.
 */
export function agenteAtendeChamadasLigado(settings: unknown): boolean {
  if (!settings || typeof settings !== "object") return false;
  const calls = (settings as Record<string, unknown>).calls;
  if (!calls || typeof calls !== "object") return false;
  return (calls as Record<string, unknown>).agent_answers === true;
}

/** `settings` com a chave gravada, preservando tudo que não é nosso. */
export function comAgenteAtendeChamadas(settings: unknown, ligar: boolean): Record<string, unknown> {
  const base =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : {};
  const calls =
    base.calls && typeof base.calls === "object" && !Array.isArray(base.calls)
      ? (base.calls as Record<string, unknown>)
      : {};
  return { ...base, calls: { ...calls, agent_answers: ligar } };
}
