/**
 * O que falamos com o Microsoft Graph: quem é a conta, quais agendas ela tem, o
 * que ocupa cada uma numa janela, e a escrita do evento que nasceu no CRM.
 */
const RAIZ = "https://graph.microsoft.com/v1.0";
const PRAZO_MS = 15_000;
/** Teto de páginas. Passou disto, a leitura FALHA: meia agenda não é cobertura. */
export const TETO_DE_PAGINAS = 40;

export class ErroDoGraph extends Error {
  constructor(readonly status: number) {
    super(`Microsoft Graph respondeu ${status}`);
    this.name = "ErroDoGraph";
  }
}

export interface AgendaDaMicrosoft {
  id: string;
  nome: string;
  principal: boolean;
  /** `false` em agenda que a pessoa só assina (feriados, agenda alheia). */
  editavel: boolean;
}

/** O que lemos de volta de um evento que o CRM criou. Sem corpo nem convidados. */
export interface EventoPublicado {
  id: string;
  iCalUId?: string | null;
  isCancelled?: boolean;
  start?: { dateTime?: string; timeZone?: string };
  end?: { dateTime?: string; timeZone?: string };
  /** Só vem quando o evento é uma reunião do Teams. */
  onlineMeeting?: { joinUrl?: string | null } | null;
}

const CAMPOS_DO_PUBLICADO = "id,iCalUId,start,end,isCancelled,onlineMeeting";

export interface EventoDaJanela extends EventoPublicado {
  /** A chave que mandamos na criação. */
  transactionId?: string | null;
}

export interface EventoDaMicrosoft {
  id?: string;
  iCalUId?: string | null;
  isAllDay?: boolean;
  isCancelled?: boolean;
  showAs?: string;
  start?: { dateTime?: string; timeZone?: string };
  end?: { dateTime?: string; timeZone?: string };
}

export function graphDaMicrosoft(accessToken: string, buscar: typeof fetch = fetch) {
  async function pedir(
    url: string,
    opcoes: { metodo?: string; corpo?: unknown; preferencia: string },
  ): Promise<Response> {
    // O token só viaja para o Graph: `@odata.nextLink` vem de fora.
    if (!url.startsWith(`${RAIZ}/`)) throw new ErroDoGraph(502);
    return buscar(url, {
      method: opcoes.metodo ?? "GET",
      headers: {
        authorization: `Bearer ${accessToken}`,
        prefer: opcoes.preferencia,
        ...(opcoes.corpo === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(opcoes.corpo === undefined ? {} : { body: JSON.stringify(opcoes.corpo) }),
      signal: AbortSignal.timeout(PRAZO_MS),
      cache: "no-store",
      redirect: "error",
    });
  }

  const DE_LEITURA = 'outlook.timezone="UTC", odata.maxpagesize=250';

  async function ler(url: string, preferencia = DE_LEITURA): Promise<Record<string, unknown>> {
    const resposta = await pedir(url, { preferencia });
    if (!resposta.ok) throw new ErroDoGraph(resposta.status);
    return (await resposta.json()) as Record<string, unknown>;
  }

  /**
   * Id IMUTÁVEL nos eventos que escrevemos: o id comum muda quando o evento é
   * movido de pasta, e um 404 por mudança de id cancelaria o compromisso.
   */
  const DO_PUBLICADO = 'outlook.timezone="UTC", IdType="ImmutableId"';
  const enderecoDoEvento = (id: string) => `${RAIZ}/me/events/${encodeURIComponent(id)}`;

  async function publicado(resposta: Response): Promise<EventoPublicado> {
    if (!resposta.ok) throw new ErroDoGraph(resposta.status);
    const evento = (await resposta.json()) as EventoPublicado;
    if (!evento?.id) throw new ErroDoGraph(502);
    return evento;
  }

  async function paginas<T>(primeira: string, preferencia?: string): Promise<T[]> {
    const itens: T[] = [];
    let url: string | null = primeira;
    for (let n = 0; url; n += 1) {
      if (n >= TETO_DE_PAGINAS) throw new ErroDoGraph(413);
      const pagina: Record<string, unknown> = await ler(url, preferencia);
      if (!Array.isArray(pagina.value)) throw new ErroDoGraph(502);
      itens.push(...(pagina.value as T[]));
      const proxima = pagina["@odata.nextLink"];
      url = typeof proxima === "string" ? proxima : null;
    }
    return itens;
  }

  return {
    async conta(): Promise<string | null> {
      const eu = await ler(`${RAIZ}/me?$select=mail,userPrincipalName`);
      const email = eu.mail || eu.userPrincipalName;
      return typeof email === "string" && email ? email.toLowerCase() : null;
    },
    async agendas(): Promise<AgendaDaMicrosoft[]> {
      const itens = await paginas<{
        id?: string;
        name?: string;
        isDefaultCalendar?: boolean;
        canEdit?: boolean;
      }>(`${RAIZ}/me/calendars?$select=id,name,isDefaultCalendar,canEdit&$top=100`);
      return itens.flatMap((a) =>
        a.id
          ? [
              {
                id: a.id,
                nome: a.name || a.id,
                principal: a.isDefaultCalendar === true,
                editavel: a.canEdit === true,
              },
            ]
          : [],
      );
    },
    ocupacao(agendaId: string, de: string, ate: string): Promise<EventoDaMicrosoft[]> {
      const q = new URLSearchParams({
        startDateTime: de,
        endDateTime: ate,
        // Sem assunto, corpo nem convidados: só o que ocupa hora.
        $select: "id,iCalUId,start,end,isAllDay,isCancelled,showAs",
        $top: "250",
      });
      return paginas<EventoDaMicrosoft>(
        `${RAIZ}/me/calendars/${encodeURIComponent(agendaId)}/calendarView?${q}`,
      );
    },
    /**
     * Os eventos de uma janela com os ids IMUTÁVEIS, para conferir de uma vez o
     * que o CRM publicou e achar o que foi criado sem a resposta chegar.
     */
    publicadosNaJanela(agendaId: string, de: string, ate: string): Promise<EventoDaJanela[]> {
      const q = new URLSearchParams({
        startDateTime: de,
        endDateTime: ate,
        $select: `${CAMPOS_DO_PUBLICADO},transactionId`,
        $top: "250",
      });
      return paginas<EventoDaJanela>(
        `${RAIZ}/me/calendars/${encodeURIComponent(agendaId)}/calendarView?${q}`,
        `${DO_PUBLICADO}, odata.maxpagesize=250`,
      );
    },
    /**
     * O corpo leva `transactionId`: repetir o pedido depois de uma resposta
     * perdida devolve erro de duplicado em vez de criar o segundo evento.
     */
    async criarEvento(agendaId: string, corpo: object): Promise<EventoPublicado> {
      return publicado(
        await pedir(`${RAIZ}/me/calendars/${encodeURIComponent(agendaId)}/events`, {
          metodo: "POST",
          corpo,
          preferencia: DO_PUBLICADO,
        }),
      );
    },
    async atualizarEvento(eventoId: string, mudanca: object): Promise<EventoPublicado> {
      return publicado(
        await pedir(enderecoDoEvento(eventoId), {
          metodo: "PATCH",
          corpo: mudanca,
          preferencia: DO_PUBLICADO,
        }),
      );
    },
    /** Já não existir é o resultado pedido, não uma falha. */
    async excluirEvento(eventoId: string): Promise<void> {
      const resposta = await pedir(enderecoDoEvento(eventoId), {
        metodo: "DELETE",
        preferencia: DO_PUBLICADO,
      });
      if (!resposta.ok && resposta.status !== 404) throw new ErroDoGraph(resposta.status);
    },
    /** `null` SÓ no 404. Qualquer outra recusa lança: dúvida não cancela nada. */
    async lerEvento(eventoId: string): Promise<EventoPublicado | null> {
      const resposta = await pedir(`${enderecoDoEvento(eventoId)}?$select=${CAMPOS_DO_PUBLICADO}`, {
        preferencia: DO_PUBLICADO,
      });
      if (resposta.status === 404) return null;
      return publicado(resposta);
    },
  };
}
