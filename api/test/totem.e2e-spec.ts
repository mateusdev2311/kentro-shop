import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { Conector } from '../src/conectores/nucleo/conector';
import { RecusadoPelaPlataforma } from '../src/conectores/nucleo/erros';
import { PedidoParaCriar } from '../src/contratos/modelo';
import { AcompanhamentoPedidosService } from '../src/sessoes/acompanhamento-pedidos.service';
import { AvisoKentro } from '../src/sessoes/aviso-kentro';
import { criarAppDeTeste } from './app';
import { gerarLink, lojaIntegrada, LojaDeTeste } from './apoio-sessao';
import { conectorFalso, reiniciarFalso } from './conectores/conector-falso';
import { limparBanco } from './limpar';

const prisma = new PrismaClient();

/** Sistema da loja que recebe o pedido para pagar na loja (como o ERP da Automatiza). */
const pedidos: PedidoParaCriar[] = [];
const controle = { falhar: false, numero: 500, pagos: [] as string[], cancelados: [] as string[] };
const erp: Conector = {
  ...conectorFalso,
  pagamentoNaEntrega: true,
  capacidades: { ...conectorFalso.capacidades, criarPedido: true },
  async criarPedido(_ctx, pedido) {
    if (controle.falhar) throw new RecusadoPelaPlataforma('Banco da loja fora do ar.');
    pedidos.push(pedido);
    controle.numero += 1;
    return { idExterno: `8-${controle.numero}`, numero: String(controle.numero), status: 'ATIVO' };
  },
  // Como o ERP: pago = cupom fiscal emitido no caixa.
  async situacaoPedido(_ctx, id) {
    if (controle.cancelados.includes(id)) return { status: 'CANCELADO', descricao: 'Cancelado', cancelavel: false };
    if (controle.pagos.includes(id)) return { status: 'PAGO', descricao: 'Pago na loja · NFC-e nº 77', cancelavel: false, pago: { numero: '77' } };
    return { status: 'ATIVO', descricao: 'Recebido pela loja', cancelavel: true };
  },
  async cancelarPedido(_ctx, id) {
    controle.cancelados.push(id);
    return { status: 'CANCELADO', descricao: 'Cancelado', cancelavel: false };
  },
};

const avisos: AvisoKentro[] = [];
const CAPTURA = 'https://kentro.teste/webhookcapture/capture/abcdefgh123';
const LOJA_CENTRO = { id: 'centro', nome: 'Loja Centro', endereco: 'Rua B, 2', horario: '8h-18h', orientacoes: 'Balcão' };

describe('totem de autoatendimento', () => {
  let app: INestApplication;
  let loja: LojaDeTeste;
  let ipSeq = 0;
  const http = () => request(app.getHttpServer());
  const ip = () => {
    ipSeq += 1;
    return `10.140.${Math.floor(ipSeq / 250)}.${ipSeq % 250}`;
  };
  const admin = (metodo: 'get' | 'post' | 'patch' | 'delete', caminho: string) => http()[metodo](`/v1/loja/totens${caminho}`).set('X-Loja-Chave', loja.chaveAdmin);
  const configurar = (corpo: object) => http().patch('/v1/loja/configuracoes').set('X-Loja-Chave', loja.chaveAdmin).send(corpo);
  const codigoDe = (url: string) => url.split('/totem/')[1];
  const iniciar = async (codigo: string) => http().post(`/v1/totem/${codigo}/sessao`).set('X-Forwarded-For', ip()).send();
  const carrinho = (token: string, itens: object[]) => http().put(`/v1/catalogo/${token}/carrinho`).set('X-Forwarded-For', ip()).send({ itens });
  const finalizar = (token: string, corpo: object) => http().post(`/v1/catalogo/${token}/finalizar`).set('X-Forwarded-For', ip()).send(corpo);
  const PAGAR = { tipo: 'retirada', nome: 'Joana', pagamento: { forma: 'cartao' } };

  /** Loja pronta para o totem: preço à mostra, pedido criado no sistema da loja e uma loja de retirada. */
  async function lojaPronta(): Promise<string> {
    await configurar({ modoPedido: 'criar_pedido', lojasRetirada: [LOJA_CENTRO], urlCapturaKentro: CAPTURA });
    const r = await admin('post', '').send({ nome: 'Totem da entrada', lojaRetiradaId: 'centro' });
    expect(r.status).toBe(201);
    return codigoDe(r.body.url);
  }

  beforeAll(async () => {
    app = await criarAppDeTeste({}, { conectores: [erp], envioAviso: async (_url, aviso) => (avisos.push(aviso), 200) });
  });
  beforeEach(async () => {
    reiniciarFalso();
    pedidos.length = 0;
    avisos.length = 0;
    controle.falhar = false;
    controle.numero = 500;
    controle.pagos = [];
    controle.cancelados = [];
    await limparBanco(prisma);
    loja = await lojaIntegrada(app);
  });
  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('o admin cadastra, lista, edita e troca o link do totem; a chave do atendimento não mexe', async () => {
    await configurar({ lojasRetirada: [LOJA_CENTRO] });
    expect((await http().get('/v1/loja/totens').set('X-Loja-Chave', loja.chaveAtendimento)).status).toBe(403);
    expect((await admin('post', '').send({ nome: 'Entrada', lojaRetiradaId: 'outra' })).body.erro.mensagem).toBe(
      'Escolha uma das lojas de retirada (aba Entrega) para o totem.',
    );

    const criado = (await admin('post', '').send({ nome: '  Totem   da entrada ', lojaRetiradaId: 'centro' })).body;
    expect(criado).toMatchObject({ nome: 'Totem da entrada', lojaRetiradaId: 'centro', loja: { nome: 'Loja Centro' }, ativo: true });
    expect(criado.url).toMatch(/^https:\/\/shop\.teste\/totem\/[A-Za-z0-9_-]{24}$/);

    // A loja ainda não cria o pedido no sistema dela: a lista avisa o que falta.
    const lista = (await admin('get', '')).body;
    expect(lista.totens).toHaveLength(1);
    expect(lista.pendencias).toEqual(['Ligue a criação do pedido no sistema da loja (aba Pedidos): no totem não há atendente para fechar a venda.']);

    expect((await admin('patch', `/${criado.id}`).send({ nome: 'Caixa 2', ativo: false })).body).toMatchObject({ nome: 'Caixa 2', ativo: false });
    const novo = (await admin('post', `/${criado.id}/novo-codigo`)).body;
    expect(novo.url).not.toBe(criado.url);
    expect((await http().get(`/v1/totem/${codigoDe(criado.url)}`)).status).toBe(404);

    expect((await admin('delete', `/${criado.id}`)).status).toBe(200);
    expect((await admin('get', '')).body.totens).toEqual([]);
  });

  it('não vende enquanto a loja não está pronta, o totem está desligado ou o link é desconhecido', async () => {
    await configurar({ lojasRetirada: [LOJA_CENTRO] });
    const { id, url } = (await admin('post', '').send({ nome: 'Entrada', lojaRetiradaId: 'centro' })).body;
    const codigo = codigoDe(url);
    const semPedido = await iniciar(codigo);
    expect(semPedido.status).toBe(409);
    expect(semPedido.body.erro).toEqual({ codigo: 'TOTEM_INDISPONIVEL', mensagem: 'Este totem não está recebendo pedidos agora. Procure um atendente.' });

    await configurar({ modoPedido: 'criar_pedido' });
    expect((await iniciar(codigo)).status).toBe(201);
    expect((await http().get(`/v1/totem/${codigo}`)).body).toMatchObject({ nome: 'Entrada', tema: { nome: expect.any(String), corPrimaria: expect.any(String) } });

    await admin('patch', `/${id}`).send({ ativo: false });
    expect((await iniciar(codigo)).status).toBe(409);
    expect((await iniciar('codigo-que-nao-existe-1234')).body.erro.codigo).toBe('TOTEM_NAO_ENCONTRADO');
    expect((await iniciar('curto')).status).toBe(404);
  });

  it('cada cliente começa uma compra própria: carrinhos separados e nada do cliente anterior', async () => {
    const codigo = await lojaPronta();
    const a = (await iniciar(codigo)).body;
    const b = (await iniciar(codigo)).body;
    expect(a.token).not.toBe(b.token);
    // A compra do totem vale por pouco tempo (a tela volta ao início bem antes).
    expect(new Date(a.expiraEm).getTime() - Date.now()).toBeLessThanOrEqual(60 * 60_000);

    await carrinho(a.token, [{ produtoId: 'id-A1', quantidade: 2 }]);
    await carrinho(b.token, [{ produtoId: 'id-B2', quantidade: 1 }]);
    expect((await finalizar(a.token, PAGAR)).status).toBe(200);

    const abertura = (await http().get(`/v1/catalogo/${b.token}/abrir`).set('X-Forwarded-For', ip())).body;
    expect(abertura.sessao.itens.map((i: { sku: string }) => i.sku)).toEqual(['B2']);
    expect(abertura.historico).toEqual({ enderecos: [], pedidos: [] });
    expect(abertura).toMatchObject({
      pedidoNaLoja: true,
      pagamentoNaEntrega: true,
      entrega: { habilitada: false },
      retirada: { habilitada: true, lojas: [LOJA_CENTRO] },
      totem: { nome: 'Totem da entrada', loja: LOJA_CENTRO, disponivel: true },
    });
  });

  it('finaliza com retirada na loja do totem e pagamento no caixa; o pedido entra no sistema da loja', async () => {
    const codigo = await lojaPronta();
    const { token } = (await iniciar(codigo)).body;
    await carrinho(token, [{ produtoId: 'id-A1', quantidade: 2 }]);

    expect((await finalizar(token, { ...PAGAR, nome: '  ' })).body.erro.mensagem).toBe('Informe o seu nome para chamarmos você no caixa.');
    expect((await finalizar(token, { tipo: 'retirada', nome: 'Joana' })).body.erro.mensagem).toBe('Escolha a forma de pagamento.');

    // Entrega, outra loja e troco vindos do navegador não valem no totem.
    const r = await finalizar(token, {
      tipo: 'entrega',
      lojaRetiradaId: 'outra',
      nome: 'Joana',
      pagamento: { forma: 'dinheiro', trocoPara: 500 },
      cpf: '529.982.247-25',
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      status: 'pedido_criado',
      cliente: { nome: 'Joana', telefone: '', documento: '52998224725' },
      checkout: { tipo: 'retirada', loja: LOJA_CENTRO, pagamento: { forma: 'dinheiro' } },
      pedido: { numero: '501' },
      totais: { frete: 0, total: 259.8 },
    });
    expect(r.body.checkout.pagamento.trocoPara).toBeUndefined();
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0]).toMatchObject({
      cliente: { nome: 'Joana', telefone: '', documento: '52998224725' },
      entrega: { tipo: 'retirada', lojaRetiradaId: 'centro' },
      pagamento: { forma: 'dinheiro' },
      totem: 'Totem da entrada',
      observacoes: '',
    });
    // Sem conversa por trás: o aviso para a IA da Kentro não sai.
    expect(avisos).toEqual([]);
    // O link da compra finalizada vira a confirmação; não dá para pedir de novo nele.
    expect((await finalizar(token, PAGAR)).body.erro.codigo).toBe('PEDIDO_JA_ENVIADO');
  });

  it('o sistema da loja recusou: a compra volta a ficar aberta, com o carrinho, para tentar de novo', async () => {
    const codigo = await lojaPronta();
    const { token } = (await iniciar(codigo)).body;
    await carrinho(token, [{ produtoId: 'id-A1', quantidade: 1 }]);
    controle.falhar = true;
    const falhou = await finalizar(token, PAGAR);
    expect(falhou.status).toBe(502);
    expect(falhou.body.erro).toEqual({ codigo: 'PEDIDO_NAO_REGISTRADO', mensagem: 'Não conseguimos registrar o seu pedido agora. Tente de novo ou chame um atendente.' });
    const sessao = await prisma.sessao.findUniqueOrThrow({ where: { token }, include: { eventos: { orderBy: { em: 'desc' } } } });
    expect(sessao).toMatchObject({ status: 'navegando', finalizadaEm: null, finalizadaPor: null, checkout: null });
    expect(sessao.eventos[0].texto).toBe('Não foi possível criar o pedido na loja (Banco da loja fora do ar.) O cliente pode tentar de novo no totem.');

    controle.falhar = false;
    const r = await finalizar(token, PAGAR);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('pedido_criado');
    expect(r.body.itens).toHaveLength(1);
  });

  it('a tela voltou ao início: a compra é encerrada e o link dela para de valer; link de atendimento não encerra assim', async () => {
    const codigo = await lojaPronta();
    const { token } = (await iniciar(codigo)).body;
    await carrinho(token, [{ produtoId: 'id-A1', quantidade: 1 }]);
    expect((await http().post(`/v1/catalogo/${token}/encerrar`).set('X-Forwarded-For', ip())).status).toBe(200);
    expect((await carrinho(token, [{ produtoId: 'id-A1', quantidade: 2 }])).body.erro.codigo).toBe('LINK_INVALIDO');

    const doAtendimento = await gerarLink(app, loja);
    const r = await http().post(`/v1/catalogo/${doAtendimento}/encerrar`).set('X-Forwarded-For', ip());
    expect(r.status).toBe(409);
    expect(r.body.erro.codigo).toBe('SO_NO_TOTEM');
  });

  it('totem desligado no meio da compra: não finaliza', async () => {
    const codigo = await lojaPronta();
    const { token } = (await iniciar(codigo)).body;
    await carrinho(token, [{ produtoId: 'id-A1', quantidade: 1 }]);
    const { totens } = (await admin('get', '')).body;
    await admin('patch', `/${totens[0].id}`).send({ ativo: false });
    expect((await finalizar(token, PAGAR)).body.erro.codigo).toBe('TOTEM_INDISPONIVEL');
    expect(pedidos).toEqual([]);
  });

  it('o admin escolhe a impressora (modo e papel) e o cancelamento do não pago; a tela do totem sabe como imprimir', async () => {
    const codigo = await lojaPronta();
    const { totens } = (await admin('get', '')).body;
    expect(totens[0]).toMatchObject({ impressora: 'nenhuma', papelMm: 80, cancelarSemPagamentoHoras: 0 });
    expect((await http().get(`/v1/totem/${codigo}`)).body.impressao).toBeNull();
    expect((await admin('patch', `/${totens[0].id}`).send({ cancelarSemPagamentoHoras: 3 })).body.erro.mensagem).toContain('Escolha em quantas horas cancelar o pedido não pago.');
    expect((await admin('patch', `/${totens[0].id}`).send({ impressora: 'laser' })).body.erro.mensagem).toContain('Escolha como o totem imprime o comprovante.');
    expect((await admin('patch', `/${totens[0].id}`).send({ papelMm: 76 })).body.erro.mensagem).toContain('O papel da impressora térmica tem 58 ou 80 mm.');

    const r = await admin('patch', `/${totens[0].id}`).send({ impressora: 'usb', papelMm: 58, cancelarSemPagamentoHoras: 4 });
    expect(r.body).toMatchObject({ impressora: 'usb', papelMm: 58, cancelarSemPagamentoHoras: 4 });
    // A tela inicial pede a autorização da impressora direta; a compra sabe como imprimir ao finalizar.
    expect((await http().get(`/v1/totem/${codigo}`)).body.impressao).toEqual({ modo: 'usb', papelMm: 58 });
    const { token } = (await iniciar(codigo)).body;
    expect((await http().get(`/v1/catalogo/${token}/abrir`).set('X-Forwarded-For', ip())).body.totem.impressao).toEqual({ modo: 'usb', papelMm: 58 });

    await admin('patch', `/${totens[0].id}`).send({ impressora: 'nenhuma', cancelarSemPagamentoHoras: 0 });
    expect((await http().get(`/v1/catalogo/${token}/abrir`).set('X-Forwarded-For', ip())).body.totem.impressao).toBeNull();
  });

  it('acompanhamento: lê se foi pago no caixa e cancela o pedido do totem não pago depois do prazo', async () => {
    const codigo = await lojaPronta();
    const { totens } = (await admin('get', '')).body;
    await admin('patch', `/${totens[0].id}`).send({ cancelarSemPagamentoHoras: 4 });
    const comprar = async () => {
      const { token } = (await iniciar(codigo)).body;
      await carrinho(token, [{ produtoId: 'id-A1', quantidade: 1 }]);
      return (await finalizar(token, PAGAR)).body as { id: string; pedido: { idExterno: string } };
    };
    const pago = await comprar(); // 501: passou pelo caixa
    const naoPago = await comprar(); // 502: ninguém pagou
    const recente = await comprar(); // 503: ainda dentro do prazo
    controle.pagos.push(pago.pedido.idExterno);
    const cincoHorasAtras = new Date(Date.now() - 5 * 3_600_000);
    await prisma.sessao.updateMany({ where: { id: { in: [pago.id, naoPago.id] } }, data: { finalizadaEm: cincoHorasAtras } });

    const acompanhamento = app.get(AcompanhamentoPedidosService);
    expect(await acompanhamento.rodada()).toEqual({ lidos: 3, cancelados: 1 });
    expect(controle.cancelados).toEqual([naoPago.pedido.idExterno]);

    const pedidoDe = async (id: string) => ((await prisma.sessao.findUniqueOrThrow({ where: { id } })).pedido as { status: string; descricao: string; pago?: object });
    expect(await pedidoDe(pago.id)).toMatchObject({ status: 'PAGO', descricao: 'Pago na loja · NFC-e nº 77', pago: { numero: '77' } });
    expect(await pedidoDe(naoPago.id)).toMatchObject({ status: 'CANCELADO' });
    expect(await pedidoDe(recente.id)).toMatchObject({ status: 'ATIVO', cancelavel: true });
    const evento = await prisma.eventoSessao.findFirstOrThrow({ where: { sessaoId: naoPago.id }, orderBy: { em: 'desc' } });
    expect(evento.texto).toBe('Pedido nº 502 cancelado na loja: não passou pelo caixa em 4 h (totem Totem da entrada)');

    // Na rodada seguinte, pago e cancelado não são lidos de novo; o recente continua sendo acompanhado.
    expect(await acompanhamento.rodada()).toEqual({ lidos: 1, cancelados: 0 });
    const rel = (await http().get('/v1/loja/relatorios').set('X-Loja-Chave', loja.chaveAdmin)).body;
    expect(rel.resumo).toMatchObject({ naLoja: 2, pagosNaLoja: 1, cancelados: 1 });
  });

  it('acompanhamento: sem prazo no totem, o pedido não pago nunca é cancelado', async () => {
    const codigo = await lojaPronta();
    const { token } = (await iniciar(codigo)).body;
    await carrinho(token, [{ produtoId: 'id-A1', quantidade: 1 }]);
    const { id } = (await finalizar(token, PAGAR)).body;
    await prisma.sessao.update({ where: { id }, data: { finalizadaEm: new Date(Date.now() - 30 * 3_600_000) } });
    expect(await app.get(AcompanhamentoPedidosService).rodada()).toEqual({ lidos: 1, cancelados: 0 });
    expect(controle.cancelados).toEqual([]);
  });

  it('relatórios: o totem é uma origem própria, com os números de cada aparelho', async () => {
    const codigo = await lojaPronta();
    const a = (await iniciar(codigo)).body;
    await iniciar(codigo); // começou e desistiu
    await carrinho(a.token, [{ produtoId: 'id-A1', quantidade: 1 }]);
    await finalizar(a.token, PAGAR);

    const rel = (await http().get('/v1/loja/relatorios').set('X-Loja-Chave', loja.chaveAdmin)).body;
    expect(rel.porOrigem).toContainEqual({ origem: 'totem', links: 2, convertidos: 1, pedidos: 1, valor: 129.9 });
    expect(rel.porTotem).toEqual([{ nome: 'Totem da entrada', links: 2, convertidos: 1, pedidos: 1, valor: 129.9 }]);
    expect(rel.porAtendente).toEqual([]);
    expect(rel.pedidos[0]).toMatchObject({ origem: 'totem', geradoPor: 'Totem da entrada', cliente: 'Joana', finalizadaPor: 'cliente' });
  });
});
