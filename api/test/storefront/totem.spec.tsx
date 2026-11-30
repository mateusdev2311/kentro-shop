/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions": ["require", "default"]}
 */
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { criarApi, criarApiTotem } from '../../../storefront/src/api';
import { Totem, type Esperas } from '../../../storefront/src/totem';
import type { Abertura, ImpressaoTotem, Sessao } from '../../../storefront/src/tipos';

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
  impressao: ImpressaoTotem | null;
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
    return json(200, { nome: 'Entrada', tema: { nome: 'Farmácia Boa Saúde', corPrimaria: '#0f766e' }, impressao: estado.impressao });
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
      totem: { nome: 'Entrada', loja: LOJA, disponivel: true, impressao: estado.impressao },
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

/** Impressora térmica USB falsa (WebUSB): guarda o que o totem mandou imprimir. */
function impressoraUsbFalsa() {
  const enviados: Uint8Array[] = [];
  const controle = { falhar: false, autorizada: false };
  const dispositivo = {
    productName: 'Elgin i9',
    opened: false,
    configuration: {
      interfaces: [
        {
          interfaceNumber: 0,
          claimed: false,
          alternate: {
            interfaceClass: 7,
            endpoints: [
              { endpointNumber: 1, direction: 'in', type: 'bulk' },
              { endpointNumber: 2, direction: 'out', type: 'bulk' },
            ],
          },
        },
      ],
    },
    async open() {
      dispositivo.opened = true;
    },
    async selectConfiguration() {},
    async claimInterface() {
      dispositivo.configuration.interfaces[0].claimed = true;
    },
    async transferOut(endpoint: number, dados: Uint8Array) {
      if (controle.falhar) throw new Error('sem papel');
      if (endpoint !== 2) throw new Error('endpoint errado');
      enviados.push(dados);
      return {};
    },
  };
  return {
    api: {
      getDevices: async () => (controle.autorizada ? [dispositivo] : []),
      requestDevice: async () => {
        controle.autorizada = true;
        return dispositivo;
      },
    },
    enviados,
    controle,
    autorizar: () => (controle.autorizada = true),
    texto: () => enviados.map((b) => String.fromCharCode(...b)).join(''),
  };
}
let usbFalso: ReturnType<typeof impressoraUsbFalsa>;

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
  estado = { chamadas: [], compras: 0, foraDoAr: false, falharPedido: false, impressao: null };
  usbFalso = impressoraUsbFalsa();
  Object.defineProperty(navigator, 'usb', { value: usbFalso.api, configurable: true });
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

  it('impressão pela impressora padrão (navegador): a página do comprovante sai sozinha ao finalizar; dá para imprimir de novo', async () => {
    estado.impressao = { modo: 'navegador', papelMm: 80 };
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

  it('impressora USB direta: o comprovante sai sozinho ao finalizar, em ESC/POS, sem janela de impressão', async () => {
    estado.impressao = { modo: 'usb', papelMm: 58 };
    usbFalso.autorizar();
    await montar();
    await ate(() => tem('Impressora USB: Elgin i9'));
    await comprar();
    digitar('#f-nome', 'Joana');
    await clicar(botao('PIX'));
    await clicar(botao('Enviar pedido'));
    await ate(() => usbFalso.enviados.length === 1);
    const bytes = [...usbFalso.enviados[0]];
    expect(bytes.slice(0, 2)).toEqual([0x1b, 0x40]); // reinicia a impressora
    expect(bytes.slice(-4)).toEqual([0x1d, 0x56, 0x42, 0x00]); // corta o papel
    const texto = usbFalso.texto();
    for (const trecho of ['Farmacia Boa Saude', 'PEDIDO', 'No 901', 'Joana', '2x Dipirona 500 mg', 'R$ 25,00', 'Pagamento no caixa: PIX', 'Nao e documento fiscal.']) {
      expect(texto).toContain(trecho);
    }
    // Papel de 58 mm: nenhuma linha passa de 32 colunas.
    const impressas = texto.replace(/\x1b[@]|\x1b[aEd][\s\S]|\x1d![\s\S]|\x1dVB\x00/g, '').split('\n');
    expect(Math.max(...impressas.map((l) => l.length))).toBeLessThanOrEqual(32);
    expect(window.print).not.toHaveBeenCalled();
    expect(raiz.querySelector('.comprovante')).toBeNull();
    expect(tem('Pegue o comprovante, vá ao caixa')).toBe(true);
  });

  it('impressora USB sem papel ou desligada: avisa para anotar o número e deixa tentar de novo', async () => {
    estado.impressao = { modo: 'usb', papelMm: 80 };
    usbFalso.autorizar();
    usbFalso.controle.falhar = true;
    await montar();
    await comprar();
    digitar('#f-nome', 'Joana');
    await clicar(botao('Cartão'));
    await clicar(botao('Enviar pedido'));
    await ate(() => tem('Não conseguimos imprimir o comprovante.'));
    expect(tem('Anote o número do pedido (nº 901) ou chame um atendente.')).toBe(true);
    expect(tem('Vá ao caixa, informe o número')).toBe(true);
    usbFalso.controle.falhar = false;
    await clicar(botao('Tentar imprimir de novo'));
    await ate(() => usbFalso.enviados.length === 1);
    expect(tem('Não conseguimos imprimir')).toBe(false);
  });

  it('tela inicial: autoriza a impressora direta uma vez (sem começar compra) e imprime um teste', async () => {
    estado.impressao = { modo: 'usb', papelMm: 80 };
    await montar();
    await ate(() => tem('Impressora USB não configurada: o comprovante não vai sair.'));
    await clicar(botao('Configurar impressora'));
    await ate(() => tem('Impressora USB: Elgin i9'));
    expect(chamadas('/sessao')).toHaveLength(0); // o toque na configuração não começou uma compra
    await clicar(botao('Imprimir teste'));
    await ate(() => tem('Teste enviado à impressora.'));
    expect(usbFalso.texto()).toContain('No TESTE');
  });

  it('impressão direta num navegador sem suporte: avisa na tela inicial', async () => {
    estado.impressao = { modo: 'bluetooth', papelMm: 58 };
    await montar();
    await ate(() => tem('Este navegador não imprime por Bluetooth.'));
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
