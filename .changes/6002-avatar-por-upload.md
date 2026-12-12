---
impacto: capacidade_nova
secao: adicionado
titulo: A foto do perfil agora é enviada pelo Perfil, sem depender de link externo
---

Em **Configurações › Perfil** o avatar só aceitava colar uma URL, e o link que a pessoa tem à mão (Google Drive, Instagram) costuma ser de uma página, não de uma imagem — o avatar caía nas iniciais e não havia resposta pela tela para «como ponho a minha foto?». Quem relatou foi um operador de instalação em produção.

Agora há **«Enviar foto»**: o arquivo (PNG, JPG ou WebP, até 2 MB) vai para o Storage da própria instalação, num bucket privado, e é servido por uma rota same-origin, com sessão. A troca apaga o arquivo anterior, «Remover foto» limpa o avatar, e o campo «Avatar URL» continua funcionando para quem já tem um link. O tipo é decidido pelos bytes do arquivo, não pelo `content-type` declarado; SVG é recusado com a razão escrita, porque seria executado no origin do próprio CRM.

Quem instala ou atualiza pelo kit recebe o bucket pelo `baseline.sql`. E quando a exclusão de uma organização apaga o login de alguém, a foto dessa pessoa sai do Storage junto.

Fora desta fatia, declarado: recorte quadrado na tela e a foto da organização — a issue pede «idealmente», e cada uma é uma tela própria.
