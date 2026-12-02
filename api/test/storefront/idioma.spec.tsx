/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions": ["require", "default"]}
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { criarApi } from '../../../storefront/src/api';
import { App } from '../../../storefront/src/app';
import { definirIdioma, idiomaAtual, t } from '../../../storefront/src/i18n';
import { ES } from '../../../storefront/src/i18n-es';
import type { Abertura, Produto, Sessao } from '../../../storefront/src/tipos';

// Catálogo em espanhol: o /abrir manda idioma 'es' e toda a interface do link sai em espanhol.
// Servidor falso das rotas /v1/catalogo/:token no mesmo jeito do telas.spec.tsx.

const produto = (p: Partial<Produto> & { id: string; nome: string; preco: number }): Produto => ({
  sku: p.id,
  descricao: '',
  imagens: [],
  unidade: 'UN',
  estoque: 50,
  disponivel: true,
  categoriaIds: ['1'],
  variacoes: [],
  ...p,
});

const CATALOGO: Produto[] = [
  produto({ id: 'PISO', nome: 'Porcelanato Beige', preco: 100, unidade: 'CX', regras: { m2PorUnidade: 1.44, compreJunto: [] } }),
  produto({ id: 'TINTA', nome: 'Pintura Acrílica', preco: 80, estoque: 5, categoriaIds: ['2'] }),
];

interface Estado {
  abertura: Abertura;
  carrinho: { produtoId: string; variacaoId?: string; quantidade: number }[];
  chamadas: { metodo: string; caminho: string; corpo?: unknown }[];
}

let estado: Estado;

function sessao(status: Sessao['status'] = 'navegando'): Sessao {
  const itens = estado.carrinho.map((i) => {
    const p = CATALOGO.find((x) => x.id === i.produtoId)!;
    return {
      produtoId: p.id,
      variacaoId: null,
      sku: p.sku,
      nome: p.nome,
      variacaoNome: null,
      imagem: null,
      unidade: p.unidade,
      precoUnitario: p.preco,
      quantidade: i.quantidade,
      subtotal: p.preco * i.quantidade,
      m2: p.regras?.m2PorUnidade ? p.regras.m2PorUnidade * i.quantidade : null,
    };
  });
  const subtotal = itens.reduce((s, i) => s + i.subtotal, 0);
  return {
    ...estado.abertura.sessao,
    status,
    itens,
    totais: { itens: itens.reduce((s, i) => s + i.quantidade, 0), subtotal, frete: null, desconto: 0, total: subtotal },
  };
}

const json = (status: number, corpo: unknown) => ({ ok: status < 400, status, json: async () => corpo }) as unknown as Response;

async function servidor(url: string, init?: RequestInit): Promise<Response> {
  const metodo = init?.method ?? 'GET';
  const caminho = url.replace('/v1/catalogo/tok', '');
  const corpo = init?.body ? JSON.parse(String(init.body)) : undefined;
  estado.chamadas.push({ metodo, caminho, corpo });
  if (caminho === '/abrir') return json(200, { ...estado.abertura, sessao: sessao(estado.abertura.sessao.status) });
  if (caminho === '/categorias') return json(200, [{ id: '1', nome: 'Pisos' }, { id: '2', nome: 'Pinturas' }]);
  if (caminho.startsWith('/produtos/')) return json(200, CATALOGO.find((p) => p.id === decodeURIComponent(caminho.slice(10))));
  if (caminho.startsWith('/produtos')) return json(200, { itens: CATALOGO, pagina: 1, porPagina: 24, total: CATALOGO.length, temMais: false });
  if (caminho === '/carrinho') {
    estado.carrinho = (corpo as { itens: Estado['carrinho'] }).itens;
    return json(200, { sessao: sessao(), avisos: [] });
  }
  if (caminho === '/finalizar') {
    const c = corpo as { entrega: Record<string, string> };
    return json(200, { ...sessao('finalizado'), checkout: { tipo: 'entrega', entrega: c.entrega, observacoes: '' } });
  }
  return json(404, { erro: { codigo: 'NAO_ENCONTRADO', mensagem: 'Recurso no encontrado.' } });
}

// ── Apoio ──────────────────────────────────────────────
let raiz: HTMLElement;
const buscarCep = jest.fn(async () => null);

async function esperar(ms = 0) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function ate(condicao: () => boolean, limite = 3000) {
  const fim = Date.now() + limite;
  while (!condicao()) {
    if (Date.now() > fim) throw new Error(`tempo esgotado. Tela: ${raiz.textContent?.slice(0, 600)}`);
    await esperar(10);
  }
}

const tem = (texto: string) => !!raiz.textContent?.includes(texto);
function elemento<T extends HTMLElement = HTMLElement>(seletor: string, texto?: string): T {
  const achado = [...raiz.querySelectorAll<T>(seletor)].find((e) => texto === undefined || e.textContent?.includes(texto) || e.getAttribute('aria-label') === texto);
  if (!achado) throw new Error(`não achei ${seletor} "${texto ?? ''}". Tela: ${raiz.textContent?.slice(0, 600)}`);
  return achado;
}
const clicar = (el: HTMLElement) => act(() => el.click());
function digitar(el: HTMLInputElement | HTMLTextAreaElement, valor: string) {
  act(() => {
    el.value = valor;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** Palavras do português que não existem no espanhol: nenhuma pode sobrar na tela nem nos atributos. */
const SO_PORTUGUES = ['carrinho', 'Carrinho', 'você', 'Você', 'produtos', 'Adicionar', 'Escolha', 'atendente', 'Entrega', 'Remover', 'Fechar', 'Quantidade'];
function semPortugues() {
  const atributos = [...raiz.querySelectorAll('*')].flatMap((e) => ['aria-label', 'placeholder', 'title', 'alt'].map((a) => e.getAttribute(a) ?? ''));
  const tudo = `${raiz.textContent ?? ''} ${atributos.join(' ')}`;
  expect(SO_PORTUGUES.filter((p) => tudo.includes(p))).toEqual([]);
}

async function montar() {
  raiz = document.createElement('div');
  document.body.appendChild(raiz);
  act(() => render(<App api={criarApi('tok', servidor as typeof fetch)} buscarCep={buscarCep} documento={null} />, raiz));
  await ate(() => tem('Porcelanato Beige'));
}

beforeEach(() => {
  window.scrollTo = jest.fn();
  document.documentElement.lang = '';
  estado = {
    abertura: {
      idioma: 'es',
      sessao: {
        id: 's1',
        status: 'navegando',
        url: 'https://shop.teste/c/tok',
        cliente: { nome: 'Ana', telefone: '5538988887777' },
        itens: [],
        totais: { itens: 0, subtotal: 0, frete: null, desconto: 0, total: 0 },
        checkout: null,
        abertaEm: null,
        finalizadaEm: null,
        expiraEm: '2030-01-01T00:00:00.000Z',
      },
      tema: { nome: 'Tienda Prueba', corPrimaria: '#0055aa' },
      entrega: { habilitada: true },
      retirada: { habilitada: false, lojas: [] },
      frete: { regra: 'a_combinar' },
      historico: { enderecos: [], pedidos: [] },
      filtro: null,
      restrito: true,
      mostrarPrecos: true,
    },
    carrinho: [],
    chamadas: [],
  };
});
afterEach(() => {
  if (raiz) {
    act(() => render(null, raiz));
    raiz.remove();
  }
  definirIdioma('pt');
});

describe('catálogo em espanhol', () => {
  it('abrir → vitrine → detalhe → carrinho → checkout, tudo em espanhol', async () => {
    await montar();
    expect(idiomaAtual()).toBe('es');
    expect(document.documentElement.lang).toBe('es');

    // Vitrine
    expect(tem('Arma tu pedido')).toBe(true);
    expect(tem('Atención por WhatsApp')).toBe(true);
    expect(tem('2 productos')).toBe(true);
    expect(elemento('.produto', 'Porcelanato Beige').textContent).toMatch(/R\$\s69,44 el m²/);
    expect(elemento('.produto', 'Pintura Acrílica').textContent).toContain('Se vende por unidad');
    expect(elemento<HTMLInputElement>('input[type=search]').placeholder).toBe('Buscar productos…');
    expect(elemento('.botao-carrinho').getAttribute('aria-label')).toBe('Abrir carrito (0 artículos)');
    expect(tem('Monte seu pedido')).toBe(false);
    semPortugues();

    // Detalhe
    clicar(elemento('.produto', 'Pintura Acrílica'));
    expect(tem('Solo quedan 5 unidades')).toBe(true);
    expect(elemento('.quantidade input').getAttribute('aria-label')).toBe('Cantidad');
    expect(document.querySelector('.fechar')?.getAttribute('aria-label')).toBe('Cerrar');
    semPortugues();
    clicar(elemento('button', 'Agregar'));
    expect(tem('1 unidad agregada al carrito')).toBe(true);
    expect(tem('1 artículo en el carrito')).toBe(true);
    semPortugues();

    // Carrinho
    clicar(elemento('.barra-carrinho button', 'Ver carrito'));
    await ate(() => tem('Tu carrito') && !!raiz.querySelector('.carrinho .item'));
    expect(tem('Subtotal (1 artículo)')).toBe(true);
    expect(tem('Envío')).toBe(true);
    expect(tem('se calcula en el siguiente paso')).toBe(true);
    expect(tem('Quitar')).toBe(true);
    expect(tem('No se cobra nada ahora. Un asesor confirma el pedido contigo.')).toBe(true);
    expect(tem('Seu carrinho')).toBe(false);
    semPortugues();

    // Checkout
    clicar(elemento('button', 'Continuar'));
    expect(tem('¿Cómo prefieres recibir tu pedido?')).toBe(true);
    expect(tem('Nombre completo')).toBe(true);
    expect(tem('Código postal (CEP)')).toBe(true);
    expect(tem('Envío a convenir')).toBe(true);
    expect(tem('Como você prefere receber?')).toBe(false);
    semPortugues();
    digitar(elemento<HTMLInputElement>('#f-nome'), 'Ana Gómez');
    clicar(elemento('button', 'Enviar pedido al asesor'));
    await ate(() => tem('¡Pedido enviado!'));
    expect(tem('Ya puedes volver a la conversación de WhatsApp.')).toBe(true);
    expect(tem('Pedido enviado al asesor')).toBe(true);
    expect(tem('Você já pode voltar')).toBe(false);
    semPortugues();
  });

  it('sem o campo idioma o catálogo continua em português', async () => {
    delete estado.abertura.idioma;
    definirIdioma('es'); // resto de um link anterior: a abertura volta para o português
    await montar();
    expect(idiomaAtual()).toBe('pt');
    expect(document.documentElement.lang).toBe('pt-BR');
    expect(tem('Monte seu pedido')).toBe(true);
    expect(tem('2 produtos')).toBe(true);
  });

  it('t(): troca as variáveis nos dois idiomas e, sem tradução, fica o português', () => {
    expect(t('{n} produtos', { n: 3 })).toBe('3 produtos');
    definirIdioma('es');
    expect(t('{n} produtos', { n: 3 })).toBe('3 productos');
    expect(t('Texto que ninguém traduziu: {x}', { x: 'ok' })).toBe('Texto que ninguém traduziu: ok');
    expect(t('{texto}. Veja o que combina.', { texto: '2 cajas agregadas al carrito' })).toBe('2 cajas agregadas al carrito. Mira lo que combina.');
  });
});

// ── O dicionário acompanha o código ────────────────────
// Toda chamada t('literal') dos arquivos traduzidos precisa de entrada em i18n-es.ts, e toda entrada precisa
// de uma chamada (senão é tradução esquecida ou chave órfã). Chamadas com interpolação de JS (t(`...${x}`))
// não entram: o texto delas não é uma chave fixa.

const SRC = join(__dirname, '..', '..', '..', 'storefront', 'src');
const ARQUIVOS_TRADUZIDOS = [
  'app.tsx',
  'i18n.ts',
  'formato.ts',
  'carrinho.ts',
  'precos.ts',
  'cep.ts',
  'aparencia.ts',
  'telas/Vitrine.tsx',
  'telas/Detalhe.tsx',
  'telas/Carrinho.tsx',
  'telas/Checkout.tsx',
  'telas/Confirmado.tsx',
  'telas/Diferencas.tsx',
  'telas/Banners.tsx',
  'telas/comum.tsx',
  'telas/LinkInvalido.tsx',
];

function chavesUsadas(): Map<string, string> {
  const re = /\bt\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1\s*[,)]/g;
  const chaves = new Map<string, string>();
  for (const arquivo of ARQUIVOS_TRADUZIDOS) {
    const fonte = readFileSync(join(SRC, arquivo), 'utf8');
    for (const [, aspas, bruto] of fonte.matchAll(re)) {
      if (aspas === '`' && bruto.includes('${')) continue;
      const chave = bruto.replace(/\\(.)/g, '$1');
      if (!chaves.has(chave)) chaves.set(chave, arquivo);
    }
  }
  return chaves;
}

const variaveis = (texto: string) => [...texto.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('dicionário espanhol', () => {
  const usadas = chavesUsadas();

  it('acha as chamadas t() nos arquivos traduzidos', () => {
    expect(usadas.size).toBeGreaterThan(150);
    expect(usadas.get('Adicionar')).toBe('telas/Detalhe.tsx');
    expect(usadas.get('Selecionados para você: "{busca}"')).toBe('app.tsx');
  });

  it('toda chamada t(literal) tem tradução', () => {
    const faltando = [...usadas].filter(([chave]) => !(chave in ES)).map(([chave, arquivo]) => `${arquivo}: ${chave}`);
    expect(faltando).toEqual([]);
  });

  it('não há chave órfã (que nenhum arquivo usa)', () => {
    expect(Object.keys(ES).filter((chave) => !usadas.has(chave))).toEqual([]);
  });

  it('as traduções têm as mesmas variáveis {nome} da chave e nenhuma está vazia', () => {
    const erradas = Object.entries(ES).filter(([chave, es]) => !es.trim() || variaveis(chave).join() !== variaveis(es).join());
    expect(erradas).toEqual([]);
  });
});
