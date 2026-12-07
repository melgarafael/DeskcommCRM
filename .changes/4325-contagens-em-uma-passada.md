---
impacto: nada_mudou
secao: corrigido
titulo: As contagens do Inbox saem de uma varredura só — os números são exatamente os mesmos
---

As abas do Inbox mostram seis números — Fila, Automático, Minhas, Todas, Fechadas e Arquivadas — e cada um deles custava uma leitura própria da tabela de conversas, a cada 30 segundos, em toda tela aberta, para toda pessoa logada. Três dessas leituras cresciam com o histórico inteiro: "Todas" e as duas pastas de arquivo. Numa instalação de 270 conversas a resposta chegava a 820 ms na média e a 7,3 s no pior caso, e o Inbox inteiro esperava por ela.

Agora as seis abas, a aba Pessoal e o número ao lado de cada fila saem de **uma** passada pela tabela. Nenhum número muda: a lista de contatos pessoais, os canais desativados, o pré-filtro do comando e cada filtro da tela continuam sendo decididos pelo mesmo código de antes e viajam como parâmetro para a consulta — a diferença é que ela roda uma vez em vez de seis. Quem está com uma etiqueta escolhida segue pelo caminho anterior, de propósito: a régua do marcador (as duas caixas onde se marca, conversa e contato) não foi reescrita em SQL, para não existirem duas versões dela.

O que a tela mostra continua igual, inclusive o "99+" das pastas de histórico e a contagem por fila do seletor. O que diminui é o custo: uma leitura em vez de seis, e as contagens de organização inteira deixam de varrer o histórico a cada meio minuto.

Contribuição de @webtecnica (#4325).
