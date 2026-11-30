---
impacto: nada_mudou
secao: corrigido
titulo: Link de captura do Google Ads abre o WhatsApp Web direto no computador
---

O link da seção Captura de origem do Google Ads (`/api/v1/anuncios/google/EMPRESA`) mandava quem acessava pelo computador para o `wa.me`, que abre uma página intermediária antes do WhatsApp Web — mais um clique no funil que o anúncio acabou de pagar. Agora a rota lê o User-Agent da requisição: navegador de computador vai direto para `web.whatsapp.com/send` com o telefone e a mensagem já preenchidos, e o celular continua como estava, no `wa.me`. O código `[ref:XXXXXX]` do clique chega inteiro nos dois destinos, então a atribuição não muda. Ainda no computador, sem sessão ativa do WhatsApp Web, a autenticação continua sendo pedida pelo próprio WhatsApp. Conserto de @webtecnica.
