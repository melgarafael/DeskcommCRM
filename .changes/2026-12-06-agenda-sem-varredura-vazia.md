---
impacto: nada_mudou
secao: corrigido
titulo: A confirmação de presença poupa consultas quando a agenda está vazia
---

O cron de follow-up consulta o estado da agenda junto com as outras filas. Quando há um compromisso pendente ou confirmado, a rotina de confirmação verifica o prazo da organização. Quando a agenda está vazia, o follow-up prossegue sem essa chamada ao banco. Crédito: @Sillybilly08.
