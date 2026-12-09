---
impacto: capacidade_nova
secao: adicionado
titulo: A marca do revendedor aparece também dentro das fotos do curso
---

O curso visual já publicava com a marca do revendedor no site, mas as fotos continuavam mostrando o logo e o nome do produto: elas são imagens de uma instalação real, e a instalação da bancada não tinha marca nenhuma. Agora a mesma configuração que monta o site também personaliza a bancada antes das capturas, nas duas camadas que a foto atravessa — o login e o e-mail, e o menu e as telas internas. Quem revende o curso para o cliente final entrega fotos com a marca dele, e não com a do produto.

A logo entra pelo mesmo verificador de bytes da tela de marca: PNG, lido pela assinatura do arquivo. SVG é recusado, como no produto, porque é XML com script executável; e o WebP, aceito pelo site, não entra nas fotos, porque o bucket do produto não o aceita.

Contribuição de @kfreitasdev (#5590).
