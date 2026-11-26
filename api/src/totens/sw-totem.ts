// Service worker do app do totem (/totem/sw.js, escopo /totem/). Guarda só a estrutura da página: a própria
// página, os arquivos do build (/assets, nome com hash) e as fontes. Nunca guarda /v1: preço, estoque e carrinho
// vêm sempre da API. Sem internet e sem a página guardada, mostra um aviso que tenta de novo sozinho.

export const VERSAO_SW_TOTEM = 'totem-v1';

export const SW_TOTEM = `'use strict';
const CACHE = '${VERSAO_SW_TOTEM}';
const SEM_CONEXAO = '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>Sem conexão</title><body style="margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;font-family:system-ui,sans-serif;background:#f5f2ec;color:#23211e;padding:24px">' +
  '<h1 style="font-size:32px;margin:0 0 8px">Sem conexão</h1><p style="font-size:18px;color:#6e675e">O totem está sem internet. Chame um atendente.</p>' +
  '<script>setTimeout(function(){location.reload()},15000)</script></body></html>';

self.addEventListener('install', function () { self.skipWaiting(); });

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (nomes) {
    return Promise.all(nomes.filter(function (n) { return n !== CACHE; }).map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }));
});

function guardar(pedido, resposta) {
  if (resposta && (resposta.ok || resposta.type === 'opaque')) {
    const copia = resposta.clone();
    caches.open(CACHE).then(function (c) { return c.put(pedido, copia); });
  }
  return resposta;
}

self.addEventListener('fetch', function (e) {
  const pedido = e.request;
  if (pedido.method !== 'GET') return;
  const url = new URL(pedido.url);
  if (url.origin === self.location.origin && url.pathname.indexOf('/v1/') === 0) return;

  // A página: sempre a da rede (versão nova); sem rede, a guardada; sem nenhuma, o aviso.
  if (pedido.mode === 'navigate') {
    e.respondWith(fetch(pedido).then(function (r) { return guardar(pedido, r); }).catch(function () {
      return caches.match(pedido).then(function (r) {
        return r || new Response(SEM_CONEXAO, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      });
    }));
    return;
  }

  // Build (nome com hash) e fontes não mudam: o guardado serve.
  const fixo = (url.origin === self.location.origin && url.pathname.indexOf('/assets/') === 0) ||
    url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (fixo) {
    e.respondWith(caches.match(pedido).then(function (r) {
      return r || fetch(pedido).then(function (n) { return guardar(pedido, n); });
    }));
  }
});
`;
