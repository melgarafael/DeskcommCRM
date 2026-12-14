---
impacto: nada_mudou
secao: corrigido
titulo: Mudar a etapa pela Agenda volta a disparar as automações de mudança de etapa
---

Ao marcar ou confirmar um agendamento pela tela da Agenda, o negócio ia para a etapa mapeada ("Agendamento solicitado" ou "Agendado"), mas o aviso de mudança de etapa não chegava às automações nem aos follow-ups. O banco recusava o aviso porque ele saía pela sessão de quem usava a tela, e a origem do atendimento só pode ser registrada pelo servidor.

Agora a origem e o aviso saem pelo servidor, depois de o card ser movido. Assim, as automações com gatilho "mudança de etapa" voltam a reagir, inclusive as que mandam mensagem ao cliente.

Contribuição de @jay23606 (#6232), a partir da #6211.
