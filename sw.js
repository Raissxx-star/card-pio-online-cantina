/* Service Worker - Cantina SENAI (v38)
 * Faz o app funcionar 100% offline e permite instalação como PWA / APK (TWA).
 *
 * v38:
 *  - Tipografia sans-serif mais limpa e legível nas letras pequenas e pedidos
 *    (títulos principais preservados em Magic Retro embutida em base64).
 *  - Sistema de pontos corrigido (10.000 pts = 20% off; 50.000 pts = 50% off)
 *    com extrato recente e integração aos 4 mini jogos + Quiz Interativo.
 *  - Mini jogos aprimorados: Memória com 3 dificuldades + combo, Relâmpago 60s
 *    com multiplicador de sequência, Giro da Sorte com roleta SVG rotulada e
 *    novo jogo Monte o Combo.
 *  - Pagamento completo no carrinho: PIX (QR Code SVG + copia e cola), Cartão
 *    de Crédito e Cartão de Débito com bandeira e detalhes no pedido.
 *  - Cadastro glassmorphism com categoria Aluno / Funcionário do SENAI e
 *    sub-pergunta condicional "Cantina ou outra área?".
 *  - Manual técnico completo em PDF/HTML e passo a passo offline incluídos no cache.
 */
const CACHE = "cantina-senai-v47";

const CORE = [
  "./",
  "./index.html",
  "./campanha.html",
  "./ajuda.html",
  "./manual-cantina-senai.html",
  "./manifest.json",
  "./animata.css",
  "./app.js",
  "./sw.js",
  "./dados/cardapio.json",
  "./dados/usuarios.json",
  "./dados/quiz.json",
  "./dados/jogos.json",
  "./fontes/CreatoDisplay-Regular.woff",
  "./fontes/CreatoDisplay-Medium.woff",
  "./fontes/CreatoDisplay-Bold.woff",
  "./fontes/CreatoDisplay-ExtraBold.woff"
];

const IMGS = [
  "./img/comercial-bisteca.jpg", "./img/comercial-calabresa.jpg",
  "./img/comercial-contrafile.jpg", "./img/comercial-frango.jpg",
  "./img/comercial-linguica.jpg", "./img/comercial-omelete.jpg",
  "./img/pao-manteiga.jpg", "./img/pao-ovo.jpg", "./img/pao-requeijao.jpg",
  "./img/pao-ovo-salada.jpg", "./img/comercial-amigao.jpg", "./img/comercial-strogonoff.jpg",
  "./img/pao-manteiga-requeijao.jpg", "./img/x-salada.jpg", "./img/queijo-quente-tomate.jpg",
  "./img/misto-quente.jpg", "./img/bauru.jpg", "./img/x-salada-egg.jpg", "./img/x-bacon.jpg",
  "./img/queijo-quente.jpg", "./img/americano.jpg", "./img/hamburguer.jpg",
  "./img/x-burguer.jpg", "./img/x-egg.jpg", "./img/calabresa-queijo.jpg",
  "./img/calabresa-queijo-salada.jpg", "./img/pao-manteiga-chapa.jpg", "./img/file-frango.jpg",
  "./img/salada-frango.jpg", "./img/calabresa.jpg", "./img/comercial-parmegiana.jpg",
  "./img/mascote/juninho-hold.png", "./img/mascote/juninho-wave.png"
];

const ICONES = [
  "./icones/icon-192.png", "./icones/icon-512.png", "./icones/icon-maskable-512.png",
  "./icones/apple-touch-icon.png", "./icones/favicon-32.png", "./icones/favicon.ico",
  "./icones/logo-64.png"
];

const CDNS = [
  "https://cdn.tailwindcss.com",
  "https://code.jquery.com/jquery-3.7.1.min.js"
];

/* 1) INSTALL — Pré-cache não-atômico: falha em 1 arquivo não cancela o cache inteiro */
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const jobs = [
      ...CORE.map((url) => cache.add(url).catch(() => {})),
      ...IMGS.map((url) => cache.add(url).catch(() => {})),
      ...ICONES.map((url) => cache.add(url).catch(() => {})),
      ...CDNS.map((url) => cache.add(new Request(url, { mode: "no-cors" })).catch(() => {}))
    ];
    await Promise.all(jobs);
    await self.skipWaiting();
  })());
});

/* 2) ACTIVATE — Remove caches de versões anteriores automaticamente */
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* Mensagem para assumir controle imediato após atualização */
self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

/* 3) FETCH — Estratégias por tipo de recurso */
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  /* API das senhas: sempre vai à rede (o app tem cópia local para offline) */
  if (url.pathname.indexOf("/api/") === 0) return;

  /* A) Navegação HTML: network-first com fallback para cache / index.html */
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE).then((c) => c.put(req, clone)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match(req).then((c) => c || caches.match("./index.html")))
    );
    return;
  }

  /* B) Cross-origin (CDNs): cache-first */
  if (url.origin !== self.location.origin) {
    event.respondWith(
      caches.match(req).then((cached) =>
        cached || fetch(req).then((resp) => {
          const clone = resp.clone();
          caches.open(CACHE).then((c) => c.put(req, clone)).catch(() => {});
          return resp;
        }).catch(() => cached)
      )
    );
    return;
  }

  /* C) Dados JSON: network-first, fallback para cache offline */
  if (url.pathname.endsWith(".json")) {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE).then((c) => c.put(req, clone)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  /* D) Demais arquivos same-origin (JS/CSS/imagens/ícones): stale-while-revalidate */
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((resp) => {
          if (resp && resp.status === 200 && (resp.type === "basic" || resp.type === "cors")) {
            const clone = resp.clone();
            caches.open(CACHE).then((c) => c.put(req, clone)).catch(() => {});
          }
          return resp;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
