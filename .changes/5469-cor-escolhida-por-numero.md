---
impacto: capacidade_nova
secao: adicionado
titulo: Cada número de WhatsApp ganha a cor que a equipe escolheu no rótulo do canal
---

A tela de Conexões passou a ter um seletor de cor para cada número — os mesmos oito tons medidos das etiquetas, com o nome do tom para quem não distingue cor. Com mais de um WhatsApp na empresa, o rótulo do canal (na lista da Inbox, no cabeçalho da conversa, no filtro "Todos os números" e no card do funil) sai na cor daquele número, com fundo suave e texto legível; o nome do número continua escrito no rótulo e no tooltip, então a cor é reforço e não a única pista. Sem cor escolhida, nada muda: o número segue com a cor derivada do seu identificador, como antes desta atualização, e o botão "Sem cor" devolve o número a esse estado. Duas cores iguais só acontecem se a equipe escolher a mesma para dois números de propósito; a cor escolhida reserva o tom, e a derivação automática desvia dele. A escolha é do administrador da organização e fica registrada na auditoria (`channel.recolored`), separada da troca de nome.
