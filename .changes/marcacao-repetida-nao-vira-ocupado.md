---
impacto: nada_mudou
secao: corrigido
titulo: Repetir uma marcação cuja resposta se perdeu não responde mais que o horário está ocupado
---

Quando um sistema ligado ao CRM, como o DeskVoice, pede para conferir e marcar um horário e a resposta se perde no caminho, ele repete o pedido com a mesma chave. A conferência encontrava o horário ocupado pela própria marcação e respondia que não estava livre, e a pessoa podia terminar com dois compromissos. Em serviço com mais de uma sala, a repetição escolhia outra sala e era recusada como pedido diferente. Agora o CRM reconhece a repetição antes de olhar vaga ou escolher sala e devolve a marcação que já fez, inclusive as feitas pouco antes desta atualização. Numa reserva em grupo, a repetição devolve as pessoas na mesma ordem, com a mesma como principal. A repetição também traz o mesmo aviso da primeira resposta quando a agenda externa do atendente nunca foi lida.

O compromisso e o registro da chave passam a ser gravados juntos. Se o servidor cair no meio, ou se a primeira tentativa terminar tarde, a repetição encontra o que foi feito em vez de marcar ou remarcar de novo. Voltar para a 1.180.0 ou a 1.179.0 é seguro. Nada a configurar. Crédito: @melgarafael.
