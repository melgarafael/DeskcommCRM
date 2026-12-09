---
impacto: nada_mudou
secao: corrigido
titulo: Diagnóstico e atualização não ficam presos em VPS com Ubuntu 26.04
---

Numa VPS com Ubuntu 26.04, um passo do diagnóstico ou da atualização que esperava uma resposta do Docker podia continuar parado depois do prazo, porque o comando que conta o tempo nessa versão do sistema encerra só uma parte do que estava rodando. Agora, estourado o prazo, tudo o que o passo iniciou é encerrado, e o script segue para o próximo passo como nas outras versões do Ubuntu.
