---
impacto: capacidade_nova
secao: adicionado
titulo: O cliente que recusou o atendimento por IA pode aceitá-lo de novo pelo formulário
---

Quem recusou o atendimento por IA no formulário de captação (fonte com "Autorizar IA para leads deste formulário" ligada) agora pode desfazer a recusa respondendo de novo ao formulário e aceitando. Só o envio dele desfaz: a equipe continua sem botão para isso, e a edição do contato continua recusando a troca. O envio precisa ser novo, completo, assinado e chegar depois da recusa; o envio que recusou não a desfaz.

A recusa deixa de valer (o registro do contato a guarda como recusa anterior), e o histórico do negócio ganha uma nota dizendo que o cliente aceitou de novo. A conversa que estava com a equipe continua com ela: volta para a IA pelo "Devolver ao automático", pelo encerramento ou pelo prazo de devolução, que deixam de ser barrados pela recusa. O contato marcado como "sempre atendimento humano" continua só com a equipe. Cada reconsentimento fica na auditoria (`lgpd.consent_changed`).

Quando a IA não volta por causa da recusa, a mensagem do botão "Devolver ao automático" agora diz como ela se desfaz.

Nenhuma ação necessária na VPS: a atualização aplica a mudança no banco sozinha.
