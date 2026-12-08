---
impacto: nada_mudou
secao: corrigido
titulo: Com a janela de 24 h aberta, o modelo de utilidade também sai como mensagem de serviço
---

O passo de fluxo que manda um modelo aprovado já saía como mensagem de serviço (texto livre) quando a janela de 24 h estava aberta — mas só para modelo de **marketing**. O de **utilidade** continuava saindo como modelo pago, mesmo com a janela aberta e mesmo quando o corpo do modelo é só texto.

Agora a utilidade troca de via pelo mesmo caminho: o corpo renderizado do modelo (cabeçalho de texto + corpo) sai como mensagem de serviço, com o mesmo registro de `modelo_pago_dispensado` (`motivo: janela_aberta`) que o marketing já grava. A conta fecha porque a tarifa da mensagem de serviço é a mesma da utilidade: dentro das 1.000 mensagens de serviço do mês a troca é ganho certo, e depois da franquia é empate — nunca custo maior.

Nada muda quando a janela está fechada: o modelo continua saindo como modelo aprovado, e a carência do primeiro contato continua igual. Modelo de utilidade com botão, carrossel, mídia no cabeçalho ou rodapé continua sendo modelo pago — o texto perderia o que o cliente toca ou vê. Modelo de autenticação e modelo sem categoria também continuam como modelo.

Contribuição de @webtecnica (#5835; acompanha o #4835).
