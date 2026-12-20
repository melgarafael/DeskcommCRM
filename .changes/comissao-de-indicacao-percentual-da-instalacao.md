---
impacto: capacidade_nova
secao: adicionado
titulo: O revendedor define o percentual da comissão de indicação
---

Na aba **Indicações** de `/admin/cobranca` há o campo **Comissão de indicação (%)**: um número inteiro de 0 a 100, gravado nas configurações da instalação. O percentual vale para a instalação inteira e é aplicado sobre o preço do plano pago nas duas leituras do programa de indicação — o painel do revendedor em **Plano e cobrança** e a própria aba **Indicações**. Sem valor gravado, continua valendo 20%, como antes.

O percentual novo vale para todas as indicações, inclusive as que já existiam, porque o "a receber" é calculado na hora sobre as assinaturas pagas de agora, e o sistema não guarda a comissão de meses anteriores.

A comissão por plano e a comissão individual por empresa indicadora ainda não foram implementadas; esta entrega cobre apenas o percentual da instalação.
