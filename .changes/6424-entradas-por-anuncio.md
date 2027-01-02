---
impacto: capacidade_nova
secao: adicionado
titulo: Leads por origem ganha a visão Entradas por anúncio
---

A tela **Análise › Leads por origem** agora mostra **Entradas por anúncio**: os
cliques de anúncio que viraram conversa no período. Contato novo e contato que
já existia contam igual no total, e a linha de quem já era contato antes do
clique traz o selo **já era contato** — assim o gestor de tráfego vê a reentrada
que antes só aparecia na ficha do contato. No Google vale o mês do consumo do
clique (`matched_at`): um clique de novembro que só vira conversa em dezembro
conta em dezembro, e a coluna continua mostrando a data do clique.

Os números são abertos por origem (Meta Ads, Google Ads e Outras). A contagem de
contatos criados no período em Leads por origem e em Contatos novos não mudou.
Quando um contato é anonimizado, os cliques dele são apagados pela LGPD e um mês
fechado pode diminuir; a tela avisa isso em uma linha de ajuda. Conexões que não
entregam o identificador do clique usam as mensagens recebidas com dado de
anúncio, uma por conversa por dia; nesse caminho a reentrada de quem já era
contato entra em **Outras origens**, sem herdar a origem do nascimento da ficha.
A tabela mostra até 100 entradas e avisa quantas está mostrando do total do
filtro. Esta fatia não muda o filtro de data: a
escolha entre primeira mensagem, entrada por anúncio e última mensagem fica para
a próxima fatia da #6424.
