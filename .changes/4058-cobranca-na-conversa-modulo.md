---
impacto: capacidade_nova
secao: adicionado
titulo: Cobrança gerada e enviada dentro da conversa (módulo opcional)
---

A segunda fatia da cobrança na conversa (#4058): com o gateway da
organização já resolvido pela fatia anterior, a empresa agora **gera a
cobrança no próprio gateway e envia o link como mensagem na conversa**, e
o pagamento do cliente volta sozinho pelo aviso do provedor.

O recurso é um **módulo opcional desligado de fábrica** (ADR-0002):
`link_de_pagamento` saiu da lista de módulos por chave e entrou para a
instalação em Administração › Módulos — sem instalar, as tabelas do
módulo (`pagamento_envios` e `pagamento_comprovantes`) não existem, a
rota de gerar e enviar responde 404, o aviso do provedor não toca nada e
a chave da empresa não aparece na tela. Instalado, cada empresa ainda
decide ligar o uso por conta própria (interruptor
`pagamento_na_conversa.ativa`, desligado por padrão).

O caminho completo: quem atende informa descrição e valor na conversa →
a cobrança nasce presa ao contato e à conversa e é emitida no gateway da
organização (nunca na conta do dono da instalação) → o link sai como
mensagem do próprio usuário → o aviso do provedor confere o evento pela
releitura na API (o corpo de quem avisa nunca é a fonte do pago) e grava
`paga`, o valor efetivamente recebido e o comprovante. Pagamento com
cartão recusado ou estornado fica registrado como tentativa/estorno,
nunca como pago.

Ficam para a próxima fatia, declaradas no PR: o catálogo de produtos
como fonte da cobrança (a #3372), botão/ação nativa no composer, e o
comprovante hospedado (hoje é a URL que o provedor devolve).
