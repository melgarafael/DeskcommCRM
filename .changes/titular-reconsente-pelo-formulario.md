---
impacto: capacidade_nova
secao: adicionado
titulo: O cliente que recusou o atendimento por IA pode aceitá-lo de novo pelo formulário
---

Quem recusou o atendimento por IA no formulário de captação (fonte com "Autorizar IA para leads deste formulário" ligada) agora pode desfazer a recusa respondendo de novo ao formulário e aceitando. Só o envio dele desfaz: a equipe continua sem botão para isso, e a edição do contato continua recusando a troca. O envio precisa ser novo, completo e assinado, trazer o mesmo telefone que o contato tinha cadastrado quando recusou e a data e hora do aceite (`ai_service_consent_at`, com fuso, recente e posterior à recusa); o envio que recusou não a desfaz. **O reaceite pelo formulário só vale para quem recusou já tendo aquele telefone cadastrado**: quem recusou sem telefone na ficha, ou antes desta versão, continua com a recusa. Isso garante que o envio fala do mesmo número com que a pessoa recusou, não que quem preencheu o formulário é o dono do número. Toda recusa, pelo formulário ou pela edição do contato, passa a guardar a data e hora; o telefone guardado é o da primeira recusa, e recusar de novo depois de trocar o telefone não o troca.

A recusa deixa de valer (o registro do contato a guarda como recusa anterior), e o histórico do negócio ganha uma nota dizendo que o cliente aceitou de novo. A conversa que estava com a equipe continua com ela: volta para a IA pelo "Devolver ao automático", pelo encerramento ou pelo prazo de devolução, que deixam de ser barrados pela recusa. O contato marcado como "sempre atendimento humano" continua só com a equipe. Cada reconsentimento fica na auditoria (`lgpd.consent_changed`).

Quando a IA não volta por causa da recusa, a mensagem do botão "Devolver ao automático" agora diz como ela se desfaz. A tela da fonte de captação explica ao integrador os campos do reaceite e o que ele garante.

Nenhuma ação necessária na VPS: a atualização aplica a mudança no banco sozinha.
