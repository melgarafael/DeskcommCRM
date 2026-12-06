---
impacto: nada_mudou
secao: corrigido
titulo: A tela de Conexões não dispara mais uma checagem de saúde por canal a cada abertura
---
Abrir Canais › Conexões disparava uma chamada ao vivo ao WAHA **por canal conectado** — com várias conexões, isso virava vários round-trips simultâneos, e a tela demorava mais que o necessário para saír de "verificando", principalmente com o WAHA sob pressão. Agora essa checagem (só a da tela de Conexões; qualquer outro fluxo, como "Reconectar", continua lendo em tempo real) reaproveita uma leitura recente por 10 segundos, em vez de repetir a chamada ao WAHA toda vez que a tela abre ou atualiza. Nenhuma ação é necessária na atualização.
