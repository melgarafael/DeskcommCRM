/**
 * Troca de organização em curso NESTE documento.
 *
 * Trocar de organização grava o cookie `active_org` novo e só depois substitui
 * o documento (`window.location.assign`). Nesse intervalo os canais do
 * documento velho ainda escutam a organização ANTERIOR, e quem os consome
 * busca detalhes do evento com o cookie NOVO: a rota responde 404, e o aviso
 * de mensagem saía sem nome, apontando para uma conversa de outra organização.
 * Medido no e2e do turno de laudos (TL06, run 51119676184): o servidor gravou
 * o cookie da org A e, 3 ms depois, `aviso-de-mensagem` e `leads/[id]/eventos`
 * da org B voltaram 404 ainda no documento velho.
 *
 * Quem abre uma troca: o `OrganizationTransitionProvider` (`begin` abre,
 * `cancel` fecha) e a troca pelo link de conversa de outra organização
 * (`useTrocaDeOrganizacaoDaConversa`). Quem obedece é o `useRealtimeChannel`,
 * que não entrega evento enquanto houver troca em voo.
 *
 * CONTADOR, e não liga/desliga: as duas trocas podem estar em voo juntas (a
 * action do link pendente e a pessoa abrindo o seletor). Com um booleano, a
 * recusa do link reabria os canais com o seletor ainda trocando. Estado de módulo de propósito: vale para o
 * documento inteiro, e o documento seguinte nasce com ele desligado.
 */
let emVoo = 0;
const aoCancelar = new Set<(jaReleram: Set<object>) => void>();

/**
 * Abre uma troca e devolve quem a fecha. Fechar é CANCELAMENTO: o documento
 * fica. Fechar duas vezes não desconta duas. Quando a ÚLTIMA troca em voo
 * fecha, quem ouve `aoCancelarTroca` relê o que os canais calaram (o Realtime
 * não guarda nada), como depois de reassinar. `jaReleram` é da rodada: quem
 * relê tudo marca ali, e os demais não repetem a mesma leitura.
 */
export function abrirTroca(): () => void {
  emVoo++;
  let aberta = true;
  return () => {
    if (!aberta) return;
    aberta = false;
    emVoo--;
    if (emVoo > 0) return;
    const jaReleram = new Set<object>();
    for (const avisar of aoCancelar) avisar(jaReleram);
  };
}

export function aoCancelarTroca(avisar: (jaReleram: Set<object>) => void): () => void {
  aoCancelar.add(avisar);
  return () => {
    aoCancelar.delete(avisar);
  };
}

export function trocaDeOrganizacaoEmCurso(): boolean {
  return emVoo > 0;
}

/** Só para teste: a recarga da transição abre uma troca que nunca fecha. */
export function __zerarTrocasParaTeste(): void {
  emVoo = 0;
}
