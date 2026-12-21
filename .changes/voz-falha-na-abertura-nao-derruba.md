---
impacto: nada_mudou
secao: corrigido
titulo: Falha ao conectar a voz não derruba mais as outras ligações
---

Quando a conexão com a IA de voz demorava mais de 2 segundos para abrir, o Asterisk desligava a chamada e o `voice-agent` caía, levando junto as ligações em andamento. Agora a linha recebe silêncio enquanto a sessão abre, e uma falha encerra só a ligação dela. Uma sessão recusada (chave errada ou sem acesso ao modelo) também passa a encerrar a chamada na hora.

Contribuição de @lzandonadi (#6796).
