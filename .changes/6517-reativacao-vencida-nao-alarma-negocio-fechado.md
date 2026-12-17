---
impacto: nada_mudou
secao: corrigido
titulo: Sugestão de retomar vencida não alarma mais na Central quando o negócio já foi fechado
---

Quando a sugestão de retomar contato vencia, o vencimento abria um aviso na Central sem conferir se o negócio ainda estava aberto. Agora o vencimento lê o status do negócio: proposta vencida de negócio que já saiu de aberto (ganho, perdido ou transferido entre funis) é encerrada sem aviso na Central; a timeline do negócio continua registrando que a sugestão venceu. Para negócio ainda aberto, nada muda: a proposta sai do card, entra na timeline e vira item de caixa com ação nomeada.

Contribuição de @webtecnica (#6517).
