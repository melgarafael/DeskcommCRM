---
impacto: capacidade_nova
secao: adicionado
titulo: A empresa liga e desliga Honorários, Comandas e Serviços, abaixo do que a instalação tem
---

Numa instalação que atende mais de um negócio — uma agência com um escritório de advocacia e uma clínica, por exemplo — quem administra o servidor ligava um módulo para todos de uma vez. O escritório passava a ver **Comandas**, e a clínica via **Honorários**: sem vazamento de dado (cada empresa continua isolada), mas também sem como dizer "aqui não".

Agora existe **Configurações › Sua empresa › Módulos desta empresa**, onde o administrador da empresa desliga o que ela não usa. A instalação continua sendo o teto: módulo que o servidor não tem não aparece na lista e não liga por decisão da empresa. Desligar não apaga nada — a tela sai do menu, a página e as rotas respondem como módulo inexistente, e as ferramentas do agente deixam de responder; religar devolve tudo, porque as tabelas do módulo continuam onde estão (a exportação de dados do titular segue alcançando o que está guardado).

A empresa que nunca mexeu no interruptor não muda de comportamento: sem a chave, o módulo segue o que a instalação decidiu.

Com as Comandas desligadas, o negócio ganho deixa de abrir comanda. Com Serviços desligado, o agente continua sem oferecer na conversa o que a equipe marcou como fora da IA. E se a configuração da empresa não puder ser lida, o módulo não volta para quem o desligou.

Contribuição de @webtecnica (#5178).
