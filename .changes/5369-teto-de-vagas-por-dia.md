---
impacto: capacidade_nova
secao: adicionado
titulo: Agenda — teto de vagas por dia no serviço (a cota do convênio)
---

O serviço ganhou a cota **`teto_de_vagas_por_dia`**: o máximo de agendamentos que ele aceita por
dia, contado no dia local do próprio serviço. A conta é feita na checagem de disponibilidade do
banco — a mesma que a prévia de horários e a gravação do agendamento usam —, então a tela, o
agente de IA e a API leem a mesma cota e a vaga que passa do limite volta com o motivo
**O teto de vagas deste serviço no dia foi atingido.** (e a reserva é recusada na gravação).

A conta é do serviço, então o atendimento particular em outro serviço não entra nela: é assim que
a clínica garante as 8 vagas de convênio do contrato sem perder a capacidade do profissional para
o particular. Remarcar um agendamento não gasta uma segunda vaga.

**`NULL` é sem teto** — quem não configurar nada não muda de comportamento. A cota entra pela
configuração do serviço (`teto_de_vagas_por_dia`, 1..100000); a tela do formulário ainda não tem
o campo (vem na continuação). Coluna nova nullable, aplicada por `update.sh` sem tocar em
agendamento existente.
