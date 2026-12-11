---
impacto: capacidade_nova
secao: adicionado
titulo: Hotéis, resorts e pousadas recebem as reservas no Deskcomm e conduzem a estadia pelo WhatsApp
---

O novo módulo **Hotelaria** recebe as reservas do sistema do hotel (o PMS) e transforma cada uma num hóspede que a equipe enxerga e que as automações atendem: confirmação da reserva, lembrete na véspera, boas-vindas no check-in, pedido de nota no check-out e convite para avaliar o hotel quando a nota é boa.

Para usar:

1. Em **Administração › Módulos**, instale "Hotelaria".
2. Em **Configurações › Hotelaria**, ligue para a sua empresa.
3. Em **Hotelaria › Hotéis**, cadastre o hotel e escolha o número de WhatsApp dele.
4. Copie o endereço e o segredo que aparecem na aba **Conexão** e cole no sistema de reservas, ou num fluxo do n8n, do Make ou do Zapier.
5. Se o sistema manda a reserva num formato diferente, ensine na aba **Tradutor** onde está cada informação e confira o resultado antes de salvar.

Depois disso, o **painel do dia** (em Hotelaria) mostra quem chega, quem está hospedado e quem sai hoje, e quem atende vê a estadia do hóspede no bloco **Hospedagem** ao lado da conversa. A IA também sabe quando a pessoa está hospedada. Ela não promete quarto livre: quando o sistema do hotel não oferece consulta automática, diz que a recepção confirma e passa a conversa para a equipe.

As automações prontas nascem **desligadas**, para você revisar o texto antes de ligar.

Nada muda para quem não instala o módulo, e nada muda para as empresas que não ligam a hotelaria. Quem quiser ligar um sistema de hotel específico por código encontra o passo a passo em `docs/integracao/hotelaria-adaptadores.md`.
