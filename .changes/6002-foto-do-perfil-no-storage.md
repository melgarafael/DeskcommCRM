---
impacto: capacidade_nova
secao: adicionado
titulo: A foto do perfil agora é enviada pelo Perfil e servida pela própria instalação
---

Em **Configurações › Perfil** o avatar só aceitava colar uma URL, e o CSP da instalação é `img-src 'self' data: blob:` — um link do Google Drive, do Instagram ou do Gravatar é bloqueado pelo navegador, então a foto ficava em branco e a pessoa continuava nas iniciais. Quem não hospeda imagem no domínio do próprio CRM não tinha como ter foto.

Agora há **«Enviar foto»**: o arquivo (JPG ou PNG, até 2 MB) vai para o Storage da própria instalação, no bucket privado que já guarda a mídia, e é servido por uma rota same-origin — o `'self'` do CSP já aceita, sem afrouxar diretiva nenhuma nem criar bucket novo. A troca apaga o arquivo anterior, «Remover foto» limpa o avatar, e o campo «Avatar URL» continua valendo para quem já tem um link. O tipo é decidido pelos bytes do arquivo, não pelo `content-type` declarado; SVG e WebP são recusados com a razão escrita.

Fora desta fatia, declarado: o recorte quadrado na tela — a imagem é guardada como veio, como já acontece com a foto do contato.
