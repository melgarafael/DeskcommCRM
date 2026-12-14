---
impacto: nada_mudou
secao: corrigido
titulo: Trocar o setor não desliga mais a "IA com o dono" — cada módulo grava só a própria chave do metadata
---

Vários módulos gravavam `conversations.metadata` inteiro: liam o objeto, mudavam a própria chave e regravavam o objeto completo. Quando duas escritas se cruzavam entre a leitura e a gravação, a última apagava a chave da outra. O caso medido na #6122: ao ligar a "IA com o dono" e, logo depois, trocar o setor da conversa, a chave `ai_com_dono` sumia — a rota confirmava o modo ligado e a conversa seguia com dono, então o modo ficava desligado sem ninguém ter desligado. O mesmo podia acontecer ao contrário, com a troca de setor desfeita pela escrita do modo.

Agora a escrita parcial tem um caminho só, a função `fn_conversation_patch`: ela grava apenas as chaves que o módulo nomeia, remove apenas as que ele nomeia e leva junto as colunas que andam com a chave (`sector_id`, `bot_silenced_until`) na mesma instrução. Nada de cópia do resto do jsonb sai do módulo, então não há objeto antigo para trazer de volta. A limpeza do setor na devolução ao automático mantém a condição sobre o setor lido, agora dentro da própria escrita. Nesta fatia entraram a rota "IA com o dono" e o setor (com a limpeza); menu, ouvidoria, handoff técnico e retomada seguem com a escrita antiga até a próxima.

Contribuição de @webtecnica, a partir da issue #6122.
