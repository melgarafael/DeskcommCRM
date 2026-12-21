import { format, isSameDay, subDays, type Locale } from "date-fns";

import { dataDeParede } from "./fuso";

/**
 * O `desde` do aviso de agenda parada, em texto humano.
 *
 * O contrato entre servidor e tela carrega `desde` em ISO (ou `null`), e é aqui
 * que ele vira "hoje às 18:30", "ontem às 18:30" ou data curta no idioma da
 * pessoa — NUNCA o ISO cru. Quando a conexão nunca sincronizou (`null`), o
 * rótulo passa pelo `t()` de `"algum tempo"`, não por um literal em português.
 *
 * Com `fuso`, a hora e o "hoje/ontem" saem no fuso que o painel EXIBE ("Horários
 * no fuso …"), como todo o resto dele; sem isso, `format` leria o relógio do
 * navegador e o aviso diria outra hora (e até outro dia) que a grade ao lado.
 */
export function formatarDesdeDaConexao(
  desde: string | null,
  agora: Date,
  locale: Locale,
  t: (chave: string) => string,
  fuso?: string,
): string {
  if (!desde) return t("algum tempo");
  const instante = new Date(desde);
  if (Number.isNaN(instante.getTime())) return desde;

  const naParede = (d: Date) => (fuso ? dataDeParede(d, fuso) : d);
  const data = naParede(instante);
  const hoje = naParede(agora);
  const hora = format(data, "HH:mm", { locale });
  if (isSameDay(data, hoje)) return t("hoje às {hora}").replace("{hora}", () => hora);
  if (isSameDay(data, subDays(hoje, 1))) return t("ontem às {hora}").replace("{hora}", () => hora);
  return format(data, "Pp", { locale });
}
