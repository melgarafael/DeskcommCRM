---
impacto: nada_mudou
secao: corrigido
titulo: Horário de atendimento do agente em inglês exibe a grade por dia da semana
---

Em Agentes de IA › Gatilhos › horário de atendimento, com o seletor do topo em inglês, a grade «Horário por dia da semana», a opção «Mesmo horário em todos os dias», a marca «termina no dia seguinte» e os avisos sobre início, fim e janela de resposta saíam em português.

- Acrescentadas as seis traduções em `lib/i18n/traducoes/en.json`: «Início e fim valem para os dias sem horário próprio abaixo.», «Início e fim daqui não podem passar da meia-noite. Enquanto o fim não vier depois do início, o agente fica sem restrição de horário, mesmo com horários por dia definidos abaixo. Corrija este par e configure a virada no dia em que ela começa, na grade abaixo.», «Horário por dia da semana», «Mesmo horário em todos os dias», «termina no dia seguinte» e «O agente só responde dentro da janela de resposta do número. Ela herda a janela de disparo (7h às 22h); para atender à noite ou no fim de semana, ajuste Conexões → Janela de resposta (horário local) para 0 e 24.».
- As frases já passavam por `t()` em `TriggerEditor.tsx`; nenhum `.tsx` foi alterado.

Refs #6812.
