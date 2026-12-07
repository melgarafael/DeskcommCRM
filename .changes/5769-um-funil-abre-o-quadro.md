---
impacto: capacidade_nova
secao: alterado
titulo: Com um funil só, a tela Funis abre o quadro direto — e o quadro ganha a volta para a lista
---

Numa instalação que tem um único funil não arquivado, o item **Funis** do menu deixa de mostrar uma lista de um item só e abre o quadro desse funil: o desvio acontece no servidor, antes da tela pintar, então nada pisca no caminho. O comportamento continua o de antes com nenhum funil ou com dois ou mais — e um funil arquivado não conta para essa conta, porque a gaveta não recebe negócio.

Como a lista é onde se cria o segundo funil, se importa planilha e se tira funil do arquivo, quem atende ou gerencia ganha no cabeçalho do quadro o link **Todos os funis**, que abre a lista. O mesmo endereço responde a `/app/kanban?lista=1` — útil para favoritos e para quem chega por um link antigo e quer a lista mesmo com um funil só.
