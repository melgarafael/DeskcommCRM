---
impacto: capacidade_nova
secao: adicionado
titulo: O limite de conversas abertas por atendente pode ser desligado ("Sem limite")
---
Em Equipe › Atendimento, cada atendente ganha a chave "Sem limite" ao lado da capacidade. Ligada, o roteamento (rodízio e passagem da IA para a equipe) deixa de olhar quantas conversas abertas a pessoa já tem. É para quem vende com ciclo de meses ou anos, como imóveis, consultoria e advocacia, e carrega centenas de clientes em atendimento ao mesmo tempo: com o limite de 5, esse atendente nunca voltaria a receber conversa. Quem quer limitar não muda nada: a chave vem desligada e a capacidade continua valendo como antes. A migration só acrescenta uma coluna e atualiza a conferência do rodízio; não há nada a fazer na atualização. A ferramenta `crm_list_available_attendants` e a API de disponibilidade passam a devolver `capacity_unlimited`. Crédito: @xofrd.
