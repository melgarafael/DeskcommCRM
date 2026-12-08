---
impacto: capacidade_nova
secao: adicionado
titulo: Cliques pelo script do site passam a levar os cookies _fbc e _fbp do Pixel da Meta
---

Quando a página de destino já tem o Pixel da Meta instalado, o script público do site (`public/rastreio/v1.js`) agora lê os cookies `_fbc` e `_fbp` na hora de montar o destino do botão de WhatsApp (nos caminhos da Meta e de links rastreáveis, nunca nos cliques do Google e nunca quando `data-storage="none"` está ativo), valida o formato sem truncar valores e os envia até o clique registrado pelo CRM. No casamento do código `[ref:]`, o `_fbc` do Pixel prevalece sobre o `fbc` remontado quando não há `fbclid` no clique ou quando corresponde ao mesmo `fbclid` (cookie antigo não sobrescreve um clique novo), e o `_fbp` segue junto no contato para enriquecer os eventos enviados à Conversions API da Meta, exceto para contatos restringidos (recusa de marketing, bloqueio, anonimização ou contato pessoal). Origens deduzidas pelo horário do clique continuam sem gravar nenhum dos dois cookies.

Contribuição de @felipebarbosavasconcelos13-coder (#5391).
