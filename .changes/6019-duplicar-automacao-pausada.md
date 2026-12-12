---
impacto: capacidade_nova
secao: adicionado
titulo: O cartão da automação ganhou "Duplicar", e a cópia nasce pausada
---

O cartão de cada regra, na aba Automações de Webhooks, passou a ter o botão **Duplicar**, ao lado de Editar. Ele cria na mesma empresa uma regra chamada `<nome da original> (cópia)` com o mesmo gatilho, a mesma configuração de gatilho, as mesmas condições e as mesmas ações — e nada além disso.

A cópia nasce **pausada**, com o contador de execuções zerado e sem data da última execução. É o estado que se espera de uma regra recém-criada: quem duplica uma automação que dispara sozinha quer uma base para ajustar, não uma segunda regra ligada disparando junto com a primeira. O selo do cartão já mostra "Pausada", e o aviso na tela diz que a cópia nasceu pausada.

As ações são copiadas como estão gravadas, inclusive o segredo do `call_webhook`, que continua cifrado — a cópia não reabre nem regrava esse segredo. O nome cabe no limite de 120 caracteres: quando o nome da original é longo, o sufixo " (cópia)" é preservado.

Quem tem papel de gerente ou acima pode duplicar; a regra de outra empresa responde como inexistente, e a duplicação fica registrada na auditoria com o id da regra de origem e o da cópia.

Crédito: @webtecnica, no #6019.
