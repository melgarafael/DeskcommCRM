---
impacto: nada_mudou
secao: corrigido
titulo: O WhatsApp por QR Code volta a conectar depois que o WhatsApp recusou a versão antiga do WAHA
---

Desde 30/11/2026 o WhatsApp recusa a versão do WhatsApp Web que vinha dentro do WAHA 2026.7.2, a que o instalador fixava: os números conectados por QR Code caíam logo depois de "conectando" e nem um número novo conseguia gerar o QR. O WAHA padrão passa a ser o 2026.10.1, e ele agora busca sozinho, ao ligar, a versão atual do WhatsApp Web, para a próxima recusa do WhatsApp não derrubar a conexão de novo. Quem atualiza não precisa fazer nada: a atualização troca a imagem do WAHA que o próprio instalador tinha gravado no `.env` (em x86 e em ARM64) e avisa numa linha. Uma imagem do WAHA escolhida por você, WAHA Plus inclusive, fica como está: se ela for anterior à 2026.8.1, troque a tag por uma mais nova ou fixe a versão do WhatsApp Web como abaixo. Quem precisar fixar uma versão do WhatsApp Web põe `WAHA_NOWEB_WA_VERSION=2.3000.x` no `.env`. Conserto de @Jutaosorio.
