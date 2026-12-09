---
impacto: nada_mudou
secao: corrigido
titulo: Links com "?" chegam inteiros quando a resposta é dividida em mensagens curtas
---
Com "Responder em várias mensagens curtas" ligado, uma resposta longa que trazia um link com "?" (por exemplo, um link de cadastro com `?campo=1`) chegava ao cliente com um espaço depois do "?", ou com o link partido entre duas mensagens. Agora a pontuação dentro de um link não é tratada como fim de frase, e o link chega inteiro. Crédito: @angelusbr.
