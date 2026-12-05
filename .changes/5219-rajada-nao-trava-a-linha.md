---
impacto: nada_mudou
secao: corrigido
titulo: A rajada de mensagens no mesmo chat para de travar a conversa e de estourar o tempo do banco
---

Quando o cliente manda várias mensagens seguidas no mesmo chat (ou quando o WhatsApp reentrega um aviso que já foi processado), a entrada passou a atender uma de cada vez por conversa, na ordem em que chegaram, em vez de abrir várias transações ao mesmo tempo na mesma ficha do contato. Era isso que enchia o log do banco de `55P03` — o `lock timeout` de 4 segundos — e fazia a mensagem entrar em atraso, ser reentregue pelo WhatsApp e voltar para a mesma fila.

A reentrega de um aviso que já virou mensagem agora é resolvida por leitura, antes de qualquer escrita: ela não abre transação nenhuma. E as duas funções que resolvem o contato e a conversa deixaram de reescrever a linha quando o aviso não traz nada de novo — o `updated_at` só anda quando a ficha muda de verdade, e não a cada mensagem recebida.

Nada muda na tela e não há nada a fazer na atualização: o prazo do banco continua o mesmo, e as mensagens que antes falhavam com erro aparecem normalmente.
