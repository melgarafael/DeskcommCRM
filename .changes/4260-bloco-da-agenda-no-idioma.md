---
impacto: nada_mudou
secao: corrigido
titulo: O bloco de agenda do agente fala o idioma da organização
---
Com a organização em espanhol, o bloco residente de agenda do motor do agente — o ensino de "nunca confirme um horário sem checar" — chegava ao prompt em português. Ele é o único bloco montado ramo a ramo conforme as ferramentas de agenda do agente, então não cabia numa entrada do dicionário e ficava sempre na língua da chave. O modelo lia uma instrução em português no meio de uma conversa em espanhol e podia derivar de volta ao português, o mesmo atrito que a #4260 descreve.

Agora cada trecho fixo do bloco passa pelo dicionário no idioma da organização. Os nomes das ferramentas continuam iguais em qualquer idioma, e a conjunção entre eles (o "ou" virando "o") acompanha o idioma do turno. Em português o texto continua idêntico ao de antes, byte a byte. Nenhuma configuração é necessária.

Contribuição de @webtecnica (#4260).
