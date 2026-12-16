---
impacto: nada_mudou
secao: corrigido
titulo: Uma aba do CRM esquecida em segundo plano solta as assinaturas de tempo real das telas
---

Uma aba do CRM esquecida em segundo plano solta, depois de 60 s, as assinaturas de tempo real das telas e mantém só os avisos de mensagem e de ligação; ao voltar, a tela se atualiza sozinha. Troca rápida de aba (menos de 60 s) não derruba nada, e nada muda para quem usa o sistema com a aba visível.

O que fica de fora: com esses avisos de pé, o servidor de tempo real continua consultando o banco enquanto houver aba aberta — o ganho é menos assinantes por mudança, não o fim da consulta. A troca de `postgres_changes` por broadcast, item 2 da issue #6138, segue em aberto.

Contribuição de @webtecnica, a partir da issue #6138.
