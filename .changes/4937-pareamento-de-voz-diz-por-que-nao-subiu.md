---
impacto: nada_mudou
secao: corrigido
titulo: O pareamento da chamada de voz diz por que não subiu
---

Um pareamento que morria antes de gerar o primeiro código — o caso do WhatsApp recusando a versão do cliente do serviço de voz (`Client outdated (405)`) — não deixava rastro em lugar nenhum: a tela de Conexões girava "Preparando o código…" para sempre, sem QR e sem erro, e a sessão ficava em `STARTING` no banco, com cara de pareamento em andamento.

Agora o desfecho chega à tela com o motivo nomeado: código que venceu depois de exibido, pareamento encerrado antes de gerar código, erro reportado pelo serviço de voz, ou a recusa da versão do cliente pelo WhatsApp. Os dois últimos não mandam parear de novo — tentar outra vez não conserta versão recusada, e o texto diz o que conferir no serviço de voz. A sessão que não sobe passa a ficar `FAILED` com o motivo gravado, então quem abrir a tela depois vê a mesma explicação em vez de "Não pareado" sem história; a que já estava pareada e caiu continua sendo marcada como parada, agora com o motivo do desvínculo.

O motivo `client_outdated` só aparece quando o serviço informa o erro: a imagem de 18 de novembro manda apenas o estado (`logged_out`) e deixa o texto no próprio log. Até o serviço repassá-lo, a tela mostra o motivo honesto — o pareamento terminou antes de gerar código — e aponta onde conferir.

Crédito: @webtecnica.
