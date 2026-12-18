---
impacto: capacidade_nova
secao: adicionado
titulo: O cliente que recusou o atendimento por IA pode aceitá-lo de novo pelo formulário
---

Quem recusou o atendimento por IA no formulário de captação (fonte com "Autorizar IA para leads deste formulário" ligada) agora pode desfazer a recusa respondendo de novo ao formulário e aceitando. Só o envio dele desfaz: a equipe continua sem botão para isso, e a edição do contato continua recusando a troca. O envio precisa ser novo, completo e assinado, trazer o telefone que o contato já tinha (o contato tem de ser reconhecido por esse telefone, não pelo e-mail) e a data e hora do aceite (`ai_service_consent_at`, com fuso, recente e posterior à recusa); o envio que recusou não a desfaz. Isso garante que o envio fala do mesmo número, não que quem preencheu o formulário é o dono do número. A recusa marcada pela edição do contato passa a guardar a data e hora em que foi registrada; a registrada antes desta versão, sem data, não é desfeita pelo formulário.

A recusa deixa de valer (o registro do contato a guarda como recusa anterior), e o histórico do negócio ganha uma nota dizendo que o cliente aceitou de novo. A conversa que estava com a equipe continua com ela: volta para a IA pelo "Devolver ao automático", pelo encerramento ou pelo prazo de devolução, que deixam de ser barrados pela recusa. O contato marcado como "sempre atendimento humano" continua só com a equipe. Cada reconsentimento fica na auditoria (`lgpd.consent_changed`).

Quando a IA não volta por causa da recusa, a mensagem do botão "Devolver ao automático" agora diz como ela se desfaz. A tela da fonte de captação explica ao integrador os campos do reaceite e o que ele garante.

Nenhuma ação necessária na VPS: a atualização aplica a mudança no banco sozinha.
