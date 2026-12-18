---
impacto: capacidade_nova
secao: adicionado
titulo: A Yampi entra como módulo opcional, com pedidos que viram linhas em Pedidos e cinco gatilhos de automação (pedido criado, pago, pagamento recusado, rastreio e carrinho abandonado)
---

Quem vende pelo checkout da Yampi pode ligar o módulo "Conector nativo Yampi" em Painel da plataforma → Recursos opcionais (e, numa instalação com várias empresas, na própria empresa). Ligado, a empresa ganha a tela de integração da Yampi, onde o administrador salva a chave secreta do webhook e copia a URL que cola na Yampi. Cada aviso da Yampi passa pela conferência da assinatura, e o mesmo aviso reenviado não é processado duas vezes. Pedido criado, pago ou com rastreio atualizado vira (ou atualiza) a linha em Pedidos. Pagamento recusado e carrinho abandonado não criam pedido: eles só disparam o gatilho de automação. As automações ganham cinco gatilhos: pedido criado (com a condição "PIX pendente"), pedido pago, pagamento recusado, rastreio atualizado e carrinho abandonado. O módulo nasce desligado: quem não usa Yampi não vê a tela nem os gatilhos, e o endereço do webhook responde 404.

Contribuição de @DevZcastle (#5853).
