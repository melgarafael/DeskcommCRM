---
impacto: capacidade_nova
secao: alterado
titulo: Instalação nova na OpenAI nasce no GPT-6.1 Terra, que custa metade na entrada
---

O modelo padrão do provedor **OpenAI** — o que o agente usa quando ninguém escolheu
outro — passa do `gpt-5.6-terra` para o `gpt-6.1-terra`. Na tabela Standard da OpenAI
isso é **US$ 1 de entrada e 5 de saída por milhão de tokens**, contra US$ 2 e 12: metade
na entrada e pouco mais da metade na saída. A leitura de cache também cai (0,05× a
entrada, contra 0,1×), e o modelo enxerga imagem — a leitura de mídia deixa de precisar
de um segundo modelo só para isso.

**Quem já opera não muda de modelo.** A troca é do padrão do provedor no catálogo; o
modelo que a sua empresa tem gravado continua o mesmo, e quem escolheu um modelo na tela
segue nele. A diferença aparece em instalação nova na OpenAI (ou numa empresa que ainda
não tinha modelo gravado), que passa a nascer no 6.1.

Se o catálogo da instalação ainda não tiver o `gpt-6.1-terra` (ou tiver a linha
depreciada), nada é trocado: o padrão anterior continua no lugar, em vez de o provedor
ficar sem padrão nenhum. E onde não há modelo curado, a escolha do agente continua
caindo no mais barato que serve ferramentas.

Refs #4661.
