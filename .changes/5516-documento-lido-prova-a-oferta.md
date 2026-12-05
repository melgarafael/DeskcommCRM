---
impacto: nada_mudou
secao: corrigido
titulo: No modo de leitura direta, o material que o agente lê passa a sustentar o preço e as condições que ele repete ao cliente
---

Com o conhecimento em leitura direta, sem busca por embedding, o agente abre o material inteiro para responder. O texto lido não contava como prova para a trava de promessa: preço, datas e condições escritos no próprio material eram vetados como promessa sem lastro, e o turno podia terminar sem resposta ao cliente. Agora o material lido conta como prova, com a mesma regra da busca: só material ligado ao agente, de um tipo que pode provar oferta, e com texto. Material com mais de cerca de 4 mil caracteres continua fora da prova, inteiro, para que nenhuma ressalva do fim seja cortada. Nenhuma ação é necessária na atualização.

Contribuição de @webtecnica (#5519), a partir da issue #5516.
