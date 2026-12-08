---
impacto: capacidade_nova
secao: adicionado
titulo: Cliques pelo script do site passam a levar os cookies _fbc e _fbp do Pixel da Meta
---

Quando a página de destino já tem o Pixel da Meta instalado, o script público do site (`public/rastreio/v1.js`) agora lê os cookies `_fbc` e `_fbp` na hora de montar o destino do botão de WhatsApp (nos caminhos da Meta e de links rastreáveis, nunca nos cliques do Google e nunca quando `data-storage="none"` está ativo), valida o formato sem truncar valores — aceitando também o sufixo opcional da biblioteca de parâmetros da Meta (2 a 8 caracteres de `[A-Za-z0-9_-]`), mantido sem alteração — e os envia até o clique registrado pelo CRM. No casamento do código `[ref:]`, o `_fbc` do Pixel prevalece sobre o `fbc` remontado quando não há `fbclid` no clique ou quando corresponde ao mesmo `fbclid` (com ou sem o sufixo da biblioteca oficial; cookie antigo não sobrescreve um clique novo), e o `_fbp` segue junto no contato para enriquecer os eventos enviados à Conversions API da Meta. Para contatos restringidos (recusa de marketing, bloqueio, anonimização ou contato pessoal), nenhum dos dois identificadores novos sai (nem o `_fbp`, nem o `_fbc` vindo apenas do cookie sem `fbclid`), mantendo apenas o envio do `fbc` montado a partir do `fbclid` como antes. Origens deduzidas pelo horário do clique continuam sem gravar nenhum dos dois cookies.

Contribuição de @felipebarbosavasconcelos13-coder (#5391).
