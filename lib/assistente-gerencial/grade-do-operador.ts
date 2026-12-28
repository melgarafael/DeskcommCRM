import "server-only";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";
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

// Mostre o relógio local junto do instante exato. A revisão continua conferindo
// a vaga no motor, inclusive quando o fuso do navegador difere do da agenda.
export function vagasDaConversa(
  r: Awaited<ReturnType<typeof gradeConferida>>,
  idioma: Idioma = IDIOMA_PADRAO,
) {
  const horario = new Intl.DateTimeFormat(tagDeIdioma(idioma), {
    timeZone: r.fusoDaRegra,
    dateStyle: "short",
    timeStyle: "short",
    hourCycle: "h23",
  });
  return {
    fuso: r.fusoDaRegra,
    livres: r.slots.slice(0, 30).map(({ inicio, fim }) => ({
      inicio: inicio.toISOString(),
      fim: fim.toISOString(),
      inicio_local: horario.format(inicio),
    })),
    parcial: r.slots.length > 30,
  };
}
