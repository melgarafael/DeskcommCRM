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
 * Quem marca: o `OrganizationTransitionProvider` (`begin` liga, `cancel`
 * desliga) e a troca pelo link de conversa de outra organização
 * (`useTrocaDeOrganizacaoDaConversa`). Quem obedece é o `useRealtimeChannel`, que não entrega evento
 * enquanto a troca está em curso. Estado de módulo de propósito: vale para o
 * documento inteiro, e o documento seguinte nasce com ele desligado.
 */
let emCurso = false;
const aoCancelar = new Set<() => void>();

/**
 * Desligar uma troca que estava ligada é CANCELAMENTO: o documento fica, e o
 * que os canais calaram no intervalo se perdeu (o Realtime não guarda nada).
 * Quem ouve `aoCancelarTroca` refaz a leitura, como depois de reassinar.
 */
export function marcarTrocaDeOrganizacao(valor: boolean): void {
  const cancelou = emCurso && !valor;
  emCurso = valor;
  if (cancelou) for (const avisar of aoCancelar) avisar();
}

export function aoCancelarTroca(avisar: () => void): () => void {
  aoCancelar.add(avisar);
  return () => {
    aoCancelar.delete(avisar);
  };
}

export function trocaDeOrganizacaoEmCurso(): boolean {
  return emCurso;
}
