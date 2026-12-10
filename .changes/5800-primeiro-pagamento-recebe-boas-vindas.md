---
impacto: nada_mudou
secao: corrigido
titulo: O primeiro pagamento recebe boas-vindas, não o e-mail de reativação
---

Empresa que nasce sem período de teste (`trial_dias = 0`) e pagava a primeira mensalidade recebia o e-mail **"Sua conta foi liberada"**, escrito para quem estava suspenso por atraso: dizia que "tudo voltou a funcionar" e que "as conversas que chegaram durante a suspensão estão na Central" para um cliente que ainda nem havia conectado o WhatsApp. O botão levava a Plano e cobrança.

Agora quem paga a **entrada** recebe **"Pagamento confirmado: seu CRM está liberado"**, com o corpo "Recebemos o seu pagamento. Entre no CRM para conectar o WhatsApp e configurar o seu assistente." e o botão **Entrar no CRM**, que abre o app. Quem voltou de **atraso** continua recebendo "Sua conta foi liberada" com o texto de sempre (conversas na Central, botão de cobrança) — nada mudou para esse público.

A escolha do texto sai do estado que a cobrança já guardava (`pagamento_inicial_pendente` + período pago), não de uma heurística nova: a marca da entrada paga só é zerada **depois** do aviso, então a rodada que reativar primeiro (sinal do provedor ou cron) escolhe o mesmo texto, e o cliente não recebe os dois e-mails. As frases novas entram em espanhol, inglês e no catálogo turco.

**Ação para quem opera:** nenhuma. O texto do e-mail de reativação por atraso não mudou.
