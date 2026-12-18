---
impacto: nada_mudou
secao: corrigido
titulo: Espera de follow-up não é mais cortada por uma mensagem anterior a ela
---

O salvamento de um passo do acompanhamento passou a gravar o instante do próprio
passo (`updated_at`) que o motor envia — antes a coluna ficava parada no instante
em que a inscrição nasceu. Com isso, a regra que impede uma mensagem anterior à
espera de acordá-la volta a valer: uma espera de 3 horas não termina mais em
segundos porque uma mensagem que chegou antes foi reprocessada. Mensagens que
chegam depois da espera continuam acordando normalmente.
