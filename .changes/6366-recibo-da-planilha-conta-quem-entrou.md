---
impacto: nada_mudou
secao: corrigido
titulo: O resumo da planilha na Nova campanha conta quem entrou na lista
---

Ao carregar uma planilha na tela Nova campanha com a opção de acrescentar etiquetas aos contatos que já existem, o resumo dizia "0 contatos desta planilha entraram nesta lista" quando a planilha só etiquetava contatos já cadastrados, e o operador podia repetir uma importação que tinha funcionado. Agora o resumo conta quem ganhou a etiqueta da leva nesta importação: os contatos novos e os que já existiam e ainda não estavam na lista. Repetir a mesma planilha conta zero. A resposta da importação ganha o campo opcional `entraram_na_lista`, presente só quando a leva tem etiqueta. Não há ação para quem opera a VPS.

Contribuição de @tadatrolai (#6366), a partir da issue #6227 aberta por @samirhvbr.
