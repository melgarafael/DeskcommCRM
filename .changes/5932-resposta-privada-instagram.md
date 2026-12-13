---
impacto: capacidade_nova
secao: adicionado
titulo: Responder no privado quem comentou a palavra-chave no Instagram
---

Quando um comentário do Instagram já chega ao CRM pelo webhook, a automação pode mandar uma mensagem direta para quem comentou a palavra-chave, pela conta que recebeu o comentário. O texto é escrito por quem monta a regra e usa as variáveis do contato; não é resposta pública no post e a IA não escreve a mensagem.

**Limites desta entrega:** a ação só aparece no editor em lista e só no gatilho de comentário do Instagram. O editor visual (canvas) continua sem a ação e sem o campo de palavras do comentário. Esta entrega **não** inclui a assinatura de `comment.received` para contas novas nem a complementação de contas já conectadas: ela só atua **depois** que o evento de comentário chega ao CRM. Quem conectar uma conta e não receber comentários precisa da entrega de assinatura, que fica para outro PR. Por isso esta capacidade não promete o caminho de ponta a ponta.

A conta precisa estar conectada, ativa e não arquivada. Antes de falar com o provedor, a ação respeita o modo de teste do canal (lista de telefones e de identidades sociais), o bloqueio e a recusa registrada do contato, a anonimização da ficha e o autor do comentário apagado; nesses casos nada é enviado e a Atividade mostra o motivo. O Instagram aceita uma resposta privada por comentário, em até 7 dias.

Se o provedor não confirmar o envio (corpo ilegível, conexão interrompida ou resposta 2xx sem o contrato de sucesso), a execução fica como resultado incerto; **não** há uma garantia local de “nunca mais chamar”: o primeiro resultado desconhecido ainda pode ser tentado de novo. O que a plataforma garante é o limite por comentário: a segunda chamada para a mesma resposta é recusada pelo provedor, e a ação registra `comentario_ja_respondido`/`oportunidade_de_resposta_esgotada`, sem segundo envio confirmado. Em 429, a Atividade mostra a espera segura do `Retry-After`; a automação também não reenvia sozinha. O parser social passa o `sentVia` original sem reescrever a coluna: a saída pela API continua `external_device`, igual à linha de base, e o callback desta DM não pausa a IA. Uma resposta humana de verdade continua pausando.

Contribuição de @yunshu0909, a partir da issue #5932.
