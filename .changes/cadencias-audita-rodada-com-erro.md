---
impacto: nada_mudou
secao: corrigido
titulo: A rodada de cadências que enviou e-mails e falhou ao gravar o progresso continua aparecendo na auditoria
---

Quando uma rodada do envio de cadências já tinha mandado e-mails e depois o banco recusava a gravação do progresso de uma inscrição, a rodada terminava com erro e o resumo dela não entrava no registro de auditoria. Agora esse resumo é gravado no mesmo formato da rodada normal, marcado com o erro e com o código devolvido pelo banco. A rodada continua sinalizando a falha como antes.
