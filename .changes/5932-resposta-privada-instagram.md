---
impacto: capacidade_nova
secao: adicionado
titulo: Responder no privado quem comentou a palavra-chave no Instagram
---

No editor em lista, você pode escrever uma mensagem privada para quem comenta a palavra-chave no Instagram. A ação usa a conta que recebeu o comentário e aceita variáveis do contato, mesmo sem telefone. O texto é seu. A IA não o escreve e nada é publicado no post.

A ação depende de o comentário chegar ao CRM. Conexões novas já assinam `comment.received`; nas que já existiam, clique uma vez em "Ressincronizar webhook" em Conexões › Redes sociais. A configuração fica no editor em lista e ainda não está disponível no editor visual.

Depois de preparar o envio, a ação confere de novo se a regra continua valendo para o comentário e usa o texto e a ficha dessa última leitura. Ela verifica a conta, a organização, a lista de teste, os bloqueios, a recusa do contato e o prazo de sete dias. Se não conseguir confirmar a data, não envia. Alterações posteriores à leitura ainda podem coincidir com o pedido.

A aba Atividade mostra o motivo nas execuções salvas. Se a regra foi excluída antes dessa conferência, a ação não envia e o motivo não aparece na aba.

Esta chamada não repete o pedido por conta própria. Outra ação, outra regra ou uma execução retomada pode fazer novo pedido para o mesmo comentário. Em caso de limite de envios, a Atividade só mostra os segundos de espera quando o provedor informa que nada saiu e indica um prazo válido. Sem confirmação do envio, confira a conversa no Instagram antes de tentar de novo.

Quando o retorno de uma mensagem de saída nas redes sociais identifica a API como origem, ele não pausa a IA. O registro continua na categoria de envio por dispositivo externo.

Contribuição de @yunshu0909, a partir da issue #5932.
