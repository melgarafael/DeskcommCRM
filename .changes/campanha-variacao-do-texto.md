---
impacto: capacidade_nova
secao: adicionado
titulo: A campanha pode variar a frase de cada mensagem
---

No texto livre de uma campanha, escreva as opções entre chaves, separadas por barra: `{olá|oi|e aí}, tudo bem?`. Cada pessoa recebe uma das opções, e a mesma pessoa recebe sempre a mesma se o envio for tentado de novo. Isso ajuda a lista a não sair com o texto idêntico para todo mundo, que é o padrão que o anti-spam costuma pegar.

A variação vale só no envio: a prévia mostra o texto como foi escrito. As variáveis (`{{nome}}`) e o texto de reserva (`{{primeiro_nome|"aluno"}}`) continuam como sempre, e um dado do contato nunca é lido como variação. Chave com uma opção só, opção vazia ou quebra de linha dentro não varia. Modelo aprovado pela Meta não muda.
