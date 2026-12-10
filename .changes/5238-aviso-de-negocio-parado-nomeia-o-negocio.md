---
impacto: nada_mudou
secao: corrigido
titulo: Central de avisos › o alerta de negócio parado diz QUAL negócio esfriou e leva direto nele
---

Na Central de avisos, o alerta "Decida sobre N negócios parados — a sugestão de
retomar venceu" dizia que um negócio esfriou, mas não mostrava qual, e o botão
"Abrir Radar" abria a lista inteira — a pessoa tinha de adivinhar a demanda
comparando o histórico de cada uma.

Agora o aviso mostra o nome e a etapa do negócio que o gerou — lidos NA HORA,
da base, e não copiados para dentro do aviso. Com um negócio só, o título o
nomeia e o botão vira "Abrir negócio", direto para o card. Com vários, o aviso
continua sendo UM só — não vira uma enxurrada de alertas — e lista cada negócio
com nome e etapa, cada um levando ao seu próprio card.

O aviso guarda apenas o id do negócio, e a tela resolve nome e etapa ao vivo, com
o acesso de quem está lendo. Assim o nome acompanha renomeações e trocas de etapa
sem reescrever o aviso — e, quando o titular pede anonimização, o aviso passa a
mostrar o rótulo anônimo, porque não existe cópia do nome guardada nele.

Contribuição de @webtecnica, a partir da issue #5238.
