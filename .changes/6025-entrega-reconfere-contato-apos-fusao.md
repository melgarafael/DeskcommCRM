---
impacto: nada_mudou
secao: corrigido
titulo: Juntar fichas no meio do envio de uma reunião não derruba mais a edição do compromisso
---

Quando duas fichas eram juntadas no mesmo instante em que o sistema fechava o envio de uma reunião para o cliente, o fechamento podia travar o compromisso usando a ficha que estava saindo. Se alguém editasse o mesmo compromisso nesse momento, uma das duas operações falhava com erro de banco (deadlock).

Agora o fechamento reserva as duas fichas envolvidas (a do envio e a do compromisso) antes de mexer em qualquer registro, na mesma ordem que a fusão usa, e confere se a ficha do compromisso ainda é a mesma. Se a fusão trocou a ficha no meio, ele recusa antes de mexer em qualquer registro, e a edição ou o cancelamento do compromisso segue normalmente.
