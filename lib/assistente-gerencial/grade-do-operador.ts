import "server-only";
import { horariosLivresDaOrg, type ParametrosDaConsulta } from "@/lib/agenda/consulta";
import { Impedimento, type ContextoPlano } from "./preparar-plano";

export async function gradeConferida(
  c: ContextoPlano,
  consulta: Omit<ParametrosDaConsulta, "agora">,
) {
  const { de, ate } = consulta;
  if (!(ate > de) || +ate - +de > 7 * 86400000)
    throw new Impedimento("Consulte um período de até sete dias.");
  const r = await horariosLivresDaOrg(c.db, c.org, { ...consulta, agora: new Date() });
  if (!r.ok) throw new Impedimento(r.motivoParaOperador);
  if (
    !r.publicouHorarios ||
    r.agendaExternaNuncaLida ||
    r.googleCoberturaParcial ||
    r.fontesDefasadas.length
  )
    throw new Impedimento(
      "Confira os horários publicados e a sincronização da agenda do responsável.",
    );
  return r;
}
