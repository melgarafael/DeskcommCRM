---
impacto: nada_mudou
secao: corrigido
titulo: O chat do site aceita o telefone como o brasileiro digita, com DDD e sem +55
---

No chat do site, quem digitava `(11) 99999-0001` recebia um erro pedindo o código do país e, com o telefone obrigatório, não conseguia começar a conversa. Agora, nas empresas com país Brasil em Configurações › Empresa (o padrão, e a mesma regra dos telefones do CRM), o campo mostra o `+55`, formata o número enquanto a pessoa digita e completa o código sozinho. Quem é de outro país começa com `+`. Número sem DDD ou com dígito faltando é recusado com um exemplo do formato. Em empresa de outro país, o campo segue como era.
