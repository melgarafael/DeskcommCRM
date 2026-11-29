/** O compromisso do CRM escrito como evento do Outlook. Puro. */
import { createHash } from "node:crypto";

import { participantesDoAgendamento } from "@/lib/agenda/google/evento";

export interface CompromissoParaOutlook {
  titulo: string;
  descricao: string | null;
  /** ISO-8601, instante. */
  inicio: string;
  fim: string;
  situacao: "pending" | "confirmed";
  local: string | null;
  emailDoContato?: string | null;
  nomeDoContato?: string | null;
  emailDoConvidado?: string | null;
  equipe?: readonly { email?: string | null; nome?: string | null }[] | null;
}

/** O Graph quer hora de parede e fuso separados; mandamos sempre em UTC. */
const emUtc = (instante: string) => ({
  dateTime: new Date(instante).toISOString().replace(/Z$/, ""),
  timeZone: "UTC",
});

const resumo = (valor: unknown) => createHash("sha256").update(JSON.stringify(valor)).digest("hex");

function partes(c: CompromissoParaOutlook) {
  const convidados = participantesDoAgendamento({
    contactEmail: c.emailDoContato,
    contactName: c.nomeDoContato,
    guestEmail: c.emailDoConvidado,
    teamGuests: c.equipe,
  }).map((p) => ({
    type: "required" as const,
    emailAddress: { address: p.email, ...(p.nome ? { name: p.nome } : {}) },
  }));
  return {
    horario: { start: emUtc(c.inicio), end: emUtc(c.fim) },
    texto: {
      subject: c.titulo,
      body: { contentType: "text" as const, content: c.descricao ?? "" },
      location: { displayName: c.local ?? "" },
      showAs: c.situacao === "pending" ? ("tentative" as const) : ("busy" as const),
    },
    convidados,
  };
}

/** Os hashes do que foi enviado: é com eles que se sabe se o CRM mudou depois. */
export function assinaturaDoCompromisso(c: CompromissoParaOutlook) {
  const { texto, convidados } = partes(c);
  return {
    texto: resumo(texto),
    convidados: resumo(convidados.map((p) => p.emailAddress.address.toLowerCase()).sort()),
  };
}

export function corpoDoEventoNovo(c: CompromissoParaOutlook, transacao: string) {
  const { horario, texto, convidados } = partes(c);
  return { ...texto, ...horario, attendees: convidados, transactionId: transacao };
}

/**
 * Só o que mudou. `attendees` fica de fora quando a lista é a mesma: reenviá-la
 * mexeria na resposta de quem já aceitou o convite.
 */
export function mudancaDoEvento(
  c: CompromissoParaOutlook,
  mudou: { horario: boolean; texto: boolean; convidados: boolean },
) {
  const { horario, texto, convidados } = partes(c);
  return {
    ...(mudou.horario ? horario : {}),
    ...(mudou.texto ? texto : {}),
    ...(mudou.convidados ? { attendees: convidados } : {}),
  };
}
