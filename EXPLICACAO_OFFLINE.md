#  Como o app funciona offline (explicação fácil)

## Resumo em uma frase
Depois que você abre o app **uma vez com internet**, ele guarda uma cópia de si mesmo no celular — e passa a funcionar **sem internet**, mostrando o cardápio, as fotos e o mascote normalmente.

## Por que estava quebrado antes?
O app usa um "ajudante" escondido chamado **service worker** (um arquivinho `sw.js`). A função dele é **salvar uma cópia de tudo** (página, cardápio, fotos, mascote) na primeira visita, e servir essa cópia quando não tem internet.

O problema: o código antigo salvava tudo **de uma vez só, numa lista única**. Se **um único** item da lista falhasse (por exemplo, um link externo de internet que não respondesse), **a lista inteira** era descartada — e o celular ficava sem a cópia. Resultado: offline = **tela em branco**. 

## O que eu fiz para arrumar
Troquei o "salvar tudo de uma vez" por **salvar cada coisa separadamente**. Se um item falhar, os outros continuam salvos. Resumindo:

1.  **Cada parte do app é salva sozinha** (página, cardápio, fotos, mascote, os 3 links externos de estilo/fonte). Um problema num não derruba o resto.
2.  **O cardápio também é salvo no próprio celular** (`localStorage`) toda vez que você abre com internet — uma cópia extra de segurança.
3.  **Tem um cardápio de emergência embutido** no código, para o caso de o app nunca ter sido aberto com internet.

São **3 camadas de proteção**: cache do app + cópia local do cardápio + cardápio de emergência. Difícil ficar sem nada. 

## Na prática, para o usuário
- **1ª vez (com internet):** abre normal, o app se salva no celular.
- **Depois (com ou sem internet):** abre na hora, mostra cardápio + fotos + mascote. Mesmo em modo avião. 
- **No APK (Android):** o app instalado abre offline do mesmo jeito.

## Para quem sobe pro GitHub / gera o APK
- O arquivo que controla isso é o **`sw.js`** (versão do cache: `cantina-senai-v37`).
- Sempre que mudar o app (cardápio, fotos, mascote), suba o `sw.js` atualizado. Quem já tinha o app instalado recebe a cópia nova automaticamente na próxima abertura com internet.
- Não precisa mexer em nada mais — o offline é automático.

## Novidades da versão atual (v37)
Esta versão adiciona **4 sistemas novos** que também funcionam 100% offline:

1. **Sistema de pontos & desconto por fidelidade** — cada aluno tem uma carteira de pontos salva no próprio aparelho (`localStorage`, chave `cantina_pontos`). Os pontos vêm dos mini jogos, do Giro da Sorte e de cada pedido finalizado (10 pts por R$ 1 gasto em comidas). Marcos:
   - **10.000 pontos → 20% de desconto** nas comidas.
   - **50.000 pontos → 50% de desconto** nas comidas.
   - O desconto é aplicado só sobre o valor das comidas (nunca sobre a taxa de embalagem).

2. **Cadastro de usuário (estilo glassmorphism)** — tela de cadastro nova, com card de vidro fosco sobre fundo verde/floresta. A categoria principal é **Aluno** ou **Funcionário do SENAI**; quem escolhe "Funcionário do SENAI" responde a uma sub-pergunta: **"Cantina ou outra área?"** com um campo de texto logo abaixo. Quem se cadastra ganha **+500 pontos** de boas-vindas e entra logado direto.

3. **Pagamento no carrinho** — na hora de fechar o pedido o aluno escolhe a forma de pagamento: **PIX**, **Cartão de Crédito** ou **Cartão de Débito**. A escolha fica gravada no pedido (campo `formaPagamento`).

4. **Mini jogos aprimorados + Giro da Sorte** — os dois jogos antigos (Memória e Relâmpago) agora dão **muitos mais pontos** e cada ponto vai direto pra carteira do aluno. Novo 3º jogo: **Giro da Sorte**, uma roleta que pode ser girada **1 vez por dia** e dá de 50 a 1.000 pontos de bônus.

5. **Tipografia dos textos pequenos (v37)** — o corpo e os subtítulos agora usam uma **sans-serif limpa do sistema** (Segoe UI no Windows, system-ui/SF no Mac, Roboto no Android), com x-height alta, traços uniformes e entrelinha generosa — igual ao print de referência. Foram removidos o Lora (serifa via Google Fonts) e o Paris Forbel (serifa decorativa) do corpo, deixando o app **100% offline** (nenhuma fonte externa). Os **títulos continuam em Magic Retro** (serifada retrô da marca).

---
*Feito para a Cantina SENAI • app PWA offline*
