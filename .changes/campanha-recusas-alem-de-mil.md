---
impacto: nada_mudou
secao: corrigido
titulo: Quem desligou o marketing no WhatsApp fica fora da campanha, por mais recusas que a empresa tenha
---

Quando alguém desliga o marketing da sua empresa no próprio WhatsApp, o envio seguinte de campanha falha com o código 131050, e essa pessoa passa a ficar fora das próximas campanhas no número oficial. A lista dessas recusas era lida de uma vez só, e o banco devolve no máximo mil linhas por leitura: numa empresa com mais de mil recusas, quem ficava depois da milésima voltava a receber campanha, sem aviso. Agora a lista é lida inteira, página por página, e se alguma página falhar a campanha não é preparada, em vez de sair para quem recusou. Não há nada a fazer.

Achado na triagem do PR #6874, de @samirhvbr.
