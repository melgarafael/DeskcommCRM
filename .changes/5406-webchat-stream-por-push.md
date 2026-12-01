---
impacto: nada_mudou
secao: alterado
titulo: Chat no site › a janela do visitante deixa de consultar o banco a cada 2 segundos
---

Cada janela aberta do chat no site consultava o banco de 2 em 2 segundos, com ou
sem resposta nova, e o custo crescia com o número de visitantes no site. Agora
a janela é avisada pelo Realtime quando há resposta e só então lê o banco. Com
o aviso de pé, ela ainda confere o banco a cada 30 segundos, para nenhuma
resposta ficar presa se um aviso se perder. Se o Realtime não conectar, a janela
volta à leitura de 2 em 2 segundos, como antes.

O visitante vê o mesmo chat, e as respostas continuam saindo do banco. Não há
nada a configurar na atualização.

Contribuição de @webtecnica, a partir da issue #5375.
