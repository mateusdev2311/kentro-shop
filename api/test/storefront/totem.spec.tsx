/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions": ["require", "default"]}
 */
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { criarApi, criarApiTotem } from '../../../storefront/src/api';
import { Totem, type Esperas } from '../../../storefront/src/totem';
import type { Abertura, Sessao } from '../../../storefront/src/tipos';

// Servidor falso das rotas do totem (/v1/totem/:codigo) e da compra (/v1/catalogo/:token).

const LOJA = { id: 'centro', nome: 'Loja Centro', endereco: 'Rua B, 2', horario: '', orientacoes: 'Caixa 1' };
const ITEM = {
  produtoId: 'P1',
  variacaoId: null,
  sku: 'P1',
  nome: 'Dipirona 500 mg',
  variacaoNome: null,
  imagem: null,
  unidade: 'UN',
  precoUnitario: 12.5,
  quantidade: 2,
  subtotal: 25,
  m2: null,
};

interface Estado {
  chamadas: { metodo: string; caminho: string; corpo?: unknown }[];
  compras: number;
  foraDoAr: boolean;
  falharPedido: boolean;
  imprimir: boolean;
}
let estado: Estado;

const json = (status: number, corpo: unknown) => ({ ok: status < 400, status, json: async () => corpo }) as unknown as Response;

function sessao(token: string, status: Sessao['status'] = 'navegando'): Sessao {
  return {
    id: `s-${token}`,
    status,
    url: `https://shop.teste/c/${token}`,
    cliente: { nome: '', telefone: '' },
    itens: [ITEM],
    totais: { itens: 2, subtotal: 25, frete: 0, desconto: 0, total: 25 },
    checkout: null,
    abertaEm: null,
    finalizadaEm: null,
    expiraEm: '2030-01-01T00:00:00.000Z',
  } as Sessao;
}

async function servidor(url: string, init?: RequestInit): Promise<Response> {
  const metodo = init?.method ?? 'GET';
  const corpo = init?.body ? JSON.parse(String(init.body)) : undefined;
  estado.chamadas.push({ metodo, caminho: url, corpo });
  if (url === '/v1/totem/cod123') {
    if (estado.foraDoAr) return json(409, { erro: { codigo: 'TOTEM_INDISPONIVEL', mensagem: 'Este totem não está recebendo pedidos agora. Procure um atendente.' } });
    return json(200, { nome: 'Entrada', tema: { nome: 'Farmácia Boa Saúde', corPrimaria: '#0f766e' } });
  }
  if (url === '/v1/totem/cod123/sessao') {
    estado.compras += 1;
    return json(201, { token: `tok${estado.compras}`, expiraEm: '2030-01-01T00:00:00.000Z' });
  }
  const m = url.match(/^\/v1\/catalogo\/(tok\d+)(\/.*)$/);
  if (!m) return json(404, { erro: { codigo: 'NAO_ENCONTRADO', mensagem: 'x' } });
  const [, token, caminho] = m;
  if (caminho === '/abrir') {
    const abertura: Abertura = {
      sessao: sessao(token),
      pedidoNaLoja: true,
      pagamentoNaEntrega: true,
      historico: { enderecos: [], pedidos: [] },
      filtro: null,
      restrito: false,
      mostrarPrecos: true,
      tema: { nome: 'Farmácia Boa Saúde', corPrimaria: '#0f766e' },
      entrega: { habilitada: false },
      retirada: { habilitada: true, lojas: [LOJA] },
      frete: { regra: 'a_combinar' },
      totem: { nome: 'Entrada', loja: LOJA, disponivel: true, imprimir: estado.imprimir },
    };
    return json(200, abertura);
  }
  if (caminho === '/categorias') return json(200, []);
  if (caminho.startsWith('/produtos')) return json(200, { itens: [], pagina: 1, porPagina: 24, total: 0, temMais: false });
  if (caminho === '/carrinho') return json(200, { sessao: sessao(token), avisos: [] });
  if (caminho === '/encerrar') return json(200, { ok: true });
  if (caminho === '/finalizar') {
    if (estado.falharPedido) return json(502, { erro: { codigo: 'PEDIDO_NAO_REGISTRADO', mensagem: 'Não conseguimos registrar o seu pedido agora. Tente de novo ou chame um atendente.' } });
    const c = corpo as { pagamento: { forma: string } };
    return json(200, {
      ...sessao(token, 'pedido_criado'),
      cliente: { nome: (corpo as { nome: string }).nome, telefone: '' },
      checkout: { tipo: 'retirada', loja: LOJA, observacoes: '', pagamento: c.pagamento },
      pedido: { idExterno: '8-901', numero: '901', status: 'ATIVO' },
    });
  }
  return json(404, { erro: { codigo: 'NAO_ENCONTRADO', mensagem: 'x' } });
}

// ── Apoio ──────────────────────────────────────────────
let raiz: HTMLElement;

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
function botao(texto: string): HTMLButtonElement {
  const achado = [...raiz.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === texto || b.getAttribute('aria-label') === texto);
  if (!achado) throw new Error(`não achei o botão "${texto}". Tela: ${raiz.textContent?.slice(0, 600)}`);
  return achado;
}
const clicar = (el: HTMLElement) => act(() => el.click());
function digitar(seletor: string, valor: string) {
  const el = raiz.querySelector<HTMLInputElement>(seletor)!;
  act(() => {
    el.value = valor;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const chamadas = (trecho: string, metodo = 'POST') => estado.chamadas.filter((c) => c.metodo === metodo && c.caminho.endsWith(trecho));

const ESPERAS: Esperas = { paradoMs: 60_000, avisoSegundos: 15, tentarDeNovoMs: 60_000 };

async function montar(esperas: Esperas = ESPERAS) {
  raiz = document.createElement('div');
  document.body.appendChild(raiz);
  act(() =>
    render(
      <Totem apiTotem={criarApiTotem('cod123', servidor as typeof fetch)} criarApiDaCompra={(t) => criarApi(t, servidor as typeof fetch)} buscarCep={async () => null} esperas={esperas} />,
      raiz,
    ),
  );
}

/** Da tela inicial até a confirmação do pedido. */
async function comprar() {
  await ate(() => tem('Toque para começar'));
  await clicar(botao('Toque para começar'));
  await ate(() => tem('Ver carrinho'));
  await clicar(botao('Ver carrinho'));
  await ate(() => tem('Continuar'));
  await clicar(botao('Continuar'));
  await ate(() => tem('Como vai pagar no caixa?'));
}

beforeEach(() => {
  window.scrollTo = jest.fn();
  estado = { chamadas: [], compras: 0, foraDoAr: false, falharPedido: false, imprimir: false };
  window.print = jest.fn();
});
afterEach(() => {
  act(() => render(null, raiz));
  raiz.remove();
  document.documentElement.className = '';
});

describe('totem de autoatendimento', () => {
  it('tela inicial com a loja; cada toque em "começar" abre uma compra nova', async () => {
    await montar();
    await ate(() => tem('Farmácia Boa Saúde'));
    expect(tem('Faça seu pedido aqui.')).toBe(true);
    expect(tem('Pague no caixa e retire')).toBe(true);
    expect(document.documentElement.classList.contains('totem')).toBe(true);
    expect(chamadas('/sessao')).toHaveLength(0);
    await clicar(botao('Toque para começar'));
    await ate(() => tem('Autoatendimento'));
    expect(chamadas('/sessao')).toHaveLength(1);
    // Sem nada de WhatsApp nem de atendente na vitrine do totem.
    expect(tem('WhatsApp')).toBe(false);
    await ate(() => tem('peça ajuda a um atendente'));
    expect(tem('Escolha os produtos e finalize aqui.')).toBe(true);
  });

  it('fecha com nome e forma de pagamento; mostra o número para o caixa e volta ao início para o próximo', async () => {
    await montar();
    await comprar();
    expect(tem('Retire e pague no caixa')).toBe(true);
    expect(tem('Loja Centro')).toBe(true);
    expect(tem('Total a pagar no caixa')).toBe(true);
    expect(tem('Entrega')).toBe(false);

    await clicar(botao('Enviar pedido'));
    expect(tem('Informe o seu nome para chamarmos você no caixa.')).toBe(true);
    digitar('#f-nome', 'Joana');
    await clicar(botao('Enviar pedido'));
    expect(tem('Escolha como vai pagar no caixa.')).toBe(true);
    await clicar(botao('PIX'));
    await clicar(botao('Enviar pedido'));
    await ate(() => tem('nº 901'));
    expect(chamadas('/finalizar')[0].corpo).toEqual({ tipo: 'retirada', lojaRetiradaId: 'centro', observacoes: '', nome: 'Joana', pagamento: { forma: 'pix' } });
    expect(raiz.querySelector('.totem-instrucao')!.textContent!.replace(/\s/g, ' ')).toBe('Vá ao caixa, informe o número e pague R$ 25,00 (PIX).');
    expect(tem('A tela volta ao início em 30 segundos.')).toBe(true);

    await clicar(botao('Fazer outro pedido'));
    await ate(() => tem('Toque para começar'));
    await clicar(botao('Toque para começar'));
    await ate(() => tem('Autoatendimento'));
    // A compra nova é outra sessão (outro token), com o carrinho dela.
    expect(chamadas('/sessao')).toHaveLength(2);
    expect(estado.chamadas.some((c) => c.caminho === '/v1/catalogo/tok2/abrir')).toBe(true);
  });

  it('com a impressão ligada, imprime o comprovante (não fiscal) com o número do pedido; dá para imprimir de novo', async () => {
    estado.imprimir = true;
    await montar();
    await comprar();
    digitar('#f-nome', 'Joana');
    await clicar(botao('Cartão'));
    await clicar(botao('Enviar pedido'));
    await ate(() => tem('nº 901'));
    expect(tem('Pegue o comprovante, vá ao caixa')).toBe(true);
    await ate(() => (window.print as jest.Mock).mock.calls.length === 1);
    const comprovante = raiz.querySelector('.comprovante')!;
    const texto = comprovante.textContent!.replace(/\s/g, ' ');
    expect(texto).toContain('Farmácia Boa Saúde');
    expect(texto).toContain('Autoatendimento · Entrada');
    expect(texto).toContain('PEDIDOnº 901Joana');
    expect(texto).toContain('2× Dipirona 500 mgR$ 25,00');
    expect(texto).toContain('Pagamento no caixa: Cartão');
    expect(texto).toContain('Retirada: Loja Centro');
    expect(texto).toContain('Não é documento fiscal.');
    await clicar(botao('Imprimir o comprovante de novo'));
    expect(window.print).toHaveBeenCalledTimes(2);
  });

  it('sem a impressão ligada, não imprime nem mostra o comprovante', async () => {
    await montar();
    await comprar();
    digitar('#f-nome', 'Joana');
    await clicar(botao('PIX'));
    await clicar(botao('Enviar pedido'));
    await ate(() => tem('nº 901'));
    await esperar(500);
    expect(window.print).not.toHaveBeenCalled();
    expect(raiz.querySelector('.comprovante')).toBeNull();
    expect(tem('Imprimir o comprovante de novo')).toBe(false);
  });

  it('o sistema da loja recusou: o erro aparece e dá para tentar de novo', async () => {
    await montar();
    await comprar();
    estado.falharPedido = true;
    digitar('#f-nome', 'Joana');
    await clicar(botao('Cartão'));
    await clicar(botao('Enviar pedido'));
    await ate(() => tem('Não conseguimos registrar o seu pedido agora.'));
    estado.falharPedido = false;
    await clicar(botao('Enviar pedido'));
    await ate(() => tem('nº 901'));
  });

  it('cancelar a compra pede um segundo toque; aí encerra a compra e volta ao início', async () => {
    await montar();
    await ate(() => tem('Toque para começar'));
    await clicar(botao('Toque para começar'));
    await ate(() => tem('Cancelar compra'));
    await clicar(botao('Cancelar compra'));
    expect(tem('Toque de novo para cancelar')).toBe(true);
    expect(chamadas('/encerrar')).toHaveLength(0);
    await clicar(botao('Toque de novo para cancelar'));
    await ate(() => tem('Toque para começar'));
    expect(chamadas('/tok1/encerrar')).toHaveLength(1);
  });

  it('parado: pergunta se o cliente ainda está ali; "continuar" mantém a compra, sem resposta recomeça', async () => {
    await montar({ ...ESPERAS, paradoMs: 40, avisoSegundos: 1 });
    await ate(() => tem('Toque para começar'));
    await clicar(botao('Toque para começar'));
    await ate(() => tem('Ainda está aí?'));
    await clicar(botao('Continuar comprando'));
    expect(tem('Ainda está aí?')).toBe(false);
    expect(tem('Autoatendimento')).toBe(true);
    await ate(() => tem('Ainda está aí?'));
    await ate(() => tem('Toque para começar'), 4000);
    expect(chamadas('/tok1/encerrar')).toHaveLength(1);
  });

  it('totem fora do ar: avisa para procurar um atendente e tenta de novo sozinho', async () => {
    estado.foraDoAr = true;
    await montar({ ...ESPERAS, tentarDeNovoMs: 30 });
    await ate(() => tem('Totem fora do ar'));
    expect(tem('Procure um atendente.')).toBe(true);
    estado.foraDoAr = false;
    await ate(() => tem('Toque para começar'));
  });
});
