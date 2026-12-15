---
impacto: capacidade_nova
secao: adicionado
titulo: O funil agora responde qualificação e agendamento por origem
---

O relatório de funil já dizia de que origem vêm os ganhos, mas a pergunta de
captação por canal não tinha resposta: dos que entraram pelo FORMULÁRIO do
anúncio e dos que entraram pelo WHATSAPP, quantos se qualificaram, quantos
ficaram desqualificados e quantos chegaram até marcar um agendamento.

Agora:

- A nova leitura de métrica conta a janela por família de captação
  (formulário do anúncio × conversa de WhatsApp × resto — o vocabulário novo
  cai em "resto", nunca some) e entrega, por família: total, ganhos, perdas,
  desqualificados, qualificados, agendados e a taxa de qualificação.
- "Qualificado" é o veredito do scoring do formulário
  (`classificacao_inicial_status`), e a medição não inventa estado que o CRM
  não registrou: conversa de WhatsApp não passa pelo scoring, então a taxa de
  qualificação do canal fica em "—", nunca em 0% fingido.
- Agendado é quem está HOJE numa etapa de agendamento; quem marcou e depois
  fechou conta no desfecho, não no agendamento. Leitura cortada em página
  avisa em `truncado`.

Operação: a tela de métricas ganha a pergunta de captação por canal; quem
só opera funil de conversa (sem formulário) vê as famílias zeradas no
formulário e a taxa nula — "sem dado", não "conversão zero".
