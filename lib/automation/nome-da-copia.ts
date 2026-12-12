/**
 * O nome da cópia de uma automação (#6019).
 *
 * A cópia recebe o sufixo fixo « (cópia)», o mesmo vocabulário do issue e do
 * clone de agentes. O nome original é CORTADO se preciso: `name` no schema de
 * criação/edição é `max(120)`, e uma cópia de 128 caracteres seria recusada em
 * toda gravação seguinte do editor — o usuário só descobriria depois de
 * ajustar e salvar.
 *
 * Mora fora da rota porque rota do App Router não aceita export extra (o
 * validador de tipos do Next recusa membro que não é verbo/configuração), e o
 * teste do nome não precisa subir o handler.
 */
export const SUFIXO_DA_COPIA = " (cópia)";

/** O mesmo `max(120)` de `createAutomationRuleSchema.name` / `updateAutomationRuleSchema`. */
export const NOME_MAX = 120;

export function nomeDaCopia(nome: string): string {
  const espaco = NOME_MAX - SUFIXO_DA_COPIA.length;
  return `${nome.slice(0, Math.max(0, espaco)).trimEnd()}${SUFIXO_DA_COPIA}`;
}
