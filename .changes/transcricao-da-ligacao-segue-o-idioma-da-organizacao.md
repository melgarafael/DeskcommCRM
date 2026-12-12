---
impacto: nada_mudou
secao: corrigido
titulo: Transcrição da ligação segue o idioma da organização em vez de fixar português
---

A transcrição das ligações do agente de voz mandava `language: "pt"` fixo para o Whisper. Fixar o idioma está certo — sem isso o modelo re-detecta a cada trecho e troca de idioma no meio da ligação —, mas o valor estava errado: numa organização configurada em espanhol ou inglês a fala do cliente era transcrita como se fosse português.

O idioma agora é o **ativo da organização** (`organizations.locale`), o mesmo que o agente de texto e os avisos já usam, reduzido ao código ISO-639-1 que o Whisper espera (`pt-BR` → `pt`, `es-*` → `es`, `en-*` → `en`). Locale vazio, nulo ou desconhecido continua em português, e o modelo segue `whisper-1` — nada de detecção automática por trecho (#6030).

Quem já roda em português não vê diferença nenhuma; organização em espanhol ou inglês passa a ter a ligação transcrita no idioma em que a conversa acontece.
