---
impacto: capacidade_nova
secao: adicionado
titulo: Automações — gatilho "Quando uma ligação feita não for atendida"
---

As Automações ganharam o gatilho "Quando uma ligação feita não for atendida".
Ele dispara quando um sistema de voz de fora do CRM ligou para um contato e
ninguém atendeu, e avisa o CRM por token de servidor em
`POST /api/v1/voice/ligacao-feita-nao-atendida` (telefone E.164, id da ligação
no sistema de voz e hora do fim). Com ele dá para mandar um "tentamos te ligar"
por mensagem, criar tarefa ou mover o negócio. O CRM acha o contato pelo
telefone e não cria ficha nova; contato bloqueado ou pessoal não dispara nada, e
o mesmo aviso repetido dispara uma vez só. A atualização cria um índice no
`event_log` para garantir isso. A opção aparece em toda instalação, e o editor
avisa, logo abaixo dela, que só dispara com um sistema de voz conectado.
Contribuição de @edgariamaguti.
