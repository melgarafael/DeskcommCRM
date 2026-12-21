import { format, isSameDay, subDays, type Locale } from "date-fns";

/**
 * O `desde` do aviso de agenda parada, em texto humano.
 *
 * O contrato entre servidor e tela carrega `desde` em ISO (ou `null`), e é aqui
 * que ele vira "hoje às 18:30", "ontem às 18:30" ou data curta no idioma da
 * pessoa — NUNCA o ISO cru. Quando a conexão nunca sincronizou (`null`), o
 * rótulo passa pelo `t()` de `"algum tempo"`, não por um literal em português.
 */
export function formatarDesdeDaConexao(
  desde: string | null,
  agora: Date,
  locale: Locale,
  t: (chave: string) => string,
): string {
  if (!desde) return t("algum tempo");
  const data = new Date(desde);
  if (Number.isNaN(data.getTime())) return desde;

  const hora = format(data, "HH:mm", { locale });
  if (isSameDay(data, agora)) return t("hoje às {hora}").replace("{hora}", () => hora);
  if (isSameDay(data, subDays(agora, 1))) return t("ontem às {hora}").replace("{hora}", () => hora);
  return format(data, "Pp", { locale });
}
