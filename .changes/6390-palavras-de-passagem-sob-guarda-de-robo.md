---
impacto: nada_mudou
secao: corrigido
titulo: Palavras de passagem cadastradas no agente deixam de passar a conversa quando quem responde é um robô que se identifica
---

As palavras de passagem que você cadastra no agente agora obedecem à mesma
proteção contra robô que a regra própria do agente já obedecia. Quando a
empresa do outro lado responde com um robô que se identifica (um menu que pede
para escolher uma opção, uma mensagem que se diz automática ou uma resposta no
primeiro minuto depois da nossa primeira mensagem), a palavra cadastrada não
passa mais a conversa para uma pessoa: o agente lê a mensagem e ainda pode
chamar alguém da equipe por conta própria. Antes, uma palavra como "desconto"
num menu de robô ("particular, plano de saúde ou cartão desconto?") passava a
conversa, mandava "já estou chamando alguém" ao robô e calava o contato.

O casamento continua por trecho, e o cliente que pede uma pessoa numa conversa
que ele mesmo começou continua sendo passado na hora. Um robô que não se
identifica ainda pode disparar a passagem, e o aviso do campo diz isso nas três
línguas. A pergunta veio da issue #6233.
