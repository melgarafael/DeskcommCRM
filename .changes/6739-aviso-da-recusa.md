---
impacto: capacidade_nova
secao: adicionado
titulo: A recusa de um pedido LGPD avisa o titular, com o motivo
---

Quando quem administra a empresa recusa um pedido LGPD que nada tinha executado, o titular passa a receber um e-mail com o motivo da recusa, pelo endereço do contato do pedido ou, quando não há contato, pelo e-mail informado no próprio pedido. O envio segue a regra dos avisos do art. 12.º: vale só para organização fora do Brasil (no Brasil a recusa continua sem aviso, e o texto em pt-BR fica para uma revisão própria). Quando o aviso sai, o pedido guarda o marcador do envio em `request_payload.aviso_recusa` e a auditoria grava `lgpd.refusal_notice_sent`, com o motivo apenas em hash.

A recusa nunca deixa de valer por causa do aviso: pedido sem e-mail do titular (por exemplo, o `store/redact` da Nuvemshop) ou falha no envio de e-mail responde 200 com o estado do aviso e registra a ausência/falha em auditoria (`lgpd.refusal_notice_not_sent`).

A janela de recusa passa a dizer isso antes da confirmação, pelo país cadastrado em Configurações › Organização: com Portugal ou Outro país, o motivo escrito ali pode chegar ao titular por e-mail; com Brasil ou com o país em branco, nada é enviado e o motivo fica só na auditoria. Depois de confirmar, a tela diz o que aconteceu com o aviso: enviado, não enviado porque o e-mail não está configurado, sem e-mail do titular, falha no envio, já avisado antes (e então o motivo digitado agora não chegou ao titular) ou país sem aviso. O titular que já recebeu o aviso de recusa pela rota do art. 12.º, mesmo que o pedido tenha sido prorrogado depois, não recebe um segundo e-mail (a auditoria registra `lgpd.refusal_notice_not_sent` com a causa `ja_avisado`), e o marcador desse aviso continua no pedido depois da recusa.

Nada a fazer na atualização.
