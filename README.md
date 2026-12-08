# Cantina SENAI — Pratos & Lanches

App web (PWA) da cantina do SENAI: cardápio com fotos e alérgenos, pedidos com
pagamento (PIX demonstrativo, débito e crédito), sistema de pontos, quatro mini
jogos, quiz interativo, cadastro com localização e área exclusiva dos seis
administradores.

O app funciona instalado como aplicativo e continua funcionando **offline**, porque
o Service Worker guarda os arquivos no aparelho.

## Como subir no GitHub Pages

1. Crie um repositório no GitHub e envie **todo o conteúdo desta pasta** para a
   raiz (o `index.html` precisa ficar na raiz, não dentro de uma subpasta).
2. No repositório, abra **Settings → Pages**.
3. Em **Source**, escolha **Deploy from a branch**, branch **main** e pasta **/(root)**.
4. Salve e espere alguns minutos. O endereço aparece em
   `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`.

Se preferir pelo terminal:

```bash
git init
git add .
git commit -m "Cantina SENAI"
git branch -M main
git remote add origin https://github.com/SEU-USUARIO/NOME-DO-REPOSITORIO.git
git push -u origin main
```

Depois é só ativar o Pages como nos passos 2 a 4.

## Estrutura

```
index.html                 página principal (cardápio, jogos, cadastro, carrinho)
app.js                     toda a lógica (pontos, pedidos, jogos, quiz, senhas)
sw.js                      Service Worker (cache offline)
manifest.json              configuração do PWA (nome, ícones, cores)
animata.css                animações da interface
campanha.html, ajuda.html  páginas de campanha e de ajuda
dados/                     cardápio, usuários, jogos e quiz em JSON
fontes/                    fonte Creato Display
icones/  img/              ícones do app e fotos dos pratos
manual-cantina-senai.pdf   manual técnico (28 páginas)
404.html  .nojekyll        apoio para o GitHub Pages
```

## Senhas dos administradores

O acesso administrativo é exclusivo de Amira Jamal, Cicero Neres, Isabella Araújo,
Sophia Roman, Júlia Fernandes e Raissa Silva. Cada uma cria a própria senha na
opção **“Primeiro acesso de Administrador”**; o nome precisa ser exatamente um dos
seis. As senhas ficam guardadas no navegador do aparelho, com hash SHA-256.

A tela de login mostra quem já criou senha naquele aparelho, permite **redefinir**
uma senha esquecida e **mostrar** a senha digitada para conferir.

## Observação

O PIX é ilustrativo: o QR Code e o código copia e cola são desenhados pelo próprio
app e não processam pagamento. A cobrança real acontece na cantina.
