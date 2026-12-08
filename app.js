/* ============================================================
   Cantina SENAI - app.js
   Lógica do app (JavaScript + jQuery).
   - Dados em JSON (cardapio / usuarios / quiz / jogos) + fallback offline
   - Cadastro (Aluno / Funcionário SENAI) + Perfil do Usuário (foto, @usuario)
   - Acesso exclusivo dos 6 administradores e criadores autorizados
   - Sistema de pontos (10.000 = 20% / 50.000 = 50% de desconto nas comidas)
   - 4 mini jogos + Quiz Interativo
   - Pagamento: PIX, Cartão de Crédito e Cartão de Débito
   ============================================================ */
(function ($) {
  "use strict";

  /* ============ ESTADO GLOBAL ============ */
  const State = {
    cardapio: null,
    usuarios: null,
    quiz: null,
    quizJogo: null,
    jogos: null,
    jogoState: null,
    currentUser: null,
    carrinho: [],
    pedidos: [],
    alergias: [],
    prefs: "",
    filtro: "todos",
    estoque: {},
    config: { nomeCantina: "Cantina SENAI", horarios: "Seg–Sex: 7h às 22h" },
    logs: [],
    pagamento: { forma: "pix", bandeira: "visa", parcelas: "1" },
    painelAba: "perfil",
    memoriaDificuldade: "normal"
  };

  /* Administradores e criadores autorizados (somente estes têm acesso) */
  const ADMINS_AUTORIZADOS = ["Amira Jamal", "Cicero Neres", "Isabella Araújo", "Sophia Roman", "Júlia Fernandes", "Raissa Silva"];

  /* ============ PERSISTÊNCIA (localStorage) ============ */
  const LS = {
    get(key, def) {
      try { const v = localStorage.getItem("cantina_" + key); return v === null ? def : JSON.parse(v); }
      catch (e) { return def; }
    },
    set(key, val) { try { localStorage.setItem("cantina_" + key, JSON.stringify(val)); } catch (e) {} }
  };

  /* ============ SENHAS DOS ADMINISTRADORES (guardadas à parte) ============
     Ficam em cantina_admins para não se perderem se a lista de usuários for
     reescrita por outra versão do app. */
  function adminsSalvos() {
    const lista = LS.get("admins", []);
    return Array.isArray(lista) ? lista.filter(a => a && a.nome && (a.senha || a.senhaHash)) : [];
  }
  function guardarAdmins(lista) {
    try {
      localStorage.setItem("cantina_admins", JSON.stringify(lista));
      const teste = JSON.parse(localStorage.getItem("cantina_admins") || "[]");
      return Array.isArray(teste) && teste.length === lista.length;
    } catch (e) { return false; }
  }
  function adminSalvo(nome) {
    return adminsSalvos().find(a => normalizarNome(a.nome) === normalizarNome(nome)) || null;
  }

  /* ============ API NA NUVEM (senhas dos administradores) ============
     O servidor guarda as senhas com bcrypt no banco MySQL. No aparelho fica
     só um hash SHA-256, usado para entrar quando não há internet. */
  const API_BASE = String(window.CANTINA_API_BASE || "").replace(/\/+$/, "");
  /* No pacote do GitHub a nuvem fica desligada (window.CANTINA_USAR_NUVEM = false):
     a senha é guardada no aparelho, sem tentativas de rede. */
  const USAR_NUVEM = window.CANTINA_USAR_NUVEM !== false;
  async function apiAdmins(rota, corpo) {
    if (!USAR_NUVEM) return { ok: false, status: 0, rede: true, bloqueada: true, data: {}, erro: "Nuvem desligada neste pacote." };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const r = await fetch(API_BASE + "/api/admins/" + rota, {
        method: corpo ? "POST" : "GET",
        headers: corpo ? { "Content-Type": "application/json" } : undefined,
        body: corpo ? JSON.stringify(corpo) : undefined,
        signal: ctrl.signal,
        cache: "no-store"
      });
      const data = await r.json().catch(() => ({}));
      /* Resposta do gateway ("Unauthorized") = site privado: a API não responde.
         Nesse caso o app segue com a cópia local, sem parecer erro de senha. */
      const bloqueada = !r.ok && !data.erro;
      if (bloqueada) return { ok: false, status: r.status, bloqueada: true, rede: true, data, erro: "A nuvem está restrita (site privado)." };
      return { ok: r.ok && data.ok !== false, status: r.status, data, erro: data.erro };
    } catch (e) {
      return { ok: false, status: 0, rede: true, erro: "Sem conexão com a nuvem." };
    } finally { clearTimeout(timer); }
  }
  async function hashSenha(s) {
    const txt = "cantina-senai:" + String(s || "");
    try {
      if (window.crypto && crypto.subtle) {
        const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(txt));
        return "sha256:" + Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
      }
    } catch (e) { /* segue para o hash simples */ }
    let h = 5381;
    for (let i = 0; i < txt.length; i++) h = ((h * 33) ^ txt.charCodeAt(i)) >>> 0;
    return "djb2:" + h.toString(16);
  }
  function guardarAdminLocal(nome, senhaHash, id, origem) {
    const lista = adminsSalvos().filter(a => normalizarNome(a.nome) !== normalizarNome(nome));
    lista.push({ id: id || "adm" + Date.now().toString(36), nome, senhaHash, criadoEm: new Date().toISOString(), origem: origem || "nuvem" });
    return guardarAdmins(lista);
  }
  function montarUsuarioAdmin(nomeOficial, senha, id) {
    const slug = normalizarNome(nomeOficial).replace(/[^a-z0-9]+/g, ".");
    return { id: id || "adm" + Date.now().toString(36), papel: "administrador", nome: nomeOficial,
      email: slug + "@senai", senha, cargo: "Administrador e Criador", localizacao: "SENAI - Direção",
      criadoEm: new Date().toISOString() };
  }
  function sincronizarAdmins() {
    const lista = adminsSalvos();
    let extras = LS.get("usuariosExtra", []);
    if (!Array.isArray(extras)) extras = [];
    let mudou = false;
    lista.forEach(a => {
      const existe = (State.usuarios.usuarios || []).some(u => u.papel === "administrador" && normalizarNome(u.nome) === normalizarNome(a.nome));
      if (!existe) {
        const u = montarUsuarioAdmin(a.nome, a.senha, a.id);
        State.usuarios.usuarios.push(u);
        if (!extras.some(x => x.id === u.id)) extras.push(u);
        mudou = true;
      }
    });
    extras.forEach(x => {
      if (x && x.papel === "administrador" && x.senha && !lista.some(a => normalizarNome(a.nome) === normalizarNome(x.nome))) {
        lista.push({ id: x.id, nome: x.nome, senha: x.senha, criadoEm: x.criadoEm || new Date().toISOString() });
        mudou = true;
      }
    });
    if (mudou) { guardarAdmins(lista); LS.set("usuariosExtra", extras); }
  }

  /* ============ UTILIDADES ============ */
  const fmt = (v) => "R$ " + Number(v).toFixed(2).replace(".", ",");
  const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const toast = (msg, ms = 2400) => {
    $("#toast").text(msg).removeClass("hidden");
    clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(() => $("#toast").addClass("hidden"), ms);
  };
  const log = (acao, detalhe = "") => {
    const entry = { ts: new Date().toISOString(), user: State.currentUser ? State.currentUser.nome : "visitante", papel: State.currentUser ? State.currentUser.papel : "visitante", acao, detalhe };
    State.logs.unshift(entry);
    State.logs = State.logs.slice(0, 120);
    LS.set("logs", State.logs);
  };
  const papelNome = (id) => { const p = (State.usuarios.papeis || []).find(x => x.id === id); return p ? p.nome : id; };
  const papelObj = (id) => (State.usuarios.papeis || []).find(x => x.id === id) || { icone: "", cor: "#6B1220", descricao: "" };
  const catObj = (id) => (State.cardapio.categorias || []).find(c => c.id === id) || { icone: "", nome: id };
  const itemById = (id) => State.cardapio.itens.find(i => i.id === id);
  const disponivel = (id) => State.estoque[id] !== false;
  const temAlergia = (item) => (item.alergias || []).some(a => State.alergias.includes(a));

  /* normaliza nome (sem acento, minúsculo, espaços únicos) */
  const normalizarNome = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const ehAdminAutorizado = (nome) => ADMINS_AUTORIZADOS.some(a => normalizarNome(a) === normalizarNome(nome));
  const iniciais = (nome) => String(nome || "?").trim().split(/\s+/).map(p => p.charAt(0)).slice(0, 2).join("").toUpperCase();
  const primeiroNome = (nome) => String(nome || "").trim().split(/\s+/)[0] || "";

  const ALERGENOS = [
    { id: "gluten", nome: "Glúten", icone: "" },
    { id: "leite", nome: "Leite / Lactose", icone: "" },
    { id: "ovo", nome: "Ovo", icone: "" },
    { id: "calabresa", nome: "Calabresa / Embutidos", icone: "" },
    { id: "frutose", nome: "Frutas", icone: "" },
    { id: "corantes", nome: "Corantes / Açúcar", icone: "" }
  ];

  /* ============ SISTEMA DE PONTOS & DESCONTOS ============
     10.000 pontos -> 20% de desconto nas comidas
     50.000 pontos -> 50% de desconto nas comidas */
  const PONTOS_FAIXAS = [
    { min: 0,     pct: 0,  label: "Sem desconto ainda" },
    { min: 10000, pct: 20, label: "20% de desconto nas comidas" },
    { min: 50000, pct: 50, label: "50% de desconto nas comidas" }
  ];
  const PONTOS_POR_REAL = 10;

  const pontosFormatar = (n) => Number(n || 0).toLocaleString("pt-BR");

  function getPontos(userId) {
    const todos = LS.get("pontos", {});
    const uid = userId || (State.currentUser && State.currentUser.id);
    if (!uid) return 0;
    return (todos[uid] && todos[uid].total) || 0;
  }
  function getExtrato(userId) {
    const todos = LS.get("pontos", {});
    const uid = userId || (State.currentUser && State.currentUser.id);
    return (uid && todos[uid] && todos[uid].log) || [];
  }
  function _pontosConta(uid) {
    const todos = LS.get("pontos", {});
    if (!todos[uid]) todos[uid] = { total: 0, log: [] };
    return { todos, conta: todos[uid] };
  }
  function ganharPontos(qtd, acao) {
    if (!State.currentUser) return 0;
    qtd = Math.max(0, Math.floor(qtd));
    if (!qtd) return 0;
    const uid = State.currentUser.id;
    const { todos, conta } = _pontosConta(uid);
    const antes = conta.total;
    conta.total = antes + qtd;
    conta.log.unshift({ ts: new Date().toISOString(), acao: acao || "bônus", qtd, total: conta.total });
    conta.log = conta.log.slice(0, 60);
    LS.set("pontos", todos);
    PONTOS_FAIXAS.forEach(f => {
      if (f.pct > 0 && antes < f.min && conta.total >= f.min) {
        toast("Marco desbloqueado: " + f.label + "!", 4200);
      }
    });
    renderCarteiraJogos();
    return conta.total;
  }
  /* Corrigido: a próxima meta é sempre o menor marco acima do saldo atual */
  function getDesconto(pontos) {
    pontos = pontos == null ? getPontos() : pontos;
    const faixa = PONTOS_FAIXAS.slice().reverse().find(f => pontos >= f.min) || PONTOS_FAIXAS[0];
    const proximo = PONTOS_FAIXAS.find(f => f.min > pontos) || null;
    return {
      pct: faixa.pct,
      label: faixa.label,
      proximoMarco: proximo ? proximo.min : null,
      falta: proximo ? (proximo.min - pontos) : 0,
      proximoPct: proximo ? proximo.pct : null
    };
  }

  /* ============ PERFIL DO USUÁRIO (foto + @usuario) ============ */
  function getPerfil(uid) {
    const id = uid || (State.currentUser && State.currentUser.id);
    if (!id) return {};
    return LS.get("perfil_" + id, {}) || {};
  }
  function setPerfil(patch) {
    if (!State.currentUser) return;
    const atual = getPerfil();
    const novo = $.extend({}, atual, patch);
    LS.set("perfil_" + State.currentUser.id, novo);
    return novo;
  }
  function avatarHTML(user, size, extraClasse) {
    const u = user || State.currentUser;
    if (!u) return "";
    const perfil = getPerfil(u.id);
    const cls = extraClasse || "";
    if (perfil.foto) {
      return `<img src="${perfil.foto}" alt="Foto de ${escapeHtml(u.nome)}" class="w-full h-full object-cover ${cls}" />`;
    }
    return `<span class="w-full h-full flex items-center justify-center font-bold ${cls}" style="font-size:${size || 14}px">${escapeHtml(iniciais(u.nome))}</span>`;
  }
  function nomeExibicao(user) {
    const u = user || State.currentUser;
    if (!u) return "";
    const perfil = getPerfil(u.id);
    return perfil.usuario ? perfil.usuario : u.nome;
  }
  function renderNavPerfil() {
    const $btn = $("#btn-nav-perfil");
    if (!$btn.length) return;
    if (State.currentUser) {
      const perfil = getPerfil();
      $("#nav-perfil-avatar").html(avatarHTML(State.currentUser, 11)).removeClass("bg-wine text-cream-light").addClass("bg-gold/30");
      $("#nav-perfil-txt").text(perfil.usuario || primeiroNome(State.currentUser.nome));
      $btn.attr("title", "Abrir Meu Perfil");
      $("#nav-link-conta").text("Meu Perfil");
      $("#nav-mobile-conta").text("Meu Perfil");
    } else {
      $("#nav-perfil-avatar").html('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>').addClass("bg-wine text-cream-light").removeClass("bg-gold/30");
      $("#nav-perfil-txt").text("Perfil / Entrar");
      $btn.attr("title", "Entrar ou criar conta");
      $("#nav-link-conta").text("Cadastro");
      $("#nav-mobile-conta").text("Cadastro / Perfil");
    }
  }

  /* ============ CARREGAR DADOS (JSON) ============ */
  const quizValido = (q) => q && Array.isArray(q.modos) && q.modos.length && q.modos.every(m => m && Array.isArray(m.perguntas));
  const jogosValido = (j) => j && Array.isArray(j.jogos) && Array.isArray(j.condicoes);
  const cardapioValido = (c) => c && Array.isArray(c.itens) && Array.isArray(c.categorias);
  const usuariosValido = (u) => u && Array.isArray(u.usuarios) && Array.isArray(u.papeis);

  async function carregarDados() {
    const tentar = async (url, valido, fallbackKey, fallbackWin, set) => {
      try {
        const r = await fetch(url, { cache: "no-store" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const data = await r.json();
        if (!valido(data)) throw new Error("estrutura inválida");
        LS.set(fallbackKey, data);
        set(data);
        return true;
      } catch (e) {
        const cached = LS.get(fallbackKey, null);
        const data = (cached && valido(cached)) ? cached : $.extend(true, {}, fallbackWin);
        set(data);
        console.warn(url + " não pôde ser carregado do servidor; usando cache local/fallback.", e);
        return false;
      }
    };
    await Promise.all([
      tentar("dados/cardapio.json", cardapioValido, "cardapio_cache", window.CARDAPIO_FALLBACK, (d) => State.cardapio = d),
      tentar("dados/usuarios.json", usuariosValido, "usuarios_cache", window.USUARIOS_FALLBACK, (d) => State.usuarios = d),
      tentar("dados/quiz.json", quizValido, "quiz_cache", window.QUIZ_FALLBACK, (d) => State.quiz = d),
      tentar("dados/jogos.json", jogosValido, "jogos_cache", window.JOGOS_FALLBACK, (d) => State.jogos = d)
    ]);
    State.pedidos = LS.get("pedidos", []);
    State.alergias = LS.get("alergias", []);
    State.prefs = LS.get("prefs", "");
    State.estoque = LS.get("estoque", {});
    State.config = LS.get("config", { nomeCantina: "Cantina SENAI", horarios: "Seg–Sex: 7h às 22h" });
    State.logs = LS.get("logs", []);
    const extraUsers = LS.get("usuariosExtra", []);
    State.usuarios.usuarios = (State.usuarios.usuarios || []).concat(extraUsers);
    sincronizarAdmins();
    const editCard = LS.get("cardapioEdit", {});
    State.cardapio.itens = State.cardapio.itens
      .map(it => editCard[it.id] ? $.extend({}, it, editCard[it.id]) : it)
      .filter(it => !(editCard[it.id] && editCard[it.id].removido));
    const novos = LS.get("cardapioNovos", []);
    State.cardapio.itens = State.cardapio.itens.concat(novos.filter(it => !(editCard[it.id] && editCard[it.id].removido)));
    const sessao = LS.get("sessao", null);
    if (sessao) State.currentUser = (State.usuarios.usuarios || []).find(u => u.id === sessao.id) || null;
  }

  /* ============ RENDER: faixa de categorias ============ */
  function iconeCategoria(id, tam) {
    const s = tam || 22;
    const base = `width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"`;
    const desenhos = {
      lanches: `<path d="M4 10.5a8 8 0 0 1 16 0z"/><path d="M4 13.5h16"/><path d="M5.5 17h13a2 2 0 0 1-2 3.2h-9A2 2 0 0 1 5.5 17z"/>`,
      refeicoes: `<path d="M6 3v6.5a2.2 2.2 0 0 0 4.4 0V3"/><path d="M8.2 11.7V21"/><path d="M17.4 3c1.9 2.4 1.9 6.2 0 8.6V21"/>`,
      bebidas: `<path d="M6 4h12l-1.4 15a2 2 0 0 1-2 1.9H9.4a2 2 0 0 1-2-1.9z"/><path d="M6.5 9h11"/>`,
      sobremesas: `<path d="M5 12a7 7 0 0 1 14 0z"/><path d="M4 15h16"/><path d="M6 18h12"/>`,
      salgados: `<path d="M4 15c0-4.4 3.6-8 8-8s8 3.6 8 8z"/><path d="M8 15v2M12 15v3M16 15v2"/>`,
      combos: `<path d="M4 8l8-4 8 4-8 4z"/><path d="M4 8v8l8 4 8-4V8"/><path d="M12 12v8"/>`
    };
    return `<svg ${base} aria-hidden="true">${desenhos[id] || desenhos.lanches}</svg>`;
  }

  function renderCategoriasStrip() {
    const cats = (State.cardapio.categorias || []).slice().sort((a, b) => a.ordem - b.ordem);
    const html = cats.map(c => `
      <button class="shrink-0 snap-start flex flex-col items-center justify-center gap-1.5 py-3 px-4 rounded-2xl border border-cream-sand bg-cream-light hover:bg-cream-dark transition sm:w-full sm:rounded-none sm:border-0 sm:bg-transparent sm:px-2 sm:py-4" data-filtro-cat="${c.id}">
        <span class="text-wine">${c.icone ? `<span class="text-xl sm:text-2xl">${c.icone}</span>` : iconeCategoria(c.id, 22)}</span>
        <span class="text-[10px] sm:text-xs font-semibold text-ink-soft smallcaps whitespace-nowrap">${c.nome}</span>
      </button>`).join("");
    $("#categorias-strip > div").html(html);
    $("#categorias-strip > div").toggleClass("justify-center", cats.length <= 3);
  }

  /* ============ RENDER: filtros (pills) ============ */
  function renderFiltros() {
    const cats = [{ id: "todos", nome: "Todos", icone: "" }]
      .concat((State.cardapio.categorias || []).slice().sort((a, b) => a.ordem - b.ordem));
    const html = cats.map(c => `
      <button class="btn-filtro btn shrink-0 snap-start px-4 py-2 rounded-full text-sm font-medium border whitespace-nowrap ${State.filtro === c.id ? "pill-active border-transparent" : "bg-cream-light border-cream-sand text-ink hover:bg-cream-dark"}" data-filtro="${c.id}">
        <span class="mr-1">${c.icone}</span>${c.nome}
      </button>`).join("");
    $("#filtros").html(html);
  }

  /* ============ RENDER: grid de produtos (títulos em Creato Display) ============ */
  function renderGridProdutos() {
    const itens = State.cardapio.itens.filter(i => State.filtro === "todos" || i.categoria === State.filtro);
    if (!itens.length) {
      $("#grid-produtos").html(`<div class="col-span-full text-center text-ink-soft py-10">Nenhum item nesta categoria.</div>`);
      return;
    }
    const html = itens.map(i => {
      const disp = disponivel(i.id);
      const alerg = temAlergia(i);
      const alergLbl = (i.alergias || []).length
        ? `<span class="hidden sm:inline-flex items-center gap-1 text-[10px] text-ink-soft mt-1">contém: ${(i.alergias || []).join(", ")}</span>` : "";
      const cat = catObj(i.categoria);
      return `
        <article class="card-hover cursor-pointer bg-cream-light rounded-xl border border-cream-sand overflow-hidden flex flex-col ${alerg ? "alergia-atencao" : ""} ${!disp ? "alergia-bloq" : ""}" data-id="${i.id}" title="Toque para detalhes e observação">
          <div class="relative h-24 sm:h-36 bg-gradient-to-br from-cream-sand to-cream-dark flex items-center justify-center overflow-hidden">
            <span class="text-4xl sm:text-6xl">${i.emoji || ""}</span>
            <span class="absolute inset-0 flex items-center justify-center text-wine/20">${i.emoji ? "" : iconeCategoria(cat.id, 46)}</span>
            ${i.imagem ? `<img src="${i.imagem}" alt="${escapeHtml(i.nome)}" class="absolute inset-0 w-full h-full object-cover" loading="lazy" onerror="this.remove()"/>` : ``}
            <span class="absolute top-1.5 left-1.5 text-[9px] sm:text-[10px] font-semibold smallcaps text-wine bg-cream-light/85 px-1.5 sm:px-2 py-0.5 rounded-full">${cat.nome}</span>
            <button class="btn-detalhes hidden sm:inline-flex absolute bottom-2 right-2 bg-ink/60 text-cream-light text-[10px] px-2 py-1 rounded-md hover:bg-ink/80" data-id="${i.id}">Detalhes / Obs</button>
          </div>
          <div class="p-2.5 sm:p-3.5 flex flex-col flex-1">
            <h3 class="font-food font-bold text-ink text-[14px] sm:text-[17px] leading-snug line-clamp-2">${escapeHtml(i.nome)}</h3>
            <p class="text-[11px] sm:text-xs text-ink-soft mt-1 leading-snug sm:leading-relaxed flex-1 line-clamp-2 sm:line-clamp-none">${escapeHtml(i.descricao)}</p>
            ${alergLbl}
            <div class="mt-1.5 flex items-center gap-2">
              ${disp
                ? `<span class="inline-flex items-center gap-1 text-[9px] sm:text-[11px] font-semibold text-sage-text bg-sage-bg px-1.5 sm:px-2 py-0.5 rounded-full">● Disponível</span>`
                : `<span class="inline-flex items-center gap-1 text-[9px] sm:text-[11px] font-semibold text-brick bg-brick/10 px-1.5 sm:px-2 py-0.5 rounded-full">○ Esgotado</span>`}
            </div>
            <div class="mt-2 sm:mt-3 flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
              <span class="font-food font-bold text-wine text-base sm:text-lg">${fmt(i.preco)}</span>
              <button class="btn-add btn inline-flex items-center justify-center gap-1 text-[11px] sm:text-sm font-semibold px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-full border border-wine text-wine hover:bg-wine hover:text-cream-light disabled:opacity-40 w-full sm:w-auto" data-id="${i.id}" ${!disp ? "disabled" : ""}>
                + Pedir
              </button>
            </div>
          </div>
        </article>`;
    }).join("");
    $("#grid-produtos").html(html);
    $("#grid-produtos").removeClass("animata-stagger").addClass("animata-stagger");
  }

  /* ============ RENDER: quiz opções ============ */
  function renderQuizOpcoes() {
    const html = ALERGENOS.map(a => `
      <label class="flex items-center gap-2 rounded-xl border border-cream-sand bg-cream-light px-3 py-2 cursor-pointer hover:bg-cream-dark">
        <input type="checkbox" class="quiz-chk accent-wine" value="${a.id}" ${State.alergias.includes(a.id) ? "checked" : ""} />
        <span class="text-lg">${a.icone}</span>
        <span class="text-sm text-ink">${a.nome}</span>
      </label>`).join("");
    $("#quiz-opcoes").html(html);
    $("#quiz-pref").val(State.prefs);
  }

  /* ============ QUIZ JOGO - 3 modos interativos ============ */
  function abrirQuizJogo() {
    if (!State.quiz) { toast("Quiz carregando…"); return; }
    State.quizJogo = null;
    $("#quiz-tela-pergunta").addClass("hidden");
    $("#quiz-tela-resultado").addClass("hidden");
    $("#quiz-tela-modos").html(renderQuizModos()).removeClass("hidden");
    $("#modal-quiz-jogo").removeClass("hidden").find(".animata-scale").removeClass("animata-scale").addClass("animata-scale");
    $("#modal-quiz-jogo .quiz-scroll").scrollTop(0);
  }

  function renderQuizModos() {
    const modos = State.quiz.modos || [];
    const cards = modos.map((m, i) => `
      <button class="quiz-modo-card text-left bg-cream-light border border-cream-sand rounded-xl p-4 hover:border-wine hover:shadow-soft transition animata-fade-up" data-modo="${m.id}" style="animation-delay:${i * 80}ms">
        <div class="flex items-center gap-3">
          ${(m.icone || "").trim() ? `<span class="text-3xl">${m.icone}</span>` : ""}
          <div class="flex-1">
            <div class="font-food font-bold text-ink leading-tight text-lg">${escapeHtml(m.nome)}</div>
            <div class="text-[11px] uppercase tracking-wider text-wine font-semibold mt-0.5">${escapeHtml(m.subtitulo)}</div>
          </div>
        </div>
        <p class="mt-2 text-xs text-ink-soft leading-relaxed">${escapeHtml(m.descricao)}</p>
        <div class="mt-3 flex items-center justify-between">
          <span class="text-[11px] text-ink-soft">${m.tipo === "quiz" ? m.perguntas.length + " perguntas" : m.perguntas.length + " passos"}</span>
          <span class="text-wine text-sm font-bold">Jogar →</span>
        </div>
      </button>`).join("");
    return `
      <div class="text-center mb-3">
        <h3 class="font-food text-xl font-bold text-ink">${escapeHtml(State.quiz.titulo || "Quiz Interativo")}</h3>
        <p class="text-xs text-ink-soft mt-1">Escolha um modo para começar - é rápido e divertido!</p>
      </div>
      <div class="space-y-3">${cards}</div>`;
  }

  function iniciarQuizJogo(modoId) {
    const modo = (State.quiz.modos || []).find(m => m.id === modoId);
    if (!modo) return;
    State.quizJogo = { modo, idx: 0, acertos: 0, pontos: {}, orcMax: 999, respostas: [] };
    $("#quiz-tela-modos").addClass("hidden");
    $("#quiz-tela-resultado").addClass("hidden");
    $("#quiz-tela-pergunta").removeClass("hidden");
    renderPerguntaQuiz();
  }

  function renderPerguntaQuiz() {
    const q = State.quizJogo;
    if (!q) return;
    const p = q.modo.perguntas[q.idx];
    const total = q.modo.perguntas.length;
    const pct = Math.round((q.idx / total) * 100);
    const isQuiz = q.modo.tipo === "quiz";
    const opcoesHtml = p.opcoes.map((o, i) => `
      <button class="quiz-opcao w-full text-left bg-cream-light border border-cream-sand rounded-xl px-4 py-3 hover:border-wine hover:bg-cream-dark/40 transition text-sm font-medium text-ink animata-fade-up" data-i="${i}" style="animation-delay:${i * 60}ms">${escapeHtml(o.texto)}</button>`).join("");
    $("#quiz-tela-pergunta").html(`
      <div class="flex items-center justify-between mb-2">
        <span class="text-[11px] font-bold uppercase tracking-wider text-wine">${q.modo.icone} ${escapeHtml(q.modo.nome)}</span>
        <button id="btn-quiz-voltar" class="text-xs text-ink-soft hover:text-brick">sair</button>
      </div>
      <div class="flex items-center justify-between text-xs text-ink-soft mb-1">
        <span>Pergunta ${q.idx + 1} de ${total}</span>
        <span>${isQuiz ? "Acertos: " + q.acertos + " (+100 pts cada)" : "Passo " + (q.idx + 1) + "/" + total}</span>
      </div>
      <div class="h-2 bg-cream-sand rounded-full overflow-hidden mb-4">
        <div class="h-full bg-wine rounded-full transition-all duration-500" style="width:${pct}%"></div>
      </div>
      <h4 class="font-food font-bold text-ink text-lg leading-snug mb-3 animata-fade-up">${escapeHtml(p.pergunta)}</h4>
      <div class="space-y-2" id="quiz-opcoes-lista">${opcoesHtml}</div>
      <div id="quiz-feedback" class="hidden mt-3 rounded-xl p-3 text-sm animata-fade-up"></div>`);
  }

  function responderQuizJogo(i) {
    const q = State.quizJogo;
    if (!q) return;
    const p = q.modo.perguntas[q.idx];
    const opcao = p.opcoes[i];
    const isQuiz = q.modo.tipo === "quiz";
    const $lista = $("#quiz-opcoes-lista");
    $lista.find(".quiz-opcao").addClass("pointer-events-none");
    const ultima = q.idx + 1 >= q.modo.perguntas.length;
    const fb = $("#quiz-feedback");
    if (isQuiz) {
      const correta = !!opcao.correta;
      if (correta) q.acertos++;
      q.respostas.push({ id: p.id, correta, opcao: opcao.texto });
      $lista.find(".quiz-opcao").each(function (idx) {
        const o = p.opcoes[idx];
        const $b = $(this);
        if (o.correta) $b.addClass("bg-sage-bg border-sage-text text-sage-text");
        else if (idx === i) $b.addClass("bg-brick/10 border-brick text-brick animata-shake");
      });
      fb.removeClass("hidden")
        .addClass(correta ? "bg-sage-bg border border-sage-text/30 text-sage-text" : "bg-brick/10 border border-brick/30 text-brick")
        .html(`<div class="font-bold mb-1">${correta ? "Acertou! +100 pts" : "Quase!"}</div><div class="text-ink-soft text-[13px] leading-relaxed">${escapeHtml(p.explicacao)}</div>`);
      fb.append(`<button id="btn-quiz-prox" class="btn mt-3 w-full ${ultima ? "bg-forest hover:bg-forest/90" : "bg-wine hover:bg-wine-dark"} text-cream-light font-semibold py-2.5 rounded-xl animata-pulse">${ultima ? "Ver resultado →" : "Próxima →"}</button>`);
    } else {
      if (opcao.orcMax !== undefined) q.orcMax = opcao.orcMax;
      if (opcao.pontos) for (const k in opcao.pontos) q.pontos[k] = (q.pontos[k] || 0) + opcao.pontos[k];
      $lista.find(".quiz-opcao").eq(i).addClass("bg-wine/10 border-wine text-wine animata-pulse");
      fb.removeClass("hidden").addClass("bg-cream-dark border border-cream-sand text-ink-soft")
        .html(`<div class="font-bold text-ink">Anotado!</div><div class="text-[13px] mt-1">Guardando sua preferência…</div>`);
      fb.append(`<button id="btn-quiz-prox" class="btn mt-3 w-full bg-wine hover:bg-wine-dark text-cream-light font-semibold py-2.5 rounded-xl animata-pulse">${ultima ? "Ver meu pedido ideal (+150 pts)" : "Próxima →"}</button>`);
    }
  }

  function proximaQuizJogo() {
    const q = State.quizJogo;
    if (!q) return;
    q.idx++;
    if (q.idx >= q.modo.perguntas.length) { finalizarQuizJogo(); return; }
    renderPerguntaQuiz();
  }

  function finalizarQuizJogo() {
    const q = State.quizJogo;
    if (!q) return;
    const total = q.modo.perguntas.length;
    let htmlResult = "";
    let pontosGanhos = 0;
    if (q.modo.tipo === "quiz") {
      const acertos = q.acertos;
      const niveis = q.modo.niveis || [];
      const nivel = niveis.find(n => acertos >= n.min) || niveis[niveis.length - 1];
      const pct = Math.round((acertos / total) * 100);
      pontosGanhos = acertos * 100;
      let alergiasHtml = "";
      if (q.modo.id === "alergias" && q.modo.alergiasCobertas) {
        const nomes = q.modo.alergiasCobertas.map(a => {
          const al = ALERGENOS.find(x => x.id === a);
          return al ? `${al.icone} ${al.nome}` : a;
        }).join(" · ");
        alergiasHtml = `<div class="mt-3 text-xs bg-cream-dark rounded-lg p-3"><div class="font-semibold text-ink mb-1">Alérgenos cobertos neste modo:</div><div class="text-ink-soft">${nomes}</div></div>
        <button id="btn-quiz-alergias" class="btn mt-2 w-full bg-cream-light border border-cream-sand text-ink font-semibold py-2.5 rounded-xl text-sm">Marcar minhas restrições reais (destaca o cardápio)</button>`;
      }
      const erros = q.respostas.filter(r => !r.correta);
      const errosHtml = erros.length
        ? `<div class="mt-3 text-xs"><div class="font-semibold text-brick mb-1">Reveja estas:</div><ul class="list-disc list-inside text-ink-soft space-y-1">${erros.map(r => `<li>${escapeHtml(r.opcao)}</li>`).join("")}</ul></div>`
        : `<div class="mt-3 text-xs text-sage-text font-semibold">Você acertou todas!</div>`;
      htmlResult = `
        <div class="text-center">
          <div class="text-5xl mb-2 animata-scale">${nivel.emoji}</div>
          <h3 class="font-food text-xl font-bold text-ink">${escapeHtml(nivel.titulo)}</h3>
          <div class="mt-2 inline-flex items-center gap-2 bg-wine text-cream-light px-4 py-1.5 rounded-full font-bold text-sm animata-pulse">${acertos} / ${total} acertos · ${pct}%</div>
          <p class="mt-3 text-sm text-ink-soft leading-relaxed">${escapeHtml(nivel.msg)}</p>
        </div>
        ${alergiasHtml}
        ${errosHtml}`;
    } else {
      const rec = recomendarPedido(q.pontos, q.orcMax);
      pontosGanhos = 150;
      if (rec) {
        const i = itemById(rec.id);
        if (i) {
          const cat = catObj(i.categoria);
          const disp = disponivel(i.id);
          htmlResult = `
            <div class="text-center mb-3">
              <div class="text-4xl mb-1 animata-float">${i.emoji || cat.icone}</div>
              <h3 class="font-food text-lg font-bold text-ink">Seu pedido ideal é…</h3>
            </div>
            <div class="bg-cream-light border border-cream-sand rounded-xl overflow-hidden animata-scale">
              <div class="relative h-28 bg-gradient-to-br from-cream-sand to-cream-dark flex items-center justify-center overflow-hidden">
                <span class="text-5xl">${i.emoji || cat.icone}</span>
                ${i.imagem ? `<img src="${i.imagem}" alt="${escapeHtml(i.nome)}" class="absolute inset-0 w-full h-full object-cover" onerror="this.remove()"/>` : ""}
                <span class="absolute top-2 left-2 text-[10px] font-semibold text-wine bg-cream-light/90 px-2 py-0.5 rounded-full">${cat.nome}</span>
              </div>
              <div class="p-4">
                <div class="flex items-center justify-between">
                  <h4 class="font-food font-bold text-ink text-lg">${escapeHtml(i.nome)}</h4>
                  <span class="font-food font-bold text-wine text-lg">${fmt(i.preco)}</span>
                </div>
                <p class="text-xs text-ink-soft mt-1 leading-relaxed">${escapeHtml(i.descricao)}</p>
                <p class="text-[11px] text-wine mt-2 italic">${escapeHtml(rec.motivo)}</p>
                ${(i.alergias || []).length ? `<div class="mt-2 text-[10px] text-ink-soft">contém: ${(i.alergias || []).join(", ")}</div>` : ""}
                <button id="btn-quiz-add" class="btn mt-3 w-full ${disp ? "bg-wine hover:bg-wine-dark text-cream-light" : "bg-brick/10 text-brick cursor-not-allowed"} font-semibold py-2.5 rounded-xl" data-id="${i.id}" ${!disp ? "disabled" : ""}>${disp ? "+ Adicionar ao pedido" : "Item esgotado"}</button>
              </div>
            </div>`;
        }
      }
      if (!htmlResult) htmlResult = `<div class="text-center text-ink-soft text-sm">Hmm, não achamos um item com esse perfil. Tente refazer!</div>`;
    }
    let creditou = null;
    if (pontosGanhos > 0 && State.currentUser) creditou = ganharPontos(pontosGanhos, "quiz - " + q.modo.nome);
    const ptsHtml = pontosGanhos > 0
      ? (creditou !== null
        ? `<div class="mt-3 text-center text-sm text-sage-text font-semibold animata-pop">+${pontosFormatar(pontosGanhos)} pts na carteira · total ${pontosFormatar(creditou)}</div>`
        : `<div class="mt-3 text-center text-xs text-ink-soft">Crie sua conta para guardar os +${pontosFormatar(pontosGanhos)} pts na carteira.</div>`)
      : "";
    const fimBtns = `
      <div class="mt-4 grid grid-cols-2 gap-2">
        <button id="btn-quiz-refazer" class="btn bg-cream-light border border-cream-sand text-ink font-semibold py-2.5 rounded-xl">Refazer</button>
        <button id="btn-quiz-cardapio" class="btn bg-wine hover:bg-wine-dark text-cream-light font-semibold py-2.5 rounded-xl">Ir ao Cardápio</button>
      </div>`;
    $("#quiz-tela-pergunta").addClass("hidden");
    $("#quiz-tela-resultado").html(htmlResult + ptsHtml + fimBtns).removeClass("hidden");
    $("#modal-quiz-jogo .quiz-scroll").scrollTop(0);
  }

  function recomendarPedido(pontos, orcMax) {
    const itens = (State.cardapio.itens || []).filter(i => disponivel(i.id) && i.preco <= orcMax);
    if (!itens.length) return null;
    let melhor = null, melhorPts = -1;
    for (const it of itens) {
      const pts = pontos[it.id] || 0;
      if (pts > melhorPts || (pts === melhorPts && melhor && it.preco < melhor.preco)) {
        melhorPts = pts; melhor = it;
      }
    }
    if (!melhor || melhorPts <= 0) melhor = itens.slice().sort((a, b) => a.preco - b.preco)[0];
    return { id: melhor.id, motivo: `Combina com seu perfil (${fmt(melhor.preco)}, dentro do orçamento).` };
  }

  function fecharQuizJogo() {
    $("#modal-quiz-jogo").addClass("hidden");
    State.quizJogo = null;
  }

  /* ============ MINI JOGOS ============ */
  function abrirJogos() {
    if ($("#mini-jogos").length) $("html, body").animate({ scrollTop: $("#mini-jogos").offset().top - 70 }, 300);
  }
  const recordeMemoria = (dif) => LS.get("recorde_memoria_" + (dif || "normal"), null);
  const recordeRelampago = () => LS.get("recorde_relampago", null);
  const recordeCombo = () => LS.get("recorde_combo", null);

  function itemSatisfaz(item, cond) {
    const f = cond.filtro || {};
    if (f.alergia_exclui && (item.alergias || []).includes(f.alergia_exclui)) return false;
    if (f.preco_max !== undefined && item.preco > f.preco_max) return false;
    if (f.alergias_vazio && (item.alergias || []).length > 0) return false;
    if (f.categoria && item.categoria !== f.categoria) return false;
    return true;
  }

  /* ---------- Jogo da Memória (3 dificuldades + combo) ---------- */
  function iniciarMemoria(dif) {
    if (!State.cardapio || !State.jogos) { toast("Carregando cardápio…"); return; }
    const jogo = (State.jogos.jogos || []).find(j => j.id === "memoria") || {};
    const base = jogo.config || {};
    const difs = base.dificuldades || {};
    const difKey = dif || State.memoriaDificuldade || "normal";
    const cfg = difs[difKey] || base;
    State.memoriaDificuldade = difKey;
    const porImg = {};
    (State.cardapio.itens || []).forEach(i => { if (i.imagem && !porImg[i.imagem]) porImg[i.imagem] = i; });
    const pool = Object.values(porImg);
    const escolhidos = pool.slice().sort(() => Math.random() - 0.5).slice(0, Math.min(cfg.numPares, pool.length));
    let cartas = [];
    escolhidos.forEach((it, k) => { cartas.push({ ref: k, item: it }); cartas.push({ ref: k, item: it }); });
    cartas = cartas.sort(() => Math.random() - 0.5).map((c, i) => ({ ref: c.ref, item: c.item, idx: i, virada: false, par: false }));
    if (State.jogoState && State.jogoState.timerInt) clearInterval(State.jogoState.timerInt);
    State.jogoState = { tipo: "memoria", cfg, difKey, cartas, virando: [], jogadas: 0, pares: 0, combo: 0, comboBonus: 0, inicio: Date.now(), timerInt: setInterval(renderMemoriaTimer, 500) };
    $("#memoria-resultado").addClass("hidden");
    $(".btn-mem-dif").removeClass("pill-active").addClass("bg-cream-dark border-cream-sand text-ink");
    $(`.btn-mem-dif[data-dif='${difKey}']`).addClass("pill-active").removeClass("bg-cream-dark border-cream-sand text-ink");
    $("#modal-memoria").removeClass("hidden").find(".animata-scale").removeClass("animata-scale").addClass("animata-scale");
    renderMemoria();
  }

  function renderMemoria() {
    const g = State.jogoState; if (!g || g.tipo !== "memoria") return;
    $("#memoria-grid").css("gridTemplateColumns", `repeat(${g.cfg.gridCols}, 1fr)`).html(g.cartas.map(c => {
      if (c.par) return `<button class="memoria-carta memoria-par bg-sage-bg border-2 border-sage-text rounded-xl overflow-hidden aspect-square animata-pulse" data-idx="${c.idx}"><img src="${c.item.imagem}" alt="${escapeHtml(c.item.nome)}" class="w-full h-full object-cover"/></button>`;
      if (c.virada) return `<button class="memoria-carta bg-cream-light border-2 border-wine rounded-xl overflow-hidden aspect-square animata-scale" data-idx="${c.idx}"><img src="${c.item.imagem}" alt="${escapeHtml(c.item.nome)}" class="w-full h-full object-cover"/></button>`;
      return `<button class="memoria-carta memoria-verso bg-wine hover:bg-wine-dark border-2 border-wine-dark rounded-xl aspect-square animata-fade" data-idx="${c.idx}" aria-label="Carta virada"></button>`;
    }).join(""));
    renderMemoriaTimer();
    if (g.combo >= 2) $("#memoria-combo").removeClass("hidden").text("Combo x" + g.combo + " · +" + g.comboBonus);
    else $("#memoria-combo").addClass("hidden");
  }

  function renderMemoriaTimer() {
    const g = State.jogoState; if (!g || g.tipo !== "memoria") return;
    const seg = Math.floor((Date.now() - g.inicio) / 1000);
    $("#memoria-tempo").text(String(Math.floor(seg / 60)).padStart(2, "0") + ":" + String(seg % 60).padStart(2, "0"));
    $("#memoria-jogadas").text(g.jogadas);
    $("#memoria-pares").text(g.pares + "/" + g.cfg.numPares);
  }

  function virarCartaMemoria(idx) {
    const g = State.jogoState; if (!g || g.tipo !== "memoria") return;
    const c = g.cartas[idx];
    if (!c || c.par || c.virada || g.virando.length >= 2) return;
    c.virada = true;
    g.virando.push(c);
    renderMemoria();
    if (g.virando.length === 2) {
      g.jogadas++;
      const [a, b] = g.virando;
      if (a.ref === b.ref) {
        setTimeout(() => {
          a.par = true; b.par = true; g.pares++; g.virando = [];
          g.combo++;
          if (g.combo >= 2) {
            const bonus = (g.cfg.bonusCombo || 50) * (g.combo - 1);
            g.comboBonus += bonus;
            toast("Combo x" + g.combo + "! +" + bonus + " pts de bônus", 1200);
          }
          renderMemoria();
          if (g.pares >= g.cfg.numPares) finalizarMemoria();
        }, 450);
      } else {
        g.combo = 0;
        setTimeout(() => { a.virada = false; b.virada = false; g.virando = []; renderMemoria(); }, 900);
      }
    }
  }

  function finalizarMemoria() {
    const g = State.jogoState; if (!g || g.tipo !== "memoria") return;
    clearInterval(g.timerInt);
    const seg = Math.floor((Date.now() - g.inicio) / 1000);
    const base = Math.max(0, g.cfg.pontosBase - g.jogadas * g.cfg.penalidadeJogada - seg * g.cfg.penalidadeSeg);
    const pontos = base + g.comboBonus;
    const antigo = recordeMemoria(g.difKey);
    let novoRecorde = false;
    if (!antigo || pontos > (antigo.pontos || 0)) { LS.set("recorde_memoria_" + g.difKey, { pontos, seg, jogadas: g.jogadas }); novoRecorde = true; }
    const rec = recordeMemoria(g.difKey);
    const creditou = State.currentUser ? ganharPontos(pontos, "jogo da memória (" + g.difKey + ")") : null;
    $("#memoria-grid").html("");
    $("#memoria-resultado").removeClass("hidden").html(`
      <div class="text-center animata-scale">
        <h3 class="font-food text-2xl font-bold text-ink">${novoRecorde ? "Novo recorde!" : "Parabéns!"}</h3>
        <div class="mt-2 inline-flex items-center gap-2 bg-wine text-cream-light px-4 py-1.5 rounded-full font-bold text-sm animata-pulse">${pontosFormatar(pontos)} pontos</div>
        <p class="mt-3 text-sm text-ink-soft">${g.jogadas} jogadas · ${String(Math.floor(seg / 60)).padStart(2, "0")}:${String(seg % 60).padStart(2, "0")} · ${g.cfg.numPares} pares</p>
        ${g.comboBonus ? `<p class="mt-1 text-xs text-gold font-semibold">Inclui +${pontosFormatar(g.comboBonus)} pts de combos</p>` : ""}
        ${rec ? `<p class="mt-1 text-xs text-wine font-semibold">Recorde (${g.difKey}): ${pontosFormatar(rec.pontos)} pts</p>` : ""}
        ${creditou !== null ? `<p class="mt-2 text-sm text-sage-text font-semibold animata-pop">+${pontosFormatar(pontos)} pts na carteira · total ${pontosFormatar(creditou)}</p>` : `<p class="mt-2 text-xs text-ink-soft">Crie sua conta pra guardar os pontos na carteira.</p>`}
        <div class="mt-4 grid grid-cols-2 gap-2">
          <button id="btn-memoria-refazer" class="btn bg-cream-light border border-cream-sand text-ink font-semibold py-2.5 rounded-xl">Jogar novamente</button>
          <button id="btn-memoria-fechar" class="btn bg-wine hover:bg-wine-dark text-cream-light font-semibold py-2.5 rounded-xl">Fechar</button>
        </div>
      </div>`);
  }

  function fecharMemoria() {
    const g = State.jogoState;
    if (g && g.timerInt) clearInterval(g.timerInt);
    State.jogoState = null;
    $("#modal-memoria").addClass("hidden");
    $("#memoria-resultado").addClass("hidden");
  }

  /* ---------- Desafio do Atendente (Relâmpago 60s + combo 3x) ---------- */
  function iniciarRelampago() {
    if (!State.cardapio || !State.jogos) { toast("Carregando…"); return; }
    const cfg = ((State.jogos.jogos || []).find(j => j.id === "relampago") || {}).config || { duracaoSeg: 60, pontosAcerto: 60, pontosErro: -15, bonusTempo: 6, comboEtapas: [] };
    if (State.jogoState && State.jogoState.timerInt) clearInterval(State.jogoState.timerInt);
    State.jogoState = { tipo: "relampago", cfg, pontos: 0, rodadas: 0, acertos: 0, streak: 0, tempoLeft: cfg.duracaoSeg, timerInt: null, respondendo: false };
    $("#relampago-resultado").addClass("hidden");
    $("#relampago-combo").addClass("hidden");
    $("#relampago-game").removeClass("hidden");
    $("#modal-relampago").removeClass("hidden").find(".animata-scale").removeClass("animata-scale").addClass("animata-scale");
    atualizarHUDRelampago();
    gerarRodadaRelampago();
    State.jogoState.timerInt = setInterval(tickRelampago, 1000);
  }

  function tickRelampago() {
    const g = State.jogoState; if (!g || g.tipo !== "relampago") return;
    g.tempoLeft--;
    atualizarHUDRelampago();
    if (g.tempoLeft <= 0) finalizarRelampago();
  }

  function comboMult(g) {
    const etapas = (g.cfg.comboEtapas || []).slice().sort((a, b) => b.minStreak - a.minStreak);
    return etapas.find(e => g.streak >= e.minStreak) || null;
  }

  function atualizarHUDRelampago() {
    const g = State.jogoState; if (!g || g.tipo !== "relampago") return;
    $("#relampago-tempo").text(g.tempoLeft + "s");
    $("#relampago-pontos").text(pontosFormatar(g.pontos));
    $("#relampago-rodadas").text(g.rodadas);
    $("#relampago-barra").css("width", Math.max(0, (g.tempoLeft / g.cfg.duracaoSeg) * 100) + "%");
    $("#relampago-tempo").toggleClass("text-brick", g.tempoLeft <= 10).toggleClass("text-wine", g.tempoLeft > 10);
    const cm = comboMult(g);
    if (cm) $("#relampago-combo").removeClass("hidden").text(cm.label);
    else $("#relampago-combo").addClass("hidden");
  }

  function gerarRodadaRelampago() {
    const g = State.jogoState; if (!g || g.tipo !== "relampago") return;
    const condicoes = State.jogos.condicoes || [];
    const itens = State.cardapio.itens || [];
    let cond, certos, errados;
    for (let attempt = 0; attempt < condicoes.length * 2; attempt++) {
      cond = condicoes[Math.floor(Math.random() * condicoes.length)];
      certos = itens.filter(i => itemSatisfaz(i, cond));
      errados = itens.filter(i => !itemSatisfaz(i, cond));
      if (certos.length >= 1 && errados.length >= 3) break;
    }
    if (!cond || !certos.length || errados.length < 3) { finalizarRelampago(); return; }
    const certo = certos[Math.floor(Math.random() * certos.length)];
    const errSel = errados.slice().sort(() => Math.random() - 0.5).slice(0, 3);
    const opcoes = [certo, ...errSel].sort(() => Math.random() - 0.5);
    g.rodadaAtual = { cond, certo, opcoes };
    g.respondendo = true;
    $("#relampago-pedido").html(`
      <div class="bg-cream-dark border border-cream-sand rounded-xl p-3 text-center animata-fade-up">
        <div class="text-[11px] uppercase tracking-wider text-ink-soft font-semibold">Cliente virtual pede:</div>
        <div class="mt-1 font-food text-lg sm:text-xl font-bold text-ink">"Quero um item <span class="text-wine">${cond.icone} ${escapeHtml(cond.texto)}</span>"</div>
        <div class="text-xs text-ink-soft mt-1">Toque no item certo entre as 4 opções</div>
      </div>`);
    $("#relampago-opcoes").css("gridTemplateColumns", "repeat(2, 1fr)").html(opcoes.map((it, i) => {
      const cat = catObj(it.categoria);
      return `<button class="relampago-opcao bg-cream-light border-2 border-cream-sand rounded-xl overflow-hidden hover:border-wine transition text-left animata-fade-up" data-i="${i}" style="animation-delay:${i * 60}ms">
        <div class="relative h-20 bg-gradient-to-br from-cream-sand to-cream-dark flex items-center justify-center overflow-hidden">
          <span class="text-3xl">${it.emoji || cat.icone}</span>
          ${it.imagem ? `<img src="${it.imagem}" alt="${escapeHtml(it.nome)}" class="absolute inset-0 w-full h-full object-cover" onerror="this.remove()"/>` : ""}
        </div>
        <div class="p-2">
          <div class="text-xs font-bold text-ink leading-tight">${escapeHtml(it.nome)}</div>
          <div class="text-[11px] text-wine font-semibold">${fmt(it.preco)}</div>
        </div>
      </button>`;
    }).join(""));
  }

  function responderRelampago(i) {
    const g = State.jogoState; if (!g || g.tipo !== "relampago" || !g.respondendo) return;
    g.respondendo = false;
    const escolhido = g.rodadaAtual.opcoes[i];
    const correta = escolhido.id === g.rodadaAtual.certo.id;
    g.rodadas++;
    if (correta) {
      g.acertos++; g.streak++;
      const cm = comboMult(g);
      const ganho = Math.round(g.cfg.pontosAcerto * (cm ? cm.mult : 1));
      g.pontos += ganho;
      toast("Acertou! +" + ganho + " pts" + (cm ? " (" + cm.label + ")" : ""), 900);
    } else {
      g.streak = 0;
      g.pontos = Math.max(0, g.pontos + g.cfg.pontosErro);
      toast("Era o " + g.rodadaAtual.certo.nome + "!", 1000);
    }
    $("#relampago-opcoes .relampago-opcao").each(function (idx) {
      const it = g.rodadaAtual.opcoes[idx];
      const $b = $(this);
      $b.addClass("pointer-events-none");
      if (it.id === g.rodadaAtual.certo.id) $b.addClass("border-sage-text bg-sage-bg animata-pulse");
      else if (idx === i) $b.addClass("border-brick bg-brick/10 animata-shake");
    });
    atualizarHUDRelampago();
    setTimeout(() => { if (State.jogoState && State.jogoState.tipo === "relampago" && State.jogoState.tempoLeft > 0) gerarRodadaRelampago(); }, 750);
  }

  function finalizarRelampago() {
    const g = State.jogoState; if (!g || g.tipo !== "relampago") return;
    clearInterval(g.timerInt);
    g.respondendo = false;
    if (g.tempoLeft > 0) g.pontos += g.tempoLeft * g.cfg.bonusTempo;
    const pontosFinais = Math.max(0, g.pontos);
    const antigo = recordeRelampago();
    let novoRecorde = false;
    if (antigo === null || pontosFinais > antigo) { LS.set("recorde_relampago", pontosFinais); novoRecorde = true; }
    const rec = recordeRelampago();
    const creditou = State.currentUser ? ganharPontos(pontosFinais, "desafio relâmpago") : null;
    $("#relampago-game").addClass("hidden");
    $("#relampago-resultado").removeClass("hidden").html(`
      <div class="text-center animata-scale">
        <h3 class="font-food text-2xl font-bold text-ink">${novoRecorde ? "Novo recorde!" : "Tempo esgotado!"}</h3>
        <div class="mt-2 inline-flex items-center gap-2 bg-wine text-cream-light px-4 py-1.5 rounded-full font-bold text-sm animata-pulse">${pontosFormatar(pontosFinais)} pontos</div>
        <p class="mt-3 text-sm text-ink-soft">${g.acertos} acertos em ${g.rodadas} rodadas · ${g.cfg.duracaoSeg}s</p>
        ${rec !== null ? `<p class="mt-1 text-xs text-wine font-semibold">Recorde: ${pontosFormatar(rec)} pts</p>` : ""}
        ${creditou !== null ? `<p class="mt-2 text-sm text-sage-text font-semibold animata-pop">+${pontosFormatar(pontosFinais)} pts na carteira · total ${pontosFormatar(creditou)}</p>` : `<p class="mt-2 text-xs text-ink-soft">Crie sua conta pra guardar os pontos na carteira.</p>`}
        <div class="mt-4 grid grid-cols-2 gap-2">
          <button id="btn-relampago-refazer" class="btn bg-cream-light border border-cream-sand text-ink font-semibold py-2.5 rounded-xl">Jogar novamente</button>
          <button id="btn-relampago-fechar" class="btn bg-wine hover:bg-wine-dark text-cream-light font-semibold py-2.5 rounded-xl">Fechar</button>
        </div>
      </div>`);
  }

  function fecharRelampago() {
    const g = State.jogoState;
    if (g && g.timerInt) clearInterval(g.timerInt);
    State.jogoState = null;
    $("#modal-relampago").addClass("hidden");
    $("#relampago-resultado").addClass("hidden");
  }

  /* ---------- Giro da Sorte ---------- */
  const GIRO_PREMIOS = [500, 100, 1000, 150, 200, 50, 750, 250];
  function giroHoje() { return new Date().toISOString().slice(0, 10); }
  function giroJaGirou() {
    if (!State.currentUser) return false;
    return LS.get("giro_" + State.currentUser.id + "_" + giroHoje(), false) === true;
  }
  let _giroRot = 0;
  function iniciarGiro() {
    if (!State.currentUser) {
      toast("Crie sua conta para girar a roleta.");
      abrirCadastro();
      return;
    }
    $("#giro-premio").addClass("hidden").text("");
    $("#giro-resultado").addClass("hidden").html("");
    const ja = giroJaGirou();
    $("#btn-girar").prop("disabled", ja).toggleClass("opacity-50 cursor-not-allowed", ja).text(ja ? "Você já girou hoje" : "Girar a roleta");
    $("#giro-aviso").html(ja ? "Volte amanhã pra girar de novo. Jogos e pedidos também somam pontos!" : "Boa sorte! Cada giro dá de " + pontosFormatar(Math.min.apply(null, GIRO_PREMIOS)) + " a " + pontosFormatar(Math.max.apply(null, GIRO_PREMIOS)) + " pts.");
    $("#modal-giro").removeClass("hidden");
  }
  function girarRoleta() {
    if (!State.currentUser) return;
    if (giroJaGirou()) { toast("Você já girou a roleta hoje. Volte amanhã!"); return; }
    const i = Math.floor(Math.random() * GIRO_PREMIOS.length);
    const premio = GIRO_PREMIOS[i];
    const setorCentro = i * 45 + 22.5;
    const jitter = (Math.random() * 30 - 15);
    const alvo = 360 * 5 + (360 - setorCentro) + jitter;
    _giroRot = alvo;
    const $roda = $("#giro-roda").css({ transition: "none", transform: "rotate(0deg)" });
    $roda[0].offsetHeight;
    $roda.css({ transition: "transform 4s cubic-bezier(0.17,0.67,0.21,0.99)", transform: "rotate(" + _giroRot + "deg)" });
    $("#btn-girar").prop("disabled", true).text("Girando…");
    setTimeout(() => {
      ganharPontos(premio, "giro da sorte");
      LS.set("giro_" + State.currentUser.id + "_" + giroHoje(), true);
      $("#giro-premio").removeClass("hidden").text("+" + pontosFormatar(premio) + " pts").addClass("animata-pop");
      $("#giro-resultado").removeClass("hidden").html(`
        <div class="bg-sage-bg border border-sage-text/30 rounded-xl p-4">
          <div class="font-food text-xl font-bold text-sage-text">+${pontosFormatar(premio)} pontos!</div>
          <p class="text-xs text-ink-soft mt-1">Carteira: ${pontosFormatar(getPontos())} pts · ${getDesconto().label}</p>
          <button id="btn-giro-fechar2" class="btn mt-3 w-full bg-sage-text hover:bg-forest text-cream-light font-semibold py-2.5 rounded-xl">Ver meus pontos</button>
        </div>`);
      $("#btn-girar").text("Você já girou hoje").addClass("opacity-50 cursor-not-allowed");
      $("#giro-aviso").text("Volte amanhã pra girar de novo!");
      renderPainel();
    }, 4100);
  }
  function fecharGiro() { $("#modal-giro").addClass("hidden"); }

  /* ---------- Monte o Combo (novo jogo) ---------- */
  function iniciarCombo() {
    if (!State.cardapio || !State.jogos) { toast("Carregando…"); return; }
    const cfg = ((State.jogos.jogos || []).find(j => j.id === "combo") || {}).config || { rodadas: 5, pontosBaseRodada: 180, bonusPerfeito: 300 };
    State.jogoState = { tipo: "combo", cfg, rodada: 0, pontos: 0, perfeitas: 0, selecionados: [], opcoes: [], missao: null };
    $("#combo-resultado").addClass("hidden");
    $("#combo-game").removeClass("hidden");
    $("#modal-combo").removeClass("hidden").find(".animata-scale").removeClass("animata-scale").addClass("animata-scale");
    gerarRodadaCombo();
  }

  function gerarRodadaCombo() {
    const g = State.jogoState; if (!g || g.tipo !== "combo") return;
    if (g.rodada >= g.cfg.rodadas) { finalizarCombo(); return; }
    g.rodada++;
    g.selecionados = [];
    const condicoes = (State.jogos.condicoes || []).filter(c => c.filtro && (c.filtro.alergia_exclui || c.filtro.categoria));
    const cond = condicoes.length ? condicoes[Math.floor(Math.random() * condicoes.length)] : { texto: "no cardápio", filtro: {} };
    const orcamento = [25, 30, 35, 40, 45][Math.floor(Math.random() * 5)];
    const itens = State.cardapio.itens || [];
    const validos = itens.filter(i => itemSatisfaz(i, cond) && i.preco <= orcamento);
    const invalidos = itens.filter(i => !itemSatisfaz(i, cond));
    const opcoes = validos.slice().sort(() => Math.random() - 0.5).slice(0, 4)
      .concat(invalidos.slice().sort(() => Math.random() - 0.5).slice(0, 2))
      .sort(() => Math.random() - 0.5);
    g.missao = { cond, orcamento };
    g.opcoes = opcoes;
    $("#combo-missao").html(`
      <div class="bg-cream-dark border border-cream-sand rounded-xl p-3.5 text-center animata-fade-up">
        <div class="text-[11px] uppercase tracking-wider text-ink-soft font-semibold">Missão do cliente</div>
        <div class="mt-1 font-food text-lg font-bold text-ink">Monte um combo com <span class="text-wine">2 itens ${escapeHtml(cond.texto)}</span></div>
        <div class="text-xs text-ink-soft mt-1">Gastando no máximo <strong class="text-wine">${fmt(orcamento)}</strong> no total.</div>
      </div>`);
    $("#combo-opcoes").html(opcoes.map((it, i) => {
      const cat = catObj(it.categoria);
      return `<button class="combo-opcao bg-cream-light border-2 border-cream-sand rounded-xl overflow-hidden hover:border-wine transition text-left animata-fade-up" data-i="${i}" style="animation-delay:${i * 50}ms">
        <div class="relative h-16 bg-gradient-to-br from-cream-sand to-cream-dark flex items-center justify-center overflow-hidden">
          <span class="text-2xl">${it.emoji || cat.icone}</span>
          ${it.imagem ? `<img src="${it.imagem}" alt="${escapeHtml(it.nome)}" class="absolute inset-0 w-full h-full object-cover" onerror="this.remove()"/>` : ""}
        </div>
        <div class="p-2">
          <div class="text-[11px] font-bold text-ink leading-tight">${escapeHtml(it.nome)}</div>
          <div class="text-[11px] text-wine font-semibold">${fmt(it.preco)}</div>
        </div>
      </button>`;
    }).join(""));
    atualizarHUDCombo();
  }

  function atualizarHUDCombo() {
    const g = State.jogoState; if (!g || g.tipo !== "combo") return;
    const total = g.selecionados.reduce((s, it) => s + it.preco, 0);
    $("#combo-rodada").text(g.rodada + "/" + g.cfg.rodadas);
    $("#combo-pontos").text(pontosFormatar(g.pontos));
    $("#combo-selecao").text(g.selecionados.length + "/2");
    $("#combo-total-val").text(fmt(total));
    $("#btn-combo-confirmar").prop("disabled", g.selecionados.length !== 2);
  }

  function selecionarCombo(i) {
    const g = State.jogoState; if (!g || g.tipo !== "combo") return;
    const it = g.opcoes[i];
    if (!it) return;
    const idx = g.selecionados.findIndex(x => x.id === it.id);
    if (idx >= 0) g.selecionados.splice(idx, 1);
    else if (g.selecionados.length < 2) g.selecionados.push(it);
    else { toast("Escolha apenas 2 itens."); return; }
    $(".combo-opcao").removeClass("border-wine bg-wine/10").each(function () {
      const id = g.opcoes[parseInt($(this).data("i"), 10)].id;
      if (g.selecionados.some(x => x.id === id)) $(this).addClass("border-wine bg-wine/10");
    });
    atualizarHUDCombo();
  }

  function confirmarCombo() {
    const g = State.jogoState; if (!g || g.tipo !== "combo") return;
    if (g.selecionados.length !== 2) return;
    const total = g.selecionados.reduce((s, it) => s + it.preco, 0);
    const todosValidos = g.selecionados.every(it => itemSatisfaz(it, g.missao.cond));
    const dentro = total <= g.missao.orcamento;
    let ok = todosValidos && dentro;
    if (ok) { g.pontos += g.cfg.pontosBaseRodada; g.perfeitas++; }
    $("#combo-missao").append(`
      <div class="mt-2 text-xs rounded-lg px-3 py-2 ${ok ? "bg-sage-bg text-sage-text" : "bg-brick/10 text-brick"}">
        ${ok ? "Combo aprovado! +" + g.cfg.pontosBaseRodada + " pts" : (!todosValidos ? "Um dos itens não respeita a restrição." : "Passou do orçamento de " + fmt(g.missao.orcamento) + ".")}
      </div>`);
    $("#combo-opcoes .combo-opcao").addClass("pointer-events-none");
    atualizarHUDCombo();
    setTimeout(() => { if (State.jogoState && State.jogoState.tipo === "combo") gerarRodadaCombo(); }, 1100);
  }

  function finalizarCombo() {
    const g = State.jogoState; if (!g || g.tipo !== "combo") return;
    if (g.perfeitas === g.cfg.rodadas) g.pontos += g.cfg.bonusPerfeito;
    const antigo = recordeCombo();
    let novoRecorde = false;
    if (antigo === null || g.pontos > antigo) { LS.set("recorde_combo", g.pontos); novoRecorde = true; }
    const rec = recordeCombo();
    const creditou = State.currentUser ? ganharPontos(g.pontos, "monte o combo") : null;
    $("#combo-game").addClass("hidden");
    $("#combo-resultado").removeClass("hidden").html(`
      <div class="text-center animata-scale">
        <h3 class="font-food text-2xl font-bold text-ink">${novoRecorde ? "Novo recorde!" : "Combos montados!"}</h3>
        <div class="mt-2 inline-flex items-center gap-2 bg-wine text-cream-light px-4 py-1.5 rounded-full font-bold text-sm animata-pulse">${pontosFormatar(g.pontos)} pontos</div>
        <p class="mt-3 text-sm text-ink-soft">${g.perfeitas} de ${g.cfg.rodadas} combos perfeitos${g.perfeitas === g.cfg.rodadas ? " · +" + g.cfg.bonusPerfeito + " pts de bônus" : ""}</p>
        ${rec !== null ? `<p class="mt-1 text-xs text-wine font-semibold">Recorde: ${pontosFormatar(rec)} pts</p>` : ""}
        ${creditou !== null ? `<p class="mt-2 text-sm text-sage-text font-semibold animata-pop">+${pontosFormatar(g.pontos)} pts na carteira · total ${pontosFormatar(creditou)}</p>` : `<p class="mt-2 text-xs text-ink-soft">Crie sua conta pra guardar os pontos na carteira.</p>`}
        <div class="mt-4 grid grid-cols-2 gap-2">
          <button id="btn-combo-refazer" class="btn bg-cream-light border border-cream-sand text-ink font-semibold py-2.5 rounded-xl">Jogar novamente</button>
          <button id="btn-combo-fechar" class="btn bg-wine hover:bg-wine-dark text-cream-light font-semibold py-2.5 rounded-xl">Fechar</button>
        </div>
      </div>`);
  }

  function fecharCombo() {
    State.jogoState = null;
    $("#modal-combo").addClass("hidden");
    $("#combo-resultado").addClass("hidden");
  }

  /* ---------- Cadastro: utilidades ---------- */
  function detectarLocalizacao($status, $input, $btn) {
    if (!navigator.geolocation) {
      $status.text("Seu navegador não suporta GPS. Digite sua cidade / unidade SENAI.");
      return;
    }
    $btn.prop("disabled", true).text("Localizando…");
    $status.text("Solicitando sua localização…");
    navigator.geolocation.getCurrentPosition((pos) => {
      const lat = pos.coords.latitude.toFixed(5);
      const lng = pos.coords.longitude.toFixed(5);
      const texto = "SENAI (" + lat + ", " + lng + ")";
      $input.val(texto);
      $status.text("Localização reconhecida com sucesso: " + lat + ", " + lng);
      $btn.prop("disabled", false).html("Reconhecer local (GPS)");
    }, (err) => {
      $status.text("Não foi possível obter o GPS (" + (err && err.code === 1 ? "permissão negada" : "indisponível") + "). Digite sua cidade / unidade.");
      $btn.prop("disabled", false).html("Reconhecer local (GPS)");
    }, { enableHighAccuracy: true, timeout: 9000, maximumAge: 60000 });
  }

  function validarSenha(s) { return typeof s === "string" && s.length >= 4; }

  function salvarNovoUsuario(dados, $err) {
    const mostrar = (msg) => {
      $err.removeClass("hidden").text(msg);
      const $card = $err.closest(".glass-card");
      $card.addClass("animata-shake");
      setTimeout(() => $card.removeClass("animata-shake"), 500);
    };
    const nome = (dados.nome || "").trim();
    const email = (dados.email || "").trim().toLowerCase();
    const senha = dados.senha || "";
    const cat = dados.cat || "aluno";
    const ano = parseInt(dados.ano, 10);
    const localizacao = (dados.localizacao || "").trim();
    const usuario = (dados.usuario || "").trim().replace(/^@+/, "");
    if (!nome || nome.split(/\s+/).length < 2) { mostrar("Digite seu nome completo (nome e sobrenome)."); return null; }
    if (!ano || ano < 1920 || ano > 2022) { mostrar("Informe um ano de nascimento válido (entre 1920 e 2022)."); return null; }
    if (!email || !email.includes("@")) { mostrar("Informe um e-mail válido."); return null; }
    if (!validarSenha(senha)) { mostrar("A senha precisa ter ao menos 4 caracteres."); return null; }
    if (!localizacao) { mostrar("Informe a localização onde você está se cadastrando (ou toque em Reconhecer local)."); return null; }
    if (cat === "funcionario" && !(dados.area || "").trim()) { mostrar("Conte pra gente: cantina ou outra área?"); return null; }
    const existe = (State.usuarios.usuarios || []).some(u => (u.email || "").toLowerCase() === email);
    if (existe) { mostrar("Já existe um usuário com esse e-mail. Faça login."); return null; }
    if (usuario && (State.usuarios.usuarios || []).some(u => (getPerfil(u.id).usuario || "").toLowerCase() === ("@" + usuario).toLowerCase())) {
      mostrar("Esse nome de usuário já está em uso. Escolha outro."); return null;
    }
    const id = "u" + Date.now().toString(36);
    const u = { id, papel: cat, nome, usuario: usuario ? "@" + usuario : "", anoNascimento: ano, localizacao, email, senha };
    if (cat === "aluno") u.turma = (dados.turma || "").trim();
    else { u.cargo = "Funcionário SENAI"; u.area = (dados.area || "").trim(); }
    const extras = LS.get("usuariosExtra", []);
    extras.push(u);
    LS.set("usuariosExtra", extras);
    State.usuarios.usuarios.push(u);
    if (usuario) setPerfilFor(u.id, { usuario: "@" + usuario });
    log("cadastrou usuário", nome + " (" + cat + (u.area ? " · " + u.area : "") + " · " + localizacao + ")");
    State.currentUser = u;
    LS.set("sessao", { id: u.id });
    ganharPontos(500, "bônus de cadastro");
    return u;
  }

  function setPerfilFor(uid, patch) {
    const atual = LS.get("perfil_" + uid, {}) || {};
    LS.set("perfil_" + uid, $.extend({}, atual, patch));
  }

  function finalizarCadastro(u, origem) {
    fecharCadastro();
    fecharCadastroAdmin();
    State.painelAba = "perfil";
    toast("Conta criada! +500 pts de boas-vindas. Bem-vindo(a), " + primeiroNome(u.nome) + "!", 3600);
    renderNavPerfil();
    mostrarPainel();
    if (origem !== "inline") {
      $("html, body").animate({ scrollTop: $("#area-cadastro").offset().top - 80 }, 350);
    }
  }

  /* ---------- Cadastro (modal glassmorphism) ---------- */
  function abrirCadastro() {
    $("#form-cadastro")[0].reset();
    $("#cad-cat-aluno").prop("checked", true);
    toggleCadastroCategoria();
    $("#cad-erro").addClass("hidden");
    $("#cad-loc-status").text("Usamos a localização para reconhecer o local onde você se cadastrou.");
    $("#modal-login").addClass("hidden");
    $("#modal-cadastro").removeClass("hidden");
    setTimeout(() => $("#cad-nome").focus(), 100);
  }
  function fecharCadastro() { $("#modal-cadastro").addClass("hidden"); }
  function toggleCadastroCategoria() {
    const cat = $("input[name='cad-cat']:checked").val();
    if (cat === "funcionario") { $("#cad-aluno-extra").addClass("hidden"); $("#cad-func-extra").removeClass("hidden"); }
    else { $("#cad-func-extra").addClass("hidden"); $("#cad-aluno-extra").removeClass("hidden"); }
  }
  function salvarCadastro() {
    const u = salvarNovoUsuario({
      nome: $("#cad-nome").val(), ano: $("#cad-ano-nasc").val(), usuario: $("#cad-usuario").val(),
      email: $("#cad-email").val(), senha: $("#cad-senha").val(), localizacao: $("#cad-localizacao").val(),
      cat: $("input[name='cad-cat']:checked").val(), turma: $("#cad-turma").val(), area: $("#cad-area-q").val()
    }, $("#cad-erro"));
    if (u) finalizarCadastro(u, "modal");
  }

  /* ---------- Cadastro inline (Área de Cadastro) ---------- */
  function toggleCadastroInline() {
    const cat = $("input[name='cad-in-cat']:checked").val();
    if (cat === "funcionario") { $("#cad-in-aluno-extra").addClass("hidden"); $("#cad-in-func-extra").removeClass("hidden"); }
    else { $("#cad-in-func-extra").addClass("hidden"); $("#cad-in-aluno-extra").removeClass("hidden"); }
  }
  function salvarCadastroInline() {
    const u = salvarNovoUsuario({
      nome: $("#cad-in-nome").val(), ano: $("#cad-in-ano").val(), usuario: $("#cad-in-usuario").val(),
      email: $("#cad-in-email").val(), senha: $("#cad-in-senha").val(), localizacao: $("#cad-in-localizacao").val(),
      cat: $("input[name='cad-in-cat']:checked").val(), turma: $("#cad-in-turma").val(), area: $("#cad-in-area-q").val()
    }, $("#cad-in-erro"));
    if (u) { $("#form-cadastro-inline")[0].reset(); toggleCadastroInline(); finalizarCadastro(u, "inline"); }
  }

  /* ---------- Cadastro exclusivo de Administradores ---------- */
  function abrirCadastroAdmin() {
    $("#form-cadastro-admin")[0].reset();
    $("#cad-admin-erro").addClass("hidden");
    const feitas = adminsSalvos().map(a => a.nome);
    const faltam = ADMINS_AUTORIZADOS.filter(n => !feitas.some(f => normalizarNome(f) === normalizarNome(n)));
    $("#cad-admin-status").html(
      (USAR_NUVEM ? `<strong>Sua senha é guardada na nuvem</strong> (com hash) e vale em qualquer aparelho. ` : `<strong>Sua senha é guardada neste aparelho</strong> (com hash). `) +
      (feitas.length ? `<strong>Já criaram senha:</strong> ${feitas.map(escapeHtml).join(", ")}. ` : `<strong>Ninguém criou senha ainda.</strong> `) +
      (faltam.length ? `<strong>Faltam:</strong> ${faltam.map(escapeHtml).join(", ")}.` : `Todas as 6 senhas já foram criadas.`)
    );
    $("#modal-login").addClass("hidden");
    $("#modal-cadastro").addClass("hidden");
    $("#modal-cadastro-admin").removeClass("hidden");
    setTimeout(() => $("#cad-admin-nome").focus(), 100);
  }
  function fecharCadastroAdmin() { $("#modal-cadastro-admin").addClass("hidden"); }
  async function salvarCadastroAdmin() {
    const nome = $("#cad-admin-nome").val().trim();
    const senha = $("#cad-admin-senha").val();
    const senha2 = $("#cad-admin-senha2").val();
    const $err = $("#cad-admin-erro");
    const mostrar = (msg) => {
      $err.removeClass("hidden").text(msg);
      const $card = $err.closest(".glass-card");
      $card.addClass("animata-shake");
      setTimeout(() => $card.removeClass("animata-shake"), 500);
    };
    if (!nome) { mostrar("Informe seu nome completo."); return; }
    if (!ehAdminAutorizado(nome)) {
      mostrar("Este nome não está na lista de administradores e criadores autorizados. Acesso permitido somente para Amira Jamal, Cicero Neres, Isabella Araújo, Sophia Roman, Júlia Fernandes e Raissa Silva.");
      return;
    }
    if (!validarSenha(senha)) { mostrar("A senha precisa ter ao menos 4 caracteres."); return; }
    if (senha !== senha2) { mostrar("As senhas não coincidem. Digite novamente."); return; }
    const nomeOficial = ADMINS_AUTORIZADOS.find(a => normalizarNome(a) === normalizarNome(nome));
    const $btn = $("#form-cadastro-admin button[type=submit]").prop("disabled", true).text("Salvando na nuvem...");
    const r = await apiAdmins("registrar", { nome: nomeOficial, senha });
    $btn.prop("disabled", false).text("Cadastrar senha de Administrador");
    if (!r.ok && !r.rede) { mostrar(r.erro || "Não foi possível salvar a senha na nuvem."); return; }
    const senhaHash = await hashSenha(senha);
    const u = montarUsuarioAdmin(nomeOficial, senhaHash);
    if (!guardarAdminLocal(nomeOficial, senhaHash, u.id, r.ok ? "nuvem" : "local")) {
      mostrar("A senha foi salva na nuvem, mas este navegador não conseguiu guardar a cópia local (janela anônima?). Use o login normalmente.");
      return;
    }
    let extras = LS.get("usuariosExtra", []);
    if (!Array.isArray(extras)) extras = [];
    extras = extras.filter(x => !(x.papel === "administrador" && normalizarNome(x.nome) === normalizarNome(nomeOficial)));
    extras.push(u);
    LS.set("usuariosExtra", extras);
    State.usuarios.usuarios = (State.usuarios.usuarios || []).filter(x => !(x.papel === "administrador" && normalizarNome(x.nome) === normalizarNome(nomeOficial)));
    State.usuarios.usuarios.push(u);
    log("cadastrou administrador", nomeOficial);
    fecharCadastroAdmin();
    State.currentUser = u;
    LS.set("sessao", { id: u.id });
    State.painelAba = "principal";
    toast(r.rede
      ? "Senha criada só neste aparelho (nuvem indisponível). Quando a conexão voltar, ela sobe para a nuvem."
      : "Senha de administrador criada na nuvem. Bem-vindo(a), " + primeiroNome(u.nome) + "!", 4200);
    renderNavPerfil();
    mostrarPainel();
  }

  /* ============ RENDER: carrinho (com pagamento completo) ============ */
  const PAY_ICONES = {
    pix: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l4.5 4.5-4.5 4.5-4.5-4.5L12 2z"/><path d="M2 12l4.5-4.5 4.5 4.5-4.5 4.5L2 12z"/><path d="M22 12l-4.5-4.5L13 12l4.5 4.5L22 12z"/><path d="M12 13l4.5 4.5L12 22l-4.5-4.5L12 13z"/></svg>',
    credito: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/><line x1="6" y1="15" x2="10" y2="15"/></svg>',
    debito: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/><circle cx="17" cy="15" r="1.5"/><circle cx="13.5" cy="15" r="1.5"/></svg>'
  };

  function pixCopiaCola(total) {
    const valor = Number(total).toFixed(2);
    return "00020126580014BR.GOV.BCB.PIX0136cantina.senai@pix.senai.br5204000053039865406" + valor + "5802BR5913CANTINA SENAI6009SAO PAULO62070503***6304ABCD";
  }
  function pixQrSVG(seed) {
    const n = 25, cells = [];
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 1000000007;
    const rnd = () => { h = (h * 1103515245 + 12345) % 2147483648; return h / 2147483648; };
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const finder = (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
      let on;
      if (finder) {
        const lx = x < 7 ? x : x - (n - 7), ly = y < 7 ? y : y - (n - 7);
        const borda = lx === 0 || lx === 6 || ly === 0 || ly === 6;
        const centro = lx >= 2 && lx <= 4 && ly >= 2 && ly <= 4;
        on = borda || centro;
      } else on = rnd() > 0.52;
      if (on) cells.push(`<rect x="${x}" y="${y}" width="1" height="1" fill="#1C1917"/>`);
    }
    return `<svg viewBox="0 0 ${n} ${n}" class="w-32 h-32 sm:w-36 sm:h-36 shrink-0 bg-white rounded-lg p-1" shape-rendering="crispEdges">${cells.join("")}</svg>`;
  }

  function renderPayDetalhe(total) {
    const p = State.pagamento;
    if (p.forma === "pix") {
      const codigo = pixCopiaCola(total);
      return `
        <div class="mt-2 bg-cream-light border border-cream-sand rounded-xl p-3.5 animata-fade-up">
          <div class="flex flex-col items-center gap-3 text-center sm:flex-row sm:items-start sm:text-left">
            ${pixQrSVG(codigo)}
            <div class="flex-1 min-w-0">
              <div class="font-semibold text-ink text-sm flex flex-wrap items-center justify-center gap-2 sm:justify-start">Pague com PIX
                <span class="text-[9px] uppercase tracking-wider font-bold text-wine-dark bg-gold/30 border border-gold/60 rounded-full px-2 py-0.5">Demonstração</span>
              </div>
              <p class="text-xs text-ink-soft mt-1 leading-relaxed">QR Code e código copia e cola ilustrativos. Num app publicado, a chave seria da cantina e o banco confirmaria o pagamento.</p>
            </div>
          </div>
          <div class="mt-2 bg-cream-dark border border-cream-sand rounded-lg px-2.5 py-2 text-[10px] text-ink-soft break-all font-mono">${codigo}</div>
          <button type="button" id="btn-copiar-pix" class="btn mt-2 w-full bg-sage-text hover:bg-forest text-cream-light font-semibold text-xs py-2 rounded-lg" data-codigo="${codigo}">Copiar código PIX</button>
          <p class="text-[10px] text-brick mt-2 leading-snug">Ambiente de demonstração: este código não cobra nenhum valor.</p>
        </div>`;
    }
    const bandeiras = ["Visa", "Mastercard", "Elo"].map(b => `
      <button type="button" class="pay-bandeira ${p.bandeira === b.toLowerCase() ? "ativa" : ""}" data-bandeira="${b.toLowerCase()}">${b}</button>`).join("");
    if (p.forma === "credito") {
      return `
        <div class="mt-2 bg-cream-light border border-cream-sand rounded-xl p-3.5 animata-fade-up">
          <div class="text-xs font-semibold text-ink-soft uppercase tracking-wider mb-2">Bandeira do cartão</div>
          <div class="flex flex-wrap gap-2">${bandeiras}</div>
          <div class="mt-3">
            <label class="block text-xs font-semibold text-ink-soft uppercase tracking-wider mb-1">Parcelamento</label>
            <select id="pay-parcelas" class="w-full rounded-xl border border-cream-sand bg-cream-light px-3 py-2 text-sm">
              ${[1, 2, 3, 4, 5, 6].map(n => `<option value="${n}" ${String(p.parcelas) === String(n) ? "selected" : ""}>${n}x de ${fmt(total / n)} sem juros</option>`).join("")}
            </select>
          </div>
          <p class="text-[11px] text-ink-soft mt-2">Pagamento na maquininha da cantina, na retirada do pedido.</p>
        </div>`;
    }
    return `
      <div class="mt-2 bg-cream-light border border-cream-sand rounded-xl p-3.5 animata-fade-up">
        <div class="text-xs font-semibold text-ink-soft uppercase tracking-wider mb-2">Bandeira do cartão</div>
        <div class="flex flex-wrap gap-2">${bandeiras}</div>
        <p class="text-[11px] text-ink-soft mt-3">Débito à vista: passe o cartão na maquininha da cantina na retirada do pedido.</p>
      </div>`;
  }

  function renderCarrinho() {
    const itens = State.carrinho;
    if (!itens.length) {
      $("#carrinho-conteudo").html(`
        <div class="text-center py-10 text-ink-soft">
          <p class="text-lg font-semibold text-ink">Seu pedido está vazio</p>
          <p class="text-sm mt-1">Que tal escolher algo do cardápio?</p>
          <button id="btn-ir-cardapio" class="mt-4 btn bg-wine text-cream-light font-semibold px-4 py-2 rounded-full">Ver cardápio</button>
        </div>`);
      atualizarCount();
      return;
    }
    const linhas = itens.map((it, idx) => `
      <div class="flex items-center gap-3 py-3 border-b border-cream-sand last:border-0">
        <span class="text-2xl">${it.emoji}</span>
        <div class="flex-1 min-w-0">
          <div class="font-semibold text-ink text-sm leading-snug">${escapeHtml(it.nome)}</div>
          <div class="text-xs text-ink-soft">${fmt(it.preco)}${it.obs ? " • " + escapeHtml(it.obs) : ""}</div>
        </div>
        <div class="flex items-center gap-1.5">
          <button class="btn-qtd btn w-7 h-7 rounded-full bg-cream-dark text-wine font-bold" data-idx="${idx}" data-delta="-1">−</button>
          <span class="w-6 text-center text-sm font-semibold">${it.qtd}</span>
          <button class="btn-qtd btn w-7 h-7 rounded-full bg-cream-dark text-wine font-bold" data-idx="${idx}" data-delta="1">+</button>
        </div>
        <button class="btn-rm btn text-brick text-xs px-2" data-idx="${idx}">remover</button>
      </div>`).join("");

    const subtotal = itens.reduce((s, it) => s + it.preco * it.qtd, 0);
    const taxa = itens.reduce((s, it) => s + 1.5 * it.qtd, 0);
    const meusPontos = getPontos();
    const desc = getDesconto(meusPontos);
    const descValor = subtotal * desc.pct / 100;
    const total = subtotal - descValor + taxa;
    const ptsGanhos = Math.floor(subtotal * PONTOS_POR_REAL);

    const payMetodos = [
      { id: "pix", nome: "PIX", desc: "QR Code + copia e cola", classe: "pay-pix" },
      { id: "credito", nome: "Cartão de Crédito", desc: "Visa, Mastercard, Elo", classe: "pay-cred" },
      { id: "debito", nome: "Cartão de Débito", desc: "Débito à vista na maquininha", classe: "pay-deb" }
    ];
    const payHtml = payMetodos.map(m => `
      <div class="pay-method">
        <input type="radio" name="forma-pagamento" id="pay-${m.id}" value="${m.id}" ${State.pagamento.forma === m.id ? "checked" : ""} />
        <label for="pay-${m.id}">
          <span class="pay-radio"></span>
          <span class="pay-icone ${m.classe}">${PAY_ICONES[m.id]}</span>
          <span><span class="block text-sm font-semibold text-ink">${m.nome}</span><span class="block text-[11px] text-ink-soft">${m.desc}</span></span>
        </label>
      </div>`).join("");

    const descLinha = desc.pct > 0
      ? `<div class="flex justify-between text-sage-text font-semibold"><span>Desconto fidelidade (${desc.pct}%)</span><span>− ${fmt(descValor)}</span></div>`
      : (desc.proximoMarco ? `<div class="flex justify-between text-ink-soft text-xs"><span>Faltam ${pontosFormatar(desc.falta)} pts pra ${desc.proximoPct}% off</span><span></span></div>` : "");

    const fidelidadeBox = State.currentUser
      ? `<div class="mt-3 bg-sage-bg border border-sage-text/30 rounded-xl p-3 text-sm">
            <div class="flex items-center justify-between">
              <span class="text-sage-text font-semibold">Seus pontos</span>
              <span class="font-food font-bold text-sage-text text-lg">${pontosFormatar(meusPontos)} pts</span>
            </div>
            <div class="pontos-bar mt-2 relative">
              <div class="pontos-fill" style="width:${Math.min(100, meusPontos / 50000 * 100)}%"></div>
              <span class="pontos-marco" style="left:20%"></span>
              <span class="pontos-marco" style="left:100%"></span>
            </div>
            <div class="flex justify-between text-[10px] text-ink-soft mt-1"><span>10k = 20% off</span><span>50k = 50% off</span></div>
            <p class="text-xs text-ink-soft mt-1">${desc.label}. ${desc.proximoMarco ? "Faltam " + pontosFormatar(desc.falta) + " pts pra " + desc.proximoPct + "%." : "Você está no topo da fidelidade!"}</p>
          </div>`
      : `<p class="mt-3 text-xs text-ink-soft">Crie sua conta para acumular pontos e ganhar desconto.</p>`;

    $("#carrinho-conteudo").html(`
      <div class="divide-y divide-cream-sand">${linhas}</div>
      <div class="mt-4 space-y-1 text-sm">
        <div class="flex justify-between text-ink-soft"><span>Subtotal</span><span>${fmt(subtotal)}</span></div>
        <div class="flex justify-between text-ink-soft"><span>Embalagem p/ viagem (R$ 1,50/item)</span><span>${fmt(taxa)}</span></div>
        ${descLinha}
        <div class="flex justify-between font-food font-bold text-wine text-lg pt-2 border-t border-cream-sand"><span>Total</span><span>${fmt(total)}</span></div>
      </div>
      ${fidelidadeBox}
      <div class="mt-4">
        <label class="block text-xs font-semibold text-ink-soft uppercase tracking-wider mb-2">Forma de pagamento</label>
        <div class="grid gap-2">${payHtml}</div>
        <div id="pay-detalhe">${renderPayDetalhe(total)}</div>
      </div>
      <div class="mt-4">
        <label class="block text-xs font-semibold text-ink-soft uppercase tracking-wider mb-1">Observação do pedido</label>
        <input id="carrinho-obs-geral" type="text" class="w-full rounded-xl border border-cream-sand bg-cream-light px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-wine/40" placeholder="Ex.: sem maionese, sem cebola" />
      </div>
      <button id="btn-enviar-pedido" class="btn mt-4 w-full bg-wine hover:bg-wine-dark text-cream-light font-semibold py-3 rounded-xl shadow-soft">
        ${State.currentUser ? "Enviar pedido à cantina" : "Criar conta para enviar"}
      </button>
      ${State.currentUser ? `<p class="mt-2 text-[11px] text-sage-text font-semibold text-center">Ao finalizar você ganha +${pontosFormatar(ptsGanhos)} pontos</p>` : `<p class="mt-2 text-[11px] text-ink-soft text-center">Seu pedido vai para a fila do funcionário da cantina.</p>`}
    `);
    atualizarCount();
  }

  function atualizarCount() {
    const n = State.carrinho.reduce((s, it) => s + it.qtd, 0);
    const $c = $("#carrinho-count");
    if (n > 0) { $c.text(n).removeClass("hidden"); } else { $c.addClass("hidden").text(0); }
  }

  /* ============ MODAL: detalhe produto ============ */
  function abrirProduto(id) {
    const i = itemById(id);
    if (!i) return;
    const cat = catObj(i.categoria);
    const disp = disponivel(i.id);
    const alerg = temAlergia(i);
    $("#modal-produto-inner").html(`
      <div class="relative h-44 bg-gradient-to-br from-cream-sand to-cream-dark flex items-center justify-center overflow-hidden">
        <span class="text-7xl">${i.emoji || cat.icone}</span>
        ${i.imagem ? `<img src="${i.imagem}" alt="${escapeHtml(i.nome)}" class="absolute inset-0 w-full h-full object-cover"/>` : ``}
        <button id="btn-fechar-produto" class="absolute top-3 right-3 bg-ink/60 text-cream-light w-8 h-8 rounded-full text-xl leading-none">×</button>
        <span class="absolute top-3 left-3 text-[11px] font-semibold smallcaps text-wine bg-cream-light/90 px-2 py-0.5 rounded-full">${cat.nome}</span>
      </div>
      <div class="p-5">
        <h3 class="font-food font-bold text-2xl text-ink">${escapeHtml(i.nome)}</h3>
        <p class="mt-2 text-ink-soft text-sm leading-relaxed">${escapeHtml(i.descricao)}</p>
        ${(i.alergias || []).length ? `<div class="mt-3 text-xs ${alerg ? "text-brick" : "text-ink-soft"} bg-${alerg ? "brick/10" : "cream-dark"} rounded-lg px-3 py-2">Contém: ${(i.alergias || []).join(", ")}</div>` : `<div class="mt-3 text-xs text-sage-text bg-sage-bg rounded-lg px-3 py-2">Sem alérgenos cadastrados</div>`}
        <div class="mt-4">
          <label class="block text-xs font-semibold text-ink-soft uppercase tracking-wider mb-1">Observação deste item</label>
          <input id="produto-obs" type="text" class="w-full rounded-xl border border-cream-sand bg-cream-light px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-wine/40" placeholder="Ex.: sem cebola e sem tomate" />
          <p class="mt-1 text-[11px] text-ink-soft">A observação vai junto do seu pedido para a cozinha.</p>
        </div>
        <div class="mt-4 flex items-center justify-between">
          <span class="font-food font-bold text-wine text-2xl">${fmt(i.preco)}</span>
          ${disp ? `<button class="btn-add-modal btn bg-wine hover:bg-wine-dark text-cream-light font-semibold px-4 py-2 rounded-full" data-id="${i.id}">+ Adicionar ao pedido</button>` : `<span class="text-brick font-semibold">Item esgotado</span>`}
        </div>
      </div>`);
    $("#modal-produto").removeClass("hidden").find(".animata-scale");
  }

  /* ============ AÇÕES: carrinho ============ */
  function addCarrinho(id, obs) {
    const i = itemById(id);
    if (!i || !disponivel(id)) return;
    const existente = State.carrinho.find(c => c.id === id && c.obs === (obs || ""));
    if (existente) { existente.qtd++; } else {
      State.carrinho.push({ id: i.id, nome: i.nome, preco: i.preco, qtd: 1, obs: obs || "", emoji: i.emoji || catObj(i.categoria).icone });
    }
    renderCarrinho();
    toast(`"${i.nome}" adicionado ao pedido`);
    log("adicionou item", i.nome);
  }
  function altQtd(idx, delta) {
    const it = State.carrinho[idx];
    if (!it) return;
    it.qtd += delta;
    if (it.qtd <= 0) State.carrinho.splice(idx, 1);
    renderCarrinho();
  }
  function rmCarrinho(idx) { State.carrinho.splice(idx, 1); renderCarrinho(); }

  function detalhePagamentoTexto() {
    const p = State.pagamento;
    if (p.forma === "pix") return "PIX (QR Code / copia e cola)";
    if (p.forma === "credito") return "Crédito " + p.bandeira + " · " + p.parcelas + "x";
    return "Débito " + p.bandeira + " à vista";
  }

  /* ============ AÇÕES: pedido ============ */
  function enviarPedido(obsGeral) {
    if (!State.carrinho.length) { toast("Pedido vazio."); return; }
    if (!State.currentUser) {
      toast("Crie sua conta para enviar o pedido.");
      abrirCadastro();
      return;
    }
    const subtotal = State.carrinho.reduce((s, it) => s + it.preco * it.qtd, 0);
    const taxa = State.carrinho.reduce((s, it) => s + 1.5 * it.qtd, 0);
    const desc = getDesconto();
    const descValor = subtotal * desc.pct / 100;
    const total = subtotal - descValor + taxa;
    const forma = State.pagamento.forma || "pix";
    const num = (State.pedidos.length + 1).toString().padStart(4, "0");
    const pedido = {
      id: "PED-" + num,
      usuarioId: State.currentUser.id,
      usuarioNome: State.currentUser.nome,
      turma: State.currentUser.turma || "",
      area: State.currentUser.area || "",
      itens: State.carrinho.map(c => $.extend({}, c)),
      subtotal, taxaViagem: taxa, descontoPct: desc.pct, descontoValor: descValor, total,
      formaPagamento: forma,
      detalhePagamento: detalhePagamentoTexto(),
      pontosGanhos: Math.floor(subtotal * PONTOS_POR_REAL),
      obs: obsGeral || "",
      status: "Recebido",
      criadoEm: new Date().toISOString(),
      atualizadoEm: new Date().toISOString()
    };
    State.pedidos.unshift(pedido);
    LS.set("pedidos", State.pedidos);
    const ptsAntes = getPontos();
    ganharPontos(pedido.pontosGanhos, "pedido " + pedido.id);
    State.carrinho = [];
    renderCarrinho();
    $("#modal-carrinho").addClass("hidden");
    log("enviou pedido", pedido.id + " (" + pedido.itens.length + " itens, " + fmt(pedido.total) + ", " + forma + ")");
    toast("Pedido " + pedido.id + " enviado! +" + pontosFormatar(pedido.pontosGanhos) + " pts (total " + pontosFormatar(ptsAntes + pedido.pontosGanhos) + ")", 3600);
    renderPainel();
  }

  /* ============ LOGIN ============ */
  let _loginPapel = "aluno";
  function abrirLogin(papel) {
    _loginPapel = papel || "aluno";
    const isAdmin = _loginPapel === "administrador";
    const p = papelObj(_loginPapel);
    const u = (State.usuarios.usuarios || []).find(x => x.papel === _loginPapel);
    $("#login-icone").text(isAdmin ? "" : p.icone);
    $("#login-titulo").text(isAdmin ? "Acesso de Administrador" : "Entrar na Cantina SENAI");
    $("#login-desc").text(isAdmin ? "Exclusivo dos 6 administradores e criadores autorizados" : (p.descricao || "Faça login para continuar"));
    $("#login-email-label").text(isAdmin ? "Nome completo do administrador" : "E-mail / usuário");
    $("#login-email").attr("placeholder", isAdmin ? "Ex.: Amira Jamal" : "nome@senai").val("");
    $("#login-senha").val("");
    $("#login-erro").addClass("hidden");
    $("#login-dica").html(isAdmin
      ? `Autorizados: <strong>Amira Jamal, Cicero Neres, Isabella Araújo, Sophia Roman, Júlia Fernandes e Raissa Silva</strong>. Primeiro acesso? Crie sua senha abaixo.`
      : "Use o e-mail e a senha que você definiu no cadastro.");
    $("#btn-ir-cadastro").toggleClass("hidden", isAdmin).text("Não tem conta? Cadastre-se");
    $("#btn-ir-cadastro-admin").toggleClass("hidden", !isAdmin);
    if (isAdmin) renderAdminStatus(); else $("#login-admin-status").addClass("hidden");
    $("#modal-login").removeClass("hidden");
    setTimeout(() => (isAdmin ? $("#login-email") : $("#login-senha")).focus(), 100);
  }
  function fecharLogin() { $("#modal-login").addClass("hidden"); }

  /* Lista de senhas (nuvem + cópia local) no login de administrador */
  let _adminResetAlvo = null;
  function desenharAdminStatus(itens, origem) {
    const html = ADMINS_AUTORIZADOS.map(nome => {
      const tem = itens.some(x => normalizarNome(x.nome) === normalizarNome(nome));
      return `<div class="flex items-center justify-between gap-2">
        <span class="${tem ? "text-sage-text font-semibold" : "text-ink-soft"}">${tem ? "✓" : "○"} ${escapeHtml(nome)}</span>
        ${tem ? `<button type="button" class="btn-admin-redefinir text-[10px] text-brick underline" data-nome="${escapeHtml(nome)}">Redefinir</button>` : `<span class="text-[10px] text-ink-soft">sem senha</span>`}
      </div>`;
    }).join("");
    const total = ADMINS_AUTORIZADOS.filter(n => itens.some(x => normalizarNome(x.nome) === normalizarNome(n))).length;
    $("#admin-status-lista").html(html);
    $("#admin-status-contador").text(total + "/6 criadas");
    $("#admin-status-origem").text(origem === "nuvem"
      ? "Na nuvem: vale em qualquer aparelho"
      : !USAR_NUVEM
        ? "Senhas salvas neste aparelho"
        : origem === "offline"
          ? "Sem acesso à nuvem: mostrando o que está salvo neste aparelho"
          : "Verificando a nuvem...");
    $("#admin-reset-box").addClass("hidden");
    _adminResetAlvo = null;
    $("#login-admin-status").removeClass("hidden");
  }
  async function migrarAdminsLocais(nuvem) {
    const pendentes = adminsSalvos().filter(a => a.senha && !nuvem.some(n => normalizarNome(n.nome) === normalizarNome(a.nome)));
    for (const a of pendentes) {
      const r = await apiAdmins("registrar", { nome: a.nome, senha: a.senha });
      if (r.ok) {
        guardarAdminLocal(a.nome, await hashSenha(a.senha), a.id, "nuvem");
        toast("Senha de " + a.nome + " enviada para a nuvem.", 3200);
      }
    }
  }
  async function renderAdminStatus() {
    const locais = adminsSalvos().map(a => ({ nome: a.nome }));
    desenharAdminStatus(locais, "local");
    const r = await apiAdmins("status");
    if (!r.ok || !r.data || !r.data.admins) { desenharAdminStatus(locais, "offline"); return; }
    let lista = r.data.admins.filter(a => a.temSenha);
    desenharAdminStatus(lista, "nuvem");
    const temPendente = adminsSalvos().some(a => a.senha && !lista.some(n => normalizarNome(n.nome) === normalizarNome(a.nome)));
    if (temPendente) {
      await migrarAdminsLocais(lista);
      const r2 = await apiAdmins("status");
      if (r2.ok && r2.data && r2.data.admins) {
        lista = r2.data.admins.filter(a => a.temSenha);
        desenharAdminStatus(lista, "nuvem");
      }
    }
  }
  function abrirRedefinirAdmin(nome) {
    _adminResetAlvo = nome;
    $("#admin-reset-texto").text("Apagar a senha de " + nome + " na nuvem e neste aparelho? A pessoa poderá criar uma nova senha no primeiro acesso.");
    $("#admin-reset-box").removeClass("hidden");
  }
  async function redefinirSenhaAdmin() {
    if (!_adminResetAlvo) return;
    const nome = _adminResetAlvo;
    const $b = $("#btn-admin-reset-confirmar").prop("disabled", true).text("Apagando...");
    const r = await apiAdmins("redefinir", { nome });
    $b.prop("disabled", false).text("Apagar senha");
    if (!r.ok && !r.rede) { toast(r.erro || "Não foi possível apagar a senha na nuvem.", 3600); return; }
    const lista = adminsSalvos().filter(a => normalizarNome(a.nome) !== normalizarNome(nome));
    guardarAdmins(lista);
    let extras = LS.get("usuariosExtra", []);
    if (Array.isArray(extras)) {
      extras = extras.filter(x => !(x.papel === "administrador" && normalizarNome(x.nome) === normalizarNome(nome)));
      LS.set("usuariosExtra", extras);
    }
    State.usuarios.usuarios = (State.usuarios.usuarios || []).filter(u => !(u.papel === "administrador" && normalizarNome(u.nome) === normalizarNome(nome)));
    if (State.currentUser && State.currentUser.papel === "administrador" && normalizarNome(State.currentUser.nome) === normalizarNome(nome)) {
      State.currentUser = null;
      LS.set("sessao", null);
      renderNavPerfil();
    }
    log("redefiniu senha de administrador", nome);
    toast(r.rede
      ? "Sem internet: a senha foi apagada só neste aparelho."
      : "Senha de " + nome + " apagada na nuvem. Já pode criar uma nova.", 3800);
    renderAdminStatus();
  }

  async function tentarLogin(email, senha) {
    const entrada = (email || "").trim();
    let u;
    if (_loginPapel === "administrador") {
      const falhar = (msg) => {
        const $err = $("#login-erro").removeClass("hidden");
        $("#modal-login .animata-scale").addClass("animata-shake");
        setTimeout(() => $("#modal-login .animata-scale").removeClass("animata-shake"), 500);
        $err.text(msg);
        return false;
      };
      if (!ehAdminAutorizado(entrada)) return falhar("Acesso negado. Somente os administradores e criadores autorizados podem entrar.");
      const nomeOficial = ADMINS_AUTORIZADOS.find(a => normalizarNome(a) === normalizarNome(entrada));
      const $btn = $("#form-login button[type=submit]").prop("disabled", true).text("Conferindo na nuvem...");
      const r = await apiAdmins("login", { nome: nomeOficial, senha });
      $btn.prop("disabled", false).text("Entrar");
      const salvo = adminSalvo(nomeOficial);
      const hash = await hashSenha(senha);
      if (r.rede) {
        const confere = salvo && (salvo.senhaHash === hash || salvo.senha === senha);
        if (!confere) return falhar(salvo
          ? "Sem internet e a senha não confere com a salva neste aparelho."
          : "Sem internet e " + nomeOficial + " ainda não tem senha salva neste aparelho.");
        toast("Sem acesso à nuvem: entrando com a senha salva neste aparelho.", 3000);
      } else if (!r.ok) {
        return falhar(r.erro || "Não foi possível conferir a senha.");
      }
      guardarAdminLocal(nomeOficial, hash, salvo && salvo.id, r.rede ? "local" : "nuvem");
      u = (State.usuarios.usuarios || []).find(x => x.papel === "administrador" && normalizarNome(x.nome) === normalizarNome(nomeOficial));
      if (!u) {
        u = montarUsuarioAdmin(nomeOficial, hash, salvo && salvo.id);
        State.usuarios.usuarios.push(u);
        let extras = LS.get("usuariosExtra", []);
        if (!Array.isArray(extras)) extras = [];
        extras.push(u);
        LS.set("usuariosExtra", extras);
      } else { u.senha = hash; }
    } else {
      u = (State.usuarios.usuarios || []).find(x =>
        ((x.email || "").toLowerCase() === entrada.toLowerCase() || normalizarNome(getPerfil(x.id).usuario || "") === normalizarNome(entrada)) &&
        x.senha === senha && x.papel === _loginPapel);
      if (!u) {
        const $err = $("#login-erro").removeClass("hidden");
        $("#modal-login .animata-scale").addClass("animata-shake");
        setTimeout(() => $("#modal-login .animata-scale").removeClass("animata-shake"), 500);
        $err.text("E-mail/usuário ou senha incorretos. Verifique e tente novamente.");
        return false;
      }
    }
    State.currentUser = u;
    LS.set("sessao", { id: u.id });
    fecharLogin();
    log("login", u.papel + " - " + u.nome);
    toast("Bem-vindo(a), " + primeiroNome(u.nome) + "!");
    State.painelAba = "principal";
    renderNavPerfil();
    mostrarPainel();
    return true;
  }

  function logout() {
    log("logout", State.currentUser ? State.currentUser.papel : "");
    State.currentUser = null;
    LS.set("sessao", null);
    $("#painel-logado").addClass("hidden");
    $("#bloco-cadastro-inline").removeClass("hidden");
    $("#modal-perfil").addClass("hidden");
    renderNavPerfil();
    toast("Você saiu da conta.");
  }

  function mostrarPainel() {
    if (!State.currentUser) return;
    atualizarCabecalhoPainel();
    $("#bloco-cadastro-inline").addClass("hidden");
    $("#painel-logado").removeClass("hidden");
    renderPainel();
    $("html, body").animate({ scrollTop: $("#area-cadastro").offset().top - 80 }, 400);
  }

  function atualizarCabecalhoPainel() {
    if (!State.currentUser) return;
    const perfil = getPerfil();
    $("#painel-avatar-wrap").html(avatarHTML(State.currentUser, 16));
    $("#painel-titulo").text(State.currentUser.papel === "administrador" ? "Administrador & Criador" : "Meu Perfil");
    const extra = State.currentUser.turma ? " • " + State.currentUser.turma : (State.currentUser.area ? " • " + State.currentUser.area : (State.currentUser.cargo ? " • " + State.currentUser.cargo : ""));
    $("#painel-usuario").text((perfil.usuario || State.currentUser.nome) + extra);
  }

  /* ============ CARTEIRA (mini jogos) ============ */
  function renderCarteiraJogos() {
    const $box = $("#carteira-jogos"); if (!$box.length) return;
    if (!State.currentUser) {
      $box.html(`<div class="bg-cream-dark border border-cream-sand rounded-2xl p-4 text-center text-sm text-ink-soft">Crie sua conta para acumular pontos nos jogos e ganhar desconto nas comidas.</div>`);
      return;
    }
    const meusPontos = getPontos();
    const desc = getDesconto(meusPontos);
    const pctBar = Math.min(100, meusPontos / 50000 * 100);
    $box.html(`
      <div class="bg-gradient-to-br from-sage-bg to-cream-light border border-sage-text/30 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center gap-4">
        <div class="flex items-center gap-4 flex-1">
          <div>
            <div class="text-[10px] text-sage-text uppercase tracking-wider font-semibold">Seus pontos</div>
            <div class="font-food text-2xl font-bold text-sage-text leading-none">${pontosFormatar(meusPontos)} <span class="text-sm">pts</span></div>
          </div>
          <div class="flex-1 min-w-[160px]">
            <div class="pontos-bar relative"><div class="pontos-fill" style="width:${pctBar}%"></div><span class="pontos-marco" style="left:20%"></span><span class="pontos-marco" style="left:100%"></span></div>
            <div class="flex justify-between text-[10px] text-ink-soft mt-1"><span>10k = 20% off</span><span>50k = 50% off</span></div>
          </div>
        </div>
        <div class="text-left sm:text-right">
          <div class="text-[10px] text-ink-soft uppercase tracking-wider">Desconto atual</div>
          <div class="font-food text-xl font-bold ${desc.pct > 0 ? "text-sage-text" : "text-ink-soft"}">${desc.pct}%</div>
          <div class="text-[11px] text-ink-soft">${desc.proximoMarco ? "Faltam " + pontosFormatar(desc.falta) + " pts pra " + desc.proximoPct + "%" : "Topo da fidelidade!"}</div>
        </div>
      </div>`);
  }

  /* ============ PAINEL: abas ============ */
  function renderPainel() {
    if (!State.currentUser) return;
    atualizarCabecalhoPainel();
    $(".btn-painel-aba").each(function () {
      const ativa = $(this).data("aba") === State.painelAba;
      $(this).toggleClass("bg-gold text-wine-dark", ativa).toggleClass("text-cream-light hover:bg-cream-light/10", !ativa);
    });
    const html = State.painelAba === "perfil" ? perfilHTML() : painelPorPapel();
    $("#painel-conteudo").html(html);
    renderCarteiraJogos();
  }

  function painelPorPapel() {
    const r = State.currentUser.papel;
    if (r === "aluno" || r === "funcionario") return painelComum();
    if (r === "proprietario") return painelProprietario();
    if (r === "administrador") return painelAdministrador();
    return painelComum();
  }

  /* ============ PAINEL: PERFIL DO USUÁRIO ============ */
  function perfilHTML() {
    const u = State.currentUser;
    const perfil = getPerfil();
    const pontos = getPontos();
    const desc = getDesconto(pontos);
    const pctBar = Math.min(100, pontos / 50000 * 100);
    const ehAdmin = u.papel === "administrador";
    const catLabel = ehAdmin ? "Administrador & Criador" : (u.papel === "funcionario" ? "Funcionário SENAI" : "Aluno");
    const catDetalhe = ehAdmin ? "Acesso exclusivo autorizado" : (u.papel === "funcionario" ? (u.area || "Área não informada") : (u.turma || "Turma não informada"));
    return `
      <div class="grid lg:grid-cols-3 gap-5">
        <!-- Cartão do avatar -->
        <div class="lg:col-span-1 bg-gradient-to-br from-wine to-wine-light text-cream-light rounded-2xl p-5 flex flex-col items-center text-center">
          <div id="perfil-avatar-grande" class="w-28 h-28 rounded-full bg-gold/30 border-4 border-gold overflow-hidden flex items-center justify-center shadow-soft">
            ${avatarHTML(u, 30)}
          </div>
          <div class="mt-3 font-food text-xl font-bold leading-tight">${escapeHtml(u.nome)}</div>
          <div class="text-sm text-gold font-semibold mt-0.5">${escapeHtml(perfil.usuario || "@" + normalizarNome(u.nome).replace(/\s+/g, "."))}</div>
          <span class="mt-2 inline-flex items-center gap-1 bg-cream-light/15 border border-cream-light/25 text-[11px] font-semibold px-3 py-1 rounded-full">${escapeHtml(catLabel)}</span>
          <div class="mt-1 text-xs text-cream-light/80">${escapeHtml(catDetalhe)}</div>
          <div class="mt-4 flex flex-wrap justify-center gap-2">
            <label for="perfil-foto-input" class="btn cursor-pointer bg-gold hover:bg-gold/90 text-wine-dark text-xs font-bold px-3.5 py-2 rounded-full">Trocar foto</label>
            ${perfil.foto ? `<button type="button" id="btn-remover-foto" class="btn bg-cream-light/15 hover:bg-cream-light/25 text-cream-light text-xs font-semibold px-3.5 py-2 rounded-full border border-cream-light/25">Remover</button>` : ""}
          </div>
          <input type="file" id="perfil-foto-input" accept="image/*" class="hidden" />
          <p class="mt-2 text-[10px] text-cream-light/70">A foto fica salva no seu aparelho e funciona offline.</p>
          <button type="button" id="btn-sair-perfil" class="btn mt-4 w-full bg-cream-light/15 hover:bg-brick text-cream-light text-sm font-semibold py-2.5 rounded-xl border border-cream-light/25">Sair da conta</button>
        </div>

        <!-- Dados e pontos -->
        <div class="lg:col-span-2 space-y-5">
          <div class="bg-cream-dark/60 border border-cream-sand rounded-2xl p-5">
            <div class="flex items-center justify-between gap-2 mb-3">
              <h3 class="font-food font-bold text-lg text-ink">Meus dados</h3>
              <span class="text-[11px] text-ink-soft">Salvos offline neste aparelho</span>
            </div>
            <form id="form-perfil" class="grid sm:grid-cols-2 gap-3">
              <div class="sm:col-span-2">
                <label class="block text-xs font-semibold text-ink-soft uppercase tracking-wider mb-1" for="perfil-usuario">Nome de usuário</label>
                <input id="perfil-usuario" type="text" class="w-full rounded-xl border border-cream-sand bg-cream-light px-4 py-2.5 text-sm" value="${escapeHtml(perfil.usuario || (u.usuario ? "@" + String(u.usuario).replace(/^@+/, "") : ""))}" placeholder="@seunome" maxlength="24" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-ink-soft uppercase tracking-wider mb-1">Nome completo</label>
                <input type="text" class="w-full rounded-xl border border-cream-sand bg-cream-light px-4 py-2.5 text-sm bg-cream-sand/30" value="${escapeHtml(u.nome)}" readonly />
              </div>
              <div>
                <label class="block text-xs font-semibold text-ink-soft uppercase tracking-wider mb-1">Ano de nascimento</label>
                <input type="text" class="w-full rounded-xl border border-cream-sand bg-cream-light px-4 py-2.5 text-sm bg-cream-sand/30" value="${escapeHtml(u.anoNascimento || "—")}" readonly />
              </div>
              <div>
                <label class="block text-xs font-semibold text-ink-soft uppercase tracking-wider mb-1">E-mail</label>
                <input type="text" class="w-full rounded-xl border border-cream-sand bg-cream-light px-4 py-2.5 text-sm bg-cream-sand/30" value="${escapeHtml(u.email || "—")}" readonly />
              </div>
              <div>
                <label class="block text-xs font-semibold text-ink-soft uppercase tracking-wider mb-1">Localização do cadastro</label>
                <input type="text" class="w-full rounded-xl border border-cream-sand bg-cream-light px-4 py-2.5 text-sm bg-cream-sand/30" value="${escapeHtml(u.localizacao || "—")}" readonly />
              </div>
              <div class="sm:col-span-2 flex flex-wrap gap-2 pt-1">
                <button type="submit" class="btn bg-wine hover:bg-wine-dark text-cream-light font-semibold text-sm px-4 py-2.5 rounded-full">Salvar nome de usuário</button>
                <a href="#cardapio" class="btn bg-cream-light border border-cream-sand text-ink font-semibold text-sm px-4 py-2.5 rounded-full">Ver cardápio</a>
              </div>
            </form>
          </div>

          <div class="bg-gradient-to-br from-sage-bg to-cream-light border border-sage-text/30 rounded-2xl p-5">
            <div class="flex items-center justify-between mb-2">
              <div>
                <div class="text-xs text-sage-text uppercase tracking-wider font-semibold">Carteira de pontos</div>
                <div class="font-food text-3xl font-bold text-sage-text">${pontosFormatar(pontos)} <span class="text-base">pts</span></div>
              </div>
              <div class="text-right">
                <div class="text-xs text-ink-soft uppercase tracking-wider">Desconto atual</div>
                <div class="font-food text-2xl font-bold ${desc.pct > 0 ? "text-sage-text" : "text-ink-soft"}">${desc.pct}%</div>
              </div>
            </div>
            <div class="pontos-bar relative">
              <div class="pontos-fill" style="width:${pctBar}%"></div>
              <span class="pontos-marco" style="left:20%" title="10.000 pts = 20%"></span>
              <span class="pontos-marco" style="left:100%" title="50.000 pts = 50%"></span>
            </div>
            <div class="flex justify-between text-[11px] text-ink-soft mt-1.5">
              <span>10k pts → 20% off</span><span>50k pts → 50% off</span>
            </div>
            <p class="text-sm text-ink mt-2">${desc.label}.${desc.proximoMarco ? ` Faltam <strong class="text-sage-text">${pontosFormatar(desc.falta)}</strong> pts pra <strong>${desc.proximoPct}%</strong> de desconto.` : " Você está no topo da fidelidade!"}</p>
            ${extratoHTML()}
          </div>
        </div>
      </div>`;
  }

  function extratoHTML() {
    const extrato = getExtrato().slice(0, 6);
    if (!extrato.length) return "";
    return `
      <div class="mt-3 border-t border-sage-text/20 pt-2">
        <div class="text-[11px] uppercase tracking-wider text-ink-soft font-semibold mb-1">Extrato recente</div>
        <ul class="space-y-1">
          ${extrato.map(e => `<li class="flex justify-between text-xs"><span class="text-ink-soft truncate">${escapeHtml(e.acao)}</span><span class="font-semibold text-sage-text shrink-0 ml-2">+${pontosFormatar(e.qtd)}</span></li>`).join("")}
        </ul>
      </div>`;
  }

  /* ============ PAINEL: aluno / funcionário ============ */
  function painelComum() {
    const meus = State.pedidos.filter(p => p.usuarioId === State.currentUser.id);
    const statusCor = { "Recebido": "bg-brick/15 text-brick", "Em preparo": "bg-gold/20 text-ink", "Pronto": "bg-sage-bg text-sage-text", "Entregue": "bg-cream-dark text-ink-soft", "Cancelado": "bg-ink/10 text-ink-soft" };
    const tbl = meus.length ? `
      <div class="overflow-x-auto rounded-xl border border-cream-sand">
      <table class="w-full text-sm">
        <thead class="bg-cream-dark text-ink-soft text-xs uppercase tracking-wider">
          <tr><th class="text-left px-3 py-2">Pedido</th><th class="text-left px-3 py-2">Itens</th><th class="text-right px-3 py-2">Total</th><th class="text-center px-3 py-2">Status</th><th class="text-left px-3 py-2">Horário</th></tr>
        </thead>
        <tbody class="divide-y divide-cream-sand">
          ${meus.map(p => `
            <tr>
              <td class="px-3 py-2 font-mono text-wine font-semibold">${p.id}</td>
              <td class="px-3 py-2 text-ink-soft">${p.itens.map(i => i.qtd + "× " + i.nome).join(", ")}</td>
              <td class="px-3 py-2 text-right font-semibold">${fmt(p.total)}</td>
              <td class="px-3 py-2 text-center"><span class="inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold ${statusCor[p.status] || ""}">${p.status}</span></td>
              <td class="px-3 py-2 text-ink-soft text-xs">${new Date(p.criadoEm).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</td>
            </tr>`).join("")}
        </tbody>
      </table></div>` : `<div class="text-center text-ink-soft py-8 bg-cream-dark/50 rounded-xl">Você ainda não fez pedidos.</div>`;

    const alergiasOn = State.alergias.length
      ? `<span class="text-sage-text font-semibold">${State.alergias.join(", ")}</span>`
      : `<span class="text-ink-soft">nenhuma restrição marcada</span>`;

    return `
      <div class="grid sm:grid-cols-3 gap-3 mb-5">
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Pedidos feitos</div><div class="font-food text-2xl font-bold text-wine">${meus.length}</div></div>
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Em andamento</div><div class="font-food text-2xl font-bold text-wine">${meus.filter(p => p.status !== "Entregue" && p.status !== "Cancelado").length}</div></div>
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Total gasto</div><div class="font-food text-2xl font-bold text-wine">${fmt(meus.reduce((s, p) => s + p.total, 0))}</div></div>
      </div>
      <div class="flex flex-wrap gap-2.5 mb-5">
        <a href="#cardapio" class="btn bg-wine text-cream-light font-semibold px-4 py-2 rounded-full text-sm">Ver cardápio</a>
        <button id="btn-aluno-quiz" class="btn bg-cream-light border border-cream-sand text-ink font-semibold px-4 py-2 rounded-full text-sm">Quiz Interativo</button>
        <button id="btn-aluno-carrinho" class="btn bg-cream-light border border-cream-sand text-ink font-semibold px-4 py-2 rounded-full text-sm">Meu pedido</button>
        <button id="btn-aluno-jogos" class="btn bg-cream-light border border-cream-sand text-ink font-semibold px-4 py-2 rounded-full text-sm">Mini Jogos</button>
        <button id="btn-aluno-giro" class="btn bg-sage-text hover:bg-forest text-cream-light font-semibold px-4 py-2 rounded-full text-sm">Giro da Sorte</button>
      </div>
      <p class="text-sm text-ink-soft mb-4">Suas restrições ativas: ${alergiasOn}.</p>
      <h3 class="font-food font-bold text-lg text-ink mb-3">Meus pedidos</h3>
      ${tbl}
      <p class="mt-4 text-xs text-ink-soft">O status é atualizado pela cantina em tempo real. Fique de olho em "Pronto" para buscar no balcão.</p>
    `;
  }

  /* ============ PAINEL: FUNCIONÁRIO ============ */
  const STATUS_FLOW = ["Recebido", "Em preparo", "Pronto", "Entregue"];
  function painelFuncionario() {
    const ativos = State.pedidos.filter(p => p.status !== "Entregue" && p.status !== "Cancelado");
    const fila = ativos.length ? ativos.map(p => `
      <div class="kanban-card bg-cream-light border border-cream-sand rounded-xl p-4" data-id="${p.id}">
        <div class="flex items-center justify-between">
          <span class="font-mono font-bold text-wine">${p.id}</span>
          <span class="text-xs text-ink-soft">${new Date(p.criadoEm).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</span>
        </div>
        <div class="text-xs text-ink-soft mt-0.5">${escapeHtml(p.usuarioNome)}${p.turma ? " • " + escapeHtml(p.turma) : ""}${p.area ? " • " + escapeHtml(p.area) : ""}</div>
        <ul class="mt-2 space-y-1 text-sm">
          ${p.itens.map(i => `<li class="flex justify-between"><span>${i.emoji} ${i.qtd}× ${escapeHtml(i.nome)}</span><span class="text-ink-soft">${fmt(i.preco * i.qtd)}</span></li>`).join("")}
        </ul>
        ${p.obs ? `<div class="mt-2 text-xs text-brick bg-brick/10 rounded px-2 py-1">${escapeHtml(p.obs)}</div>` : ""}
        <div class="mt-2 text-xs text-ink-soft">Pagamento: <strong class="text-ink">${escapeHtml(p.detalhePagamento || p.formaPagamento || "—")}</strong></div>
        <div class="mt-3 flex items-center justify-between">
          <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ${statusBg(p.status)}">${p.status}</span>
          <div class="flex gap-2">
            ${p.status !== "Entregue" ? `<button class="btn-avancar btn bg-wine text-cream-light text-xs font-semibold px-3 py-1.5 rounded-full" data-id="${p.id}">Avançar →</button>` : ""}
            ${p.status === "Recebido" ? `<button class="btn-cancelar btn bg-brick/10 text-brick text-xs font-semibold px-3 py-1.5 rounded-full" data-id="${p.id}">Cancelar</button>` : ""}
          </div>
        </div>
      </div>`).join("") : `<div class="text-center text-ink-soft py-10 bg-cream-dark/50 rounded-xl">Nenhum pedido na fila no momento.</div>`;

    const cats = (State.cardapio.categorias || []).slice().sort((a, b) => a.ordem - b.ordem);
    const estoqueHtml = cats.map(c => {
      const itens = State.cardapio.itens.filter(i => i.categoria === c.id);
      if (!itens.length) return "";
      const lista = itens.map(i => `
        <label class="flex items-center justify-between py-1.5 border-b border-cream-sand last:border-0">
          <span class="text-sm text-ink truncate">${i.emoji} ${escapeHtml(i.nome)}</span>
          <input type="checkbox" class="chk-estoque accent-wine" data-id="${i.id}" ${disponivel(i.id) ? "checked" : ""} />
        </label>`).join("");
      return `<details class="bg-cream-light rounded-xl border border-cream-sand mb-2"><summary class="px-4 py-3 font-semibold text-ink flex items-center justify-between"><span>${c.icone} ${c.nome}</span><span class="text-xs text-ink-soft">${itens.length} itens ▾</span></summary><div class="px-4 pb-3">${lista}</div></details>`;
    }).join("");

    return `
      <div class="grid sm:grid-cols-3 gap-3 mb-6">
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Na fila agora</div><div class="font-food text-2xl font-bold text-wine">${ativos.length}</div></div>
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Prontos p/ entregar</div><div class="font-food text-2xl font-bold text-sage-text">${ativos.filter(p => p.status === "Pronto").length}</div></div>
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Entregues hoje</div><div class="font-food text-2xl font-bold text-ink">${hojeEntregues()}</div></div>
      </div>
      <h3 class="font-food font-bold text-lg text-ink mb-3">Fila de pedidos</h3>
      <div class="grid sm:grid-cols-2 gap-3 mb-8">${fila}</div>
      <h3 class="font-food font-bold text-lg text-ink mb-3">Disponibilidade dos itens</h3>
      <p class="text-sm text-ink-soft mb-3">Desmarque um item quando ele esgotar - ele some do cardápio automaticamente.</p>
      <div>${estoqueHtml}</div>
    `;
  }
  function statusBg(s) {
    return { "Recebido": "bg-brick/15 text-brick", "Em preparo": "bg-gold/20 text-ink", "Pronto": "bg-sage-bg text-sage-text", "Entregue": "bg-cream-dark text-ink-soft", "Cancelado": "bg-ink/10 text-ink-soft" }[s] || "bg-cream-dark text-ink-soft";
  }
  function hojeEntregues() {
    const hoje = new Date().toDateString();
    return State.pedidos.filter(p => p.status === "Entregue" && new Date(p.atualizadoEm).toDateString() === hoje).length;
  }
  function avancarStatus(id) {
    const p = State.pedidos.find(x => x.id === id);
    if (!p) return;
    const idx = STATUS_FLOW.indexOf(p.status);
    if (idx >= 0 && idx < STATUS_FLOW.length - 1) {
      p.status = STATUS_FLOW[idx + 1];
      p.atualizadoEm = new Date().toISOString();
      LS.set("pedidos", State.pedidos);
      log("avançou pedido", id + " → " + p.status);
      toast(p.id + " → " + p.status);
      renderPainel();
    }
  }
  function cancelarPedido(id) {
    const p = State.pedidos.find(x => x.id === id);
    if (!p) return;
    p.status = "Cancelado";
    p.atualizadoEm = new Date().toISOString();
    LS.set("pedidos", State.pedidos);
    log("cancelou pedido", id);
    toast(p.id + " cancelado.");
    renderPainel();
  }
  function toggleEstoque(id, val) {
    State.estoque[id] = val;
    LS.set("estoque", State.estoque);
    log(val ? "reativou item" : "esgotou item", (itemById(id) || {}).nome || id);
    renderGridProdutos();
  }

  /* ============ PAINEL: PROPRIETÁRIO ============ */
  function painelProprietario() {
    const todos = State.pedidos;
    const faturamento = todos.filter(p => p.status !== "Cancelado").reduce((s, p) => s + p.total, 0);
    const hoje = new Date().toDateString();
    const pedidosHoje = todos.filter(p => new Date(p.criadoEm).toDateString() === hoje).length;
    const validos = todos.filter(p => p.status !== "Cancelado");
    const ticket = validos.length ? faturamento / validos.length : 0;

    const vendas = {};
    validos.forEach(p => p.itens.forEach(i => { vendas[i.id] = vendas[i.id] || { nome: i.nome, emoji: i.emoji, qtd: 0, receita: 0 }; vendas[i.id].qtd += i.qtd; vendas[i.id].receita += i.preco * i.qtd; }));
    const ranking = Object.values(vendas).sort((a, b) => b.qtd - a.qtd);
    const topItem = ranking[0];

    const rankingHtml = ranking.slice(0, 8).map((r, i) => `
      <tr>
        <td class="px-3 py-2 text-ink-soft">${i + 1}º</td>
        <td class="px-3 py-2">${r.emoji} ${escapeHtml(r.nome)}</td>
        <td class="px-3 py-2 text-center font-semibold text-wine">${r.qtd}</td>
        <td class="px-3 py-2 text-right">${fmt(r.receita)}</td>
      </tr>`).join("") || `<tr><td colspan="4" class="text-center text-ink-soft py-6">Sem vendas ainda.</td></tr>`;

    const cats = (State.cardapio.categorias || []).slice().sort((a, b) => a.ordem - b.ordem);
    const cardapioLista = cats.map(c => {
      const itens = State.cardapio.itens.filter(i => i.categoria === c.id);
      if (!itens.length) return "";
      const linhas = itens.map(i => `
        <div class="flex items-center gap-2 py-1.5 border-b border-cream-sand last:border-0">
          <span class="text-lg">${i.emoji}</span>
          <input class="edit-nome input-mini flex-1" data-id="${i.id}" value="${escapeHtml(i.nome)}" />
          <input class="edit-preco input-mini w-24 text-right" data-id="${i.id}" value="${i.preco.toFixed(2).replace(".", ",")}" />
          <button class="btn-salvar-item btn text-xs text-wine font-semibold px-2" data-id="${i.id}">salvar</button>
          <button class="btn-remover-item btn text-xs text-brick px-2" data-id="${i.id}">×</button>
        </div>`).join("");
      return `<details class="bg-cream-light rounded-xl border border-cream-sand mb-2"><summary class="px-4 py-3 font-semibold text-ink flex items-center justify-between"><span>${c.icone} ${c.nome}</span><span class="text-xs text-ink-soft">${itens.length} ▾</span></summary><div class="px-4 pb-3">${linhas}</div></details>`;
    }).join("");

    return `
      <div class="grid sm:grid-cols-4 gap-3 mb-6">
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Faturamento</div><div class="font-food text-xl font-bold text-wine">${fmt(faturamento)}</div></div>
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Pedidos hoje</div><div class="font-food text-xl font-bold text-wine">${pedidosHoje}</div></div>
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Ticket médio</div><div class="font-food text-xl font-bold text-wine">${fmt(ticket)}</div></div>
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Mais vendido</div><div class="font-food text-sm font-bold text-ink leading-tight">${topItem ? topItem.emoji + " " + escapeHtml(topItem.nome) : "-"}</div></div>
      </div>
      <h3 class="font-food font-bold text-lg text-ink mb-3">Ranking de vendas</h3>
      <div class="overflow-x-auto rounded-xl border border-cream-sand mb-8">
        <table class="w-full text-sm">
          <thead class="bg-cream-dark text-ink-soft text-xs uppercase tracking-wider"><tr><th class="text-left px-3 py-2">#</th><th class="text-left px-3 py-2">Item</th><th class="text-center px-3 py-2">Qtd</th><th class="text-right px-3 py-2">Receita</th></tr></thead>
          <tbody class="divide-y divide-cream-sand">${rankingHtml}</tbody>
        </table>
      </div>
      <div class="flex items-center justify-between mb-3">
        <h3 class="font-food font-bold text-lg text-ink">Gerenciar cardápio</h3>
        <button id="btn-novo-item" class="btn bg-wine text-cream-light text-sm font-semibold px-3 py-1.5 rounded-full">+ Novo item</button>
      </div>
      <p class="text-sm text-ink-soft mb-3">Edite nome/preço, salve ou remova. As alterações aparecem para o aluno imediatamente.</p>
      <div>${cardapioLista}</div>
    `;
  }
  function salvarItemEdit(id, nome, preco) {
    const editCard = LS.get("cardapioEdit", {});
    editCard[id] = editCard[id] || {};
    editCard[id].nome = nome;
    editCard[id].preco = preco;
    LS.set("cardapioEdit", editCard);
    const i = itemById(id);
    if (i) { i.nome = nome; i.preco = preco; }
    log("editou item", id + " → " + nome + " / " + fmt(preco));
    toast("Item atualizado.");
    renderGridProdutos();
  }
  function removerItem(id) {
    const editCard = LS.get("cardapioEdit", {});
    editCard[id] = editCard[id] || {};
    editCard[id].removido = true;
    LS.set("cardapioEdit", editCard);
    State.cardapio.itens = State.cardapio.itens.filter(i => i.id !== id);
    log("removeu item", id);
    toast("Item removido do cardápio.");
    renderPainel();
    renderGridProdutos();
  }
  function novoItem() {
    const nome = prompt("Nome do novo item:");
    if (!nome) return;
    const precoStr = prompt("Preço (ex.: 12.50):");
    const preco = parseFloat(String(precoStr || "").replace(",", "."));
    if (isNaN(preco)) { toast("Preço inválido."); return; }
    const cats = (State.cardapio.categorias || []).map(c => c.id + " - " + c.nome).join("\n");
    const catId = prompt("Categoria (escolha):\n" + cats);
    if (!catId || !State.cardapio.categorias.find(c => c.id === catId)) { toast("Categoria inválida."); return; }
    const emoji = prompt("Emoji (ex.: ):" ) || "";
    const desc = prompt("Descrição curta:") || "";
    const id = "n" + Date.now().toString(36);
    const item = { id, categoria: catId, nome, preco, descricao: desc, emoji, alergias: [] };
    State.cardapio.itens.push(item);
    const novos = LS.get("cardapioNovos", []);
    novos.push(item);
    LS.set("cardapioNovos", novos);
    log("criou item", id + " → " + nome);
    toast("Item adicionado!");
    renderPainel();
    renderGridProdutos();
  }

  /* ============ PAINEL: ADMINISTRADOR (somente autorizados) ============ */
  function painelAdministrador() {
    const users = State.usuarios.usuarios || [];
    const porPapel = (pid) => users.filter(u => u.papel === pid).length;
    const adminsCadastrados = users.filter(u => u.papel === "administrador");
    const adminsPendentes = ADMINS_AUTORIZADOS.filter(a => !adminsCadastrados.some(u => normalizarNome(u.nome) === normalizarNome(a)));

    const usersTbl = users.map(u => {
      const perfil = getPerfil(u.id);
      return `
      <tr>
        <td class="px-3 py-2">
          <div class="flex items-center gap-2">
            <span class="w-8 h-8 rounded-full bg-wine text-cream-light flex items-center justify-center text-[11px] font-bold overflow-hidden shrink-0">${avatarHTML(u, 11)}</span>
            <div><div class="font-semibold text-ink">${escapeHtml(u.nome)}</div><div class="text-xs text-ink-soft">${escapeHtml(perfil.usuario || u.email)}</div></div>
          </div>
        </td>
        <td class="px-3 py-2"><span class="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full" style="background:${papelObj(u.papel).cor}22;color:${papelObj(u.papel).cor}">${papelObj(u.papel).icone} ${papelNome(u.papel)}</span></td>
        <td class="px-3 py-2 text-ink-soft text-xs">${escapeHtml(u.turma || u.area || u.cargo || "-")}</td>
        <td class="px-3 py-2 text-ink-soft text-xs">${escapeHtml(u.localizacao || "-")}</td>
        <td class="px-3 py-2 text-center"><button class="btn-del-user btn text-brick text-xs px-2" data-id="${u.id}">remover</button></td>
      </tr>`; }).join("");

    const logsHtml = State.logs.slice(0, 12).map(l => `
      <li class="flex gap-2 py-1.5 border-b border-cream-sand last:border-0">
        <span class="text-xs text-ink-soft shrink-0 w-32">${new Date(l.ts).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>
        <span class="text-xs"><strong class="text-wine">${escapeHtml(l.papel)}</strong> ${escapeHtml(l.acao)} ${l.detalhe ? "<span class='text-ink-soft'>• " + escapeHtml(l.detalhe) + "</span>" : ""}</span>
      </li>`).join("") || `<li class="text-ink-soft py-4 text-center text-sm">Nenhum log ainda.</li>`;

    const adminsHtml = ADMINS_AUTORIZADOS.map(a => {
      const cadastrado = adminsCadastrados.some(u => normalizarNome(u.nome) === normalizarNome(a));
      return `<div class="flex items-center justify-between bg-cream-light border border-cream-sand rounded-xl px-3.5 py-2.5">
        <div class="flex items-center gap-2">
          <span class="w-8 h-8 rounded-full ${cadastrado ? "bg-wine text-cream-light" : "bg-cream-sand text-wine"} flex items-center justify-center text-[11px] font-bold">${escapeHtml(iniciais(a))}</span>
          <span class="text-sm font-semibold text-ink">${escapeHtml(a)}</span>
        </div>
        <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ${cadastrado ? "bg-sage-bg text-sage-text" : "bg-gold/25 text-wine"}">${cadastrado ? "Senha criada" : "Pendente"}</span>
      </div>`;
    }).join("");

    return `
      <div class="grid sm:grid-cols-4 gap-3 mb-6">
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Alunos</div><div class="font-food text-2xl font-bold text-wine">${porPapel("aluno")}</div></div>
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Funcionários</div><div class="font-food text-2xl font-bold text-wine">${porPapel("funcionario")}</div></div>
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Administradores</div><div class="font-food text-2xl font-bold text-wine">${adminsCadastrados.length}/6</div></div>
        <div class="bg-cream-dark/60 rounded-xl p-4"><div class="text-xs text-ink-soft uppercase tracking-wider">Pedidos</div><div class="font-food text-2xl font-bold text-wine">${State.pedidos.length}</div></div>
      </div>

      <h3 class="font-food font-bold text-lg text-ink mb-2">Administradores e criadores autorizados</h3>
      <p class="text-sm text-ink-soft mb-3">Acesso exclusivo destes 6 nomes. Cada um cria sua própria senha individual.</p>
      <div class="grid sm:grid-cols-2 gap-2 mb-8">${adminsHtml}</div>
      ${adminsPendentes.length ? `<div class="mb-8 bg-gold/15 border border-gold/40 rounded-xl px-4 py-3 text-sm text-ink"><strong class="text-wine">Pendentes (${adminsPendentes.length}):</strong> ${adminsPendentes.map(escapeHtml).join(", ")}. Eles devem usar a opção "Primeiro acesso de Administrador" para criar a senha.</div>` : `<div class="mb-8 bg-sage-bg border border-sage-text/30 rounded-xl px-4 py-3 text-sm text-sage-text font-semibold">Todos os 6 administradores já criaram suas senhas.</div>`}

      <div class="flex items-center justify-between mb-3">
        <h3 class="font-food font-bold text-lg text-ink">Usuários</h3>
        <button id="btn-novo-user" class="btn bg-wine text-cream-light text-sm font-semibold px-3 py-1.5 rounded-full">+ Novo usuário</button>
      </div>
      <div class="overflow-x-auto rounded-xl border border-cream-sand mb-8">
        <table class="w-full text-sm">
          <thead class="bg-cream-dark text-ink-soft text-xs uppercase tracking-wider"><tr><th class="text-left px-3 py-2">Usuário</th><th class="text-left px-3 py-2">Papel</th><th class="text-left px-3 py-2">Turma/Área</th><th class="text-left px-3 py-2">Localização</th><th class="text-center px-3 py-2">Ação</th></tr></thead>
          <tbody class="divide-y divide-cream-sand">${usersTbl}</tbody>
        </table>
      </div>

      <h3 class="font-food font-bold text-lg text-ink mb-3">Configurações</h3>
      <div class="grid sm:grid-cols-2 gap-3 mb-8">
        <label class="block"><span class="text-xs font-semibold text-ink-soft uppercase tracking-wider">Nome da cantina</span>
          <input id="cfg-nome" class="w-full mt-1 rounded-xl border border-cream-sand bg-cream-light px-4 py-2 text-sm" value="${escapeHtml(State.config.nomeCantina)}" />
        </label>
        <label class="block"><span class="text-xs font-semibold text-ink-soft uppercase tracking-wider">Horário de funcionamento</span>
          <input id="cfg-horarios" class="w-full mt-1 rounded-xl border border-cream-sand bg-cream-light px-4 py-2 text-sm" value="${escapeHtml(State.config.horarios)}" />
        </label>
        <div class="sm:col-span-2"><button id="btn-salvar-cfg" class="btn bg-wine text-cream-light font-semibold px-4 py-2 rounded-full">Salvar configurações</button></div>
      </div>

      <h3 class="font-food font-bold text-lg text-ink mb-3">Logs de atividade</h3>
      <ul class="bg-cream-light rounded-xl border border-cream-sand px-4">${logsHtml}</ul>
      <button id="btn-limpar-logs" class="mt-3 btn text-xs text-brick underline">limpar logs</button>
    `;
  }
  function novoUsuario() {
    const nome = prompt("Nome completo:");
    if (!nome) return;
    const papeis = (State.usuarios.papeis || []).filter(p => p.id !== "administrador").map(p => p.id + " - " + p.nome).join("\n");
    const papel = prompt("Papel:\n" + papeis);
    if (!papel || !papelObj(papel).id || papel === "administrador") { toast("Papel inválido. Administradores só podem ser criados pelo cadastro exclusivo."); return; }
    const email = prompt("E-mail (ex.: nome@senai):") || (normalizarNome(nome).split(" ")[0] + "@senai");
    const senha = prompt("Senha:") || "123";
    const extra = prompt(papel === "aluno" ? "Turma:" : "Cargo/Área:") || "";
    const id = "u" + Date.now().toString(36);
    const u = { id, papel, nome, email, senha, localizacao: "Cadastro interno" };
    if (papel === "aluno") u.turma = extra; else { u.cargo = "Funcionário SENAI"; u.area = extra; }
    const extras = LS.get("usuariosExtra", []);
    extras.push(u);
    LS.set("usuariosExtra", extras);
    State.usuarios.usuarios.push(u);
    log("criou usuário", nome + " (" + papel + ")");
    toast("Usuário criado!");
    renderPainel();
  }
  function removerUsuario(id) {
    if (!confirm("Remover este usuário?")) return;
    const alvo = (State.usuarios.usuarios || []).find(u => u.id === id);
    if (alvo && alvo.papel === "administrador") {
      if (normalizarNome(alvo.nome) === normalizarNome(State.currentUser.nome)) { toast("Você não pode remover a si mesmo."); return; }
    }
    State.usuarios.usuarios = State.usuarios.usuarios.filter(u => u.id !== id);
    let extras = LS.get("usuariosExtra", []);
    extras = extras.filter(u => u.id !== id);
    LS.set("usuariosExtra", extras);
    log("removeu usuário", id);
    toast("Usuário removido.");
    renderPainel();
  }

  /* ============ MODAL: PERFIL RÁPIDO (navbar) ============ */
  function abrirModalPerfil() {
    if (!State.currentUser) {
      $("#modal-perfil-conteudo").html(`
        <div class="text-center py-4">
          <div class="w-16 h-16 mx-auto rounded-full bg-cream-dark flex items-center justify-center text-wine">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
          </div>
          <h3 class="font-food text-xl font-bold text-ink mt-3">Entre ou crie sua conta</h3>
          <p class="text-sm text-ink-soft mt-1 leading-relaxed">Crie sua conta como Aluno ou Funcionário do SENAI para abrir sua aba de Perfil, ganhar pontos e descontos.</p>
          <div class="mt-4 grid gap-2">
            <button id="btn-perfil-cadastrar" class="btn bg-wine hover:bg-wine-dark text-cream-light font-semibold py-2.5 rounded-xl">Criar minha conta (+500 pts)</button>
            <button id="btn-perfil-entrar" class="btn bg-cream-dark border border-cream-sand text-ink font-semibold py-2.5 rounded-xl">Já tenho conta — Entrar</button>
            <button id="btn-perfil-admin" class="btn text-wine text-xs font-semibold underline py-1">Acesso exclusivo de Administradores</button>
          </div>
        </div>`);
    } else {
      const u = State.currentUser;
      const perfil = getPerfil();
      const pontos = getPontos();
      $("#modal-perfil-conteudo").html(`
        <div class="flex items-center gap-4">
          <div class="w-20 h-20 rounded-full bg-wine text-cream-light border-4 border-gold overflow-hidden flex items-center justify-center shrink-0">${avatarHTML(u, 22)}</div>
          <div class="min-w-0">
            <div class="font-food text-xl font-bold text-ink leading-tight truncate">${escapeHtml(u.nome)}</div>
            <div class="text-sm text-wine font-semibold">${escapeHtml(perfil.usuario || "@" + normalizarNome(u.nome).replace(/\s+/g, "."))}</div>
            <div class="text-xs text-ink-soft mt-0.5">${escapeHtml(papelNome(u.papel))}${u.area ? " • " + escapeHtml(u.area) : ""}${u.turma ? " • " + escapeHtml(u.turma) : ""}</div>
          </div>
        </div>
        <div class="mt-4 bg-sage-bg border border-sage-text/30 rounded-xl p-3">
          <div class="flex items-center justify-between">
            <span class="text-sm text-sage-text font-semibold">Carteira</span>
            <span class="font-food font-bold text-sage-text text-lg">${pontosFormatar(pontos)} pts</span>
          </div>
          <p class="text-xs text-ink-soft mt-1">${getDesconto(pontos).label}</p>
        </div>
        <div class="mt-4 grid gap-2">
          <button id="btn-perfil-abrir-aba" class="btn bg-wine hover:bg-wine-dark text-cream-light font-semibold py-2.5 rounded-xl">Abrir minha aba de Perfil</button>
          <button id="btn-perfil-sair" class="btn bg-brick/10 text-brick font-semibold py-2.5 rounded-xl border border-brick/25">Sair da conta</button>
        </div>`);
    }
    $("#modal-perfil").removeClass("hidden");
  }
  function fecharModalPerfil() { $("#modal-perfil").addClass("hidden"); }

  /* ============ FOTO DE PERFIL ============ */
  function processarFotoPerfil(file) {
    if (!file || !/^image\//.test(file.type)) { toast("Escolha um arquivo de imagem."); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = 256;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        let dataUrl;
        try { dataUrl = canvas.toDataURL("image/jpeg", 0.82); } catch (e) { dataUrl = reader.result; }
        try { setPerfil({ foto: dataUrl }); } catch (e) { toast("Imagem grande demais para salvar offline."); return; }
        toast("Foto de perfil atualizada!");
        renderNavPerfil();
        renderPainel();
        if (!$("#modal-perfil").hasClass("hidden")) abrirModalPerfil();
      };
      img.onerror = () => toast("Não foi possível ler essa imagem.");
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  /* ============ EVENTOS ============ */
  function registrarEventos() {
    /* Filtros */
    $(document).on("click", ".btn-filtro", function () {
      State.filtro = $(this).data("filtro");
      renderFiltros(); renderGridProdutos();
      $("html, body").animate({ scrollTop: $("#grid-produtos").offset().top - 90 }, 300);
    });
    $(document).on("click", "[data-filtro-cat]", function () {
      State.filtro = $(this).data("filtro-cat");
      renderFiltros(); renderGridProdutos();
      $("html, body").animate({ scrollTop: $("#cardapio").offset().top - 70 }, 300);
    });

    /* Produtos */
    $(document).on("click", "#grid-produtos article[data-id]", function () { abrirProduto($(this).data("id")); });
    $(document).on("click", ".btn-detalhes", function (e) { e.stopPropagation(); abrirProduto($(this).data("id")); });
    $(document).on("click", ".btn-add", function (e) {
      e.stopPropagation();
      if (!disponivel($(this).data("id"))) return;
      addCarrinho($(this).data("id"), "");
    });
    $(document).on("click", ".btn-add-modal", function () {
      const obs = $("#produto-obs").val();
      addCarrinho($(this).data("id"), obs);
      $("#modal-produto").addClass("hidden");
    });
    $(document).on("click", "#btn-fechar-produto", () => $("#modal-produto").addClass("hidden"));
    $("#modal-produto").on("click", function (e) { if (e.target === this) $(this).addClass("hidden"); });

    /* Carrinho + pagamento */
    $("#btn-carrinho").on("click", () => { renderCarrinho(); $("#modal-carrinho").removeClass("hidden"); });
    $("#btn-fechar-carrinho").on("click", () => $("#modal-carrinho").addClass("hidden"));
    $("#modal-carrinho").on("click", function (e) { if (e.target === this) $(this).addClass("hidden"); });
    $(document).on("click", "#btn-ir-cardapio", () => { $("#modal-carrinho").addClass("hidden"); $("html, body").animate({ scrollTop: $("#cardapio").offset().top - 70 }, 300); });
    $(document).on("click", ".btn-qtd", function () { altQtd(parseInt($(this).data("idx"), 10), parseInt($(this).data("delta"), 10)); });
    $(document).on("click", ".btn-rm", function () { rmCarrinho(parseInt($(this).data("idx"), 10)); });
    $(document).on("change", "input[name='forma-pagamento']", function () {
      State.pagamento.forma = $(this).val();
      const subtotal = State.carrinho.reduce((s, it) => s + it.preco * it.qtd, 0);
      const taxa = State.carrinho.reduce((s, it) => s + 1.5 * it.qtd, 0);
      const desc = getDesconto();
      const total = subtotal - subtotal * desc.pct / 100 + taxa;
      $("#pay-detalhe").html(renderPayDetalhe(total));
    });
    $(document).on("click", ".pay-bandeira", function () {
      State.pagamento.bandeira = $(this).data("bandeira");
      const subtotal = State.carrinho.reduce((s, it) => s + it.preco * it.qtd, 0);
      const taxa = State.carrinho.reduce((s, it) => s + 1.5 * it.qtd, 0);
      const desc = getDesconto();
      const total = subtotal - subtotal * desc.pct / 100 + taxa;
      $("#pay-detalhe").html(renderPayDetalhe(total));
    });
    $(document).on("change", "#pay-parcelas", function () { State.pagamento.parcelas = $(this).val(); });
    $(document).on("click", "#btn-copiar-pix", function () {
      const codigo = $(this).data("codigo");
      const ok = () => toast("Código PIX copiado!");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(codigo).then(ok).catch(() => {
          const el = document.createElement("textarea");
          el.value = codigo; document.body.appendChild(el); el.select();
          try { document.execCommand("copy"); ok(); } catch (e) { toast("Copie manualmente o código exibido."); }
          el.remove();
        });
      } else {
        const el = document.createElement("textarea");
        el.value = codigo; document.body.appendChild(el); el.select();
        try { document.execCommand("copy"); ok(); } catch (e) { toast("Copie manualmente o código exibido."); }
        el.remove();
      }
    });
    $(document).on("click", "#btn-enviar-pedido", function () {
      if (!State.currentUser) { abrirCadastro(); return; }
      enviarPedido($("#carrinho-obs-geral").val() || "");
    });

    /* Quiz */
    $("#btn-abrir-quiz").on("click", () => abrirQuizJogo());
    $(document).on("click", ".quiz-modo-card", function () { iniciarQuizJogo($(this).data("modo")); });
    $(document).on("click", ".quiz-opcao", function () { responderQuizJogo(parseInt($(this).data("i"), 10)); });
    $(document).on("click", "#btn-quiz-prox", proximaQuizJogo);
    $(document).on("click", "#btn-quiz-voltar", fecharQuizJogo);
    $(document).on("click", "#btn-fechar-quiz-jogo", fecharQuizJogo);
    $("#modal-quiz-jogo").on("click", function (e) { if (e.target === this) fecharQuizJogo(); });
    $(document).on("click", "#btn-quiz-refazer", abrirQuizJogo);
    $(document).on("click", "#btn-quiz-cardapio", function () { fecharQuizJogo(); $("html, body").animate({ scrollTop: $("#cardapio").offset().top - 70 }, 300); });
    $(document).on("click", "#btn-quiz-add", function () { const id = $(this).data("id"); fecharQuizJogo(); abrirProduto(id); });
    $(document).on("click", "#btn-quiz-alergias", function () { fecharQuizJogo(); renderQuizOpcoes(); $("#modal-quiz").removeClass("hidden"); });

    /* Mini jogos */
    $(document).on("click", "#btn-aluno-jogos", abrirJogos);
    $(document).on("click", "[data-nav='mini-jogos']", function (e) { e.preventDefault(); abrirJogos(); });
    $(document).on("click", "#btn-jogar-memoria", () => iniciarMemoria());
    $(document).on("click", ".btn-mem-dif", function () { iniciarMemoria($(this).data("dif")); });
    $(document).on("click", "#btn-jogar-relampago", iniciarRelampago);
    $(document).on("click", ".memoria-carta", function () { virarCartaMemoria(parseInt($(this).data("idx"), 10)); });
    $(document).on("click", ".relampago-opcao", function () { responderRelampago(parseInt($(this).data("i"), 10)); });
    $(document).on("click", "#btn-memoria-refazer", () => iniciarMemoria());
    $(document).on("click", "#btn-memoria-fechar", fecharMemoria);
    $(document).on("click", "#btn-fechar-memoria", fecharMemoria);
    $("#modal-memoria").on("click", function (e) { if (e.target === this) fecharMemoria(); });
    $(document).on("click", "#btn-relampago-refazer", iniciarRelampago);
    $(document).on("click", "#btn-relampago-fechar", fecharRelampago);
    $(document).on("click", "#btn-fechar-relampago", fecharRelampago);
    $("#modal-relampago").on("click", function (e) { if (e.target === this) fecharRelampago(); });
    $(document).on("click", "#btn-jogar-combo", iniciarCombo);
    $(document).on("click", ".combo-opcao", function () { selecionarCombo(parseInt($(this).data("i"), 10)); });
    $(document).on("click", "#btn-combo-confirmar", confirmarCombo);
    $(document).on("click", "#btn-combo-refazer", iniciarCombo);
    $(document).on("click", "#btn-combo-fechar", fecharCombo);
    $(document).on("click", "#btn-fechar-combo", fecharCombo);
    $("#modal-combo").on("click", function (e) { if (e.target === this) fecharCombo(); });

    /* Giro */
    $(document).on("click", "#btn-aluno-giro", iniciarGiro);
    $(document).on("click", "#btn-jogar-giro", iniciarGiro);
    $(document).on("click", "#btn-girar", girarRoleta);
    $(document).on("click", "#btn-fechar-giro", fecharGiro);
    $(document).on("click", "#btn-giro-fechar2", fecharGiro);
    $("#modal-giro").on("click", function (e) { if (e.target === this) fecharGiro(); });

    /* Cadastro (modal) */
    $(document).on("click", "#btn-ir-cadastro", abrirCadastro);
    $(document).on("click", "#btn-cadastro-voltar", function () { fecharCadastro(); abrirLogin("aluno"); });
    $(document).on("click", ".btn-cadastro-fechar", fecharCadastro);
    $("#modal-cadastro").on("click", function (e) { if (e.target === this) fecharCadastro(); });
    $(document).on("change", "input[name='cad-cat']", toggleCadastroCategoria);
    $(document).on("click", "#modal-cadastro .glass-quick-btn", function () { $("#cad-area-q").val($(this).data("area-preset")); });
    $(document).on("click", "#btn-cad-detectar-loc", function () { detectarLocalizacao($("#cad-loc-status"), $("#cad-localizacao"), $(this)); });
    $("#form-cadastro").on("submit", function (e) { e.preventDefault(); salvarCadastro(); });

    /* Cadastro (inline) */
    $(document).on("click", "#btn-abrir-login-conta", function () { abrirLogin("aluno"); });
    $(document).on("change", "input[name='cad-in-cat']", toggleCadastroInline);
    $(document).on("click", "#form-cadastro-inline .glass-quick-btn", function () { $("#cad-in-area-q").val($(this).data("area-preset")); });
    $(document).on("click", "#btn-cad-in-detectar-loc", function () { detectarLocalizacao($("#cad-in-loc-status"), $("#cad-in-localizacao"), $(this)); });
    $("#form-cadastro-inline").on("submit", function (e) { e.preventDefault(); salvarCadastroInline(); });

    /* Administradores */
    $(document).on("click", "#btn-abrir-admin-restrito", function () { abrirLogin("administrador"); });
    $(document).on("click", "#btn-ir-cadastro-admin", function () { fecharLogin(); abrirCadastroAdmin(); });
    $(document).on("click", ".btn-cad-admin-fechar", fecharCadastroAdmin);
    $(document).on("click", "#btn-cad-admin-voltar", function () { fecharCadastroAdmin(); abrirLogin("administrador"); });
    $("#modal-cadastro-admin").on("click", function (e) { if (e.target === this) fecharCadastroAdmin(); });
    $("#form-cadastro-admin").on("submit", function (e) { e.preventDefault(); salvarCadastroAdmin(); });
    $(document).on("click", ".btn-admin-redefinir", function () { abrirRedefinirAdmin($(this).data("nome")); });
    $(document).on("click", "#btn-admin-reset-confirmar", redefinirSenhaAdmin);
    $(document).on("click", "#btn-admin-reset-cancelar", function () { $("#admin-reset-box").addClass("hidden"); _adminResetAlvo = null; });
    $(document).on("click", ".btn-mostrar-senha", function () {
      const $i = $("#" + $(this).data("alvo"));
      const ver = $i.attr("type") === "password";
      $i.attr("type", ver ? "text" : "password");
      $(this).text(ver ? "Ocultar senha" : "Mostrar senha");
    });
    $(document).on("change", "#cad-admin-ver-senhas", function () {
      $("#cad-admin-senha, #cad-admin-senha2").attr("type", this.checked ? "text" : "password");
    });

    /* Perfil */
    $(document).on("click", "#btn-nav-perfil", abrirModalPerfil);
    $(document).on("click", "#btn-nav-perfil-mobile", function () { $("#menu-mobile").addClass("hidden"); abrirModalPerfil(); });
    $(document).on("click", "#btn-fechar-perfil", fecharModalPerfil);
    $("#modal-perfil").on("click", function (e) { if (e.target === this) fecharModalPerfil(); });
    $(document).on("click", "#btn-perfil-cadastrar", function () { fecharModalPerfil(); abrirCadastro(); });
    $(document).on("click", "#btn-perfil-entrar", function () { fecharModalPerfil(); abrirLogin("aluno"); });
    $(document).on("click", "#btn-perfil-admin", function () { fecharModalPerfil(); abrirLogin("administrador"); });
    $(document).on("click", "#btn-perfil-abrir-aba", function () {
      fecharModalPerfil();
      State.painelAba = "perfil";
      mostrarPainel();
    });
    $(document).on("click", "#btn-perfil-sair", function () { fecharModalPerfil(); logout(); });
    $(document).on("click", "#btn-sair-perfil", logout);
    $(document).on("click", ".btn-painel-aba", function () {
      State.painelAba = $(this).data("aba");
      renderPainel();
    });
    $(document).on("change", "#perfil-foto-input", function (e) {
      const f = e.target.files && e.target.files[0];
      if (f) processarFotoPerfil(f);
      $(this).val("");
    });
    $(document).on("click", "#btn-remover-foto", function () {
      setPerfil({ foto: null });
      toast("Foto removida.");
      renderNavPerfil();
      renderPainel();
    });
    $(document).on("submit", "#form-perfil", function (e) {
      e.preventDefault();
      let v = ($("#perfil-usuario").val() || "").trim().replace(/^@+/, "").replace(/\s+/g, "");
      if (v && !/^[a-zA-Z0-9._-]{3,24}$/.test(v)) { toast("Use de 3 a 24 caracteres (letras, números, ponto, hífen)."); return; }
      setPerfil({ usuario: v ? "@" + v : "" });
      toast("Nome de usuário salvo!");
      renderNavPerfil();
      renderPainel();
    });
    $(document).on("click", "#btn-logout", logout);

    /* Alergias */
    $("#btn-fechar-quiz").on("click", () => $("#modal-quiz").addClass("hidden"));
    $("#modal-quiz").on("click", function (e) { if (e.target === this) $(this).addClass("hidden"); });
    $("#form-quiz").on("submit", function (e) {
      e.preventDefault();
      State.alergias = $(".quiz-chk:checked").map(function () { return $(this).val(); }).get();
      State.prefs = $("#quiz-pref").val() || "";
      LS.set("alergias", State.alergias);
      LS.set("prefs", State.prefs);
      $("#modal-quiz").addClass("hidden");
      atualizarAlertaAlergia();
      renderGridProdutos();
      log("salvou alergias", State.alergias.join(", ") || "nenhuma");
      toast(State.alergias.length ? "Preferências salvas. Itens marcados em vermelho." : "Sem restrições. Cardápio completo liberado.");
    });
    $("#limpar-alergias").on("click", () => {
      State.alergias = []; State.prefs = "";
      LS.set("alergias", []); LS.set("prefs", "");
      atualizarAlertaAlergia(); renderGridProdutos();
    });

    /* Login */
    $(".btn-login-fechar").on("click", fecharLogin);
    $("#modal-login").on("click", function (e) { if (e.target === this) fecharLogin(); });
    $("#form-login").on("submit", function (e) {
      e.preventDefault();
      tentarLogin($("#login-email").val(), $("#login-senha").val());
    });

    /* Mobile menu */
    $("#btn-menu-mobile").on("click", () => $("#menu-mobile").toggleClass("hidden"));
    $("#menu-mobile a").on("click", () => $("#menu-mobile").addClass("hidden"));
    $(document).on("click", "[data-nav]", function () {
      $("[data-nav]").removeClass("pill-active").addClass("text-ink");
      $(this).addClass("pill-active");
    });

    /* Painéis */
    $(document).on("click", "#btn-aluno-quiz", () => abrirQuizJogo());
    $(document).on("click", "#btn-aluno-carrinho", () => { renderCarrinho(); $("#modal-carrinho").removeClass("hidden"); });
    $(document).on("click", ".btn-avancar", function () { avancarStatus($(this).data("id")); });
    $(document).on("click", ".btn-cancelar", function () { cancelarPedido($(this).data("id")); });
    $(document).on("change", ".chk-estoque", function () { toggleEstoque($(this).data("id"), $(this).prop("checked")); });
    $(document).on("click", ".btn-salvar-item", function () {
      const id = $(this).data("id");
      const nome = $(".edit-nome[data-id='" + id + "']").val();
      const preco = parseFloat(String($(".edit-preco[data-id='" + id + "']").val()).replace(",", "."));
      if (isNaN(preco)) { toast("Preço inválido."); return; }
      salvarItemEdit(id, nome, preco);
    });
    $(document).on("click", ".btn-remover-item", function () { if (confirm("Remover este item do cardápio?")) removerItem($(this).data("id")); });
    $(document).on("click", "#btn-novo-item", novoItem);
    $(document).on("click", "#btn-novo-user", novoUsuario);
    $(document).on("click", ".btn-del-user", function () { removerUsuario($(this).data("id")); });
    $(document).on("click", "#btn-salvar-cfg", function () {
      State.config.nomeCantina = $("#cfg-nome").val();
      State.config.horarios = $("#cfg-horarios").val();
      LS.set("config", State.config);
      log("atualizou configurações", State.config.nomeCantina);
      toast("Configurações salvas.");
    });
    $(document).on("click", "#btn-limpar-logs", function () { if (confirm("Limpar todos os logs?")) { State.logs = []; LS.set("logs", []); renderPainel(); } });

    /* Instalar app */
    window.APP_URL = "https://raissxx-star.github.io/Card-pio-cantina/";
    $("[id^='btn-instalar']").on("click", function () {
      if (window._deferredPrompt) {
        window._deferredPrompt.prompt();
        window._deferredPrompt.userChoice.then(() => { window._deferredPrompt = null; });
      } else {
        $("#modal-instalar-guia").removeClass("hidden");
      }
    });
    $(document).on("click", "#btn-fechar-instalar-guia", function () { $("#modal-instalar-guia").addClass("hidden"); });
    $("#modal-instalar-guia").on("click", function (e) { if (e.target === this) $(this).addClass("hidden"); });
  }

  function atualizarAlertaAlergia() {
    if (State.alergias.length) {
      $("#alerta-alergia-txt").text("Filtrando para alergias: " + State.alergias.join(", ") + (State.prefs ? " • " + State.prefs : "") + ". Itens com esses alérgenos estão destacados em vermelho.");
      $("#alerta-alergia").removeClass("hidden");
    } else {
      $("#alerta-alergia").addClass("hidden");
    }
  }

  /* ============ PWA ============ */
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    window._deferredPrompt = e;
    $("#btn-instalar").removeClass("hidden");
  });
  function registrarSW() {
    if (!("serviceWorker" in navigator)) return;
    let recarregando = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (recarregando) return;
      recarregando = true;
      try { window.location.reload(); } catch (e) {}
    });
    const iniciar = () => {
      navigator.serviceWorker.register("sw.js")
        .then((reg) => {
          reg.addEventListener("updatefound", () => {
            const nw = reg.installing;
            if (!nw) return;
            nw.addEventListener("statechange", () => {
              if (nw.state === "installed" && navigator.serviceWorker.controller) {
                nw.postMessage && nw.postMessage("SKIP_WAITING");
              }
            });
          });
          setInterval(() => { try { reg.update(); } catch (e) {} }, 60 * 60 * 1000);
        })
        .catch((err) => console.warn("SW falhou:", err));
    };
    /* Se a página já terminou de carregar (init depois do evento load), registra na hora. */
    if (document.readyState === "complete") iniciar();
    else window.addEventListener("load", iniciar);
  }

  /* ============ RENDER TUDO ============ */
  function renderTudo() {
    $("#ano").text(new Date().getFullYear());
    if (!State.cardapio.itens.length) {
      $("#grid-produtos").html(`<div class="col-span-full text-center text-brick py-10">Não foi possível carregar o cardápio. Verifique se o app está sendo servido por HTTP ou abra via servidor local.</div>`);
      return;
    }
    renderCategoriasStrip();
    renderFiltros();
    renderGridProdutos();
    atualizarAlertaAlergia();
    const obs = (State.cardapio.observacoes || []).map(o => `<div>• ${escapeHtml(o)}</div>`).join("");
    $("#obs-cardapio").html("<strong class='text-ink-soft'>Observações:</strong>" + obs);
    renderNavPerfil();
    if (State.currentUser) {
      State.painelAba = "perfil";
      mostrarPainel();
    } else {
      $("#bloco-cadastro-inline").removeClass("hidden");
      $("#painel-logado").addClass("hidden");
    }
  }

  /* ============ INIT ============ */
  $(async () => {
    await carregarDados();
    renderTudo();
    renderCarteiraJogos();
    registrarEventos();
    registrarSW();
  });

})(jQuery);
