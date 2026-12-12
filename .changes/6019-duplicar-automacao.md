---
impacto: capacidade_nova
secao: adicionado
titulo: Duplicar automação — a cópia nasce pausada, pronta para ajustar
---

Em Webhooks › Automações, cada cartão ganhou o botão **Duplicar**, ao lado do lápis. A cópia nasce na mesma empresa, com o nome "<original> (cópia)", o mesmo gatilho, configuração, condições e ações, o contador de execuções zerado e **pausada** — ela só passa a rodar quando você revisar e ligar. Ao terminar, a cópia abre no editor para você trocar o funil, a mensagem ou o número de WhatsApp. As mesmas regras do cadastro valem para a cópia: etapa de perda pede o motivo, e a fonte de captação tem de ser desta empresa. Nas ações de webhook, o segredo vai junto sem nunca aparecer em texto claro. Para integrações, a rota `POST /api/v1/automation-rules/{id}/duplicate` faz o mesmo.
