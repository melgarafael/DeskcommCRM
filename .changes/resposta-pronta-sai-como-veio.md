---
impacto: capacidade_nova
secao: adicionado
titulo: Resposta montada pelo sistema da empresa sai no WhatsApp igual ao original, com a imagem
---

Quando uma ferramenta de um servidor MCP externo devolve a resposta já montada (mensagem e imagem), o agente envia a mensagem inteira, sem resumir nem partir em bolhas, e a imagem logo depois. Antes a IA reescrevia o texto e a imagem não saía. A mesma resposta não é enviada duas vezes na conversa, a não ser que o cliente peça. Se a imagem vencer ou falhar, o texto sai sozinho e o motivo fica no log, sem o endereço do arquivo.

Se o cliente pedir o detalhe dos valores e a mesma consulta trouxer esse detalhe em texto, o agente pode responder com ele. Valor que não veio do sistema continua barrado.

Para usar, abra o agente e troque a marca da ferramenta do servidor externo de "Leitura" para "Resposta pronta". Sem essa marca, nada muda.
