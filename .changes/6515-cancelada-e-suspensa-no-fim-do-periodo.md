---
impacto: nada_mudou
secao: corrigido
titulo: Empresa que cancela a assinatura volta a ser suspensa no fim do período pago
---

No fim do período pago, a empresa que tinha cancelado a assinatura deixava de
ser suspensa: o cron da cobrança só relia as linhas que
`fn_cobranca_reconciliaveis()` devolvia, e a assinatura `cancelada` de
organização ativa ficava de fora (salvo checkout dos últimos 30 dias). A linha
entra agora quando já recebeu o aviso final (`suspende_em_breve`), e a suspensão
acontece no prazo de sempre.

Depois de atualizar, a partir da primeira rodada da cobrança (de hora em hora,
até 50 releituras por rodada), as empresas que cancelaram, já passaram do fim do
período pago e receberam o aviso final há mais de 48 horas são suspensas, mesmo
que o aviso tenha sido há meses. Se alguma não deveria ser suspensa, "Dar prazo"
no painel da empresa a reativa na hora.

Quem cancelou durante o teste grátis também não perde mais os dias que faltavam:
o acesso segue até o fim do teste, a tela mostra a data certa e a troca de plano
não é mais oferecida sobre uma assinatura que já não existe no provedor.
