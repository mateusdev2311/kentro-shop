import { render } from 'preact';
import { criarApi, criarApiTotem } from './api';
import { App } from './app';
import { viaCep } from './cep';
import './estilo.css';
import { LinkInvalido } from './telas/LinkInvalido';
import { Totem } from './totem';

// Página /c/:token — o token do link é a única credencial do cliente.
// Página /totem/:codigo — o totem de autoatendimento da loja física (cada compra ganha um token próprio).
const token = decodeURIComponent((location.pathname.match(/^\/c\/([^/?#]+)/) ?? [])[1] ?? '');
const codigoTotem = decodeURIComponent((location.pathname.match(/^\/totem\/([^/?#]+)/) ?? [])[1] ?? '');
const raiz = document.getElementById('app')!;

if (codigoTotem && 'serviceWorker' in navigator) {
  // App instalado no totem: a página abre rápido e mostra um aviso quando a internet cai (os dados vêm sempre da API).
  navigator.serviceWorker.register('/totem/sw.js', { scope: '/totem/' }).catch(() => undefined);
}

render(
  codigoTotem ? (
    <Totem apiTotem={criarApiTotem(codigoTotem)} criarApiDaCompra={(t) => criarApi(t)} buscarCep={(cep) => viaCep(cep)} />
  ) : token ? (
    <App api={criarApi(token)} buscarCep={(cep) => viaCep(cep)} />
  ) : (
    <LinkInvalido mensagem="Este endereço está incompleto. Use o link enviado no WhatsApp." />
  ),
  raiz,
);
