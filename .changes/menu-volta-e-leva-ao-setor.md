---
impacto: capacidade_nova
secao: adicionado
titulo: O menu de atendimento sem IA pode voltar depois do atendimento fechado e levar o cliente à fila de um setor
---

O menu de atendimento sem IA ganha duas escolhas, e quem já o usa não percebe mudança até fazê-las. Com `voltar_apos_fechamento: true` no bloco `menu_de_atendimento` das configurações da empresa, o cliente que escreve depois de o atendimento anterior ter sido fechado recebe o menu de novo, em vez de cair direto na conversa. E a opção do tipo `setor`, com o `sector_id` de um setor de atendimento, coloca a conversa na fila daquele setor: a equipe do setor a vê e quem estiver livre assume. Se o setor tiver sido apagado, ou o módulo Setores estiver desligado, o cliente segue para a fila de atendimento sem a troca de setor.
