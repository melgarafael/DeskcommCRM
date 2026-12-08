---
impacto: nada_mudou
secao: corrigido
titulo: As contagens do Inbox saem de uma varredura só — os números são exatamente os mesmos
---

As abas do Inbox mostram seis números — Fila, Automático, Minhas, Todas, Fechadas e Arquivadas — e cada um deles custava uma leitura própria da tabela de conversas, a cada 30 segundos, em toda tela aberta, para toda pessoa logada. A de "Todas" crescia com o histórico inteiro; as pastas Fechadas e Arquivadas já paravam em cem linhas. Numa instalação de 270 conversas a resposta chegava a 820 ms na média e a 7,3 s no pior caso, e o Inbox inteiro esperava por ela.

Agora as seis abas, a aba Pessoal e o número ao lado de cada fila saem de **uma** passada pela tabela. Nenhum número muda: a lista de contatos pessoais, os canais desativados, o pré-filtro do comando e cada filtro da tela continuam sendo decididos pelo mesmo código de antes e viajam como parâmetro para a consulta — a diferença é que ela roda uma vez em vez de seis. Quem está com uma etiqueta escolhida segue pelo caminho anterior, de propósito: a régua do marcador (as duas caixas onde se marca, conversa e contato) não foi reescrita em SQL, para não existirem duas versões dela.

O que a tela mostra continua igual, inclusive o "99+" das pastas de histórico e a contagem por fila do seletor. O que diminui é o custo: o histórico é lido uma vez por atualização, não seis. Medido no banco de uma instalação nova com 20 mil conversas a mais, as seis contagens levavam cerca de 3,8 s e a passada única leva cerca de 0,19 s.

Contribuição de @webtecnica (#4325).
