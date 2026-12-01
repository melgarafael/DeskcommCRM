/**
 * POR QUE A CAMPANHA EM ANDAMENTO NÃO ENVIA — o que a tela pode dizer sem
 * inventar.
 *
 * A issue #5421 nasceu disto: 8 contatos em "Na fila", ~5 minutos sem uma
 * mensagem sair, e a tela em 0% sem dizer o que segurava. O motivo real da
 * rodada (`canal:sem_numero_livre`, `ritmo:fora_da_janela`, o teto do dia) só
 * existe na MEMÓRIA do worker: a rodada devolve o `detalhe` no retorno da
 * varredura e não grava em coluna nenhuma — guardar o "último motivo" numa
 * coluna de `campaigns` é migration, e esta onda é sem migration.
 *
 * O que EXISTE na resposta da tela é o estado de cada conexão
 * (`/api/v1/channel-sessions`, o mesmo `useChannelSessions` dos chips de
 * número). Com ele dá para afirmar uma coisa só, e verdadeira: nenhum número do
 * pool está `WORKING` — nesse caso nada pode sair, ponto. Quando todos estão
 * conectados, a tela NÃO adivinha entre janela, aquecimento e teto: diz o que
 * conferir, que é onde o operador precisa clicar de qualquer forma.
 *
 * Função pura de propósito: a frase depende de dado que a tela já tem, e assim
 * o caso "número caído" é testável sem browser e sem banco.
 */

/**
 * O número do pool como a tela o conhece (o que `channel-sessions` devolve).
 *
 * `id` é sempre string porque "número sem id" não existe: o pool nasce dos ids
 * de `channel_sessions` (`campaigns.channel_session_id` + `channel_session_ids`),
 * e o nulo que aparece ali é a campanha de E-MAIL, que não tem número. Quem
 * monta a lista descarta o nulo — o tipo não abre espaço para ele.
 */
export interface NumeroDaCampanhaParaDiagnostico {
  id: string;
  /** Já resolvido por `channelLabel` — a função não sabe de onde veio o nome. */
  rotulo: string;
  /** `channel_sessions.status`: só `WORKING` entra no rodízio da rodada. */
  status: string | null;
}

export type DiagnosticoDaEspera =
  /** Nenhum número do pool pode falar agora. */
  | { tipo: "sem_numero_conectado"; numeros: string[] }
  /** Os números estão no ar, então o que segura é ritmo/teto — a tela aponta. */
  | { tipo: "conectado_sem_envio" }
  | null;

/**
 * `null` = não há o que dizer: a campanha não está enviando, ou já saiu algo, ou
 * a tela ainda não sabe quais são os números. Diagnóstico em cima de pool vazio
 * diria "nenhum número conectado" para uma campanha que só não carregou a
 * lista — mentira pior do que o silêncio de antes.
 */
export function oQueSegura(entrada: {
  status: string;
  /** Destinatários ainda não enviados (`contagem.pendentes`). */
  pendentes: number;
  /** Já enviados (`contagem.enviados`): com algo na rua, a fila anda. */
  enviados: number;
  numeros: readonly NumeroDaCampanhaParaDiagnostico[];
}): DiagnosticoDaEspera {
  if (entrada.status !== "running" && entrada.status !== "scheduled") return null;
  if (entrada.pendentes <= 0) return null;
  if (entrada.enviados > 0) return null;
  if (entrada.numeros.length === 0) return null;

  const fora = entrada.numeros.filter((n) => n.status !== "WORKING");
  if (fora.length === entrada.numeros.length) {
    return { tipo: "sem_numero_conectado", numeros: fora.map((n) => n.rotulo) };
  }
  // Agendada com número no ar não está esperando o ritmo: está esperando o
  // horário (`promoverAgendadas` só a põe em `running` com `scheduled_at <= agora`).
  // O aviso de número caído acima vale para ela — avisa a tempo de reconectar.
  return entrada.status === "running" ? { tipo: "conectado_sem_envio" } : null;
}
