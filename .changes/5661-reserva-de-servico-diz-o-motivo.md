---
impacto: nada_mudou
secao: corrigido
titulo: Reserva de serviço na Agenda diz por que foi recusada
---

Com um tipo de agendamento que usa a programação de serviço, a Agenda abria "Quem será atendido" em "Compromisso pessoal, sem cliente" e aceitava o horário — mas a reserva só existe com um cliente, e o banco recusava. A recusa chegava como "Não foi possível concluir a reserva. Confira o pedido e consulte os horários novamente", sem dizer o que faltava: quem estava com o cliente na frente trocava horário e excluía agenda procurando um problema de disponibilidade que não existia. Quem digitava um nome no campo sem clicar em "Criar" via o nome escrito e a reserva falhava do mesmo jeito, porque um nome digitado não é um contato.

Agora a tela avisa ao lado do campo, no momento em que o serviço é escolhido, que a reserva precisa de um cliente salvo — e recusa o Confirmar ali mesmo, com esse motivo, em vez de gastar a requisição para ouvir a recusa do banco. As recusas da gravação de serviço que ainda chegam do servidor passaram a ter frase própria com o próximo passo (escolher o cliente, conferir o vínculo da conversa, consultar os horários de novo e assim por diante), em vez da frase única. Motivo sem frase continua genérico, mas leva o código técnico junto, e toda recusa fica registrada no log do servidor com o mesmo identificador que a tela mostra. Nenhuma ação é necessária na atualização.
