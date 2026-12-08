---
impacto: capacidade_nova
secao: adicionado
titulo: "Testar proxy" prova a saída do número e mostra a cidade do IP
---

O cartão do proxy, em **Conexões**, ganhou o botão **Testar proxy**: ele faz a chamada de identidade duas vezes — direto e pelo proxy efetivo do número (próprio ou o padrão da empresa) — e mostra o IP observado. Quando os dois IPs são o mesmo, a verificação **reprova** com a frase "O tráfego não saiu pelo proxy", em vez de aceitar um proxy apenas configurado; proxy que não responde, que recusa a credencial e instalação que não alcança o serviço de eco também são ditas pelo nome. O resultado (IP, cidade/UF/país quando o eco os devolve, e o instante) fica guardado no canal, preso ao proxy medido: o cartão exibe a última saída medida sem chamar serviço nenhum ao abrir a tela, e a medição some quando o proxy muda. O eco padrão (`api.ipify.org`) devolve só o IP, e a tela diz "cidade não identificada" — nada é preenchido por dedução. Para ver a cidade, aponte `PROXY_ECHO_URL` (nova, opcional) para um eco que a devolva. O teste confere o destino do proxy como a conexão já confere, e o teste que passa entra na auditoria. Proxy `socks5` não é testável por este caminho e a tela diz isso; `http` e `https` são.
