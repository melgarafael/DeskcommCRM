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
 * Quem marca é o `OrganizationTransitionProvider` (`begin` liga, `cancel`
 * desliga); quem obedece é o `useRealtimeChannel`, que não entrega evento
 * enquanto a troca está em curso. Estado de módulo de propósito: vale para o
 * documento inteiro, e o documento seguinte nasce com ele desligado.
 */
let emCurso = false;

export function marcarTrocaDeOrganizacao(valor: boolean): void {
  emCurso = valor;
}

export function trocaDeOrganizacaoEmCurso(): boolean {
  return emCurso;
}
