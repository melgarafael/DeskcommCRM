---
impacto: nada_mudou
secao: corrigido
titulo: Sucesso e erro deixam de pintar texto com a cor do selo
---

O verde de sucesso e o vermelho de erro são as cores do SELO — preenchimento e ícone. Em alguns pontos o produto escrevia texto com elas: `text-success` no rótulo "ATIVA" da cadência (4,01:1 sobre a superfície) e `text-error` nos motivos de webhook e de cold call (4,37:1 sobre a superfície elevada no tema escuro). Os dois reprovavam no piso de 4,5:1 da WCAG AA.

Os dois casos não têm um hex que feche o piso sem pagar outro contrato, e isso está medido: escurecer o verde da Sage o aproxima do accent a ponto de a reconciliação de semânticas girar a cor da marca, e clarear o vermelho do escuro muda a contagem congelada de movimentos da reconciliação nas dezesseis sementes de `branding-contraste.test.ts` — outra semântica passaria a girar na instalação de alguém. Então o conserto foi de papel: onde a cor cheia era tinta de texto, a tinta passou a ser a variante `-fg` (5,85:1 e 6,01:1 no pior caso), e a cor cheia ficou com o preenchimento e o ícone, onde o piso é 3:1 e ela cumpre.

`tests/unit/contraste-dos-tokens-de-base.test.ts` calcula a razão lendo os tokens do `globals.css` e agora também lista os usos de cor cheia que sobraram: são sete glifos, declarados um a um com o arquivo e a contagem, e qualquer `text-success` ou `text-error` novo em elemento de texto reprova.
