---
impacto: capacidade_nova
secao: adicionado
titulo: "Testar proxy" prova a saída do número e mostra a cidade do IP
---

O cartão do proxy, em **Conexões**, ganhou o botão **Testar proxy**: ele faz a chamada de identidade duas vezes — direto e pelo proxy efetivo do número (próprio ou o padrão da empresa) — e mostra o IP observado. Quando os dois IPs são o mesmo, a verificação **reprova** com a frase "O tráfego não saiu pelo proxy", em vez de aceitar um proxy apenas configurado; proxy que não responde, que recusa a credencial e instalação que não alcança o serviço de eco também são ditas pelo nome. O mesmo teste resolve a **cidade do IP de saída** uma única vez, no clique, e guarda IP, cidade/UF/país e o instante no canal: o cartão passa a exibir a última saída medida sem chamar serviço nenhum ao abrir a tela. Cidade desconhecida aparece como "cidade não identificada" — nada é preenchido por dedução. Nenhum serviço pago é usado: o eco padrão é a faixa gratuita do ip-api e a instalação pode apontar o seu com `PROXY_ECHO_URL`. Proxy `socks5` não é testável por este caminho e a tela diz isso; `http` e `https` são.
