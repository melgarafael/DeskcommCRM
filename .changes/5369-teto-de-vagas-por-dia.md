---
impacto: capacidade_nova
secao: adicionado
titulo: Agenda — teto de vagas por dia no serviço (a cota do convênio)
---

O serviço ganhou a cota **`teto_de_vagas_por_dia`**: o máximo de agendamentos que ele aceita por
dia, contado no fuso do próprio serviço. A vaga que passa da cota deixa de ser oferecida pela
prévia de horários — a tela e o agente de IA leem a mesma lista — e volta com o motivo
**O teto de vagas deste serviço no dia foi atingido.**

A conta é do serviço, então o atendimento particular em outro serviço não entra nela: é assim que
a clínica garante as 8 vagas de convênio do contrato sem perder a capacidade do profissional para
o particular.

**`NULL` é sem teto** — quem não configurar nada não muda de comportamento. A cota entra pela
configuração do serviço (`teto_de_vagas_por_dia`, 1..100000); a tela do formulário ainda não tem
o campo (vem na continuação, junto com a recusa na gravação do agendamento). Coluna nova nullable,
aplicada por `update.sh` sem tocar em agendamento existente.
